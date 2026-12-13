import { amountForItems, currency, equalShare, GuestShare } from "@payrio/core";
import type { Ctx } from "../context.js";
import { badRequest, conflict, notFound } from "../errors.js";
import { logIntegration } from "../integrations/config.js";
import { IntegrationError } from "../integrations/http.js";
import { PaymentProvider, ProviderName, providerByName, selectProvider } from "../integrations/payments.js";
import { addPayment, getOrder, LineRow, OrderRow } from "./orders.js";

/**
 * Online payments for an existing order: pay at the table (Split Pay), web shop checkout,
 * payment links and crypto payments started at the POS. Every online payment becomes a
 * normal order payment (method "online" or "crypto") once the provider confirms it.
 */

export interface OnlinePaymentRow {
  id: string;
  order_id: string;
  provider: ProviderName;
  kind: "table" | "shop" | "link" | "pos" | "subscription";
  method: "online" | "crypto";
  provider_ref: string | null;
  checkout_url: string | null;
  amount: number;
  tip: number;
  currency: string;
  lines: { lineId: string; quantity: number }[] | null;
  payer_name: string | null;
  status: "pending" | "paid" | "failed" | "expired" | "cancelled" | "refunded";
  created_at: string;
}

/** Pending checkouts reserve their amount for this long. */
const PENDING_MINUTES = 30;

export type SplitMode = { mode: "full" } | { mode: "items"; items: { lineId: string; quantity: number }[] } | { mode: "equal"; parts: number; count: number } | { mode: "amount"; amount: number };

function activeShares(ctx: Ctx, orderId: string): OnlinePaymentRow[] {
  const cutoff = new Date(Date.now() - PENDING_MINUTES * 60_000).toISOString();
  return ctx.db.all<OnlinePaymentRow>("SELECT * FROM online_payments WHERE order_id = ? AND (status = 'paid' OR (status = 'pending' AND created_at > ?))", orderId, cutoff);
}

/** The bill as guests see it for Split Pay: open quantities per line and what is still due. */
export function splitBill(ctx: Ctx, orderId: string) {
  const o = getOrder(ctx, orderId);
  const shares = activeShares(ctx, orderId);
  const pending = shares.filter((s) => s.status === "pending").reduce((s, p) => s + p.amount, 0);
  const guestShares: GuestShare[] = shares.map((s) => ({ amount: s.amount, items: s.lines }));
  const lines = o.lines.filter((l) => l.status !== "voided");
  const claimed = new Map<string, number>();
  for (const s of guestShares) for (const i of s.items ?? []) claimed.set(i.lineId, (claimed.get(i.lineId) ?? 0) + i.quantity);
  return {
    orderId: o.id,
    number: o.number,
    status: o.status,
    currency: currency(),
    total: o.total,
    paid: o.paid,
    pending,
    due: Math.max(0, o.total - o.paid - pending),
    lines: lines.map((l) => ({ id: l.id, name: l.name, quantity: l.quantity, total: l.total, unitPrice: Math.round(l.total / l.quantity), open: Math.max(0, l.quantity - (claimed.get(l.id) ?? 0)), modifiers: l.modifiers.map((m) => m.name) })),
    shares: shares.map((s) => ({ amount: s.amount, tip: s.tip, status: s.status, payerName: s.payer_name, method: s.method })),
  };
}

/** Amount a guest pays for the chosen split mode. */
export function shareAmount(ctx: Ctx, orderId: string, split: SplitMode): { amount: number; items: { lineId: string; quantity: number }[] | null } {
  const bill = splitBill(ctx, orderId);
  if (bill.due <= 0) throw conflict("Nothing left to pay");
  switch (split.mode) {
    case "full":
      return { amount: bill.due, items: null };
    case "amount":
      if (split.amount <= 0 || split.amount > bill.due) throw badRequest(`Amount must be between 0.01 and ${(bill.due / 100).toFixed(2)}`);
      return { amount: split.amount, items: null };
    case "equal":
      return { amount: Math.min(bill.due, equalShare(bill.total, split.parts, split.count, bill.paid + bill.pending)), items: null };
    case "items": {
      if (!split.items.length) throw badRequest("Choose at least one item");
      const lines = bill.lines.map((l) => ({ id: l.id, total: l.total, quantity: l.quantity }));
      const shares = activeShares(ctx, orderId).map((s) => ({ amount: s.amount, items: s.lines }));
      try {
        return { amount: Math.min(bill.due, amountForItems(lines, shares, split.items)), items: split.items };
      } catch (e) {
        throw conflict((e as Error).message);
      }
    }
  }
}

export interface StartPaymentInput {
  orderId: string;
  kind: OnlinePaymentRow["kind"];
  method: "online" | "crypto";
  split?: SplitMode;
  tip?: number;
  payerName?: string | null;
  email?: string | null;
  provider?: ProviderName;
  /** where the guest returns to; ?payment=<id>&result=success|cancel is appended */
  returnUrl: string;
}

export async function startOnlinePayment(ctx: Ctx, input: StartPaymentInput) {
  const order = ctx.db.byId<OrderRow>("orders", input.orderId);
  if (!order) throw notFound("order");
  if (order.status !== "open" && order.status !== "parked") throw conflict(`Order is ${order.status}`);
  const { amount, items } = shareAmount(ctx, input.orderId, input.split ?? { mode: "full" });
  const tip = Math.max(0, Math.round(input.tip ?? 0));
  let provider: PaymentProvider;
  try {
    provider = selectProvider(ctx.db, input.method, ctx.config.publicBaseUrl, input.provider);
  } catch (e) {
    throw conflict((e as Error).message);
  }
  const row = ctx.db.insert<OnlinePaymentRow>("online_payments", {
    order_id: input.orderId, provider: provider.name, kind: input.kind, method: input.method, amount, tip,
    currency: currency(), lines: items, payer_name: input.payerName ?? null,
  });
  const sep = input.returnUrl.includes("?") ? "&" : "?";
  try {
    const session = await provider.createCheckout({
      paymentId: row.id,
      amount: amount + tip,
      currency: currency(),
      description: `Order ${order.number}${input.payerName ? ` – ${input.payerName}` : ""}`,
      successUrl: `${input.returnUrl}${sep}payment=${row.id}&result=success`,
      cancelUrl: `${input.returnUrl}${sep}payment=${row.id}&result=cancel`,
      customerEmail: input.email,
    });
    logIntegration(ctx.db, provider.name, "out", "checkout", "ok", `${row.id} ${amount + tip}`);
    return ctx.db.update<OnlinePaymentRow>("online_payments", row.id, { provider_ref: session.providerRef, checkout_url: session.url })!;
  } catch (e) {
    ctx.db.update("online_payments", row.id, { status: "failed" });
    logIntegration(ctx.db, provider.name, "out", "checkout", "error", (e as Error).message);
    throw new IntegrationError(`Payment provider error: ${(e as Error).message}`, 502);
  }
}

/** Books a confirmed online payment on its order. Idempotent. */
export async function confirmOnlinePayment(ctx: Ctx, id: string) {
  const p = ctx.db.byId<OnlinePaymentRow>("online_payments", id);
  if (!p) throw notFound("payment");
  if (p.status === "paid") return p;
  ctx.db.update("online_payments", id, { status: "paid", paid_at: new Date().toISOString() });
  const order = ctx.db.byId<OrderRow>("orders", p.order_id)!;
  const due = order.total - order.paid;
  const amount = Math.min(p.amount, Math.max(0, due));
  if (amount > 0 && (order.status === "open" || order.status === "parked")) {
    const reg = order.register_id ?? ctx.db.get<{ id: string }>("SELECT id FROM registers WHERE location_id = ? AND active = 1 AND training_mode = 0 ORDER BY name LIMIT 1", order.location_id)?.id;
    await addPayment(ctx, p.order_id, { method: p.method, provider: p.provider, amount, tip: p.tip + (p.amount - amount), reference: p.provider_ref, printReceipt: p.kind === "pos" }, { sub: "guest", perms: ["pos.sell"], reg });
  } else {
    // paid twice (e.g. the bill was settled at the POS meanwhile): keep it visible for a refund
    logIntegration(ctx.db, p.provider, "in", "overpayment", "error", `Online payment ${id} arrived after order ${order.number} was settled. Refund ${p.amount + p.tip} cents.`);
  }
  ctx.events.publish({ type: "payment.online", locationId: order.location_id, orderId: order.id, amount: p.amount + p.tip, status: "paid" });
  return ctx.db.byId<OnlinePaymentRow>("online_payments", id)!;
}

export function setOnlinePaymentStatus(ctx: Ctx, id: string, status: "failed" | "expired" | "cancelled") {
  const p = ctx.db.byId<OnlinePaymentRow>("online_payments", id);
  if (!p || p.status !== "pending") return p;
  const updated = ctx.db.update<OnlinePaymentRow>("online_payments", id, { status })!;
  const order = ctx.db.byId<OrderRow>("orders", p.order_id)!;
  ctx.events.publish({ type: "payment.online", locationId: order.location_id, orderId: order.id, amount: p.amount, status });
  return updated;
}

/** Handles a provider webhook (signature checked by the provider). */
export async function handlePaymentWebhook(ctx: Ctx, providerName: ProviderName, raw: string, headers: Record<string, string | string[] | undefined>) {
  const provider = providerByName(ctx.db, providerName, ctx.config.publicBaseUrl);
  const r = provider.parseWebhook(raw, headers);
  if (r.status === "ignored" || r.status === "pending") return { ok: true, status: r.status };
  const row =
    (r.paymentId && ctx.db.byId<OnlinePaymentRow>("online_payments", r.paymentId)) ||
    (r.providerRef && ctx.db.get<OnlinePaymentRow>("SELECT * FROM online_payments WHERE provider = ? AND provider_ref = ?", providerName, r.providerRef));
  if (!row) {
    logIntegration(ctx.db, providerName, "in", "webhook", "error", `Unknown payment ${r.paymentId ?? r.providerRef}`);
    return { ok: true, status: "unknown" };
  }
  logIntegration(ctx.db, providerName, "in", "webhook", "ok", `${row.id} ${r.status}`);
  if (r.status === "paid") await confirmOnlinePayment(ctx, row.id);
  else setOnlinePaymentStatus(ctx, row.id, r.status);
  return { ok: true, status: r.status };
}

/** Marks old pending checkouts as expired so their share is released (job). */
export function expireOnlinePayments(ctx: Ctx) {
  const cutoff = new Date(Date.now() - 2 * PENDING_MINUTES * 60_000).toISOString();
  return Number(ctx.db.run("UPDATE online_payments SET status = 'expired' WHERE status = 'pending' AND created_at < ?", cutoff).changes);
}

export const unclaimedLines = (lines: LineRow[]) => lines.filter((l) => l.status !== "voided");
