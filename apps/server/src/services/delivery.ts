import { VAT_RATES, VatId } from "@payrio/core";
import type { Ctx, DomainEvent } from "../context.js";
import { conflict, notFound } from "../errors.js";
import { logIntegration } from "../integrations/config.js";
import { ADAPTERS, Connection, MenuItem, NormalizedOrder, Platform } from "../integrations/delivery.js";
import { IntegrationError } from "../integrations/http.js";
import * as orders from "./orders.js";

/**
 * Delivery platform orders flow into the POS like any other order:
 *  webhook -> delivery_orders row -> POS order (source = platform) -> kitchen
 * Accept/reject/ready are reported back to the platform. When the kitchen bumps the last
 * ticket, the platform is told the order is ready for the courier. Sold-out products are
 * switched off on every connected platform.
 */

/** Platform orders run with price override rights: the platform's price is authoritative. */
const PLATFORM_USER = { sub: "platform", perms: ["pos.sell", "pos.price_override", "pos.discount"] };

export function getConnection(ctx: Ctx, id: string): Connection {
  const c = ctx.db.byId<Connection>("delivery_connections", id);
  if (!c) throw notFound("delivery connection");
  return c;
}

function registerFor(ctx: Ctx, locationId: string) {
  return ctx.db.get<{ id: string }>("SELECT id FROM registers WHERE location_id = ? AND active = 1 AND training_mode = 0 ORDER BY name LIMIT 1", locationId)?.id ?? null;
}

/** Product used for platform items that cannot be matched to the catalogue. */
function fallbackProduct(ctx: Ctx) {
  const existing = ctx.db.get<{ id: string }>("SELECT id FROM products WHERE sku = 'PLATFORM-ITEM'");
  if (existing) return existing.id;
  return ctx.db.insert<{ id: string }>("products", { name: "Plattform-Artikel", sku: "PLATFORM-ITEM", open_price: true, available_online: false, vat_in_house: 2, vat_takeaway: 2 }).id;
}

function matchProduct(ctx: Ctx, item: NormalizedOrder["items"][number]) {
  const { db } = ctx;
  for (const [sql, v] of [
    ["SELECT id FROM products WHERE id = ? AND active = 1", item.ref],
    ["SELECT id FROM products WHERE sku = ? AND active = 1", item.sku ?? item.ref],
    ["SELECT id FROM products WHERE barcode = ? AND active = 1", item.gtin],
    ["SELECT id FROM products WHERE lower(name) = lower(?) AND active = 1", item.name],
  ] as const) {
    if (!v) continue;
    const row = db.get<{ id: string }>(sql, v);
    if (row) return row.id;
  }
  return null;
}

function matchModifiers(ctx: Ctx, productId: string, options: NormalizedOrder["items"][number]["options"]) {
  const ids: string[] = [];
  const unmatched: string[] = [];
  for (const op of options) {
    const m =
      (op.ref && ctx.db.get<{ id: string }>("SELECT m.id FROM modifiers m JOIN product_modifier_groups pmg ON pmg.group_id = m.group_id WHERE pmg.product_id = ? AND m.id = ?", productId, op.ref)) ||
      ctx.db.get<{ id: string }>("SELECT m.id FROM modifiers m JOIN product_modifier_groups pmg ON pmg.group_id = m.group_id WHERE pmg.product_id = ? AND lower(m.name) = lower(?)", productId, op.name.split(": ").pop());
    if (m) for (let i = 0; i < op.quantity; i++) ids.push(m.id);
    else unmatched.push(op.name);
  }
  return { ids, unmatched };
}

/** Creates the POS order for a platform order. Idempotent per (platform, external id). */
export async function ingestOrder(ctx: Ctx, conn: Connection, n: NormalizedOrder, raw?: unknown) {
  const { db } = ctx;
  const existing = db.get<{ id: string; order_id: string | null }>("SELECT * FROM delivery_orders WHERE platform = ? AND external_id = ?", conn.platform, n.externalId);
  if (existing?.order_id) return existing;
  const label = { wolt: "Wolt", glovo: "Glovo", bolt: "Bolt", uber_eats: "Uber Eats", lieferando: "Lieferando" }[conn.platform];
  const order = orders.createOrder(ctx, {
    locationId: conn.location_id, registerId: registerFor(ctx, conn.location_id), type: n.type, source: conn.platform,
    name: `${label} #${n.displayId}${n.customerName ? ` ${n.customerName}` : ""}`, note: n.note ?? null, pickupAt: n.pickupAt ?? null,
    deliveryAddress: n.address ?? null, externalRef: n.externalId, customerPhone: n.customerPhone ?? null,
  }, null);
  const lines: orders.AddLineInput[] = [];
  for (const item of n.items) {
    const productId = matchProduct(ctx, item);
    if (!productId) {
      lines.push({ productId: fallbackProduct(ctx), quantity: item.quantity, price: item.unitPrice || 1, note: [item.name, ...item.options.map((o) => o.name), item.note].filter(Boolean).join(", ") });
      continue;
    }
    const { ids, unmatched } = matchModifiers(ctx, productId, item.options);
    const optionsTotal = item.options.reduce((s, o) => s + o.price * o.quantity, 0);
    // unit price on the line excludes modifiers; platforms report the unit price with or without options
    const base = item.unitPrice >= optionsTotal && item.unitPrice > 0 ? item.unitPrice - (ids.length ? optionsTotal : 0) : item.unitPrice;
    lines.push({ productId, quantity: item.quantity, modifierIds: ids, lenientModifiers: true, price: base > 0 ? base : undefined, note: [...unmatched, item.note].filter(Boolean).join(", ") || null });
  }
  try {
    await orders.addLines(ctx, order.id, lines, PLATFORM_USER);
  } catch {
    // A line that does not validate here (e.g. a required option the platform menu lacks)
    // must not lose the order: it is booked as a platform item with the platform's price.
    for (const [i, l] of lines.entries()) {
      try {
        await orders.addLines(ctx, order.id, [l], PLATFORM_USER);
      } catch {
        const item = n.items[i];
        await orders.addLines(ctx, order.id, [{ productId: fallbackProduct(ctx), quantity: item.quantity, price: item.unitPrice || 1, note: [item.name, ...item.options.map((o) => o.name), item.note].filter(Boolean).join(", ") }], PLATFORM_USER);
      }
    }
  }
  const row = existing
    ? db.update<{ id: string }>("delivery_orders", existing.id, { order_id: order.id, raw: raw ?? null })!
    : db.insert<{ id: string }>("delivery_orders", { connection_id: conn.id, platform: conn.platform, external_id: n.externalId, order_id: order.id, raw: raw ?? null, status: "received" });
  ctx.events.publish({ type: "delivery.order", locationId: conn.location_id, orderId: order.id, platform: conn.platform, status: "received" });
  ctx.events.domain("delivery.received", { platform: conn.platform, externalId: n.externalId, orderId: order.id });
  if (conn.auto_accept) await acceptDeliveryOrder(ctx, row.id, { paidOnline: n.paidOnline });
  return db.byId("delivery_orders", row.id);
}

type DeliveryRow = { id: string; connection_id: string; platform: Platform; external_id: string; order_id: string; status: string; raw: { paidOnline?: boolean } | null };

async function call(ctx: Ctx, conn: Connection, action: string, fn: () => Promise<void>) {
  try {
    await fn();
    logIntegration(ctx.db, conn.platform, "out", action, "ok");
    ctx.db.update("delivery_connections", conn.id, { last_error: null });
  } catch (e) {
    const msg = e instanceof IntegrationError ? `${e.message} ${JSON.stringify(e.body ?? "").slice(0, 300)}` : String((e as Error).message);
    logIntegration(ctx.db, conn.platform, "out", action, "error", msg);
    ctx.db.update("delivery_connections", conn.id, { last_error: `${action}: ${msg}` });
    throw e;
  }
}

/** Accepts on the platform, sends the order to the kitchen and books the platform payment. */
export async function acceptDeliveryOrder(ctx: Ctx, id: string, opts: { prepMinutes?: number; paidOnline?: boolean } = {}) {
  const d = ctx.db.byId<DeliveryRow>("delivery_orders", id);
  if (!d) throw notFound("delivery order");
  if (d.status !== "received") throw conflict(`Order is already ${d.status}`);
  const conn = getConnection(ctx, d.connection_id);
  await call(ctx, conn, "accept", () => ADAPTERS[conn.platform].accept(conn, d.external_id, opts.prepMinutes ?? conn.prep_minutes)).catch(() => undefined);
  ctx.db.update("delivery_orders", id, { status: "accepted", updated_at: new Date().toISOString() });
  await orders.sendToKitchen(ctx, d.order_id);
  if (opts.paidOnline !== false) {
    const o = ctx.db.byId<{ total: number; paid: number }>("orders", d.order_id)!;
    if (o.total - o.paid > 0) await orders.addPayment(ctx, d.order_id, { method: "platform", provider: conn.platform, amount: o.total - o.paid, reference: d.external_id, printReceipt: false, openDrawer: false }, { ...PLATFORM_USER, reg: registerFor(ctx, conn.location_id) ?? undefined });
  }
  ctx.events.publish({ type: "delivery.order", locationId: conn.location_id, orderId: d.order_id, platform: conn.platform, status: "accepted" });
  return ctx.db.byId("delivery_orders", id);
}

export async function rejectDeliveryOrder(ctx: Ctx, id: string, reason: string) {
  const d = ctx.db.byId<DeliveryRow>("delivery_orders", id);
  if (!d) throw notFound("delivery order");
  if (d.status !== "received") throw conflict(`Order is already ${d.status}`);
  const conn = getConnection(ctx, d.connection_id);
  await call(ctx, conn, "reject", () => ADAPTERS[conn.platform].reject(conn, d.external_id, reason)).catch(() => undefined);
  ctx.db.update("delivery_orders", id, { status: "rejected", error: reason, updated_at: new Date().toISOString() });
  await orders.cancelOrder(ctx, d.order_id, `Rejected: ${reason}`, { sub: "platform", perms: ["pos.sell", "pos.void"] });
  return ctx.db.byId("delivery_orders", id);
}

/** Platform cancelled the order: cancel or refund it here too. */
export async function platformCancelled(ctx: Ctx, conn: Connection, externalId: string) {
  const d = ctx.db.get<DeliveryRow>("SELECT * FROM delivery_orders WHERE platform = ? AND external_id = ?", conn.platform, externalId);
  if (!d) return;
  ctx.db.update("delivery_orders", d.id, { status: "cancelled", updated_at: new Date().toISOString() });
  const o = ctx.db.byId<{ status: string; paid: number }>("orders", d.order_id);
  const user = { sub: "platform", perms: ["pos.sell", "pos.void", "pos.refund"] };
  if (o && (o.status === "open" || o.status === "parked") && o.paid === 0) await orders.cancelOrder(ctx, d.order_id, "Cancelled by platform", user);
  else if (o?.status === "paid") await orders.refundOrder(ctx, d.order_id, { method: "platform", reason: "Cancelled by platform", restock: false }, user);
  ctx.events.publish({ type: "delivery.order", locationId: conn.location_id, orderId: d.order_id, platform: conn.platform, status: "cancelled" });
}

/** Handles an incoming platform webhook. */
export async function handleDeliveryWebhook(ctx: Ctx, platform: Platform, connectionId: string, raw: string, headers: Record<string, string | string[] | undefined>) {
  const conn = getConnection(ctx, connectionId);
  if (conn.platform !== platform || !ctx.db.get("SELECT 1 FROM delivery_connections WHERE id = ? AND active = 1", conn.id)) throw notFound("delivery connection");
  const adapter = ADAPTERS[platform];
  if (!adapter.verify(raw, headers, conn)) {
    logIntegration(ctx.db, platform, "in", "webhook", "error", "invalid signature");
    throw new IntegrationError("Invalid signature", 401);
  }
  const ev = await adapter.parse(raw, conn);
  logIntegration(ctx.db, platform, "in", `webhook:${ev.kind}`, "ok", "externalId" in ev ? ev.externalId : ev.kind === "order" ? ev.order.externalId : undefined);
  if (ev.kind === "order") return ingestOrder(ctx, conn, ev.order, { ...JSON.parse(raw), paidOnline: ev.order.paidOnline });
  if (ev.kind === "cancelled") await platformCancelled(ctx, conn, ev.externalId);
  if (ev.kind === "status") ctx.db.run("UPDATE delivery_orders SET status = ?, updated_at = ? WHERE platform = ? AND external_id = ?", ev.status, new Date().toISOString(), platform, ev.externalId);
  return { ok: true };
}

/** Menu for a location as sent to platforms. */
export function buildMenu(ctx: Ctx, locationId: string): MenuItem[] {
  const products = ctx.db.all<{ id: string; name: string; description: string | null; price: number; takeaway_price: number | null; vat_takeaway: VatId; category_id: string | null; category_name: string | null; image_url: string | null; sku: string | null; barcode: string | null; sold_out: boolean }>(
    `SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN product_location_prices plp ON plp.product_id = p.id AND plp.location_id = ?
      WHERE p.active = 1 AND p.available_online = 1 AND p.kind NOT IN ('ingredient', 'gift_card', 'variant') AND COALESCE(plp.available, 1) = 1 ORDER BY c.sort, p.sort, p.name`,
    locationId,
  );
  return products.map((p) => ({
    id: p.id, name: p.name, description: p.description, price: orders.resolvePrice(ctx.db, p as never, locationId, "delivery"), vatPercent: VAT_RATES[p.vat_takeaway],
    categoryId: p.category_id, categoryName: p.category_name, imageUrl: p.image_url, sku: p.sku, gtin: p.barcode, available: !p.sold_out,
    options: ctx.db.all<{ id: string; name: string; min_select: number; max_select: number | null }>("SELECT g.* FROM modifier_groups g JOIN product_modifier_groups pmg ON pmg.group_id = g.id WHERE pmg.product_id = ? ORDER BY pmg.sort", p.id).map((g) => ({
      groupId: g.id, groupName: g.name, min: g.min_select, max: g.max_select,
      values: ctx.db.all<{ id: string; name: string; price: number }>("SELECT id, name, price FROM modifiers WHERE group_id = ? AND active = 1 ORDER BY sort", g.id),
    })),
  }));
}

export async function syncMenu(ctx: Ctx, connectionId: string) {
  const conn = getConnection(ctx, connectionId);
  const menu = buildMenu(ctx, conn.location_id);
  await call(ctx, conn, "menu", () => ADAPTERS[conn.platform].pushMenu(conn, menu));
  ctx.db.update("delivery_connections", conn.id, { menu_synced_at: new Date().toISOString() });
  return { items: menu.length };
}

/** Tells the platform that the courier can pick up the order. */
export async function markReady(ctx: Ctx, orderId: string) {
  const d = ctx.db.get<DeliveryRow>("SELECT * FROM delivery_orders WHERE order_id = ? AND status = 'accepted'", orderId);
  if (!d) return;
  const conn = getConnection(ctx, d.connection_id);
  await call(ctx, conn, "ready", () => ADAPTERS[conn.platform].ready(conn, d.external_id)).catch(() => undefined);
  ctx.db.update("delivery_orders", d.id, { status: "ready", updated_at: new Date().toISOString() });
}

/** Wires the kitchen and catalogue events to the platforms. */
export function registerDeliveryListeners(ctx: Ctx) {
  ctx.events.on("event", (e: { type: string; orderId?: string }) => {
    if (e.type === "kitchen.ready" && e.orderId) void markReady(ctx, e.orderId).catch(() => undefined);
  });
  ctx.events.on("domain", (e: DomainEvent) => {
    if (e.type !== "product.updated" || e.data.soldOut === undefined) return;
    const product = ctx.db.byId<{ id: string; sku: string | null }>("products", String(e.data.id));
    if (!product) return;
    for (const conn of ctx.db.all<Connection>("SELECT * FROM delivery_connections WHERE active = 1")) {
      void call(ctx, conn, "availability", () => ADAPTERS[conn.platform].setAvailability(conn, [{ id: product.id, sku: product.sku, available: !e.data.soldOut }])).catch(() => undefined);
    }
  });
}
