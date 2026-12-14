import { Discount, priceOrder, VatId } from "@payrio/core";
import type { Ctx } from "../context.js";
import { badRequest, conflict, notFound } from "../errors.js";
import type { SupplierDocument } from "../integrations/ai.js";
import { createPurchaseOrder, moveStock } from "./inventory.js";
import { queueMessage } from "./messaging.js";
import * as orders from "./orders.js";

/**
 * Retail workflows around the sale: quotes, special orders, repair/service orders,
 * layaway, deposits, supplier returns and AI-read supplier documents.
 *
 * Deposits are sold as a "Anzahlung" line without VAT (like a multi-purpose voucher)
 * and redeemed on the final sale, which carries the full VAT. Check this treatment with
 * your tax adviser; for a specific item, German VAT may be due on the deposit itself.
 */

type User = { sub: string; perms: string[]; reg?: string };
type QuoteLine = { productId?: string | null; name: string; quantity: number; unitPrice: number; vatId: VatId; discount?: Discount | null };

function product(ctx: Ctx, id: string) {
  const p = ctx.db.byId<{ id: string; name: string; price: number; vat_takeaway: VatId; vat_in_house: VatId; takeaway_price: number | null }>("products", id);
  if (!p) throw notFound(`product ${id}`);
  return p;
}

// ---- quotes ----

export function saveQuote(ctx: Ctx, id: string | null, data: { locationId: string; customerId?: string | null; validUntil?: string | null; notes?: string | null; discount?: Discount | null; lines: { productId?: string | null; name?: string; quantity: number; unitPrice?: number; vatId?: VatId; discount?: Discount | null }[] }, employeeId?: string) {
  const lines: QuoteLine[] = data.lines.map((l) => {
    const p = l.productId ? product(ctx, l.productId) : null;
    return { productId: p?.id ?? null, name: l.name ?? p?.name ?? "", quantity: l.quantity, unitPrice: l.unitPrice ?? (p ? orders.resolvePrice(ctx.db, p as never, data.locationId, "retail") : 0), vatId: l.vatId ?? p?.vat_takeaway ?? 1, discount: l.discount ?? null };
  });
  const totals = priceOrder(lines.map((l, i) => ({ id: String(i), name: l.name, quantity: l.quantity, unitPrice: l.unitPrice, vatId: l.vatId, modifiers: [], discount: l.discount ?? null })), { orderDiscount: data.discount ?? null });
  const row = { location_id: data.locationId, customer_id: data.customerId ?? null, valid_until: data.validUntil ?? null, notes: data.notes ?? null, discount: data.discount ?? null, lines, subtotal: totals.subtotal, total: totals.total, taxes: totals.taxes };
  if (!id) return ctx.db.insert("quotes", { ...row, number: ctx.db.nextNumber("quote"), employee_id: employeeId ?? null });
  const q = ctx.db.byId<{ status: string }>("quotes", id);
  if (!q) throw notFound("quote");
  if (q.status === "converted") throw conflict("Quote was already converted");
  return ctx.db.update("quotes", id, row);
}

export function sendQuote(ctx: Ctx, id: string, email: string) {
  const q = ctx.db.byId<{ number: number; lines: QuoteLine[]; total: number; valid_until: string | null }>("quotes", id);
  if (!q) throw notFound("quote");
  const company = ctx.db.getSetting<{ name?: string }>("company", {});
  const body = [`Angebot ${q.number}${company.name ? ` von ${company.name}` : ""}`, "", ...q.lines.map((l) => `${l.quantity} x ${l.name}  ${(l.unitPrice / 100).toFixed(2)}`), "", `Gesamt: ${(q.total / 100).toFixed(2)}`, q.valid_until ? `Gültig bis ${q.valid_until}` : ""].join("\n");
  queueMessage(ctx, { channel: "email", recipient: email, subject: `Angebot ${q.number}`, body, purpose: "quote", referenceId: id });
  return ctx.db.update("quotes", id, { status: "sent" });
}

/** Turns an accepted quote into an open POS order with the quoted prices. */
export async function convertQuote(ctx: Ctx, id: string, user: User) {
  const q = ctx.db.byId<{ id: string; status: string; location_id: string; customer_id: string | null; lines: QuoteLine[]; discount: Discount | null }>("quotes", id);
  if (!q) throw notFound("quote");
  if (q.status === "converted") throw conflict("Quote was already converted");
  const order = orders.createOrder(ctx, { locationId: q.location_id, registerId: user.reg ?? null, type: "retail", customerId: q.customer_id }, user.sub);
  const priced = { ...user, perms: [...user.perms, "pos.price_override", "pos.discount"] };
  const items = q.lines.filter((l) => l.productId).map((l) => ({ productId: l.productId!, quantity: l.quantity, price: l.unitPrice, discount: l.discount ?? undefined }));
  if (items.length) await orders.addLines(ctx, order.id, items, priced);
  if (q.discount) orders.updateOrder(ctx, order.id, { discount: q.discount }, priced);
  ctx.db.update("quotes", id, { status: "converted", order_id: order.id });
  return orders.getOrder(ctx, order.id);
}

// ---- deposits and layaway ----

function depositProduct(ctx: Ctx) {
  const p = ctx.db.get<{ id: string }>("SELECT id FROM products WHERE sku = 'DEPOSIT'");
  if (p) return p.id;
  return ctx.db.insert<{ id: string }>("products", { name: "Anzahlung", sku: "DEPOSIT", kind: "service", open_price: true, available_online: false, vat_in_house: 5, vat_takeaway: 5 }).id;
}

/** Creates an open order for a deposit; pay it like any order at the POS. */
export async function createDepositOrder(ctx: Ctx, data: { locationId: string; customerId?: string | null; amount: number; note: string }, user: User) {
  if (data.amount <= 0) throw badRequest("Deposit must be positive");
  const order = orders.createOrder(ctx, { locationId: data.locationId, registerId: user.reg ?? null, type: "retail", customerId: data.customerId ?? null, note: data.note }, user.sub);
  await orders.addLines(ctx, order.id, [{ productId: depositProduct(ctx), quantity: 1, price: data.amount, note: data.note }], user);
  return orders.getOrder(ctx, order.id);
}

/** Paid deposits of a customer that were not redeemed yet. */
export function openDeposits(ctx: Ctx, customerId: string) {
  return ctx.db.all<{ id: string; number: number; receipt_number: string; amount: number; note: string | null; closed_at: string }>(
    `SELECT o.id, o.number, o.receipt_number, l.total AS amount, l.note, o.closed_at FROM orders o JOIN order_lines l ON l.order_id = o.id
      JOIN products p ON p.id = l.product_id AND p.sku = 'DEPOSIT'
     WHERE o.customer_id = ? AND o.status = 'paid' AND NOT EXISTS (SELECT 1 FROM payments pay WHERE pay.method = 'voucher' AND pay.reference = 'DEPOSIT:' || o.id)`,
    customerId,
  );
}

/** Applies a paid deposit as payment on the final sale. */
export async function redeemDeposit(ctx: Ctx, orderId: string, depositOrderId: string, user: User) {
  const dep = ctx.db.byId<{ customer_id: string | null }>("orders", depositOrderId);
  if (!dep) throw notFound("deposit");
  const open = openDeposits(ctx, dep.customer_id ?? "").find((d) => d.id === depositOrderId);
  if (!open) throw conflict("Deposit is not open");
  const o = ctx.db.byId<{ total: number; paid: number }>("orders", orderId)!;
  return orders.addPayment(ctx, orderId, { method: "voucher", amount: Math.min(open.amount, o.total - o.paid), reference: `DEPOSIT:${depositOrderId}` }, user);
}

/** Layaway: the order is parked with a due date and paid in instalments. */
export function startLayaway(ctx: Ctx, orderId: string, dueDate: string) {
  const o = ctx.db.byId<{ status: string; customer_id: string | null }>("orders", orderId);
  if (!o) throw notFound("order");
  if (!o.customer_id) throw badRequest("Layaway needs a customer");
  if (o.status !== "open" && o.status !== "parked") throw conflict(`Order is ${o.status}`);
  return ctx.db.update("orders", orderId, { layaway: 1, due_date: dueDate, status: "parked" });
}

// ---- special orders ----

export function createSpecialOrder(ctx: Ctx, data: { locationId: string; customerId?: string | null; productId?: string | null; description?: string | null; quantity: number; unitPrice?: number | null; supplierId?: string | null; notes?: string | null }) {
  return ctx.db.insert("special_orders", {
    number: ctx.db.nextNumber("special_order"), location_id: data.locationId, customer_id: data.customerId ?? null, product_id: data.productId ?? null,
    description: data.description ?? null, quantity: data.quantity, unit_price: data.unitPrice ?? null, supplier_id: data.supplierId ?? null, notes: data.notes ?? null,
  });
}

/** Orders the item from the supplier with a purchase order. */
export function orderSpecialOrder(ctx: Ctx, id: string, employeeId?: string) {
  const s = ctx.db.byId<{ id: string; product_id: string | null; supplier_id: string | null; location_id: string; quantity: number; status: string }>("special_orders", id);
  if (!s) throw notFound("special order");
  if (!s.product_id || !s.supplier_id) throw badRequest("Product and supplier are required to order");
  const po = createPurchaseOrder(ctx, { supplierId: s.supplier_id, locationId: s.location_id, notes: `Special order ${id}`, lines: [{ productId: s.product_id, quantity: s.quantity }] }, employeeId) as unknown as { id: string };
  return ctx.db.update("special_orders", id, { status: "ordered", purchase_order_id: po.id, updated_at: new Date().toISOString() });
}

/** Marks the item as arrived and tells the customer. */
export function specialOrderArrived(ctx: Ctx, id: string) {
  const s = ctx.db.byId<{ customer_id: string | null; number: number; description: string | null; product_id: string | null }>("special_orders", id);
  if (!s) throw notFound("special order");
  const c = s.customer_id ? ctx.db.byId<{ email: string | null; phone: string | null }>("customers", s.customer_id) : undefined;
  const what = s.description ?? (s.product_id ? product(ctx, s.product_id).name : "Ihre Bestellung");
  const text = `Ihre Bestellung ${s.number} (${what}) ist eingetroffen und kann abgeholt werden.`;
  if (c?.email) queueMessage(ctx, { channel: "email", recipient: c.email, subject: "Ihre Bestellung ist da", body: text, purpose: "special_order", referenceId: id });
  else if (c?.phone) queueMessage(ctx, { channel: "sms", recipient: c.phone, body: text, purpose: "special_order", referenceId: id });
  return ctx.db.update("special_orders", id, { status: c ? "notified" : "received", updated_at: new Date().toISOString() });
}

// ---- service / repair orders ----

type ServiceLine = { productId?: string | null; description: string; quantity: number; unitPrice: number };

export function createServiceOrder(ctx: Ctx, data: { locationId: string; customerId?: string | null; itemDescription: string; serial?: string | null; problem?: string | null; estimate?: number | null; dueAt?: string | null; technicianId?: string | null }, employeeId?: string) {
  return ctx.db.insert("service_orders", {
    number: ctx.db.nextNumber("service_order"), location_id: data.locationId, customer_id: data.customerId ?? null, item_description: data.itemDescription,
    serial: data.serial ?? null, problem: data.problem ?? null, estimate: data.estimate ?? null, due_at: data.dueAt ?? null, technician_id: data.technicianId ?? null,
    history: [{ at: new Date().toISOString(), status: "received", by: employeeId ?? null }],
  });
}

export function updateServiceOrder(ctx: Ctx, id: string, patch: { status?: string; lines?: ServiceLine[]; notes?: string | null; technicianId?: string | null; estimate?: number | null; dueAt?: string | null; notify?: boolean }, employeeId?: string) {
  const s = ctx.db.byId<{ id: string; number: number; status: string; history: unknown[]; customer_id: string | null; item_description: string }>("service_orders", id);
  if (!s) throw notFound("service order");
  const history = patch.status && patch.status !== s.status ? [...s.history, { at: new Date().toISOString(), status: patch.status, by: employeeId ?? null }] : s.history;
  const updated = ctx.db.update("service_orders", id, {
    status: patch.status, lines: patch.lines, notes: patch.notes, technician_id: patch.technicianId, estimate: patch.estimate, due_at: patch.dueAt, history, updated_at: new Date().toISOString(),
  });
  if (patch.notify !== false && patch.status && ["waiting_approval", "ready"].includes(patch.status) && s.customer_id) {
    const c = ctx.db.byId<{ email: string | null; phone: string | null }>("customers", s.customer_id);
    const text = patch.status === "ready" ? `Ihr Auftrag ${s.number} (${s.item_description}) ist fertig und kann abgeholt werden.` : `Für Ihren Auftrag ${s.number} (${s.item_description}) brauchen wir Ihre Freigabe. Bitte melden Sie sich bei uns.`;
    if (c?.email) queueMessage(ctx, { channel: "email", recipient: c.email, subject: `Auftrag ${s.number}`, body: text, purpose: "service_order", referenceId: id });
    else if (c?.phone) queueMessage(ctx, { channel: "sms", recipient: c.phone, body: text, purpose: "service_order", referenceId: id });
  }
  return updated;
}

/** Creates the POS order for parts and labour of a finished service order. */
export async function checkoutServiceOrder(ctx: Ctx, id: string, user: User) {
  const s = ctx.db.byId<{ location_id: string; customer_id: string | null; lines: ServiceLine[]; number: number; order_id: string | null }>("service_orders", id);
  if (!s) throw notFound("service order");
  if (s.order_id) return orders.getOrder(ctx, s.order_id);
  const order = orders.createOrder(ctx, { locationId: s.location_id, registerId: user.reg ?? null, type: "retail", customerId: s.customer_id, note: `Service ${s.number}` }, user.sub);
  const labour = (() => {
    const p = ctx.db.get<{ id: string }>("SELECT id FROM products WHERE sku = 'SERVICE-LABOUR'");
    return p?.id ?? ctx.db.insert<{ id: string }>("products", { name: "Arbeitsleistung", sku: "SERVICE-LABOUR", kind: "service", open_price: true, available_online: false }).id;
  })();
  const items = s.lines.map((l) => ({ productId: l.productId ?? labour, quantity: l.quantity, price: l.unitPrice, note: l.productId ? null : l.description }));
  if (items.length) await orders.addLines(ctx, order.id, items, { ...user, perms: [...user.perms, "pos.price_override"] });
  ctx.db.update("service_orders", id, { order_id: order.id });
  return orders.getOrder(ctx, order.id);
}

// ---- supplier returns ----

export function createSupplierReturn(ctx: Ctx, data: { supplierId: string; locationId: string; reason?: string | null; lines: { productId: string; quantity: number; unitCost?: number; serial?: string | null }[] }, employeeId?: string) {
  const lines = data.lines.map((l) => ({ ...l, unitCost: l.unitCost ?? ctx.db.get<{ avg_cost: number }>("SELECT avg_cost FROM inventory_levels WHERE product_id = ? AND location_id = ?", l.productId, data.locationId)?.avg_cost ?? 0 }));
  return ctx.db.insert("supplier_returns", { number: ctx.db.nextNumber("supplier_return"), supplier_id: data.supplierId, location_id: data.locationId, reason: data.reason ?? null, lines, employee_id: employeeId ?? null });
}

/** Sends the goods back: stock leaves the location and serials are marked returned. */
export function sendSupplierReturn(ctx: Ctx, id: string, employeeId?: string) {
  const r = ctx.db.byId<{ status: string; location_id: string; lines: { productId: string; quantity: number; unitCost: number; serial?: string | null }[] }>("supplier_returns", id);
  if (!r) throw notFound("supplier return");
  if (r.status !== "draft") throw conflict(`Return is ${r.status}`);
  ctx.db.tx(() => {
    for (const l of r.lines) {
      moveStock(ctx, { productId: l.productId, locationId: r.location_id, type: "waste", quantity: l.quantity, unitCost: l.unitCost, referenceType: "supplier_return", referenceId: id, employeeId, note: "Supplier return" });
      if (l.serial) ctx.db.run("UPDATE serial_numbers SET status = 'returned_to_supplier' WHERE product_id = ? AND serial = ?", l.productId, l.serial);
    }
    ctx.db.update("supplier_returns", id, { status: "sent", sent_at: new Date().toISOString() });
  });
  return ctx.db.byId("supplier_returns", id);
}

// ---- AI document import ----

/** Matches extracted lines to products and supplier article numbers. */
export function matchDocumentLines(ctx: Ctx, doc: SupplierDocument, supplierId?: string | null) {
  return doc.lines.map((l) => {
    const bySupplierSku = supplierId && l.supplierSku ? ctx.db.get<{ product_id: string }>("SELECT product_id FROM supplier_products WHERE supplier_id = ? AND supplier_sku = ?", supplierId, l.supplierSku)?.product_id : undefined;
    const byGtin = l.gtin ? ctx.db.get<{ id: string }>("SELECT id FROM products WHERE barcode = ?", l.gtin)?.id : undefined;
    const bySku = l.supplierSku ? ctx.db.get<{ id: string }>("SELECT id FROM products WHERE sku = ?", l.supplierSku)?.id : undefined;
    const byName = ctx.db.get<{ id: string }>("SELECT id FROM products WHERE lower(name) = lower(?)", l.description)?.id;
    return { ...l, productId: bySupplierSku ?? byGtin ?? bySku ?? byName ?? null, unitCost: l.unitPriceNet != null ? Math.round(l.unitPriceNet * 100) : null };
  });
}

/** Books a reviewed document as purchase order + goods receipt. */
export function applyDocumentImport(ctx: Ctx, id: string, data: { supplierId: string; locationId: string; lines: { productId: string; quantity: number; unitCost?: number | null; lotNumber?: string | null; bestBefore?: string | null }[] }, employeeId?: string) {
  const imp = ctx.db.byId<{ status: string }>("document_imports", id);
  if (!imp) throw notFound("document import");
  if (imp.status === "applied") throw conflict("Document was already booked");
  const lines = data.lines.filter((l) => l.productId && l.quantity > 0);
  if (!lines.length) throw badRequest("No matched lines to book");
  return ctx.db.tx(() => {
    const po = createPurchaseOrder(ctx, { supplierId: data.supplierId, locationId: data.locationId, notes: `Imported document ${id}`, lines: lines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitCost: l.unitCost ?? undefined })) }, employeeId) as unknown as { id: string };
    for (const l of lines) moveStock(ctx, { productId: l.productId, locationId: data.locationId, type: "receipt", quantity: l.quantity, unitCost: l.unitCost ?? undefined, referenceType: "purchase_order", referenceId: po.id, employeeId, lotNumber: l.lotNumber, bestBefore: l.bestBefore });
    ctx.db.run("UPDATE purchase_order_lines SET received_quantity = quantity WHERE purchase_order_id = ?", po.id);
    ctx.db.run("UPDATE purchase_orders SET status = 'received', received_at = ? WHERE id = ?", new Date().toISOString(), po.id);
    ctx.db.update("document_imports", id, { status: "applied", supplier_id: data.supplierId, location_id: data.locationId, purchase_order_id: po.id });
    return ctx.db.byId("document_imports", id);
  });
}
