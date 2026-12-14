import {
  applyPromotions,
  assertRedeemable,
  Cents,
  DEFAULT_LOYALTY,
  Discount,
  discountAmount,
  generateGiftCardCode,
  LoyaltyConfig,
  ModifierSelection,
  pointsEarned,
  priceOrder,
  PromotionRule,
  redemptionValue,
  tierFor,
  VatId,
} from "@payrio/core";
import type { Ctx } from "../context.js";
import { Db } from "../db/index.js";
import { badRequest, conflict, HttpError, notFound } from "../errors.js";
import { checkOverride, TokenClaims } from "../auth.js";
import { audit } from "./audit.js";
import { consumeForSale } from "./inventory.js";
import { unitCostWithModifiers } from "./foodcost.js";
import { ensureOrderTransaction, finishOrderTransaction, signKitchenOrder, tsePaymentType } from "./fiscal.js";
import { printKitchenTickets, printReceipt } from "./printing.js";

export type OrderType = "dine_in" | "takeaway" | "delivery" | "retail" | "online" | "shipping";

/** Where an order came from: own channels, delivery platforms, external shops and the public API. */
export type OrderSource =
  | "pos" | "qr" | "online" | "kiosk" | "phone"
  | "wolt" | "glovo" | "bolt" | "uber_eats" | "lieferando"
  | "shopify" | "woocommerce" | "shopware" | "external_shop" | "google" | "api";

export interface OrderRow {
  id: string;
  number: number;
  location_id: string;
  register_id: string | null;
  type: OrderType;
  status: "open" | "parked" | "paid" | "cancelled" | "refunded" | "partially_refunded";
  source: string;
  table_id: string | null;
  guests: number;
  name: string | null;
  customer_id: string | null;
  employee_id: string | null;
  reservation_id: string | null;
  discount: Discount | null;
  service_charge_percent: number;
  loyalty_points_redeemed: number;
  subtotal: Cents;
  discount_total: Cents;
  service_charge: Cents;
  total: Cents;
  tip: Cents;
  paid: Cents;
  taxes: { vatId: VatId; gross: Cents; net: Cents; tax: Cents }[];
  promotions: { promotionId: string; name: string; amount: Cents }[];
  note: string | null;
  refund_of: string | null;
  receipt_number: string | null;
  training: boolean;
  opened_at: string;
  closed_at: string | null;
}

export interface LineRow {
  id: string;
  order_id: string;
  product_id: string | null;
  name: string;
  quantity: number;
  unit_price: Cents;
  vat_id: VatId;
  modifiers: (ModifierSelection & { productId?: string | null })[];
  discount: Discount | null;
  total: Cents;
  course: number | null;
  seat: number | null;
  status: "pending" | "held" | "sent" | "preparing" | "ready" | "served" | "voided";
  kitchen_station_id: string | null;
  note: string | null;
  serial_number: string | null;
  gift_card_code: string | null;
  sent_at: string | null;
  /** item, deposit (Pfand) or deposit_return (Leergut) */
  line_kind?: "item" | "deposit" | "deposit_return";
  parent_line_id?: string | null;
}

export interface PaymentRow {
  id: string;
  order_id: string;
  method: string;
  amount: Cents;
  tip: Cents;
  tendered: Cents | null;
  change_given: Cents;
  reference: string | null;
  status: string;
}

type User = Pick<TokenClaims, "sub" | "perms"> & { reg?: string };

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export function getOrder(ctx: Ctx, id: string) {
  const { db } = ctx;
  const order = db.get<OrderRow & { table_name?: string; employee_name?: string; customer_name?: string }>(
    `SELECT o.*, t.name AS table_name, e.first_name AS employee_name,
            TRIM(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '') || CASE WHEN c.company IS NOT NULL THEN ' (' || c.company || ')' ELSE '' END) AS customer_name
       FROM orders o LEFT JOIN tables t ON t.id = o.table_id LEFT JOIN employees e ON e.id = o.employee_id LEFT JOIN customers c ON c.id = o.customer_id
      WHERE o.id = ?`,
    id,
  );
  if (!order) throw notFound("order");
  const lines = db.all<LineRow>("SELECT * FROM order_lines WHERE order_id = ? ORDER BY sort, created_at", id);
  const payments = db.all<PaymentRow>("SELECT * FROM payments WHERE order_id = ? ORDER BY created_at", id);
  const fiscal = db.all("SELECT * FROM fiscal_transactions WHERE order_id = ? ORDER BY created_at", id);
  return { ...order, lines, payments, fiscal, due: Math.max(order.total - order.paid, 0) };
}

export function listOrders(ctx: Ctx, f: { locationId?: string; status?: string; tableId?: string; from?: string; to?: string; customerId?: string; q?: string; limit?: number; source?: string }) {
  const where: string[] = [];
  const p: unknown[] = [];
  if (f.locationId) (where.push("o.location_id = ?"), p.push(f.locationId));
  if (f.status) {
    const statuses = f.status.split(",");
    where.push(`o.status IN (${statuses.map(() => "?").join(",")})`);
    p.push(...statuses);
  }
  if (f.tableId) (where.push("o.table_id = ?"), p.push(f.tableId));
  if (f.customerId) (where.push("o.customer_id = ?"), p.push(f.customerId));
  if (f.source) (where.push("o.source = ?"), p.push(f.source));
  if (f.from) (where.push("o.opened_at >= ?"), p.push(f.from));
  if (f.to) (where.push("o.opened_at < ?"), p.push(f.to));
  if (f.q) (where.push("(CAST(o.number AS TEXT) = ? OR o.receipt_number = ? OR o.name LIKE ?)"), p.push(f.q, f.q, `%${f.q}%`));
  return ctx.db.all(
    `SELECT o.*, t.name AS table_name, e.first_name AS employee_name, (SELECT COUNT(*) FROM order_lines l WHERE l.order_id = o.id AND l.status != 'voided') AS line_count
       FROM orders o LEFT JOIN tables t ON t.id = o.table_id LEFT JOIN employees e ON e.id = o.employee_id
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY o.opened_at DESC LIMIT ?`,
    ...p,
    Math.min(f.limit ?? 200, 2000),
  );
}

// ---------------------------------------------------------------------------
// Create / modify
// ---------------------------------------------------------------------------

export interface CreateOrderInput {
  /** Optional client generated UUID (offline mode) */
  id?: string;
  locationId: string;
  registerId?: string | null;
  type?: OrderType;
  tableId?: string | null;
  guests?: number;
  name?: string | null;
  customerId?: string | null;
  source?: OrderSource;
  note?: string | null;
  reservationId?: string | null;
  pickupAt?: string | null;
  deliveryAddress?: string | null;
  /** Order id on the external platform or shop */
  externalRef?: string | null;
  customerEmail?: string | null;
  customerPhone?: string | null;
  /** Pre-order for a product that is not yet available */
  preorder?: boolean;
  /** Layaway: goods are reserved and paid in instalments until this date */
  layaway?: boolean;
  dueDate?: string | null;
}

export function createOrder(ctx: Ctx, input: CreateOrderInput, employeeId?: string | null): OrderRow {
  const { db } = ctx;
  const loc = db.byId<{ service_charge_percent: number }>("locations", input.locationId);
  if (!loc) throw notFound("location");
  if (input.tableId) {
    const open = db.get<{ id: string }>("SELECT id FROM orders WHERE table_id = ? AND status = 'open'", input.tableId);
    if (open && input.source !== "qr") throw conflict("Table already has an open order");
  }
  const register = input.registerId ? db.byId<{ training_mode: boolean }>("registers", input.registerId) : undefined;
  const type = input.type ?? (input.tableId ? "dine_in" : "retail");
  if (input.id && db.byId("orders", input.id)) throw conflict("Order id already exists");
  const order = db.insert<OrderRow>("orders", {
    ...(input.id ? { id: input.id } : {}),
    number: db.nextNumber(`order:${input.locationId}:${new Date().toISOString().slice(0, 10)}`),
    location_id: input.locationId,
    register_id: input.registerId ?? null,
    type,
    source: input.source ?? "pos",
    table_id: input.tableId ?? null,
    guests: input.guests ?? 1,
    name: input.name ?? null,
    customer_id: input.customerId ?? null,
    employee_id: employeeId ?? null,
    note: input.note ?? null,
    reservation_id: input.reservationId ?? null,
    pickup_at: input.pickupAt ?? null,
    delivery_address: input.deliveryAddress ?? null,
    external_ref: input.externalRef ?? null,
    customer_email: input.customerEmail ?? null,
    customer_phone: input.customerPhone ?? null,
    preorder: input.preorder ?? false,
    layaway: input.layaway ?? false,
    due_date: input.dueDate ?? null,
    service_charge_percent: type === "dine_in" ? (loc.service_charge_percent ?? 0) : 0,
    training: register?.training_mode ?? false,
  });
  if (input.reservationId) db.run("UPDATE reservations SET status = 'seated', order_id = ? WHERE id = ?", order.id, input.reservationId);
  publishOrder(ctx, order);
  ctx.events.domain("order.created", { id: order.id, number: order.number, locationId: order.location_id, type: order.type, source: order.source });
  return order;
}

export interface AddLineInput {
  /** Platform orders: the platform validated the options already, skip min/max checks */
  lenientModifiers?: boolean;
  productId: string;
  quantity?: number;
  modifierIds?: string[];
  note?: string | null;
  seat?: number | null;
  course?: number | null;
  /** For open price products, gift cards or price overrides */
  price?: Cents;
  serialNumber?: string | null;
  /** Reload an existing gift card instead of issuing a new one */
  giftCardCode?: string | null;
  hold?: boolean;
  discount?: Discount | null;
  /** Staff checked the guest's ID for a product with a minimum age */
  ageVerified?: boolean;
}

interface ProductRow {
  id: string;
  name: string;
  kind: string;
  price: Cents;
  takeaway_price: Cents | null;
  vat_in_house: VatId;
  vat_takeaway: VatId;
  open_price: boolean;
  serial_tracking: boolean;
  kitchen_station_id: string | null;
  default_course: number | null;
  category_id: string | null;
  active: boolean;
  sold_out: boolean;
  min_age: number | null;
  deposit_product_id: string | null;
}

export function resolvePrice(db: Db, product: ProductRow, locationId: string, type: OrderType, customerId?: string | null): Cents {
  // customer group prices (wholesale, staff, ...) win over location and takeaway prices
  if (customerId) {
    const g = db.get<{ price: Cents }>(
      "SELECT gp.price FROM customers c JOIN customer_group_prices gp ON gp.group_id = c.group_id JOIN customer_groups g ON g.id = c.group_id AND g.active = 1 WHERE c.id = ? AND gp.product_id = ?",
      customerId,
      product.id,
    );
    if (g) return g.price;
  }
  const loc = db.get<{ price: Cents }>("SELECT price FROM product_location_prices WHERE product_id = ? AND location_id = ? AND available = 1", product.id, locationId);
  if ((type === "takeaway" || type === "delivery" || type === "online") && product.takeaway_price != null) return product.takeaway_price;
  return loc?.price ?? product.price;
}

export const vatFor = (product: Pick<ProductRow, "vat_in_house" | "vat_takeaway">, type: OrderType): VatId => (type === "dine_in" ? product.vat_in_house : product.vat_takeaway);

export async function addLines(ctx: Ctx, orderId: string, items: AddLineInput[], user: User) {
  const { db } = ctx;
  const order = db.byId<OrderRow>("orders", orderId);
  if (!order) throw notFound("order");
  if (order.status !== "open" && order.status !== "parked") throw conflict(`Order is ${order.status}`);
  if (order.refund_of) throw conflict("Refunds cannot be edited");

  db.tx(() => {
    let sort = db.get<{ s: number }>("SELECT COALESCE(MAX(sort), 0) AS s FROM order_lines WHERE order_id = ?", orderId)!.s;
    for (const item of items) {
      const product = db.byId<ProductRow>("products", item.productId);
      if (!product || !product.active) throw notFound(`product ${item.productId}`);
      if (product.sold_out) throw conflict(`${product.name} is sold out`);
      const quantity = item.quantity ?? 1;
      if (quantity <= 0) throw badRequest("Quantity must be positive");
      if (product.min_age && !item.ageVerified) {
        throw new HttpError(409, `${product.name}: age check required (${product.min_age}+)`, { code: "age_check_required", productId: product.id, minAge: product.min_age });
      }
      if (product.min_age) audit(ctx, user.sub, "age_verified", "order", orderId, { productId: product.id, minAge: product.min_age });

      let unitPrice = resolvePrice(db, product, order.location_id, order.type, order.customer_id);
      if (product.open_price || product.kind === "gift_card") {
        if (item.price == null || item.price <= 0) throw badRequest(`${product.name} needs a price`);
        unitPrice = item.price;
      } else if (item.price != null && item.price !== unitPrice) {
        const approver = checkOverride(db, user.perms, "pos.price_override");
        audit(ctx, user.sub, "price_override", "order", orderId, { productId: product.id, from: unitPrice, to: item.price, approver });
        unitPrice = item.price;
      }

      if (product.serial_tracking) {
        if (!item.serialNumber) throw badRequest(`${product.name} requires a serial number`);
        if (quantity !== 1) throw badRequest("Serial numbered items must be booked one per line");
        const sn = db.get<{ status: string }>("SELECT status FROM serial_numbers WHERE product_id = ? AND serial = ?", product.id, item.serialNumber);
        if (!sn) throw notFound(`serial number ${item.serialNumber}`);
        if (sn.status !== "in_stock" && sn.status !== "returned") throw conflict(`Serial number ${item.serialNumber} is ${sn.status}`);
      }

      const modifiers = resolveModifiers(db, product.id, item.modifierIds ?? [], item.lenientModifiers);
      const category = product.category_id ? db.byId<{ kitchen_station_id: string | null; default_course: number | null }>("categories", product.category_id) : undefined;
      if (item.discount) checkOverride(db, user.perms, "pos.discount");

      const inserted = db.insert<{ id: string }>("order_lines", {
        order_id: orderId,
        product_id: product.id,
        name: product.name,
        quantity,
        unit_price: unitPrice,
        vat_id: vatFor(product, order.type),
        modifiers,
        discount: item.discount ?? null,
        course: item.course ?? product.default_course ?? category?.default_course ?? null,
        seat: item.seat ?? null,
        status: item.hold ? "held" : "pending",
        kitchen_station_id: product.kitchen_station_id ?? category?.kitchen_station_id ?? null,
        note: item.note ?? null,
        serial_number: item.serialNumber ?? null,
        gift_card_code: item.giftCardCode ?? null,
        // food cost at the time of sale, for margins and menu engineering
        unit_cost: unitCostWithModifiers(ctx, product.id, order.location_id, modifiers),
        created_by: user.sub,
        age_verified: !!product.min_age,
        sort: ++sort,
      });
      // container deposit (Pfand) follows the product; same VAT rate as the product
      if (product.deposit_product_id) {
        const dep = db.byId<{ id: string; name: string; price: Cents; active: boolean }>("products", product.deposit_product_id);
        if (dep?.active) {
          db.insert("order_lines", {
            order_id: orderId, product_id: dep.id, name: dep.name, quantity, unit_price: dep.price, vat_id: vatFor(product, order.type),
            modifiers: [], status: item.hold ? "held" : "pending", line_kind: "deposit", parent_line_id: inserted.id, seat: item.seat ?? null,
            created_by: user.sub, sort: ++sort,
          });
        }
      }
    }
    recalc(ctx, orderId);
  });
  if (order.register_id && !order.training) await ensureOrderTransaction(ctx, orderId, order.register_id);
  const full = getOrder(ctx, orderId);
  publishOrder(ctx, full);
  return full;
}

function resolveModifiers(db: Db, productId: string, modifierIds: string[], lenient = false) {
  const mods = modifierIds.map((id) => {
    const m = db.byId<{ id: string; group_id: string; name: string; price: Cents; product_id: string | null; active: boolean }>("modifiers", id);
    if (!m || !m.active) throw notFound(`modifier ${id}`);
    return m;
  });
  const groups = db.all<{ id: string; name: string; min_select: number; max_select: number | null }>(
    "SELECT g.* FROM modifier_groups g JOIN product_modifier_groups pmg ON pmg.group_id = g.id WHERE pmg.product_id = ?",
    productId,
  );
  for (const g of groups) {
    const n = mods.filter((m) => m.group_id === g.id).length;
    if (lenient) continue;
    if (n < g.min_select) throw badRequest(`Please choose at least ${g.min_select} from "${g.name}"`);
    if (g.max_select != null && n > g.max_select) throw badRequest(`Please choose at most ${g.max_select} from "${g.name}"`);
  }
  for (const m of mods) if (!groups.some((g) => g.id === m.group_id)) throw badRequest(`Modifier ${m.name} is not available for this product`);
  return mods.map((m) => ({ modifierId: m.id, name: m.name, price: m.price, productId: m.product_id }));
}

export function updateLine(ctx: Ctx, orderId: string, lineId: string, patch: { quantity?: number; note?: string | null; seat?: number | null; course?: number | null; discount?: Discount | null; hold?: boolean }, user: User) {
  const { db } = ctx;
  const line = db.get<LineRow>("SELECT * FROM order_lines WHERE id = ? AND order_id = ?", lineId, orderId);
  if (!line) throw notFound("order line");
  assertEditable(db, orderId);
  const sent = !["pending", "held"].includes(line.status);
  if (sent && patch.quantity != null && patch.quantity < line.quantity) throw conflict("Sent items cannot be reduced, void them instead");
  if (patch.discount !== undefined) {
    const approver = checkOverride(db, user.perms, "pos.discount");
    audit(ctx, user.sub, "line_discount", "order_line", lineId, { discount: patch.discount, approver });
  }
  db.tx(() => {
    db.update("order_lines", lineId, {
      quantity: patch.quantity,
      note: patch.note,
      seat: patch.seat,
      course: patch.course,
      discount: patch.discount,
      status: patch.hold === undefined || sent ? undefined : patch.hold ? "held" : "pending",
    });
    if (patch.quantity != null) db.run("UPDATE order_lines SET quantity = ? WHERE parent_line_id = ? AND line_kind = 'deposit' AND status != 'voided'", patch.quantity, lineId);
    recalc(ctx, orderId);
  });
  const full = getOrder(ctx, orderId);
  publishOrder(ctx, full);
  return full;
}

export function voidLine(ctx: Ctx, orderId: string, lineId: string, reason: string, user: User, managerPin?: string) {
  const { db } = ctx;
  const line = db.get<LineRow>("SELECT * FROM order_lines WHERE id = ? AND order_id = ?", lineId, orderId);
  if (!line) throw notFound("order line");
  assertEditable(db, orderId);
  if (line.status === "voided") return getOrder(ctx, orderId);
  const sent = !["pending", "held"].includes(line.status);
  // Removing an unsent item is a correction; voiding a sent item needs permission.
  const approver = sent ? checkOverride(db, user.perms, "pos.void", managerPin) : null;
  db.tx(() => {
    db.update("order_lines", lineId, { status: "voided", void_reason: reason, voided_by: approver ?? user.sub });
    db.run("UPDATE order_lines SET status = 'voided', void_reason = ?, voided_by = ? WHERE parent_line_id = ? AND line_kind = 'deposit'", reason, approver ?? user.sub, lineId);
    recalc(ctx, orderId);
  });
  audit(ctx, user.sub, "void_line", "order_line", lineId, { reason, sent, approver, name: line.name, total: line.total });
  if (sent) {
    const order = db.byId<OrderRow>("orders", orderId)!;
    printKitchenTickets(ctx, order, [{ ...line, note: `STORNO ${line.note ?? ""}`.trim() }], true);
  }
  const full = getOrder(ctx, orderId);
  publishOrder(ctx, full);
  return full;
}

export function updateOrder(
  ctx: Ctx,
  orderId: string,
  patch: { guests?: number; name?: string | null; note?: string | null; type?: OrderType; customerId?: string | null; serviceChargePercent?: number; discount?: Discount | null; managerPin?: string },
  user: User,
) {
  const { db } = ctx;
  const order = assertEditable(db, orderId);
  if (patch.discount !== undefined && patch.discount !== null) {
    const approver = checkOverride(db, user.perms, "pos.discount", patch.managerPin);
    audit(ctx, user.sub, "order_discount", "order", orderId, { discount: patch.discount, approver });
  }
  db.tx(() => {
    db.update("orders", orderId, {
      guests: patch.guests,
      name: patch.name,
      note: patch.note,
      type: patch.type,
      customer_id: patch.customerId,
      service_charge_percent: patch.serviceChargePercent,
      discount: patch.discount,
      updated_at: new Date().toISOString(),
    });
    if (patch.type && patch.type !== order.type) {
      // eat-in vs takeaway changes the VAT rate (and possibly the price)
      for (const l of db.all<LineRow>("SELECT * FROM order_lines WHERE order_id = ? AND product_id IS NOT NULL", orderId)) {
        const p = db.byId<ProductRow>("products", l.product_id!);
        if (!p) continue;
        db.update("order_lines", l.id, { vat_id: vatFor(p, patch.type), unit_price: p.open_price || p.kind === "gift_card" ? l.unit_price : resolvePrice(db, p, order.location_id, patch.type) });
      }
    }
    recalc(ctx, orderId);
  });
  const full = getOrder(ctx, orderId);
  publishOrder(ctx, full);
  return full;
}

export function redeemLoyalty(ctx: Ctx, orderId: string, points: number) {
  const { db } = ctx;
  const order = assertEditable(db, orderId);
  if (!order.customer_id) throw badRequest("Assign a customer first");
  const customer = db.byId<{ loyalty_points: number }>("customers", order.customer_id)!;
  const cfg = db.getSetting<LoyaltyConfig>("loyalty", DEFAULT_LOYALTY);
  db.tx(() => {
    db.update("orders", orderId, { loyalty_points_redeemed: 0 });
    recalc(ctx, orderId);
    const due = db.byId<OrderRow>("orders", orderId)!.total;
    const r = points === 0 ? { points: 0 } : redemptionValue(cfg, points, customer.loyalty_points, due);
    db.update("orders", orderId, { loyalty_points_redeemed: r.points });
    recalc(ctx, orderId);
  });
  return getOrder(ctx, orderId);
}

function assertEditable(db: Db, orderId: string): OrderRow {
  const order = db.byId<OrderRow>("orders", orderId);
  if (!order) throw notFound("order");
  if (order.status !== "open" && order.status !== "parked") throw conflict(`Order is ${order.status}`);
  if (order.refund_of) throw conflict("Refunds cannot be edited");
  if (order.paid > 0) {
    // allow edits but never below what is already paid (checked in recalc)
  }
  return order;
}

/** Recomputes line totals, promotions, discounts, service charge and taxes of an order. */
export function recalc(ctx: Ctx, orderId: string) {
  const { db } = ctx;
  const order = db.byId<OrderRow>("orders", orderId)!;
  if (order.refund_of) return;
  const lines = db.all<LineRow & { category_id: string | null }>(
    "SELECT l.*, p.category_id FROM order_lines l LEFT JOIN products p ON p.id = l.product_id WHERE l.order_id = ?",
    orderId,
  );
  const inputs = lines.map((l) => ({
    id: l.id,
    name: l.name,
    quantity: l.quantity,
    unitPrice: l.unit_price,
    vatId: l.vat_id,
    modifiers: l.modifiers,
    discount: l.discount,
    voided: l.status === "voided",
    productId: l.product_id,
    categoryId: l.category_id,
    noDiscount: (l.line_kind ?? "item") !== "item",
  }));
  // Gift card sales are excluded from promotions
  const promoCandidates = inputs.filter((i) => {
    const l = lines.find((x) => x.id === i.id);
    return !l?.gift_card_code && i.vatId !== 5 && (l?.line_kind ?? "item") === "item";
  });
  const rules = db
    .all<{ rule: PromotionRule; location_ids: string[]; id: string; name: string }>("SELECT * FROM promotions WHERE active = 1")
    .filter((p) => !p.location_ids.length || p.location_ids.includes(order.location_id))
    .map((p) => ({ ...p.rule, id: p.id, name: p.name }) as PromotionRule);
  const promo = applyPromotions(promoCandidates, rules);

  // Order level discount: explicit discount, else loyalty tier discount, plus redeemed points
  const base = priceOrder(inputs, { promotionDiscounts: promo.perLine });
  let orderDiscount: Cents = 0;
  const discountableBase = base.lines.filter((l) => !l.noDiscount).reduce((s, l) => s + l.total, 0);
  if (order.discount) orderDiscount += discountAmount(discountableBase, order.discount);
  else if (order.customer_id) {
    const cfg = db.getSetting<LoyaltyConfig>("loyalty", DEFAULT_LOYALTY);
    const c = db.byId<{ lifetime_spend: number }>("customers", order.customer_id);
    const tier = c && cfg.enabled ? tierFor(cfg, c.lifetime_spend) : undefined;
    // customer group discount (e.g. staff 50 %, wholesale 10 %); the better of tier and group applies
    const group = db.get<{ discount_percent: number }>("SELECT g.discount_percent FROM customers c JOIN customer_groups g ON g.id = c.group_id AND g.active = 1 WHERE c.id = ?", order.customer_id);
    const percent = Math.max(tier?.discountPercent ?? 0, group?.discount_percent ?? 0);
    if (percent) orderDiscount += discountAmount(discountableBase, { type: "percent", value: percent });
  }
  if (order.loyalty_points_redeemed) {
    const cfg = db.getSetting<LoyaltyConfig>("loyalty", DEFAULT_LOYALTY);
    orderDiscount += order.loyalty_points_redeemed * cfg.pointValue;
  }
  orderDiscount = Math.min(orderDiscount, Math.max(0, discountableBase));

  const priced = priceOrder(inputs, {
    promotionDiscounts: promo.perLine,
    orderDiscount: orderDiscount ? { type: "amount", value: orderDiscount } : null,
    serviceChargePercent: order.service_charge_percent || undefined,
  });
  for (const l of lines) {
    const p = priced.lines.find((x) => x.id === l.id);
    db.run("UPDATE order_lines SET total = ? WHERE id = ?", p ? p.total : 0, l.id);
  }
  db.update("orders", orderId, {
    subtotal: priced.subtotal,
    discount_total: priced.discountTotal,
    service_charge: priced.serviceCharge,
    total: priced.total,
    taxes: priced.taxes.map(({ vatId, gross, net, tax }) => ({ vatId, gross, net, tax })),
    promotions: promo.applied,
    updated_at: new Date().toISOString(),
  });
}

// ---------------------------------------------------------------------------
// Kitchen
// ---------------------------------------------------------------------------

/** Sends pending items to kitchen/bar (optionally only some courses). */
export async function sendToKitchen(ctx: Ctx, orderId: string, opts: { courses?: number[]; rush?: boolean } = {}) {
  const { db } = ctx;
  const order = db.byId<OrderRow>("orders", orderId);
  if (!order) throw notFound("order");
  let pending = db.all<LineRow>("SELECT * FROM order_lines WHERE order_id = ? AND status = 'pending' ORDER BY sort", orderId);
  if (opts.courses?.length) pending = pending.filter((l) => l.course != null && opts.courses!.includes(l.course));
  if (!pending.length) return getOrder(ctx, orderId);

  const now = new Date().toISOString();
  const tickets: { id: string; stationId: string | null }[] = [];
  db.tx(() => {
    const groups = new Map<string, LineRow[]>();
    for (const l of pending) {
      if (!l.kitchen_station_id) {
        db.update("order_lines", l.id, { status: "served", sent_at: now });
        continue;
      }
      const key = `${l.kitchen_station_id}|${l.course ?? ""}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    for (const [key, lines] of groups) {
      const [stationId, course] = key.split("|");
      const t = db.insert<{ id: string }>("kitchen_tickets", { order_id: orderId, station_id: stationId, course: course ? Number(course) : null, rush: !!opts.rush, line_ids: lines.map((l) => l.id) });
      tickets.push({ id: t.id, stationId });
      for (const l of lines) db.update("order_lines", l.id, { status: "sent", sent_at: now });
    }
  });
  printKitchenTickets(ctx, order, pending.filter((l) => l.kitchen_station_id), false, opts.rush);
  if (order.register_id && !order.training) {
    await signKitchenOrder(ctx, orderId, order.register_id, pending.map((l) => ({ quantity: l.quantity, name: l.name, unitPrice: l.unit_price })));
  }
  for (const t of tickets) ctx.events.publish({ type: "kitchen.ticket", locationId: order.location_id, ticketId: t.id, stationId: t.stationId, status: "new" });
  const full = getOrder(ctx, orderId);
  publishOrder(ctx, full);
  return full;
}

/** "Hold & fire": releases held items of a course and sends them. */
export async function fireCourse(ctx: Ctx, orderId: string, course: number) {
  ctx.db.run("UPDATE order_lines SET status = 'pending' WHERE order_id = ? AND status = 'held' AND course = ?", orderId, course);
  return sendToKitchen(ctx, orderId, { courses: [course] });
}

// ---------------------------------------------------------------------------
// Tables: transfer, merge, split into separate checks
// ---------------------------------------------------------------------------

export function transferTable(ctx: Ctx, orderId: string, tableId: string, user: User) {
  const { db } = ctx;
  const order = assertEditable(db, orderId);
  const target = db.get<{ id: string }>("SELECT id FROM orders WHERE table_id = ? AND status = 'open' AND id != ?", tableId, orderId);
  if (target) return mergeOrders(ctx, target.id, orderId, user);
  db.update("orders", orderId, { table_id: tableId, updated_at: new Date().toISOString() });
  audit(ctx, user.sub, "transfer_table", "order", orderId, { from: order.table_id, to: tableId });
  const full = getOrder(ctx, orderId);
  publishOrder(ctx, full);
  ctx.events.publish({ type: "order.updated", locationId: order.location_id, orderId, tableId: order.table_id, status: "moved" });
  return full;
}

/** Moves all lines (and payments) of `sourceId` into `targetId` and closes the source. */
export function mergeOrders(ctx: Ctx, targetId: string, sourceId: string, user: User) {
  const { db } = ctx;
  const source = assertEditable(db, sourceId);
  assertEditable(db, targetId);
  db.tx(() => {
    db.run("UPDATE order_lines SET order_id = ? WHERE order_id = ?", targetId, sourceId);
    db.run("UPDATE payments SET order_id = ? WHERE order_id = ?", targetId, sourceId);
    db.run("UPDATE kitchen_tickets SET order_id = ? WHERE order_id = ?", targetId, sourceId);
    db.run("UPDATE orders SET paid = paid + ?, tip = tip + ?, guests = guests + ? WHERE id = ?", source.paid, source.tip, source.guests, targetId);
    db.update("orders", sourceId, { status: "cancelled", paid: 0, tip: 0, total: 0, subtotal: 0, note: `Merged into order ${targetId}`, closed_at: new Date().toISOString() });
    recalc(ctx, targetId);
  });
  audit(ctx, user.sub, "merge_orders", "order", targetId, { source: sourceId });
  // The source receipt transaction is aborted (no amounts).
  if (source.register_id && !source.training) void finishOrderTransaction(ctx, sourceId, source.register_id, "AVBelegabbruch", {}, []);
  const full = getOrder(ctx, targetId);
  publishOrder(ctx, full);
  ctx.events.publish({ type: "order.updated", locationId: source.location_id, orderId: sourceId, tableId: source.table_id, status: "cancelled" });
  return full;
}

/**
 * Split bill into separate checks: moves (partial) quantities of lines to a new order
 * for the same table. Each check can then be paid and gets its own receipt.
 */
export function moveLinesToNewCheck(ctx: Ctx, orderId: string, items: { lineId: string; quantity: number }[], user: User) {
  const { db } = ctx;
  const order = assertEditable(db, orderId);
  if (order.paid > 0) throw conflict("Split the bill before taking payments");
  const newId = db.tx(() => {
    const created = createOrder(ctx, { locationId: order.location_id, registerId: order.register_id, type: order.type, tableId: null, guests: 1, name: order.name, source: "pos" }, user.sub);
    db.update("orders", created.id, { table_id: order.table_id, service_charge_percent: order.service_charge_percent, discount: order.discount });
    for (const it of items) {
      const line = db.get<LineRow>("SELECT * FROM order_lines WHERE id = ? AND order_id = ?", it.lineId, orderId);
      if (!line || line.status === "voided") throw notFound(`order line ${it.lineId}`);
      if (it.quantity <= 0 || it.quantity > line.quantity + 1e-9) throw badRequest(`Invalid quantity for ${line.name}`);
      if (Math.abs(it.quantity - line.quantity) < 1e-9) db.update("order_lines", line.id, { order_id: created.id });
      else {
        db.update("order_lines", line.id, { quantity: Number((line.quantity - it.quantity).toFixed(4)) });
        const { id: _id, ...copy } = line;
        db.insert("order_lines", { ...copy, order_id: created.id, quantity: it.quantity });
      }
    }
    recalc(ctx, orderId);
    recalc(ctx, created.id);
    return created.id;
  });
  audit(ctx, user.sub, "split_check", "order", orderId, { newOrderId: newId, items });
  publishOrder(ctx, getOrder(ctx, orderId));
  return { source: getOrder(ctx, orderId), created: getOrder(ctx, newId) };
}

export function parkOrder(ctx: Ctx, orderId: string, park: boolean) {
  const order = assertEditable(ctx.db, orderId);
  ctx.db.update("orders", orderId, { status: park ? "parked" : "open" });
  publishOrder(ctx, { ...order, status: park ? "parked" : "open" });
  return getOrder(ctx, orderId);
}

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

export type PaymentMethod = "cash" | "card" | "gift_card" | "house_account" | "voucher" | "mobile" | "online" | "crypto" | "platform" | "other";

export interface PaymentInput {
  method: PaymentMethod;
  /** Online/crypto provider (stripe, btcpay, coinbase) or the delivery platform that collected the money */
  provider?: string | null;
  amount?: Cents; // defaults to remaining amount
  tip?: Cents;
  tendered?: Cents;
  reference?: string | null;
  giftCardCode?: string;
  cardBrand?: string | null;
  cardLast4?: string | null;
  terminalId?: string | null;
  splitIndex?: number | null;
  /** Print the receipt after the final payment */
  printReceipt?: boolean;
  openDrawer?: boolean;
}

export async function addPayment(ctx: Ctx, orderId: string, input: PaymentInput, user: User) {
  const { db } = ctx;
  let order = db.byId<OrderRow>("orders", orderId);
  if (!order) throw notFound("order");
  if (order.status !== "open" && order.status !== "parked") throw conflict(`Order is ${order.status}`);
  // Orders without a register (e.g. legacy guest orders) are booked on the register that takes the payment.
  if (!order.register_id && user.reg) order = db.update<OrderRow>("orders", orderId, { register_id: user.reg })!;
  if (!order.employee_id && user.sub !== "guest" && db.byId("employees", user.sub)) order = db.update<OrderRow>("orders", orderId, { employee_id: user.sub })!;
  const activeLines = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM order_lines WHERE order_id = ? AND status != 'voided'", orderId)!.n;
  if (!activeLines) throw badRequest("Order has no items");

  const due = order.total - order.paid;
  let amount = input.amount ?? due;
  if (amount <= 0 && due > 0) throw badRequest("Amount must be positive");
  const tip = Math.max(0, input.tip ?? 0);
  let change = 0;

  db.tx(() => {
    if (input.method === "cash") {
      const tendered = input.tendered ?? amount + tip;
      if (amount > due) amount = due;
      if (tendered < amount + tip) throw badRequest("Tendered amount is too low");
      change = tendered - amount - tip;
    } else if (amount > due) {
      throw badRequest(`Amount exceeds the remaining ${due} cents`);
    }

    if (input.method === "gift_card") {
      if (!input.giftCardCode) throw badRequest("Gift card code required");
      const card = db.get<{ id: string; balance: number; status: "active" | "blocked" | "expired"; expires_at: string | null }>("SELECT * FROM gift_cards WHERE code = ?", input.giftCardCode.toUpperCase());
      if (!card) throw notFound("gift card");
      amount = assertRedeemable({ balance: card.balance, status: card.status, expiresAt: card.expires_at }, amount);
      if (amount <= 0) throw conflict("Gift card has no balance");
      db.run("UPDATE gift_cards SET balance = balance - ? WHERE id = ?", amount, card.id);
      db.insert("gift_card_transactions", { gift_card_id: card.id, order_id: orderId, amount: -amount, type: "redeem" });
    }
    if (input.method === "house_account") {
      if (!order.customer_id) throw badRequest("House account payments need a customer");
      const c = db.byId<{ account_balance: number; credit_limit: number }>("customers", order.customer_id)!;
      if (c.account_balance + amount > c.credit_limit) throw conflict("Credit limit exceeded");
      db.run("UPDATE customers SET account_balance = account_balance + ? WHERE id = ?", amount, order.customer_id);
    }

    db.insert("payments", {
      order_id: orderId,
      method: input.method,
      provider: input.provider ?? null,
      amount,
      tip,
      tendered: input.method === "cash" ? (input.tendered ?? amount + tip) : null,
      change_given: change,
      reference: input.reference ?? (input.method === "gift_card" ? input.giftCardCode?.toUpperCase() : null),
      card_brand: input.cardBrand ?? null,
      card_last4: input.cardLast4 ?? null,
      terminal_id: input.terminalId ?? null,
      employee_id: user.sub,
      split_index: input.splitIndex ?? null,
    });
    db.run("UPDATE orders SET paid = paid + ?, tip = tip + ?, updated_at = ? WHERE id = ?", amount, tip, new Date().toISOString(), orderId);
  });

  const updated = db.byId<OrderRow>("orders", orderId)!;
  if (updated.paid >= updated.total) await finalizeOrder(ctx, orderId, user, { printReceipt: input.printReceipt, openDrawer: input.openDrawer ?? input.method === "cash" });
  const full = getOrder(ctx, orderId);
  publishOrder(ctx, full);
  return { ...full, change };
}

/** Closes a fully paid order: fiscal signature, stock, serials, gift cards, loyalty, receipt. */
async function finalizeOrder(ctx: Ctx, orderId: string, user: User, opts: { printReceipt?: boolean; openDrawer?: boolean } = {}) {
  const { db } = ctx;
  const order = db.byId<OrderRow>("orders", orderId)!;
  const lines = db.all<LineRow>("SELECT * FROM order_lines WHERE order_id = ? AND status != 'voided'", orderId);
  const payments = db.all<PaymentRow>("SELECT * FROM payments WHERE order_id = ? AND status = 'completed'", orderId);

  // Quick service: unsent kitchen items are sent automatically on payment
  if (lines.some((l) => l.status === "pending" && l.kitchen_station_id)) await sendToKitchen(ctx, orderId);

  const grossByVat: Partial<Record<VatId, Cents>> = {};
  for (const t of order.taxes) grossByVat[t.vatId] = (grossByVat[t.vatId] ?? 0) + t.gross;
  if (order.tip) grossByVat[5] = (grossByVat[5] ?? 0) + order.tip;
  const tsePayments = payments.map((p) => ({ amount: p.amount + p.tip, type: tsePaymentType(p.method) }));

  if (order.register_id) {
    if (!order.training) await finishOrderTransaction(ctx, orderId, order.register_id, "Beleg", grossByVat, tsePayments);
  }

  db.tx(() => {
    const receiptNumber = order.training ? `T-${db.nextNumber("training_receipt")}` : String(db.nextNumber("receipt"));
    db.update("orders", orderId, { status: "paid", closed_at: new Date().toISOString(), receipt_number: receiptNumber });

    if (!order.training) {
      for (const l of lines) {
        const sign = order.refund_of ? -1 : 1;
        if (l.product_id) {
          const modProducts = l.modifiers.map((m) => m.productId).filter((x): x is string => !!x);
          if (sign > 0) consumeForSale(ctx, l.product_id, order.location_id, l.quantity, modProducts, { type: "order", id: orderId });
        }
        if (l.serial_number && sign > 0) {
          db.run("UPDATE serial_numbers SET status = 'sold', order_id = ?, sold_at = ? WHERE product_id = ? AND serial = ?", orderId, new Date().toISOString(), l.product_id, l.serial_number);
        }
        const product = l.product_id ? db.byId<{ kind: string }>("products", l.product_id) : undefined;
        if (product?.kind === "gift_card" && sign > 0) issueGiftCardsForLine(ctx, l, order);
      }
      if (order.customer_id) applyLoyalty(ctx, order);
    }
    if (order.reservation_id) db.run("UPDATE reservations SET status = 'completed' WHERE id = ?", order.reservation_id);
  });

  if (opts.printReceipt !== false) printReceipt(ctx, orderId, { openDrawer: opts.openDrawer });
  audit(ctx, user.sub, "order_paid", "order", orderId, { total: order.total, tip: order.tip });
  ctx.events.domain("order.paid", { id: orderId, number: order.number, locationId: order.location_id, total: order.total, tip: order.tip, source: order.source, customerId: order.customer_id, refundOf: order.refund_of });
}

function issueGiftCardsForLine(ctx: Ctx, l: LineRow, order: OrderRow) {
  const { db } = ctx;
  const value = l.unit_price;
  if (l.gift_card_code) {
    const card = db.get<{ id: string }>("SELECT id FROM gift_cards WHERE code = ?", l.gift_card_code.toUpperCase());
    if (card) {
      db.run("UPDATE gift_cards SET balance = balance + ?, status = 'active' WHERE id = ?", value * l.quantity, card.id);
      db.insert("gift_card_transactions", { gift_card_id: card.id, order_id: order.id, amount: value * l.quantity, type: "reload" });
      return;
    }
  }
  const years = db.getSetting<number>("giftcard_validity_years", 3);
  // German law: standard limitation period of 3 years, ending at year end
  const expires = new Date(Date.UTC(new Date().getUTCFullYear() + years, 11, 31, 23, 59, 59)).toISOString();
  const codes: string[] = [];
  for (let i = 0; i < Math.round(l.quantity); i++) {
    const code = l.gift_card_code && i === 0 ? l.gift_card_code.toUpperCase() : generateGiftCardCode();
    const card = db.insert<{ id: string }>("gift_cards", { code, initial_value: value, balance: value, customer_id: order.customer_id, expires_at: expires });
    db.insert("gift_card_transactions", { gift_card_id: card.id, order_id: order.id, amount: value, type: "issue" });
    codes.push(code);
  }
  db.update("order_lines", l.id, { gift_card_code: codes.join(",") });
}

function applyLoyalty(ctx: Ctx, order: OrderRow) {
  const { db } = ctx;
  const cfg = db.getSetting<LoyaltyConfig>("loyalty", DEFAULT_LOYALTY);
  const c = db.byId<{ lifetime_spend: number; loyalty_points: number }>("customers", order.customer_id!)!;
  if (order.loyalty_points_redeemed) {
    db.insert("loyalty_transactions", { customer_id: order.customer_id, order_id: order.id, points: -order.loyalty_points_redeemed, reason: "redeem" });
  }
  const earned = pointsEarned(cfg, order.total, c.lifetime_spend);
  if (earned) db.insert("loyalty_transactions", { customer_id: order.customer_id, order_id: order.id, points: earned, reason: "purchase" });
  db.run(
    "UPDATE customers SET loyalty_points = loyalty_points + ? - ?, lifetime_spend = lifetime_spend + ?, visit_count = visit_count + 1 WHERE id = ?",
    earned,
    order.loyalty_points_redeemed ?? 0,
    order.total,
    order.customer_id,
  );
}

// ---------------------------------------------------------------------------
// Cancel & refund
// ---------------------------------------------------------------------------

export async function cancelOrder(ctx: Ctx, orderId: string, reason: string, user: User, managerPin?: string) {
  const { db } = ctx;
  const order = assertEditable(db, orderId);
  if (order.paid > 0) throw conflict("Order has payments. Refund them first.");
  const sent = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM order_lines WHERE order_id = ? AND status NOT IN ('pending', 'held', 'voided')", orderId)!.n;
  const approver = sent ? checkOverride(db, user.perms, "pos.void", managerPin) : null;
  db.tx(() => {
    db.run("UPDATE order_lines SET status = 'voided', void_reason = ? WHERE order_id = ? AND status != 'voided'", reason, orderId);
    db.update("orders", orderId, { status: "cancelled", closed_at: new Date().toISOString(), note: reason });
    recalc(ctx, orderId);
  });
  if (order.register_id && !order.training) {
    const hasTx = db.get("SELECT id FROM fiscal_transactions WHERE order_id = ? AND process_type = 'Kassenbeleg-V1' AND end_time IS NULL", orderId);
    if (hasTx) await finishOrderTransaction(ctx, orderId, order.register_id, "AVBelegabbruch", {}, []);
  }
  audit(ctx, user.sub, "cancel_order", "order", orderId, { reason, approver });
  ctx.events.domain("order.cancelled", { id: orderId, number: order.number, locationId: order.location_id, source: order.source, reason });
  const full = getOrder(ctx, orderId);
  publishOrder(ctx, full);
  return full;
}

export interface RefundInput {
  lines?: { lineId: string; quantity: number }[]; // omitted = full refund
  method: PaymentInput["method"];
  restock?: boolean;
  reason: string;
  registerId?: string;
  managerPin?: string;
  giftCardCode?: string;
}

export async function refundOrder(ctx: Ctx, orderId: string, input: RefundInput, user: User) {
  const { db } = ctx;
  const original = db.byId<OrderRow>("orders", orderId);
  if (!original) throw notFound("order");
  if (!["paid", "partially_refunded"].includes(original.status)) throw conflict("Only paid orders can be refunded");
  if (original.refund_of) throw conflict("A refund cannot be refunded");
  const approver = checkOverride(db, user.perms, "pos.refund", input.managerPin);

  const originalLines = db.all<LineRow>("SELECT * FROM order_lines WHERE order_id = ? AND status != 'voided'", orderId);
  const already = db.all<{ product_id: string; refunded_line: string; quantity: number }>(
    `SELECT rl.product_id, rl.refund_of_line AS refunded_line, -rl.quantity AS quantity
       FROM order_lines rl JOIN orders r ON r.id = rl.order_id WHERE r.refund_of = ? AND r.status = 'paid'`,
    orderId,
  );
  const requested = input.lines ?? originalLines.map((l) => ({ lineId: l.id, quantity: l.quantity - already.filter((a) => a.refunded_line === l.id).reduce((s, a) => s + a.quantity, 0) }));
  const items = requested.filter((r) => r.quantity > 0);
  if (!items.length) throw conflict("Nothing left to refund");

  const registerId = input.registerId ?? user.reg ?? original.register_id;
  const refund = db.tx(() => {
    const r = db.insert<OrderRow>("orders", {
      number: db.nextNumber(`order:${original.location_id}:${new Date().toISOString().slice(0, 10)}`),
      location_id: original.location_id, register_id: registerId, type: original.type, source: "pos",
      customer_id: original.customer_id, employee_id: db.byId("employees", user.sub) ? user.sub : null, refund_of: orderId, note: input.reason, training: original.training,
    });
    let total = 0;
    const taxes = new Map<VatId, Cents>();
    for (const it of items) {
      const l = originalLines.find((x) => x.id === it.lineId);
      if (!l) throw notFound(`order line ${it.lineId}`);
      const refunded = already.filter((a) => a.refunded_line === l.id).reduce((s, a) => s + a.quantity, 0);
      if (it.quantity > l.quantity - refunded + 1e-9) throw badRequest(`Cannot refund more than ${l.quantity - refunded} x ${l.name}`);
      const amount = -Math.round((l.total * it.quantity) / l.quantity);
      total += amount;
      taxes.set(l.vat_id, (taxes.get(l.vat_id) ?? 0) + amount);
      db.insert("order_lines", {
        order_id: r.id, product_id: l.product_id, name: l.name, quantity: -it.quantity, unit_price: l.unit_price, vat_id: l.vat_id,
        modifiers: l.modifiers, total: amount, status: "served", serial_number: l.serial_number, refund_of_line: l.id,
        created_by: user.sub,
      });
      if (input.restock !== false && l.product_id) {
        const modProducts = l.modifiers.map((m) => m.productId).filter((x): x is string => !!x);
        consumeForSale(ctx, l.product_id, original.location_id, it.quantity, modProducts, { type: "refund", id: r.id }, "return");
      }
      if (l.serial_number) db.run("UPDATE serial_numbers SET status = 'returned', location_id = ? WHERE product_id = ? AND serial = ?", original.location_id, l.product_id, l.serial_number);
    }
    const taxRows = [...taxes.entries()].map(([vatId, gross]) => {
      const rate = [0, 19, 7, 10.7, 5.5, 0, 0, 0][vatId];
      const net = Math.round((gross * 100) / (100 + rate));
      return { vatId, gross, net, tax: gross - net };
    });
    db.update("orders", r.id, { subtotal: total, total, paid: total, taxes: taxRows, status: "paid", closed_at: new Date().toISOString(), receipt_number: String(db.nextNumber("receipt")) });

    if (input.method === "gift_card") {
      const code = input.giftCardCode?.toUpperCase() ?? generateGiftCardCode();
      const card = db.get<{ id: string }>("SELECT id FROM gift_cards WHERE code = ?", code);
      const cardId = card ? card.id : db.insert<{ id: string }>("gift_cards", { code, initial_value: -total, balance: 0, customer_id: original.customer_id }).id;
      db.run("UPDATE gift_cards SET balance = balance + ? WHERE id = ?", -total, cardId);
      db.insert("gift_card_transactions", { gift_card_id: cardId, order_id: r.id, amount: -total, type: "refund" });
    }
    if (input.method === "house_account" && original.customer_id) db.run("UPDATE customers SET account_balance = account_balance + ? WHERE id = ?", total, original.customer_id);
    db.insert("payments", { order_id: r.id, method: input.method, amount: total, employee_id: user.sub, reference: input.method === "gift_card" ? input.giftCardCode : null });

    if (original.customer_id) {
      const cfg = db.getSetting<LoyaltyConfig>("loyalty", DEFAULT_LOYALTY);
      const pts = Math.floor((Math.abs(total) / 100) * cfg.pointsPerEuro);
      db.run("UPDATE customers SET loyalty_points = MAX(loyalty_points - ?, 0), lifetime_spend = lifetime_spend + ? WHERE id = ?", pts, total, original.customer_id);
      if (pts) db.insert("loyalty_transactions", { customer_id: original.customer_id, order_id: r.id, points: -pts, reason: "refund" });
    }
    const totalRefunded = db.get<{ s: number }>("SELECT COALESCE(SUM(-total), 0) AS s FROM orders WHERE refund_of = ? AND status = 'paid'", orderId)!.s;
    db.update("orders", orderId, { status: totalRefunded >= original.total ? "refunded" : "partially_refunded" });
    return db.byId<OrderRow>("orders", r.id)!;
  });

  if (registerId && !original.training) {
    const grossByVat: Partial<Record<VatId, Cents>> = {};
    for (const t of refund.taxes) grossByVat[t.vatId] = t.gross;
    await finishOrderTransaction(ctx, refund.id, registerId, "Beleg", grossByVat, [{ amount: refund.total, type: tsePaymentType(input.method) }]);
  }
  audit(ctx, user.sub, "refund", "order", orderId, { refundId: refund.id, total: refund.total, reason: input.reason, approver });
  printReceipt(ctx, refund.id, { openDrawer: input.method === "cash", title: "Rückgabe / Storno" });
  ctx.events.domain("order.refunded", { id: refund.id, refundOf: orderId, locationId: original.location_id, total: refund.total, source: original.source });
  return getOrder(ctx, refund.id);
}

function publishOrder(ctx: Ctx, order: Pick<OrderRow, "id" | "location_id" | "table_id" | "status">) {
  ctx.events.publish({ type: "order.updated", locationId: order.location_id, orderId: order.id, tableId: order.table_id, status: order.status });
}

export function assertPermission(user: User, perm: Parameters<typeof checkOverride>[2]) {
  if (!user.perms.includes(perm)) throw new HttpError(403, `Missing permission: ${perm}`);
}
