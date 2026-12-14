import { Lang, receiptDiscrepancies, temperatureStatus } from "@payrio/core";
import type { Ctx } from "../context.js";
import { badRequest, conflict, forbidden, notFound } from "../errors.js";
import { documentLang } from "../i18n.js";
import { audit } from "./audit.js";
import { createCheck } from "./controls.js";
import { moveStock, receivePurchaseOrder } from "./inventory.js";
import { lossSettings, raiseAlert } from "./losscontrol.js";
import { queueMessage } from "./messaging.js";

/**
 * Goods receiving on a phone or tablet: a delivery is checked against the purchase order
 * (scan, count, quality, temperature, best-before date, photos), signed and booked into stock.
 * Differences become a claim to the supplier, temperatures go into the HACCP log, and a share
 * of deliveries is re-checked by a second person.
 */

interface ReceiptRow {
  id: string;
  number: string;
  purchase_order_id: string | null;
  supplier_id: string;
  location_id: string;
  status: "open" | "completed" | "cancelled";
  received_by: string | null;
  claim_id: string | null;
  checks: Record<string, boolean | null>;
  photos: string[];
}
interface LineRow {
  id: string;
  receipt_id: string;
  po_line_id: string | null;
  product_id: string;
  name: string;
  unit: string;
  ordered: number | null;
  delivered: number;
  rejected: number;
  unit_cost: number;
  invoiced_unit_cost: number | null;
  issue: string | null;
  temperature: number | null;
  temperature_status: string | null;
  lot_number: string | null;
  best_before: string | null;
  serials: string[];
  note: string | null;
  photos: string[];
  checked: boolean;
  storage_temp_min: number | null;
  storage_temp_max: number | null;
  track_lots: boolean;
  serial_tracking: boolean;
  barcode: string | null;
  sku: string | null;
  supplier_sku: string | null;
  pack_size: number | null;
}

const MAX_PHOTO = 1_500_000;
const checkPhotos = (photos?: string[] | null) => {
  if (photos && (photos.length > 8 || photos.some((p) => p.length > MAX_PHOTO))) throw badRequest("Photo is too large");
};

/** Purchase orders expected at a location (ordered, not fully received) and deliveries being checked. */
export function expectedDeliveries(ctx: Ctx, locationId?: string | null) {
  const loc = locationId ?? null;
  const orders = ctx.db.all(
    `SELECT po.id, po.number, po.status, po.expected_at, po.ordered_at, s.name AS supplier_name, s.id AS supplier_id, l.name AS location_name, po.location_id,
            (SELECT COUNT(*) FROM purchase_order_lines WHERE purchase_order_id = po.id AND received_quantity < quantity) AS open_lines,
            (SELECT COALESCE(SUM((quantity - received_quantity) * unit_cost), 0) FROM purchase_order_lines WHERE purchase_order_id = po.id AND received_quantity < quantity) AS open_value,
            (SELECT g.id FROM goods_receipts g WHERE g.purchase_order_id = po.id AND g.status = 'open' LIMIT 1) AS receipt_id
       FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN locations l ON l.id = po.location_id
      WHERE po.status IN ('ordered', 'partially_received') AND (? IS NULL OR po.location_id = ?)
      ORDER BY COALESCE(po.expected_at, po.ordered_at, po.created_at)`,
    loc, loc,
  );
  const open = listReceipts(ctx, { status: "open", locationId: loc ?? undefined });
  return { orders, open };
}

export function listReceipts(ctx: Ctx, f: { status?: string; locationId?: string; supplierId?: string; from?: string; to?: string }) {
  return ctx.db.all(
    `SELECT g.id, g.number, g.status, g.purchase_order_id, po.number AS po_number, g.supplier_id, s.name AS supplier_name, g.location_id, l.name AS location_name,
            g.delivery_note_number, g.started_at, g.completed_at, g.accepted_value, g.claim_id, c.number AS claim_number, c.status AS claim_status, e.first_name AS received_by_name,
            json_array_length(g.discrepancies_json) AS discrepancy_count,
            (SELECT COUNT(*) FROM goods_receipt_lines gl WHERE gl.receipt_id = g.id) AS line_count,
            (SELECT COUNT(*) FROM goods_receipt_lines gl WHERE gl.receipt_id = g.id AND gl.temperature_status IN ('low', 'high')) AS temperature_issues
       FROM goods_receipts g JOIN suppliers s ON s.id = g.supplier_id JOIN locations l ON l.id = g.location_id
       LEFT JOIN purchase_orders po ON po.id = g.purchase_order_id LEFT JOIN supplier_claims c ON c.id = g.claim_id LEFT JOIN employees e ON e.id = g.received_by
      WHERE (? IS NULL OR g.status = ?) AND (? IS NULL OR g.location_id = ?) AND (? IS NULL OR g.supplier_id = ?)
        AND (? IS NULL OR g.started_at >= ?) AND (? IS NULL OR g.started_at < ?)
      ORDER BY g.started_at DESC LIMIT 300`,
    f.status ?? null, f.status ?? null, f.locationId ?? null, f.locationId ?? null, f.supplierId ?? null, f.supplierId ?? null, f.from ?? null, f.from ?? null, f.to ?? null, f.to ?? null,
  );
}

/** Starts checking a delivery, from a purchase order (lines prefilled) or without one. */
export function startReceipt(ctx: Ctx, input: { purchaseOrderId?: string | null; supplierId?: string | null; locationId?: string | null }, employeeId: string) {
  const { db } = ctx;
  const s = lossSettings(ctx);
  return db.tx(() => {
    let supplierId = input.supplierId ?? null;
    let locationId = input.locationId ?? null;
    let poLines: { id: string; product_id: string; quantity: number; received_quantity: number; unit_cost: number }[] = [];
    if (input.purchaseOrderId) {
      const po = db.byId<{ id: string; status: string; supplier_id: string; location_id: string; created_by: string | null }>("purchase_orders", input.purchaseOrderId);
      if (!po) throw notFound("purchase order");
      if (!["ordered", "partially_received"].includes(po.status)) throw conflict("Purchase order is not open for receiving");
      const running = db.get<{ id: string }>("SELECT id FROM goods_receipts WHERE purchase_order_id = ? AND status = 'open'", po.id);
      if (running) return getReceipt(ctx, running.id);
      if (s.receivingFourEyes && po.created_by === employeeId) throw forbidden("Four-eyes principle: a different employee must receive this delivery");
      supplierId = po.supplier_id;
      locationId = po.location_id;
      poLines = db.all("SELECT * FROM purchase_order_lines WHERE purchase_order_id = ? AND received_quantity < quantity", po.id);
    }
    if (!supplierId || !db.byId("suppliers", supplierId)) throw notFound("supplier");
    if (!locationId || !db.byId("locations", locationId)) throw notFound("location");
    const number = `GR-${String(db.nextNumber("goods_receipt")).padStart(5, "0")}`;
    const g = db.insert<{ id: string }>("goods_receipts", { number, purchase_order_id: input.purchaseOrderId ?? null, supplier_id: supplierId, location_id: locationId, received_by: employeeId, checks: {}, photos: [] });
    poLines.forEach((l, i) => {
      const open = Math.round((l.quantity - l.received_quantity) * 10000) / 10000;
      // blind receiving: count from zero without seeing the ordered quantity
      db.insert("goods_receipt_lines", { receipt_id: g.id, po_line_id: l.id, product_id: l.product_id, ordered: open, delivered: s.blindReceiving ? 0 : open, unit_cost: l.unit_cost, sort: i });
    });
    audit(ctx, employeeId, "goods_receipt_started", "goods_receipt", g.id, { purchaseOrderId: input.purchaseOrderId ?? null });
    return getReceipt(ctx, g.id);
  });
}

export function getReceipt(ctx: Ctx, id: string, opts: { reveal?: boolean } = {}) {
  const { db } = ctx;
  const g = db.get<ReceiptRow & Record<string, unknown>>(
    `SELECT g.*, s.name AS supplier_name, s.email AS supplier_email, l.name AS location_name, po.number AS po_number, e.first_name || COALESCE(' ' || e.last_name, '') AS received_by_name
       FROM goods_receipts g JOIN suppliers s ON s.id = g.supplier_id JOIN locations l ON l.id = g.location_id LEFT JOIN purchase_orders po ON po.id = g.purchase_order_id LEFT JOIN employees e ON e.id = g.received_by
      WHERE g.id = ?`,
    id,
  );
  if (!g) throw notFound("goods receipt");
  const lines = receiptLines(ctx, id);
  const blind = lossSettings(ctx).blindReceiving && g.status === "open" && !opts.reveal;
  const discrepancies = g.status === "open" ? receiptDiscrepancies(lines.map(toDiscrepancyInput)) : (g as unknown as { discrepancies: unknown[] }).discrepancies;
  const claim = g.claim_id ? db.byId("supplier_claims", g.claim_id) : null;
  return {
    ...g,
    blind,
    lines: lines.map((l) => ({ ...l, ordered: blind ? null : l.ordered, on_order: l.ordered != null })),
    discrepancies: blind ? [] : discrepancies,
    claim,
    rechecks: db.all("SELECT id, number, status, result, completed_at FROM control_checks WHERE reference_type = 'goods_receipt' AND reference_id = ?", id),
  };
}

function receiptLines(ctx: Ctx, id: string) {
  return ctx.db.all<LineRow>(
    `SELECT gl.*, p.name, p.unit, p.storage_temp_min, p.storage_temp_max, p.track_lots, p.serial_tracking, p.barcode, p.sku, sp.supplier_sku, sp.pack_size
       FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.receipt_id JOIN products p ON p.id = gl.product_id
       LEFT JOIN supplier_products sp ON sp.product_id = gl.product_id AND sp.supplier_id = g.supplier_id
      WHERE gl.receipt_id = ? ORDER BY gl.sort, p.name`,
    id,
  );
}

const toDiscrepancyInput = (l: LineRow) => ({
  lineId: l.id, productId: l.product_id, name: l.name, ordered: l.ordered, delivered: l.delivered, rejected: l.rejected,
  orderedUnitCost: l.unit_cost, invoicedUnitCost: l.invoiced_unit_cost, issue: l.issue,
});

function openReceipt(ctx: Ctx, id: string) {
  const g = ctx.db.byId<ReceiptRow>("goods_receipts", id);
  if (!g) throw notFound("goods receipt");
  if (g.status !== "open") throw conflict("Delivery is already completed");
  return g;
}

export function updateReceipt(
  ctx: Ctx,
  id: string,
  patch: { deliveryNoteNumber?: string | null; invoiceNumber?: string | null; driverName?: string | null; vehicleTemperature?: number | null; checks?: Record<string, boolean | null>; photos?: string[]; notes?: string | null },
) {
  openReceipt(ctx, id);
  checkPhotos(patch.photos);
  ctx.db.update("goods_receipts", id, {
    delivery_note_number: patch.deliveryNoteNumber, invoice_number: patch.invoiceNumber, driver_name: patch.driverName,
    vehicle_temperature: patch.vehicleTemperature, checks: patch.checks, photos: patch.photos, notes: patch.notes,
  });
  return getReceipt(ctx, id);
}

export interface LinePatch {
  delivered?: number;
  rejected?: number;
  invoicedUnitCost?: number | null;
  issue?: string | null;
  temperature?: number | null;
  lotNumber?: string | null;
  bestBefore?: string | null;
  serials?: string[];
  note?: string | null;
  photos?: string[];
  checked?: boolean;
}

export function updateLine(ctx: Ctx, id: string, lineId: string, patch: LinePatch) {
  openReceipt(ctx, id);
  const line = receiptLines(ctx, id).find((l) => l.id === lineId);
  if (!line) throw notFound("receipt line");
  checkPhotos(patch.photos);
  const delivered = patch.delivered ?? line.delivered;
  const rejected = patch.rejected ?? line.rejected;
  if (delivered < 0 || rejected < 0 || rejected > delivered + 1e-9) throw badRequest("Rejected quantity cannot exceed the delivered quantity");
  const temperature = patch.temperature !== undefined ? patch.temperature : line.temperature;
  ctx.db.update("goods_receipt_lines", lineId, {
    delivered, rejected, invoiced_unit_cost: patch.invoicedUnitCost, issue: patch.issue, temperature,
    temperature_status: temperatureStatus(temperature, line.storage_temp_min, line.storage_temp_max),
    lot_number: patch.lotNumber, best_before: patch.bestBefore, serials: patch.serials, note: patch.note, photos: patch.photos, checked: patch.checked ?? true,
  });
  return getReceipt(ctx, id);
}

/** Adds an item that was not on the purchase order (or a delivery without order). */
export function addLine(ctx: Ctx, id: string, input: { productId: string; delivered?: number; unitCost?: number | null }) {
  const g = openReceipt(ctx, id);
  const existing = ctx.db.get<{ id: string }>("SELECT id FROM goods_receipt_lines WHERE receipt_id = ? AND product_id = ?", id, input.productId);
  if (existing) return updateLine(ctx, id, existing.id, { delivered: (ctx.db.byId<{ delivered: number }>("goods_receipt_lines", existing.id)!.delivered) + (input.delivered ?? 1) });
  const p = ctx.db.byId<{ cost: number }>("products", input.productId);
  if (!p) throw notFound("product");
  const sp = ctx.db.get<{ cost: number }>("SELECT cost FROM supplier_products WHERE supplier_id = ? AND product_id = ?", g.supplier_id, input.productId);
  const sort = ctx.db.get<{ n: number }>("SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM goods_receipt_lines WHERE receipt_id = ?", id)!.n;
  ctx.db.insert("goods_receipt_lines", { receipt_id: id, product_id: input.productId, ordered: null, delivered: input.delivered ?? 1, unit_cost: input.unitCost ?? sp?.cost ?? p.cost, checked: true, sort });
  return getReceipt(ctx, id);
}

export function removeLine(ctx: Ctx, id: string, lineId: string) {
  openReceipt(ctx, id);
  const line = ctx.db.get<{ po_line_id: string | null }>("SELECT po_line_id FROM goods_receipt_lines WHERE id = ? AND receipt_id = ?", lineId, id);
  if (!line) throw notFound("receipt line");
  if (line.po_line_id) throw conflict("Ordered items cannot be removed, set the delivered quantity to 0");
  ctx.db.run("DELETE FROM goods_receipt_lines WHERE id = ?", lineId);
  return getReceipt(ctx, id);
}

/**
 * Scan on delivery: barcode, SKU or the supplier's article number. A known line counts +1
 * (+ pack size when the supplier's case code is scanned), an unknown product of the catalog is
 * added as not ordered.
 */
export function scan(ctx: Ctx, id: string, code: string, quantity?: number) {
  openReceipt(ctx, id);
  const c = code.trim();
  if (!c) throw badRequest("Code required");
  const lines = receiptLines(ctx, id);
  const line = lines.find((l) => l.barcode === c || l.sku === c) ?? lines.find((l) => l.supplier_sku === c);
  if (line) {
    const step = quantity ?? (line.supplier_sku === c && line.barcode !== c && line.pack_size ? line.pack_size : 1);
    const r = updateLine(ctx, id, line.id, { delivered: Math.round((line.delivered + step) * 10000) / 10000 });
    return { receipt: r, lineId: line.id, added: false };
  }
  const g = ctx.db.byId<ReceiptRow>("goods_receipts", id)!;
  const product = ctx.db.get<{ id: string }>(
    `SELECT p.id FROM products p LEFT JOIN supplier_products sp ON sp.product_id = p.id AND sp.supplier_id = ?
      WHERE p.active = 1 AND (p.barcode = ? OR p.sku = ? OR sp.supplier_sku = ?) LIMIT 1`,
    g.supplier_id, c, c, c,
  );
  if (!product) throw notFound("product");
  const r = addLine(ctx, id, { productId: product.id, delivered: quantity ?? 1 });
  return { receipt: r, lineId: ctx.db.get<{ id: string }>("SELECT id FROM goods_receipt_lines WHERE receipt_id = ? AND product_id = ?", id, product.id)!.id, added: true };
}

/**
 * Completes the check: validates temperatures, best-before dates and serials, books the accepted
 * quantities into stock, stores the differences and creates the claim to the supplier.
 */
export function completeReceipt(
  ctx: Ctx,
  id: string,
  input: { receiverSignature: string; driverSignature?: string | null; driverName?: string | null; closePurchaseOrder?: boolean },
  user: { sub: string },
  random: () => number = Math.random,
) {
  const { db } = ctx;
  const g = openReceipt(ctx, id);
  if (!input.receiverSignature?.startsWith("data:image/")) throw badRequest("Signature required");
  if (input.receiverSignature.length > 400_000 || (input.driverSignature?.length ?? 0) > 400_000) throw badRequest("Signature is too large");
  const s = lossSettings(ctx);
  const po = g.purchase_order_id ? db.byId<{ created_by: string | null }>("purchase_orders", g.purchase_order_id) : null;
  if (s.receivingFourEyes && po?.created_by === user.sub) throw forbidden("Four-eyes principle: a different employee must receive this delivery");
  const lines = receiptLines(ctx, id);
  const accepted = (l: LineRow) => Math.max(0, Math.round((l.delivered - l.rejected) * 10000) / 10000);

  const missingTemp = lines.filter((l) => accepted(l) > 0 && (l.storage_temp_min != null || l.storage_temp_max != null) && l.temperature == null);
  if (missingTemp.length) throw badRequest("Temperature missing", { lines: missingTemp.map((l) => l.name) });
  const badTemp = lines.filter((l) => accepted(l) > 0 && (l.temperature_status === "low" || l.temperature_status === "high") && !l.note?.trim());
  if (badTemp.length) throw badRequest("Temperature out of range: reject the goods or note the corrective action", { lines: badTemp.map((l) => l.name) });
  const missingLot = lines.filter((l) => accepted(l) > 0 && l.track_lots && !l.best_before);
  if (missingLot.length) throw badRequest("Best-before date missing", { lines: missingLot.map((l) => l.name) });
  const badSerials = lines.filter((l) => accepted(l) > 0 && l.serial_tracking && l.serials.length !== accepted(l));
  if (badSerials.length) throw badRequest("Serial numbers missing", { lines: badSerials.map((l) => l.name) });

  const discrepancies = receiptDiscrepancies(lines.map(toDiscrepancyInput));
  const result = db.tx(() => {
    // stock is valued at the agreed price; a higher price on the delivery note is claimed
    const bookCost = (l: LineRow) => (l.invoiced_unit_cost != null && (l.ordered == null || l.invoiced_unit_cost < l.unit_cost) ? l.invoiced_unit_cost : l.unit_cost);
    const poBookings = lines.filter((l) => l.po_line_id && accepted(l) > 0);
    if (g.purchase_order_id && poBookings.length) {
      receivePurchaseOrder(ctx, g.purchase_order_id, poBookings.map((l) => ({ lineId: l.po_line_id!, quantity: accepted(l), unitCost: bookCost(l), serials: l.serial_tracking ? l.serials : undefined, lotNumber: l.lot_number, bestBefore: l.best_before })), user.sub);
    }
    for (const l of lines.filter((x) => !x.po_line_id && accepted(x) > 0)) {
      if (l.serial_tracking)
        for (const serial of l.serials) db.insert("serial_numbers", { product_id: l.product_id, serial, location_id: g.location_id, status: "in_stock", received_at: new Date().toISOString() });
      moveStock(ctx, { productId: l.product_id, locationId: g.location_id, type: "receipt", quantity: accepted(l), unitCost: bookCost(l), referenceType: "goods_receipt", referenceId: id, employeeId: user.sub, lotNumber: l.lot_number, bestBefore: l.best_before });
    }
    if (g.purchase_order_id && input.closePurchaseOrder) {
      db.run("UPDATE purchase_orders SET status = 'received', received_at = ? WHERE id = ? AND status IN ('ordered', 'partially_received')", new Date().toISOString(), g.purchase_order_id);
    }
    const acceptedValue = lines.reduce((a, l) => a + Math.round(accepted(l) * bookCost(l)), 0);
    db.update("goods_receipts", id, {
      status: "completed", completed_at: new Date().toISOString(), receiver_signature: input.receiverSignature, driver_signature: input.driverSignature ?? null,
      driver_name: input.driverName ?? undefined, discrepancies, accepted_value: acceptedValue, received_by: user.sub,
    });
    let claimId: string | null = null;
    if (s.autoClaim && discrepancies.some((d) => d.amount > 0)) claimId = createClaim(ctx, { goodsReceiptId: id }, user.sub).id as string;
    return { acceptedValue, claimId };
  });

  audit(ctx, user.sub, "goods_receipt", "goods_receipt", id, { acceptedValue: result.acceptedValue, discrepancies: discrepancies.length, claimId: result.claimId });
  ctx.events.domain("goods.received", { id, supplierId: g.supplier_id, locationId: g.location_id, purchaseOrderId: g.purchase_order_id, acceptedValue: result.acceptedValue, discrepancies: discrepancies.length });
  for (const l of lines.filter((x) => x.temperature_status === "low" || x.temperature_status === "high")) {
    raiseAlert(ctx, { rule: "temperature", severity: accepted(l) > 0 ? "medium" : "low", employeeId: null, locationId: g.location_id, key: `temp:${l.id}`, data: { receiptId: id, productId: l.product_id, name: l.name, temperature: l.temperature, min: l.storage_temp_min, max: l.storage_temp_max, accepted: accepted(l) > 0 } });
  }
  // a share of deliveries is counted again by someone else
  if (random() * 100 < s.receiptRecheckPercent && lines.some((l) => accepted(l) > 0)) {
    try {
      createCheck(ctx, { locationId: g.location_id, kind: "receipt_recheck", origin: "random", referenceType: "goods_receipt", referenceId: id, excludedEmployeeId: user.sub, generatedKey: `recheck:${id}` }, null, random);
    } catch {
      /* nobody else can re-check at this location */
    }
  }
  return getReceipt(ctx, id);
}

export function cancelReceipt(ctx: Ctx, id: string, employeeId: string) {
  openReceipt(ctx, id);
  ctx.db.update("goods_receipts", id, { status: "cancelled", completed_at: new Date().toISOString() });
  audit(ctx, employeeId, "goods_receipt_cancelled", "goods_receipt", id, {});
  return getReceipt(ctx, id);
}

/** Temperatures and quality checks of deliveries as HACCP log rows (same shape as checklist rows). */
export function receivingHaccpRows(ctx: Ctx, from: string, to: string, locationId?: string | null) {
  return ctx.db
    .all<{ receipt_id: string; number: string; supplier: string; completed_at: string; name: string; temperature: number | null; temperature_status: string | null; storage_temp_min: number | null; storage_temp_max: number | null; note: string | null; rejected: number; delivered: number; employee: string | null; best_before: string | null; lot_number: string | null }>(
      `SELECT g.id AS receipt_id, g.number, s.name AS supplier, g.completed_at, p.name, gl.temperature, gl.temperature_status, p.storage_temp_min, p.storage_temp_max, gl.note, gl.rejected, gl.delivered,
              e.first_name || COALESCE(' ' || e.last_name, '') AS employee, gl.best_before, gl.lot_number
         FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.receipt_id JOIN suppliers s ON s.id = g.supplier_id JOIN products p ON p.id = gl.product_id LEFT JOIN employees e ON e.id = g.received_by
        WHERE g.status = 'completed' AND g.completed_at >= ? AND g.completed_at < ? AND (? IS NULL OR g.location_id = ?) AND (gl.temperature IS NOT NULL OR gl.best_before IS NOT NULL OR gl.issue IS NOT NULL)
        ORDER BY g.completed_at`,
      from, to, locationId ?? null, locationId ?? null,
    )
    .map((r) => ({
      runId: r.receipt_id, checklist: `${r.number} · ${r.supplier}`, category: "receiving", dueAt: r.completed_at, item: [r.name, r.lot_number, r.best_before].filter(Boolean).join(" · "),
      value: r.temperature, hasPhoto: false, unit: r.temperature != null ? "°C" : null, min: r.storage_temp_min, max: r.storage_temp_max,
      status: r.temperature_status === "low" || r.temperature_status === "high" ? r.temperature_status : "ok",
      correctiveAction: r.rejected > 0 ? [`↩ ${r.rejected}/${r.delivered}`, r.note].filter(Boolean).join(" ") : r.note, doneBy: r.employee, doneAt: r.completed_at, assignee: null,
    }));
}

// ---------------------------------------------------------------------------
// Supplier claims
// ---------------------------------------------------------------------------

export function createClaim(ctx: Ctx, input: { goodsReceiptId?: string | null; supplierId?: string; locationId?: string; lines?: { productId: string; name?: string; kind: string; quantity: number; unitCost: number; issue?: string | null }[]; notes?: string | null }, employeeId: string) {
  const { db } = ctx;
  let supplierId = input.supplierId;
  let locationId = input.locationId;
  let poId: string | null = null;
  let lines = (input.lines ?? []).map((l) => ({ ...l, name: l.name ?? db.byId<{ name: string }>("products", l.productId)?.name ?? "", amount: Math.round(l.quantity * l.unitCost) }));
  if (input.goodsReceiptId) {
    const g = db.byId<{ supplier_id: string; location_id: string; purchase_order_id: string | null; discrepancies: { productId: string; name: string; kind: string; quantity: number; unitCost: number; amount: number; issue?: string | null }[]; claim_id: string | null }>("goods_receipts", input.goodsReceiptId);
    if (!g) throw notFound("goods receipt");
    if (g.claim_id) return db.byId<Record<string, unknown>>("supplier_claims", g.claim_id)!;
    supplierId = g.supplier_id;
    locationId = g.location_id;
    poId = g.purchase_order_id;
    if (!lines.length) lines = g.discrepancies.filter((d) => d.amount > 0).map((d) => ({ productId: d.productId, name: d.name, kind: d.kind, quantity: d.quantity, unitCost: d.unitCost, amount: d.amount, issue: d.issue ?? null }));
  }
  if (!supplierId || !locationId) throw badRequest("Supplier and location required");
  if (!lines.length) throw badRequest("Nothing to claim");
  const number = `CL-${String(db.nextNumber("supplier_claim")).padStart(5, "0")}`;
  const claim = db.insert<{ id: string }>("supplier_claims", {
    number, supplier_id: supplierId, location_id: locationId, goods_receipt_id: input.goodsReceiptId ?? null, purchase_order_id: poId,
    lines, amount: lines.reduce((a, l) => a + l.amount, 0), notes: input.notes ?? null, employee_id: employeeId,
  });
  if (input.goodsReceiptId) db.run("UPDATE goods_receipts SET claim_id = ? WHERE id = ?", claim.id, input.goodsReceiptId);
  audit(ctx, employeeId, "supplier_claim", "supplier_claim", claim.id, { amount: lines.reduce((a, l) => a + l.amount, 0) });
  return db.byId<Record<string, unknown>>("supplier_claims", claim.id)!;
}

export function listClaims(ctx: Ctx, f: { status?: string; supplierId?: string; locationId?: string }) {
  return ctx.db.all(
    `SELECT c.*, s.name AS supplier_name, l.name AS location_name, g.number AS receipt_number, g.delivery_note_number
       FROM supplier_claims c JOIN suppliers s ON s.id = c.supplier_id JOIN locations l ON l.id = c.location_id LEFT JOIN goods_receipts g ON g.id = c.goods_receipt_id
      WHERE (? IS NULL OR c.status = ?) AND (? IS NULL OR c.supplier_id = ?) AND (? IS NULL OR c.location_id = ?)
      ORDER BY CASE WHEN c.status IN ('draft', 'sent') THEN 0 ELSE 1 END, c.created_at DESC LIMIT 300`,
    f.status ?? null, f.status ?? null, f.supplierId ?? null, f.supplierId ?? null, f.locationId ?? null, f.locationId ?? null,
  );
}

export function getClaim(ctx: Ctx, id: string) {
  const c = ctx.db.get<Record<string, unknown> & { goods_receipt_id: string | null }>(
    `SELECT c.*, s.name AS supplier_name, s.email AS supplier_email, s.customer_number, l.name AS location_name, g.number AS receipt_number, g.delivery_note_number, po.number AS po_number
       FROM supplier_claims c JOIN suppliers s ON s.id = c.supplier_id JOIN locations l ON l.id = c.location_id
       LEFT JOIN goods_receipts g ON g.id = c.goods_receipt_id LEFT JOIN purchase_orders po ON po.id = c.purchase_order_id WHERE c.id = ?`,
    id,
  );
  if (!c) throw notFound("claim");
  const photos = c.goods_receipt_id
    ? ctx.db.all<{ name: string; photos: string[] }>("SELECT p.name, gl.photos_json FROM goods_receipt_lines gl JOIN products p ON p.id = gl.product_id WHERE gl.receipt_id = ? AND json_array_length(gl.photos_json) > 0", c.goods_receipt_id)
    : [];
  return { ...c, photos };
}

const CLAIM_TEXT: Record<Lang, { subject: string; intro: string; kinds: Record<string, string>; total: string; ask: string; ref: string }> = {
  de: {
    subject: "Reklamation {number} zur Lieferung {note}", intro: "Guten Tag,\n\nbei der Warenannahme haben wir folgende Abweichungen festgestellt:",
    kinds: { short: "Fehlmenge", rejected: "Zurückgewiesen", price: "Preisdifferenz", over: "Mehrlieferung", unordered: "Nicht bestellt" },
    total: "Summe", ask: "Bitte senden Sie uns eine Gutschrift über diesen Betrag oder liefern Sie die fehlende Ware nach.", ref: "Kundennummer",
  },
  en: {
    subject: "Claim {number} for delivery {note}", intro: "Hello,\n\nwhen receiving your delivery we found the following differences:",
    kinds: { short: "Short delivery", rejected: "Rejected", price: "Price difference", over: "Over-delivery", unordered: "Not ordered" },
    total: "Total", ask: "Please send us a credit note for this amount or deliver the missing goods.", ref: "Customer number",
  },
  ka: {
    subject: "პრეტენზია {number} მიწოდებაზე {note}", intro: "გამარჯობა,\n\nმიწოდების მიღებისას აღმოვაჩინეთ შემდეგი შეუსაბამობები:",
    kinds: { short: "ნაკლული რაოდენობა", rejected: "უარყოფილი", price: "ფასის სხვაობა", over: "ზედმეტი მიწოდება", unordered: "არ იყო შეკვეთილი" },
    total: "ჯამი", ask: "გთხოვთ, გამოგვიგზავნოთ კრედიტ-ნოტა ამ თანხაზე ან მოგვაწოდოთ ნაკლული საქონელი.", ref: "მომხმარებლის ნომერი",
  },
};

/** The claim as e-mail text in the language of the location. */
export function claimText(ctx: Ctx, id: string) {
  const c = getClaim(ctx, id) as unknown as Record<string, unknown> & { lines: { name: string; kind: string; quantity: number; unitCost: number; amount: number; issue?: string | null }[]; amount: number; number: string; delivery_note_number: string | null; receipt_number: string | null; customer_number: string | null; location_id: string };
  const lang = documentLang(ctx, c.location_id);
  const T = CLAIM_TEXT[lang];
  const company = ctx.db.getSetting<{ name?: string }>("company", {});
  const eur = (cents: number) => (cents / 100).toFixed(2);
  const body = [
    T.intro,
    "",
    ...c.lines.map((l) => `- ${l.name}: ${T.kinds[l.kind] ?? l.kind}${l.issue ? ` (${l.issue})` : ""}, ${l.quantity} × ${eur(l.unitCost)} = ${eur(l.amount)}`),
    "",
    `${T.total}: ${eur(c.amount)}`,
    "",
    T.ask,
    c.customer_number ? `${T.ref}: ${c.customer_number}` : "",
    "",
    company.name ?? "",
  ].filter((x, i, a) => x !== "" || a[i - 1] !== "").join("\n");
  return { subject: T.subject.replace("{number}", c.number).replace("{note}", c.delivery_note_number ?? c.receipt_number ?? ""), body };
}

/** Sends the claim by e-mail (or marks it as handed over when the supplier has no address). */
export function sendClaim(ctx: Ctx, id: string, employeeId: string, opts: { email?: string | null } = {}) {
  const c = getClaim(ctx, id) as unknown as Record<string, unknown> & { status: string; supplier_email: string | null };
  if (!["draft", "sent"].includes(c.status)) throw conflict("Claim is already closed");
  const to = opts.email ?? c.supplier_email;
  let messageId: string | null = null;
  if (to) {
    const { subject, body } = claimText(ctx, id);
    messageId = queueMessage(ctx, { channel: "email", recipient: to, subject, body, purpose: "supplier_claim", referenceId: id }).id;
  }
  ctx.db.update("supplier_claims", id, { status: "sent", sent_at: new Date().toISOString() });
  audit(ctx, employeeId, "supplier_claim_sent", "supplier_claim", id, { to: to ?? null });
  return { ...getClaim(ctx, id), messageId };
}

export function resolveClaim(ctx: Ctx, id: string, input: { status: "credited" | "rejected" | "closed"; creditNoteNumber?: string | null; creditedAmount?: number | null; notes?: string | null }, employeeId: string) {
  const c = ctx.db.byId<{ status: string; amount: number }>("supplier_claims", id);
  if (!c) throw notFound("claim");
  if (input.status === "credited" && input.creditedAmount == null) throw badRequest("Credited amount required");
  ctx.db.update("supplier_claims", id, {
    status: input.status, credit_note_number: input.creditNoteNumber ?? null, credited_amount: input.creditedAmount ?? null,
    notes: input.notes ?? undefined, resolved_at: new Date().toISOString(),
  });
  audit(ctx, employeeId, "supplier_claim_resolved", "supplier_claim", id, input);
  return getClaim(ctx, id);
}

/** Supplier quality: deliveries, share with differences, temperature failures, claims and credits. */
export function supplierScorecard(ctx: Ctx, from: string, to: string) {
  return ctx.db.all(
    `SELECT s.id, s.name,
            COUNT(g.id) AS deliveries,
            SUM(CASE WHEN json_array_length(g.discrepancies_json) > 0 THEN 1 ELSE 0 END) AS with_differences,
            (SELECT COUNT(*) FROM goods_receipt_lines gl JOIN goods_receipts g2 ON g2.id = gl.receipt_id WHERE g2.supplier_id = s.id AND g2.status = 'completed' AND g2.completed_at >= ? AND g2.completed_at < ? AND gl.temperature_status IN ('low', 'high')) AS temperature_issues,
            (SELECT COALESCE(SUM(amount), 0) FROM supplier_claims c WHERE c.supplier_id = s.id AND c.created_at >= ? AND c.created_at < ?) AS claimed,
            (SELECT COALESCE(SUM(credited_amount), 0) FROM supplier_claims c WHERE c.supplier_id = s.id AND c.created_at >= ? AND c.created_at < ?) AS credited,
            (SELECT COALESCE(SUM(amount), 0) FROM supplier_claims c WHERE c.supplier_id = s.id AND c.status IN ('draft', 'sent')) AS open_claims
       FROM suppliers s JOIN goods_receipts g ON g.supplier_id = s.id AND g.status = 'completed' AND g.completed_at >= ? AND g.completed_at < ?
      GROUP BY s.id ORDER BY with_differences DESC, s.name`,
    from, to, from, to, from, to, from, to,
  );
}
