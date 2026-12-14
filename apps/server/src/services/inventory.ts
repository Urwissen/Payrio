import { countVariance, movingAverageCost, recipeConsumption, reorderSuggestion, signedQuantity, StockMovementType } from "@payrio/core";
import type { Ctx } from "../context.js";
import { badRequest, conflict, notFound } from "../errors.js";
import { checkCostChange } from "./foodcost.js";
import { bookLots } from "./lots.js";

export interface MoveInput {
  productId: string;
  locationId: string;
  type: StockMovementType;
  quantity: number;
  unitCost?: number;
  referenceType?: string;
  referenceId?: string;
  employeeId?: string;
  note?: string;
  /** Waste reason (spoiled, breakage, …) */
  reason?: string;
  /** Lot number and best-before date of received goods (products with lot tracking) */
  lotNumber?: string | null;
  bestBefore?: string | null;
  /** The caller books the lots itself */
  skipLots?: boolean;
}

/** Books a stock movement and updates the stock level (and average cost on receipts). */
export function moveStock(ctx: Ctx, m: MoveInput) {
  const { db } = ctx;
  return db.tx(() => {
    db.run("INSERT OR IGNORE INTO inventory_levels (product_id, location_id, on_hand, avg_cost) SELECT id, ?, 0, cost FROM products WHERE id = ?", m.locationId, m.productId);
    const level = db.get<{ on_hand: number; avg_cost: number }>("SELECT on_hand, avg_cost FROM inventory_levels WHERE product_id = ? AND location_id = ?", m.productId, m.locationId);
    if (!level) throw notFound("product");
    const delta = signedQuantity(m.type, m.quantity);
    let avg = level.avg_cost;
    if ((m.type === "receipt" || m.type === "transfer_in") && m.unitCost != null) avg = movingAverageCost(level.on_hand, level.avg_cost, Math.abs(m.quantity), m.unitCost);
    db.run("UPDATE inventory_levels SET on_hand = round(on_hand + ?, 4), avg_cost = ? WHERE product_id = ? AND location_id = ?", delta, avg, m.productId, m.locationId);
    db.insert("stock_movements", {
      product_id: m.productId, location_id: m.locationId, type: m.type, quantity: delta, unit_cost: m.unitCost ?? level.avg_cost,
      reference_type: m.referenceType, reference_id: m.referenceId, employee_id: m.employeeId, note: m.note, reason: m.reason ?? null,
    });
    bookLots(ctx, m, delta);
    ctx.events.domain("stock.changed", { productId: m.productId, locationId: m.locationId, onHand: level.on_hand + delta, type: m.type });
    return { onHand: level.on_hand + delta, avgCost: avg };
  });
}

/**
 * Deducts stock for a sold quantity: tracked products directly, recipe products via their
 * ingredients (sub-recipes are resolved down to stock items), combos via their components,
 * and modifiers linked to products. `waste` books the ingredients of a discarded dish as waste.
 */
export function consumeForSale(ctx: Ctx, productId: string, locationId: string, quantity: number, modifierProductIds: string[], ref: { type: string; id: string }, type: StockMovementType = "sale", extra: { reason?: string; employeeId?: string; note?: string } = {}) {
  const { db } = ctx;
  const product = db.byId<{ id: string; track_stock: boolean; kind: string }>("products", productId);
  if (!product) return;
  const book = (id: string, t: StockMovementType, q: number) => moveStock(ctx, { productId: id, locationId, type: t, quantity: q, referenceType: ref.type, referenceId: ref.id, reason: extra.reason, employeeId: extra.employeeId, note: extra.note });
  if (product.track_stock) book(productId, type, quantity);
  else {
    const ingredientType: StockMovementType = type === "sale" ? "production" : type;
    for (const i of recipeConsumption(recipeLines(ctx, productId), quantity)) {
      const comp = db.byId<{ track_stock: boolean }>("products", i.ingredientId);
      if (comp?.track_stock) book(i.ingredientId, ingredientType, i.quantity);
      else if (comp && recipeLines(ctx, i.ingredientId).length) consumeForSale(ctx, i.ingredientId, locationId, i.quantity, [], ref, ingredientType === "production" ? "sale" : ingredientType, extra);
    }
  }
  for (const mp of modifierProductIds) consumeForSale(ctx, mp, locationId, quantity, [], ref, type, extra);
}

/** Recipe and combo lines of a product. */
export function recipeLines(ctx: Ctx, productId: string) {
  return ctx.db
    .all<{ component_id: string; quantity: number; waste_percent: number }>("SELECT component_id, quantity, waste_percent FROM product_components WHERE product_id = ?", productId)
    .map((c) => ({ ingredientId: c.component_id, componentId: c.component_id, quantity: c.quantity, wastePercent: c.waste_percent }));
}

export function stockLevels(ctx: Ctx, locationId?: string, opts: { lowOnly?: boolean; q?: string } = {}) {
  const params: unknown[] = [];
  let where = "p.active = 1 AND p.track_stock = 1";
  if (locationId) {
    where += " AND l.id = ?";
    params.push(locationId);
  }
  if (opts.q) {
    where += " AND (p.name LIKE ? OR p.sku LIKE ? OR p.barcode LIKE ?)";
    params.push(`%${opts.q}%`, `%${opts.q}%`, `%${opts.q}%`);
  }
  const rows = ctx.db.all<{
    product_id: string; name: string; sku: string; barcode: string; unit: string; location_id: string; location_name: string;
    on_hand: number; avg_cost: number; reorder_point: number; reorder_quantity: number | null; max_stock: number | null; on_order: number; bin_location: string | null; default_supplier_id: string | null;
  }>(
    `SELECT p.id AS product_id, p.name, p.sku, p.barcode, p.unit, p.default_supplier_id, l.id AS location_id, l.name AS location_name,
            COALESCE(il.on_hand, 0) AS on_hand, COALESCE(il.avg_cost, p.cost) AS avg_cost, il.bin_location,
            COALESCE(il.reorder_point, p.reorder_point, 0) AS reorder_point, p.reorder_quantity, p.max_stock,
            COALESCE((SELECT SUM(pol.quantity - pol.received_quantity) FROM purchase_order_lines pol JOIN purchase_orders po ON po.id = pol.purchase_order_id
                      WHERE pol.product_id = p.id AND po.location_id = l.id AND po.status IN ('ordered', 'partially_received')), 0) AS on_order
       FROM products p CROSS JOIN locations l
       LEFT JOIN inventory_levels il ON il.product_id = p.id AND il.location_id = l.id
      WHERE ${where} AND l.active = 1
      ORDER BY p.name, l.name`,
    ...params,
  );
  const enriched = rows.map((r) => ({
    ...r,
    value: Math.round(r.on_hand * r.avg_cost),
    suggested_order: reorderSuggestion({ onHand: r.on_hand, onOrder: r.on_order, reorderPoint: r.reorder_point, reorderQuantity: r.reorder_quantity ?? undefined, maxStock: r.max_stock ?? undefined }),
    low: r.on_hand + r.on_order <= r.reorder_point,
  }));
  return opts.lowOnly ? enriched.filter((r) => r.low) : enriched;
}

// ---------------------------------------------------------------------------
// Purchase orders
// ---------------------------------------------------------------------------

export function createPurchaseOrder(ctx: Ctx, data: { supplierId: string; locationId: string; expectedAt?: string; notes?: string; lines: { productId: string; quantity: number; unitCost?: number }[] }, employeeId?: string) {
  const { db } = ctx;
  return db.tx(() => {
    const number = `PO-${String(db.nextNumber("purchase_order")).padStart(5, "0")}`;
    const po = db.insert<{ id: string }>("purchase_orders", { number, supplier_id: data.supplierId, location_id: data.locationId, expected_at: data.expectedAt, notes: data.notes, created_by: employeeId });
    for (const l of data.lines) {
      const sp = db.get<{ cost: number }>("SELECT cost FROM supplier_products WHERE supplier_id = ? AND product_id = ?", data.supplierId, l.productId);
      const p = db.byId<{ cost: number }>("products", l.productId);
      if (!p) throw notFound(`product ${l.productId}`);
      db.insert("purchase_order_lines", { purchase_order_id: po.id, product_id: l.productId, quantity: l.quantity, unit_cost: l.unitCost ?? sp?.cost ?? p.cost });
    }
    return getPurchaseOrder(ctx, po.id);
  });
}

/** Creates draft purchase orders per supplier for all products below their reorder point. */
export function autoReorder(ctx: Ctx, locationId: string, employeeId?: string) {
  const low = stockLevels(ctx, locationId, { lowOnly: true }).filter((r) => r.suggested_order > 0 && r.default_supplier_id);
  const bySupplier = new Map<string, { productId: string; quantity: number }[]>();
  for (const r of low) {
    const list = bySupplier.get(r.default_supplier_id!) ?? [];
    const pack = ctx.db.get<{ pack_size: number }>("SELECT pack_size FROM supplier_products WHERE supplier_id = ? AND product_id = ?", r.default_supplier_id, r.product_id)?.pack_size ?? 1;
    list.push({ productId: r.product_id, quantity: Math.ceil(r.suggested_order / pack) * pack });
    bySupplier.set(r.default_supplier_id!, list);
  }
  return [...bySupplier.entries()].map(([supplierId, lines]) => createPurchaseOrder(ctx, { supplierId, locationId, lines, notes: "Automatic reorder" }, employeeId));
}

export function getPurchaseOrder(ctx: Ctx, id: string) {
  const po = ctx.db.get<Record<string, unknown>>("SELECT po.*, s.name AS supplier_name, l.name AS location_name FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN locations l ON l.id = po.location_id WHERE po.id = ?", id);
  if (!po) throw notFound("purchase order");
  const lines = ctx.db.all<{ quantity: number; unit_cost: number }>("SELECT pol.*, p.name, p.sku, p.barcode, p.serial_tracking, p.track_lots, p.shelf_life_days FROM purchase_order_lines pol JOIN products p ON p.id = pol.product_id WHERE pol.purchase_order_id = ?", id);
  return { ...po, lines, total: lines.reduce((a, l) => a + Math.round(l.quantity * l.unit_cost), 0) };
}

export function setPurchaseOrderStatus(ctx: Ctx, id: string, status: "ordered" | "cancelled") {
  const po = ctx.db.byId<{ status: string }>("purchase_orders", id);
  if (!po) throw notFound("purchase order");
  if (status === "ordered" && po.status !== "draft") throw conflict("Only draft purchase orders can be sent");
  if (status === "cancelled" && ["received", "cancelled"].includes(po.status)) throw conflict("Purchase order can no longer be cancelled");
  ctx.db.update("purchase_orders", id, { status, ordered_at: status === "ordered" ? new Date().toISOString() : undefined });
  return getPurchaseOrder(ctx, id);
}

/** Goods receipt, possibly partial. Serial-tracked products need one serial per unit. */
export function receivePurchaseOrder(ctx: Ctx, id: string, lines: { lineId: string; quantity: number; unitCost?: number; serials?: string[]; lotNumber?: string | null; bestBefore?: string | null }[], employeeId?: string) {
  const { db } = ctx;
  return db.tx(() => {
    const po = db.byId<{ status: string; location_id: string; supplier_id: string }>("purchase_orders", id);
    if (!po) throw notFound("purchase order");
    if (!["ordered", "partially_received"].includes(po.status)) throw conflict("Purchase order is not open for receiving");
    for (const r of lines) {
      const line = db.get<{ id: string; product_id: string; quantity: number; received_quantity: number; unit_cost: number }>("SELECT * FROM purchase_order_lines WHERE id = ? AND purchase_order_id = ?", r.lineId, id);
      if (!line) throw notFound(`purchase order line ${r.lineId}`);
      if (r.quantity <= 0) continue;
      const product = db.byId<{ serial_tracking: boolean }>("products", line.product_id)!;
      if (product.serial_tracking) {
        if (!r.serials || r.serials.length !== r.quantity) throw badRequest(`Line ${r.lineId}: ${r.quantity} serial numbers required`);
        for (const serial of r.serials) {
          db.insert("serial_numbers", { product_id: line.product_id, serial, location_id: po.location_id, status: "in_stock", purchase_order_id: id, received_at: new Date().toISOString() });
        }
      }
      const cost = r.unitCost ?? line.unit_cost;
      moveStock(ctx, { productId: line.product_id, locationId: po.location_id, type: "receipt", quantity: r.quantity, unitCost: cost, referenceType: "purchase_order", referenceId: id, employeeId, lotNumber: r.lotNumber, bestBefore: r.bestBefore });
      db.run("UPDATE purchase_order_lines SET received_quantity = received_quantity + ?, unit_cost = ? WHERE id = ?", r.quantity, cost, r.lineId);
      db.run("INSERT INTO supplier_products (supplier_id, product_id, cost) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET cost = excluded.cost", po.supplier_id, line.product_id, cost);
      const before = db.byId<{ cost: number }>("products", line.product_id)!.cost;
      db.run("UPDATE products SET cost = ? WHERE id = ?", cost, line.product_id);
      if (before !== cost) checkCostChange(ctx, line.product_id, before, cost, `purchase_order:${id}`);
    }
    const open = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM purchase_order_lines WHERE purchase_order_id = ? AND received_quantity < quantity", id)!.n;
    db.update("purchase_orders", id, { status: open ? "partially_received" : "received", received_at: open ? undefined : new Date().toISOString() });
    return getPurchaseOrder(ctx, id);
  });
}

// ---------------------------------------------------------------------------
// Transfers between locations
// ---------------------------------------------------------------------------

export function createTransfer(ctx: Ctx, data: { fromLocationId: string; toLocationId: string; notes?: string; lines: { productId: string; quantity: number }[] }, employeeId?: string) {
  if (data.fromLocationId === data.toLocationId) throw badRequest("Source and target location must differ");
  const { db } = ctx;
  return db.tx(() => {
    const number = `TR-${String(db.nextNumber("transfer")).padStart(5, "0")}`;
    const t = db.insert<{ id: string }>("stock_transfers", { number, from_location_id: data.fromLocationId, to_location_id: data.toLocationId, notes: data.notes, created_by: employeeId });
    for (const l of data.lines) db.insert("stock_transfer_lines", { transfer_id: t.id, product_id: l.productId, quantity: l.quantity });
    return getTransfer(ctx, t.id);
  });
}

export function getTransfer(ctx: Ctx, id: string) {
  const t = ctx.db.get<Record<string, unknown>>(
    "SELECT t.*, lf.name AS from_location_name, lt.name AS to_location_name FROM stock_transfers t JOIN locations lf ON lf.id = t.from_location_id JOIN locations lt ON lt.id = t.to_location_id WHERE t.id = ?",
    id,
  );
  if (!t) throw notFound("transfer");
  const lines = ctx.db.all("SELECT tl.*, p.name, p.sku FROM stock_transfer_lines tl JOIN products p ON p.id = tl.product_id WHERE tl.transfer_id = ?", id);
  return { ...t, lines };
}

export function sendTransfer(ctx: Ctx, id: string, employeeId?: string) {
  const { db } = ctx;
  return db.tx(() => {
    const t = db.byId<{ status: string; from_location_id: string }>("stock_transfers", id);
    if (!t) throw notFound("transfer");
    if (t.status !== "draft") throw conflict("Transfer was already sent");
    for (const l of db.all<{ product_id: string; quantity: number }>("SELECT * FROM stock_transfer_lines WHERE transfer_id = ?", id)) {
      moveStock(ctx, { productId: l.product_id, locationId: t.from_location_id, type: "transfer_out", quantity: l.quantity, referenceType: "transfer", referenceId: id, employeeId });
    }
    db.update("stock_transfers", id, { status: "in_transit", sent_at: new Date().toISOString() });
    return getTransfer(ctx, id);
  });
}

export function receiveTransfer(ctx: Ctx, id: string, received: { lineId: string; quantity: number }[] = [], employeeId?: string) {
  const { db } = ctx;
  return db.tx(() => {
    const t = db.byId<{ status: string; from_location_id: string; to_location_id: string }>("stock_transfers", id);
    if (!t) throw notFound("transfer");
    if (t.status !== "in_transit") throw conflict("Transfer is not in transit");
    for (const l of db.all<{ id: string; product_id: string; quantity: number }>("SELECT * FROM stock_transfer_lines WHERE transfer_id = ?", id)) {
      const qty = received.find((r) => r.lineId === l.id)?.quantity ?? l.quantity;
      const cost = db.get<{ avg_cost: number }>("SELECT avg_cost FROM inventory_levels WHERE product_id = ? AND location_id = ?", l.product_id, t.from_location_id)?.avg_cost;
      moveStock(ctx, { productId: l.product_id, locationId: t.to_location_id, type: "transfer_in", quantity: qty, unitCost: cost, referenceType: "transfer", referenceId: id, employeeId });
      db.run("UPDATE stock_transfer_lines SET received_quantity = ? WHERE id = ?", qty, l.id);
    }
    db.update("stock_transfers", id, { status: "received", received_at: new Date().toISOString() });
    return getTransfer(ctx, id);
  });
}

// ---------------------------------------------------------------------------
// Stock counts
// ---------------------------------------------------------------------------

export function createCount(ctx: Ctx, locationId: string, name?: string, categoryId?: string, employeeId?: string) {
  const { db } = ctx;
  return db.tx(() => {
    const c = db.insert<{ id: string }>("stock_counts", { location_id: locationId, name: name ?? `Count ${new Date().toISOString().slice(0, 10)}`, created_by: employeeId });
    const products = db.all<{ id: string; on_hand: number }>(
      `SELECT p.id, COALESCE(il.on_hand, 0) AS on_hand FROM products p LEFT JOIN inventory_levels il ON il.product_id = p.id AND il.location_id = ?
        WHERE p.active = 1 AND p.track_stock = 1 ${categoryId ? "AND p.category_id = ?" : ""}`,
      ...(categoryId ? [locationId, categoryId] : [locationId]),
    );
    for (const p of products) db.insert("stock_count_lines", { count_id: c.id, product_id: p.id, expected: p.on_hand });
    return getCount(ctx, c.id);
  });
}

export function getCount(ctx: Ctx, id: string) {
  const c = ctx.db.byId<Record<string, unknown>>("stock_counts", id);
  if (!c) throw notFound("stock count");
  const lines = ctx.db.all<{ product_id: string; expected: number; counted: number | null; avg_cost: number }>(
    "SELECT scl.*, p.name, p.sku, p.barcode, p.unit, p.full_weight_g, p.empty_weight_g, COALESCE(il.avg_cost, p.cost) AS avg_cost FROM stock_count_lines scl JOIN products p ON p.id = scl.product_id LEFT JOIN inventory_levels il ON il.product_id = p.id AND il.location_id = ? WHERE scl.count_id = ? ORDER BY p.name",
    c.location_id,
    id,
  );
  const variance = countVariance(lines.filter((l) => l.counted != null).map((l) => ({ productId: l.product_id, expected: l.expected, counted: l.counted!, unitCost: l.avg_cost })));
  return { ...c, lines, variance };
}

export function recordCount(ctx: Ctx, id: string, entries: { productId: string; counted: number; mode?: "set" | "add" }[]) {
  const c = ctx.db.byId<{ status: string }>("stock_counts", id);
  if (!c) throw notFound("stock count");
  if (c.status !== "open") throw conflict("Stock count is closed");
  for (const e of entries) {
    const sql = e.mode === "add" ? "UPDATE stock_count_lines SET counted = COALESCE(counted, 0) + ? WHERE count_id = ? AND product_id = ?" : "UPDATE stock_count_lines SET counted = ? WHERE count_id = ? AND product_id = ?";
    const r = ctx.db.run(sql, e.counted, id, e.productId);
    if (r.changes === 0) {
      const level = ctx.db.get<{ on_hand: number }>("SELECT on_hand FROM inventory_levels il JOIN stock_counts sc ON sc.location_id = il.location_id WHERE sc.id = ? AND il.product_id = ?", id, e.productId);
      ctx.db.insert("stock_count_lines", { count_id: id, product_id: e.productId, expected: level?.on_hand ?? 0, counted: e.counted });
    }
  }
  return getCount(ctx, id);
}

export function completeCount(ctx: Ctx, id: string, employeeId?: string) {
  const { db } = ctx;
  return db.tx(() => {
    const c = db.byId<{ status: string; location_id: string }>("stock_counts", id);
    if (!c) throw notFound("stock count");
    if (c.status !== "open") throw conflict("Stock count is closed");
    for (const l of db.all<{ product_id: string; expected: number; counted: number | null }>("SELECT * FROM stock_count_lines WHERE count_id = ? AND counted IS NOT NULL", id)) {
      const current = db.get<{ on_hand: number }>("SELECT on_hand FROM inventory_levels WHERE product_id = ? AND location_id = ?", l.product_id, c.location_id)?.on_hand ?? 0;
      const diff = Number((l.counted! - current).toFixed(4));
      if (diff !== 0) moveStock(ctx, { productId: l.product_id, locationId: c.location_id, type: "count", quantity: diff, referenceType: "stock_count", referenceId: id, employeeId });
    }
    db.update("stock_counts", id, { status: "completed", completed_at: new Date().toISOString() });
    return getCount(ctx, id);
  });
}
