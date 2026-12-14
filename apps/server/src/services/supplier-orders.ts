import { randomBytes } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod/v4";
import { formatMoneyIn, isLang, Lang } from "@payrio/core";
import type { Ctx } from "../context.js";
import { conflict, notFound } from "../errors.js";
import { AI_MODEL } from "../integrations/ai.js";
import { ChannelName, channelConfigured, InboundMessage } from "../integrations/channels.js";
import { getIntegration } from "../integrations/config.js";
import { defaultLang } from "../i18n.js";
import { channelAi, channelAiAvailable } from "./channel-ai.js";
import { companyName, ContactRow, ConversationRow, handlers, notifyTeam, openConversation, sendToConversation, setConversationStatus, supplierContact, deliverChannelMessages } from "./channels.js";
import { getPurchaseOrder, setPurchaseOrderStatus } from "./inventory.js";

/**
 * Purchase orders to suppliers over WhatsApp, Telegram or e-mail, and the supplier's answer:
 * a reply in the chat ("OK", "Lachs erst Donnerstag, Dill aus") is read by Claude and written
 * back to the order (confirmed quantities, out-of-stock items, delivery date). Every order also
 * carries a link to a supplier page where the order can be confirmed without any app.
 */

type PoLine = { id: string; product_id: string; name: string; quantity: number; unit_cost: number; sku?: string | null; confirmed_quantity: number | null; availability: string | null };
type Po = { id: string; number: string; status: string; supplier_id: string; supplier_name: string; location_id: string; location_name: string; expected_at: string | null; ordered_at: string | null; confirmation: string | null; supplier_token: string | null; supplier_note: string | null; sent_via: string | null; lines: PoLine[]; total: number };

const T: Record<string, Record<Lang, string>> = {
  hello: { de: "Guten Tag,", en: "Hello,", ka: "გამარჯობა," },
  intro: {
    de: "bitte liefern Sie folgende Artikel an {location}{customer} – Bestellung {number}:",
    en: "please deliver the following items to {location}{customer} – order {number}:",
    ka: "გთხოვთ, მიაწოდოთ შემდეგი პროდუქცია {location}-ში{customer} – შეკვეთა {number}:",
  },
  customer: { de: " (Kundennummer {n})", en: " (customer no. {n})", ka: " (კლიენტის ნომერი {n})" },
  until: { de: "Gewünschte Lieferung: {date}", en: "Requested delivery: {date}", ka: "სასურველი მიწოდება: {date}" },
  value: { de: "Bestellwert (netto, Richtwert): {value}", en: "Order value (net, approx.): {value}", ka: "შეკვეთის ღირებულება (დაახლ.): {value}" },
  howTo: {
    de: "Bitte antworten Sie mit OK zur Bestätigung oder schreiben Sie, was sich ändert (Mengen, Liefertag, nicht lieferbare Artikel). Oder bestätigen Sie hier: {link}",
    en: "Please reply OK to confirm, or tell us what changes (quantities, delivery day, items out of stock). Or confirm here: {link}",
    ka: "დასადასტურებლად უპასუხეთ OK, ან მოგვწერეთ ცვლილებები (რაოდენობა, მიწოდების დღე, არარსებული პროდუქცია). ან დაადასტურეთ აქ: {link}",
  },
  thanks: { de: "Vielen Dank!", en: "Thank you!", ka: "გმადლობთ!" },
  subject: { de: "Bestellung {number} – {company}", en: "Order {number} – {company}", ka: "შეკვეთა {number} – {company}" },
  ackConfirmed: { de: "Danke, Bestellung {number} ist bestätigt.", en: "Thank you, order {number} is confirmed.", ka: "მადლობა, შეკვეთა {number} დადასტურებულია." },
  ackChanged: { de: "Danke, wir haben die Änderungen zu Bestellung {number} übernommen.", en: "Thank you, we have noted the changes to order {number}.", ka: "მადლობა, შეკვეთა {number}-ის ცვლილებები მიღებულია." },
  ackRejected: { de: "Danke für die Info zu Bestellung {number}. Wir melden uns.", en: "Thanks for letting us know about order {number}. We will get back to you.", ka: "მადლობა ინფორმაციისთვის შეკვეთა {number}-ზე. დაგიკავშირდებით." },
  ackUnclear: { de: "Danke, ein Mitarbeiter meldet sich zu Bestellung {number}.", en: "Thank you, a team member will get back to you about order {number}.", ka: "მადლობა, თანამშრომელი დაგიკავშირდებათ შეკვეთა {number}-თან დაკავშირებით." },
};
const tr = (key: string, lang: Lang, vars: Record<string, string> = {}) => T[key][lang].replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");

function supplierLang(ctx: Ctx, supplierId: string): Lang {
  const l = ctx.db.get<{ language: string | null }>("SELECT language FROM suppliers WHERE id = ?", supplierId)?.language;
  return isLang(l) ? l : defaultLang(ctx);
}

/** The order as text for chat and e-mail. */
export function purchaseOrderText(ctx: Ctx, po: Po, lang: Lang, link: string) {
  const supplier = ctx.db.byId<{ customer_number: string | null }>("suppliers", po.supplier_id);
  const sku = (l: PoLine) => ctx.db.get<{ supplier_sku: string | null }>("SELECT supplier_sku FROM supplier_products WHERE supplier_id = ? AND product_id = ?", po.supplier_id, l.product_id)?.supplier_sku;
  const unit = (l: PoLine) => ctx.db.get<{ unit: string | null }>("SELECT unit FROM products WHERE id = ?", l.product_id)?.unit ?? "";
  const rows = po.lines.map((l) => {
    const s = sku(l);
    return `• ${l.quantity} ${unit(l)} ${l.name}${s ? ` (${s})` : ""}`.replace(/\s+/g, " ");
  });
  const company = companyName(ctx);
  return [
    tr("hello", lang),
    "",
    tr("intro", lang, { location: po.location_name, number: po.number, customer: supplier?.customer_number ? tr("customer", lang, { n: supplier.customer_number }) : "" }),
    "",
    ...rows,
    "",
    ...(po.expected_at ? [tr("until", lang, { date: po.expected_at.slice(0, 10) })] : []),
    tr("value", lang, { value: formatMoneyIn(lang, po.total) }),
    "",
    tr("howTo", lang, { link }),
    "",
    tr("thanks", lang),
    company,
  ].join("\n");
}

/** Channel for an order: explicit choice, the supplier's preference, then the configured order of channels. */
export function chooseChannel(ctx: Ctx, supplierId: string, wanted?: ChannelName): ChannelName | null {
  const s = ctx.db.byId<{ email: string | null; whatsapp: string | null; telegram_chat_id: string | null; order_channel: string | null }>("suppliers", supplierId);
  if (!s) throw notFound("supplier");
  const has = (c: string) => (c === "whatsapp" ? !!s.whatsapp : c === "telegram" ? !!s.telegram_chat_id : c === "email" ? !!s.email : false);
  if (wanted) return has(wanted) ? wanted : null;
  if (s.order_channel && has(s.order_channel)) return s.order_channel as ChannelName;
  const order = getIntegration(ctx.db, "channels").supplierChannels ?? ["whatsapp", "telegram", "email"];
  return (order.find((c) => has(c) && channelConfigured(ctx.db, c)) ?? order.find((c) => has(c)) ?? null) as ChannelName | null;
}

/**
 * Sends a purchase order to the supplier (marks a draft as ordered). Returns the channel used,
 * or null when the supplier has no address on any channel.
 */
export async function dispatchPurchaseOrder(ctx: Ctx, id: string, opts: { channel?: ChannelName } = {}) {
  const r = queuePurchaseOrder(ctx, id, opts);
  if (r.conversationId) await deliverChannelMessages(ctx);
  return r;
}

/** Same as dispatchPurchaseOrder, but leaves the delivery to the background job. */
export function queuePurchaseOrder(ctx: Ctx, id: string, opts: { channel?: ChannelName } = {}): { sent: boolean; channel: ChannelName | null; link: string; conversationId?: string } {
  let po = getPurchaseOrder(ctx, id) as unknown as Po;
  if (po.status === "cancelled" || po.status === "received") throw conflict("Purchase order can no longer be sent");
  if (po.status === "draft") po = setPurchaseOrderStatus(ctx, id, "ordered") as unknown as Po;
  const channel = chooseChannel(ctx, po.supplier_id, opts.channel);
  const token = po.supplier_token ?? randomBytes(16).toString("hex");
  ctx.db.update("purchase_orders", id, { supplier_token: token, confirmation: po.confirmation ?? "pending", sent_via: channel });
  if (!channel) return { sent: false, channel: null, link: supplierLink(ctx, token) };
  const contact = supplierContact(ctx, po.supplier_id, channel)!;
  const lang = supplierLang(ctx, po.supplier_id);
  const link = supplierLink(ctx, token);
  const text = purchaseOrderText(ctx, { ...po, supplier_token: token }, lang, link);
  const conv = openConversation(ctx, contact, "supplier", { locationId: po.location_id, referenceId: id });
  const wa = getIntegration(ctx.db, "whatsapp");
  sendToConversation(ctx, conv, text, {
    sender: "system",
    subject: tr("subject", lang, { number: po.number, company: companyName(ctx) }),
    // WhatsApp outside the 24h window: approved template with order number, company and link
    template: channel === "whatsapp" && wa.orderTemplate ? { name: wa.orderTemplate, params: [po.number, companyName(ctx), link] } : undefined,
    meta: { purchaseOrderId: id },
    purpose: "purchase_order",
  });
  return { sent: true, channel, link, conversationId: conv.id };
}

export const supplierLink = (ctx: Ctx, token: string) => `${ctx.config.publicBaseUrl.replace(/\/$/, "")}/po/${token}`;

// ---------------------------------------------------------------------------- supplier answers

export interface SupplierResponse {
  status: "confirmed" | "changed" | "rejected";
  deliveryDate?: string | null;
  note?: string | null;
  lines?: { lineId: string; confirmedQuantity?: number | null; availability?: "ok" | "partial" | "out_of_stock" | "substitute" | null; note?: string | null }[];
}

/** Writes the supplier's answer to the order and tells the team about problems. */
export function applySupplierResponse(ctx: Ctx, id: string, r: SupplierResponse, source: string) {
  const po = getPurchaseOrder(ctx, id) as unknown as Po;
  ctx.db.tx(() => {
    for (const l of r.lines ?? []) {
      const line = po.lines.find((x) => x.id === l.lineId);
      if (!line) continue;
      const qty = l.availability === "out_of_stock" ? 0 : (l.confirmedQuantity ?? line.quantity);
      ctx.db.run("UPDATE purchase_order_lines SET confirmed_quantity = ?, availability = ? WHERE id = ?", qty, l.availability ?? (qty < line.quantity ? "partial" : "ok"), line.id);
    }
    if (r.status === "confirmed") ctx.db.run("UPDATE purchase_order_lines SET confirmed_quantity = COALESCE(confirmed_quantity, quantity), availability = COALESCE(availability, 'ok') WHERE purchase_order_id = ?", id);
    ctx.db.update("purchase_orders", id, {
      confirmation: r.status, confirmed_at: new Date().toISOString(),
      expected_at: r.deliveryDate ?? undefined,
      supplier_note: r.note ? [po.supplier_note, `${source}: ${r.note}`].filter(Boolean).join("\n").slice(-2000) : undefined,
    });
  });
  const after = getPurchaseOrder(ctx, id) as unknown as Po;
  ctx.events.domain("purchase_order.confirmed", { id, number: after.number, status: r.status, source });
  const problems = after.lines.filter((l) => l.availability && l.availability !== "ok");
  if (r.status !== "confirmed" || problems.length || r.deliveryDate) {
    const icon = r.status === "rejected" ? "❌" : problems.length ? "⚠️" : "📦";
    const lines = problems.map((l) => `• ${l.name}: ${l.availability === "out_of_stock" ? "nicht lieferbar" : `${l.confirmed_quantity} statt ${l.quantity}`}${alternative(ctx, l.product_id, after.supplier_id)}`);
    notifyTeam(ctx, {
      text: [`${icon} ${after.supplier_name} – Bestellung ${after.number}: ${r.status === "confirmed" ? "bestätigt" : r.status === "changed" ? "geändert" : "abgelehnt"}`, ...(r.deliveryDate ? [`Lieferung: ${r.deliveryDate}`] : []), ...lines, ...(r.note ? [r.note] : [])].join("\n"),
      locationId: after.location_id, permission: "purchasing.manage", referenceId: id,
    });
  }
  return after;
}

/** Another supplier for an item that is out of stock. */
function alternative(ctx: Ctx, productId: string, supplierId: string) {
  const alt = ctx.db.get<{ name: string }>("SELECT s.name FROM supplier_products sp JOIN suppliers s ON s.id = sp.supplier_id WHERE sp.product_id = ? AND sp.supplier_id != ? AND s.active = 1 ORDER BY sp.cost LIMIT 1", productId, supplierId);
  return alt ? ` (Alternative: ${alt.name})` : "";
}

const CONFIRM_WORDS = /(^|[^\p{L}])(ok|okay|okey|passt|bestätigt|bestätige|geht klar|alles klar|jawohl|ja|yes|confirmed?|fine|კი|დიახ|ოკ|დადასტურებულია)([^\p{L}]|$)|👍|✅/iu;
const DOUBT_WORDS = /(^|[^\p{L}])(nicht|kein|keine|aber|nur|leider|statt|erst|no|not|but|only|sorry|instead|until|ვერ|არ|მაგრამ|მხოლოდ)([^\p{L}]|$)/iu;
/** A short plain "OK" (no numbers, no "but", no "not") confirms without AI. */
const isPlainConfirm = (text: string) => text.length <= 60 && !/\d/.test(text) && CONFIRM_WORDS.test(text) && !DOUBT_WORDS.test(text);

export const SupplierReply = z.object({
  purchase_order: z.string().nullable().describe("Order number the supplier refers to, if any"),
  status: z.enum(["confirmed", "changed", "rejected", "question", "unrelated"]).describe("confirmed: everything as ordered; changed: quantities/date/items differ; rejected: cannot deliver the order; question: asks something; unrelated: not about the order"),
  delivery_date: z.string().nullable().describe("Delivery date YYYY-MM-DD if the supplier states one"),
  lines: z.array(z.object({
    line_id: z.string(),
    confirmed_quantity: z.number().nullable(),
    availability: z.enum(["ok", "partial", "out_of_stock", "substitute"]),
    note: z.string().nullable(),
  })).describe("Only lines the supplier says something about"),
  note: z.string().nullable().describe("Short summary in German for the team (substitutes, prices, questions)"),
});

/** Supplier reply → structured answer (Claude). */
async function readSupplierReply(ctx: Ctx, pos: Po[], text: string) {
  const orders = pos.map((p) => ({ number: p.number, expected: p.expected_at, lines: p.lines.map((l) => ({ line_id: l.id, name: l.name, ordered: l.quantity })) }));
  const res = await channelAi(ctx).beta.messages.parse({
    model: AI_MODEL,
    max_tokens: 4000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: betaZodOutputFormat(SupplierReply) },
    system: "You read replies from food and goods suppliers to purchase orders of a restaurant or shop. Replies may be German, English or Georgian, short and informal. Map every item the supplier mentions to the order line it refers to. Today is " + new Date().toISOString().slice(0, 10) + ".",
    messages: [{ role: "user", content: [{ type: "text", text: `Open purchase orders:\n${JSON.stringify(orders)}` }, { type: "text", text: `Supplier reply:\n${text}` }] }],
  } as Parameters<Anthropic["beta"]["messages"]["parse"]>[0]);
  if (res.stop_reason === "refusal" || !res.parsed_output) return null;
  return res.parsed_output as z.infer<typeof SupplierReply>;
}

/** Handles a supplier's message: find the order, apply the answer, acknowledge. */
export async function handleSupplierMessage(ctx: Ctx, conv: ConversationRow, contact: ContactRow, msg: InboundMessage): Promise<string | null> {
  const lang: Lang = isLang(contact.language) ? contact.language : supplierLang(ctx, contact.supplier_id!);
  const open = ctx.db.all<{ id: string; number: string }>(
    "SELECT id, number FROM purchase_orders WHERE supplier_id = ? AND status IN ('ordered', 'partially_received') AND created_at >= ? ORDER BY COALESCE(ordered_at, created_at) DESC LIMIT 5",
    contact.supplier_id, new Date(Date.now() - 30 * 86_400_000).toISOString(),
  );
  const mentioned = open.find((p) => msg.text.includes(p.number) || (msg.subject ?? "").includes(p.number));
  const fallback = (conv.reference_id && open.find((p) => p.id === conv.reference_id)) || open[0];
  const target = mentioned ?? fallback;
  if (!target) {
    setConversationStatus(ctx, conv.id, "needs_attention");
    notifyTeam(ctx, { text: `✉️ ${contact.name ?? contact.address}: ${msg.text.slice(0, 300)}`, permission: "purchasing.manage", referenceId: conv.id });
    return null;
  }
  const text = msg.text.trim();
  let answer: SupplierResponse | null = null;
  let status: "confirmed" | "changed" | "rejected" | "unclear" = "unclear";
  if (isPlainConfirm(text)) {
    answer = { status: "confirmed" };
  } else if (getIntegration(ctx.db, "channels").supplierReplies !== false && channelAiAvailable(ctx)) {
    try {
      const pos = open.map((p) => getPurchaseOrder(ctx, p.id) as unknown as Po);
      const parsed = await readSupplierReply(ctx, mentioned ? pos.filter((p) => p.id === target.id) : pos, text);
      if (parsed && ["confirmed", "changed", "rejected"].includes(parsed.status)) {
        const po = (parsed.purchase_order && open.find((p) => p.number === parsed.purchase_order)) || target;
        target.id = po.id;
        target.number = po.number;
        answer = {
          status: parsed.status as SupplierResponse["status"],
          deliveryDate: parsed.delivery_date,
          note: parsed.note,
          lines: parsed.lines.map((l) => ({ lineId: l.line_id, confirmedQuantity: l.confirmed_quantity, availability: l.availability, note: l.note })),
        };
      }
    } catch (e) {
      ctx.db.insert("integration_log", { integration: "anthropic", direction: "out", action: "supplier_reply", status: "error", message: (e as Error).message.slice(0, 500) });
    }
  }
  if (answer) {
    applySupplierResponse(ctx, target.id, answer, contact.channel);
    status = answer.status;
    ctx.db.update("conversations", conv.id, { reference_id: target.id, summary: `${target.number}: ${status}` });
  } else {
    setConversationStatus(ctx, conv.id, "needs_attention");
    notifyTeam(ctx, { text: `✉️ ${contact.name ?? ""} zu Bestellung ${target.number}: ${text.slice(0, 300)}`, permission: "purchasing.manage", referenceId: conv.id });
  }
  const ack = tr(status === "confirmed" ? "ackConfirmed" : status === "changed" ? "ackChanged" : status === "rejected" ? "ackRejected" : "ackUnclear", lang, { number: target.number });
  sendToConversation(ctx, ctx.db.byId<ConversationRow>("conversations", conv.id)!, ack, { sender: answer ? "ai" : "system", subject: `Re: ${target.number}` });
  return ack;
}

handlers.supplier = handleSupplierMessage;

// ---------------------------------------------------------------------------- supplier page (no login)

function byToken(ctx: Ctx, token: string) {
  const row = ctx.db.get<{ id: string }>("SELECT id FROM purchase_orders WHERE supplier_token = ?", token);
  if (!row || token.length < 16) throw notFound("purchase order");
  return getPurchaseOrder(ctx, row.id) as unknown as Po;
}

/** What the supplier sees on the confirmation page. */
export function supplierOrderView(ctx: Ctx, token: string) {
  const po = byToken(ctx, token);
  const loc = ctx.db.byId<{ name: string; street: string | null; zip: string | null; city: string | null; phone: string | null }>("locations", po.location_id);
  return {
    number: po.number, status: po.status, confirmation: po.confirmation, expectedAt: po.expected_at, orderedAt: po.ordered_at, note: po.supplier_note,
    company: companyName(ctx), language: supplierLang(ctx, po.supplier_id), supplier: po.supplier_name,
    deliverTo: { name: loc?.name, address: [loc?.street, [loc?.zip, loc?.city].filter(Boolean).join(" ")].filter(Boolean).join(", "), phone: loc?.phone ?? null },
    lines: po.lines.map((l) => ({ id: l.id, name: l.name, quantity: l.quantity, unit: ctx.db.get<{ unit: string | null }>("SELECT unit FROM products WHERE id = ?", l.product_id)?.unit ?? null, confirmedQuantity: l.confirmed_quantity, availability: l.availability })),
  };
}

export function supplierRespond(ctx: Ctx, token: string, r: SupplierResponse) {
  const po = byToken(ctx, token);
  if (!["ordered", "partially_received"].includes(po.status)) throw conflict("This order can no longer be changed");
  applySupplierResponse(ctx, po.id, r, "web");
  return supplierOrderView(ctx, token);
}
