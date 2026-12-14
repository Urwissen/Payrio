import type { Ctx } from "../context.js";
import { badRequest, conflict, notFound } from "../errors.js";
import { audit } from "./audit.js";
import * as orders from "./orders.js";
import { terminalFor } from "./terminal.js";

/**
 * Bar tabs with a card on file: the guest's card is pre-authorised for a limit when the
 * tab opens (ZVT reservation, Stripe manual capture, simulator), drinks are added during
 * the evening, and on closing the final amount plus tip is captured from the reservation.
 * If the guest pays another way, the reservation is released.
 */

type User = Parameters<typeof orders.addLines>[3];

interface PreauthRow {
  id: string;
  order_id: string;
  register_id: string | null;
  provider: string;
  amount: number;
  reference: string | null;
  card_brand: string | null;
  card_last4: string | null;
  status: "authorized" | "captured" | "released" | "failed";
}

function activePreauth(ctx: Ctx, orderId: string) {
  return ctx.db.get<PreauthRow>("SELECT * FROM card_preauths WHERE order_id = ? AND status = 'authorized' ORDER BY created_at DESC LIMIT 1", orderId);
}

export async function openTab(ctx: Ctx, data: { locationId: string; registerId?: string | null; orderId?: string | null; name: string; limit: number; tableId?: string | null; customerId?: string | null }, user: User) {
  const registerId = data.registerId ?? user.reg;
  if (!registerId) throw badRequest("A register with a card terminal is needed to open a tab");
  if (data.limit <= 0) throw badRequest("Tab limit must be positive");
  const order = data.orderId
    ? orders.getOrder(ctx, data.orderId)
    : orders.createOrder(ctx, { locationId: data.locationId, registerId, type: "dine_in", name: data.name, tableId: data.tableId ?? null, customerId: data.customerId ?? null }, user.sub);
  if (activePreauth(ctx, order.id)) throw conflict("Tab already has a card on file");
  const terminal = terminalFor(ctx, registerId);
  if (!terminal.preauthorize) throw badRequest(`The ${terminal.provider} terminal does not support pre-authorisation`);
  const r = await terminal.preauthorize(data.limit);
  if (!r.approved) {
    ctx.db.insert("card_preauths", { order_id: order.id, register_id: registerId, provider: terminal.provider, amount: data.limit, status: "failed", employee_id: user.sub });
    throw badRequest(r.message ?? "Card declined");
  }
  ctx.db.insert("card_preauths", { order_id: order.id, register_id: registerId, provider: terminal.provider, amount: data.limit, reference: r.reference ?? null, card_brand: r.cardBrand ?? null, card_last4: r.cardLast4 ?? null, status: "authorized", employee_id: user.sub });
  ctx.db.update("orders", order.id, { name: data.name, tab_limit: data.limit });
  audit(ctx, user.sub, "tab_opened", "order", order.id, { limit: data.limit, provider: terminal.provider });
  return tabDetail(ctx, order.id);
}

export function tabDetail(ctx: Ctx, orderId: string) {
  const order = orders.getOrder(ctx, orderId);
  const pre = ctx.db.get<PreauthRow>("SELECT * FROM card_preauths WHERE order_id = ? AND status != 'failed' ORDER BY created_at DESC LIMIT 1", orderId);
  return { order, preauth: pre ?? null, overLimit: !!pre && pre.status === "authorized" && order.total > pre.amount, remaining: pre ? pre.amount - order.total : null };
}

/** Open tabs of a location with total, limit and card. */
export function listTabs(ctx: Ctx, locationId?: string) {
  return ctx.db
    .all<{ order_id: string; name: string | null; number: number; total: number; paid: number; amount: number; card_brand: string | null; card_last4: string | null; created_at: string; table_id: string | null; employee_id: string | null }>(
      `SELECT p.order_id, o.name, o.number, o.total, o.paid, p.amount, p.card_brand, p.card_last4, p.created_at, o.table_id, o.employee_id
       FROM card_preauths p JOIN orders o ON o.id = p.order_id
       WHERE p.status = 'authorized' AND o.status IN ('open', 'parked') AND (? IS NULL OR o.location_id = ?) ORDER BY p.created_at`,
      locationId ?? null,
      locationId ?? null,
    )
    .map((t) => ({ ...t, overLimit: t.total > t.amount, usedPercent: t.amount ? Math.round((t.total / t.amount) * 100) : 0 }));
}

/** Captures the final amount (and tip) from the reservation and closes the order. */
export async function closeTab(ctx: Ctx, orderId: string, data: { tip?: number; printReceipt?: boolean }, user: User) {
  const pre = activePreauth(ctx, orderId);
  if (!pre) throw notFound("card on file");
  const order = orders.getOrder(ctx, orderId);
  const due = order.total - order.paid;
  const tip = Math.max(0, data.tip ?? 0);
  if (due <= 0) throw badRequest("Nothing to pay on this tab");
  const terminal = terminalFor(ctx, pre.register_id ?? user.reg ?? "");
  if (!terminal.capture || terminal.provider !== pre.provider) throw badRequest("The terminal of this register cannot capture the reservation");
  const r = await terminal.capture(pre.reference ?? "", due + tip, pre.amount);
  if (!r.approved) throw badRequest(r.message ?? "Capture declined");
  ctx.db.update("card_preauths", pre.id, { status: "captured", captured_amount: due + tip, closed_at: new Date().toISOString() });
  audit(ctx, user.sub, "tab_closed", "order", orderId, { amount: due, tip });
  return orders.addPayment(ctx, orderId, { method: "card", amount: due, tip, reference: r.reference ?? pre.reference, cardBrand: pre.card_brand, cardLast4: pre.card_last4, terminalId: pre.register_id, printReceipt: data.printReceipt }, user);
}

/** Releases the reservation, e.g. when the guest pays cash or the tab is cancelled. */
export async function releaseTab(ctx: Ctx, orderId: string, user: User) {
  const pre = activePreauth(ctx, orderId);
  if (!pre) throw notFound("card on file");
  const terminal = terminalFor(ctx, pre.register_id ?? user.reg ?? "");
  if (terminal.release && terminal.provider === pre.provider) {
    const r = await terminal.release(pre.reference ?? "", pre.amount);
    if (!r.approved) throw badRequest(r.message ?? "Release failed");
  }
  ctx.db.update("card_preauths", pre.id, { status: "released", closed_at: new Date().toISOString() });
  ctx.db.update("orders", orderId, { tab_limit: null });
  audit(ctx, user.sub, "tab_released", "order", orderId, { amount: pre.amount });
  return tabDetail(ctx, orderId);
}
