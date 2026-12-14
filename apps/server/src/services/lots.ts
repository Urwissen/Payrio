import type { Ctx } from "../context.js";
import { conflict, notFound } from "../errors.js";
import { moveStock, type MoveInput } from "./inventory.js";

/**
 * Lots and best-before dates for products with `track_lots`.
 *
 * Every stock increase creates a lot (with the lot number and best-before date from the
 * goods receipt, if given); every decrease consumes the lot that expires first (FEFO,
 * lots without a date last). Consumptions are kept per sale for recalls.
 */
export function bookLots(ctx: Ctx, m: MoveInput, delta: number) {
  const { db } = ctx;
  if (!delta || m.skipLots) return;
  const product = db.byId<{ track_lots: boolean }>("products", m.productId);
  if (!product?.track_lots) return;
  if (delta > 0) {
    const supplierId = m.referenceType === "purchase_order" && m.referenceId ? (db.byId<{ supplier_id: string }>("purchase_orders", m.referenceId)?.supplier_id ?? null) : null;
    db.insert("stock_lots", {
      product_id: m.productId,
      location_id: m.locationId,
      lot_number: m.lotNumber ?? null,
      best_before: m.bestBefore ?? null,
      received_quantity: delta,
      quantity: delta,
      supplier_id: supplierId,
      source_type: m.referenceType ?? m.type,
      source_id: m.referenceId ?? null,
    });
    return;
  }
  let need = -delta;
  const lots = db.all<{ id: string; quantity: number }>(
    "SELECT id, quantity FROM stock_lots WHERE product_id = ? AND location_id = ? AND quantity > 0 ORDER BY best_before IS NULL, best_before, received_at",
    m.productId,
    m.locationId,
  );
  for (const lot of lots) {
    if (need <= 0) break;
    const take = Math.min(lot.quantity, need);
    const rest = Number((lot.quantity - take).toFixed(4));
    db.run("UPDATE stock_lots SET quantity = ?, closed_at = CASE WHEN ? <= 0 THEN ? ELSE NULL END WHERE id = ?", rest, rest, new Date().toISOString(), lot.id);
    db.insert("lot_consumptions", { lot_id: lot.id, quantity: take, ref_type: m.referenceType ?? m.type, ref_id: m.referenceId ?? null });
    need = Number((need - take).toFixed(4));
  }
}

export interface LotRow {
  id: string;
  product_id: string;
  product_name: string;
  location_id: string;
  lot_number: string | null;
  best_before: string | null;
  quantity: number;
  received_quantity: number;
  received_at: string;
  unit: string;
  avg_cost: number;
  days_left: number | null;
}

/** Open lots, optionally only those expiring within `days` (expired ones included). */
export function listLots(ctx: Ctx, f: { locationId?: string; productId?: string; expiringDays?: number; q?: string }) {
  const today = new Date().toISOString().slice(0, 10);
  const rows = ctx.db.all<LotRow>(
    `SELECT l.*, p.name AS product_name, p.unit, COALESCE(il.avg_cost, p.cost) AS avg_cost,
       CASE WHEN l.best_before IS NULL THEN NULL ELSE CAST(julianday(l.best_before) - julianday(?) AS INTEGER) END AS days_left
     FROM stock_lots l JOIN products p ON p.id = l.product_id
     LEFT JOIN inventory_levels il ON il.product_id = l.product_id AND il.location_id = l.location_id
     WHERE l.quantity > 0 AND (? IS NULL OR l.location_id = ?) AND (? IS NULL OR l.product_id = ?)
       AND (? IS NULL OR (l.best_before IS NOT NULL AND l.best_before <= date(?, '+' || ? || ' days')))
       AND (? IS NULL OR l.lot_number LIKE ? OR p.name LIKE ?)
     ORDER BY l.best_before IS NULL, l.best_before, p.name LIMIT 1000`,
    today,
    f.locationId ?? null, f.locationId ?? null,
    f.productId ?? null, f.productId ?? null,
    f.expiringDays ?? null, today, f.expiringDays ?? 0,
    f.q ?? null, `%${f.q ?? ""}%`, `%${f.q ?? ""}%`,
  );
  return rows.map((r) => ({ ...r, value: Math.round(r.quantity * r.avg_cost), status: r.days_left == null ? "ok" : r.days_left < 0 ? "expired" : r.days_left <= 2 ? "critical" : r.days_left <= 7 ? "soon" : "ok" }));
}

/** Books the rest of a lot as waste (expired or recalled goods). */
export function writeOffLot(ctx: Ctx, id: string, reason: string, employeeId?: string) {
  const lot = ctx.db.byId<{ id: string; product_id: string; location_id: string; quantity: number; lot_number: string | null }>("stock_lots", id);
  if (!lot) throw notFound("lot");
  if (lot.quantity <= 0) throw conflict("Lot is empty");
  return ctx.db.tx(() => {
    // consume exactly this lot, not the FEFO order
    const qty = lot.quantity;
    ctx.db.run("UPDATE stock_lots SET quantity = 0, closed_at = ? WHERE id = ?", new Date().toISOString(), id);
    ctx.db.insert("lot_consumptions", { lot_id: id, quantity: qty, ref_type: "waste", ref_id: null });
    moveStock(ctx, { productId: lot.product_id, locationId: lot.location_id, type: "waste", quantity: qty, reason, employeeId, note: lot.lot_number ? `Lot ${lot.lot_number}` : "Lot write-off", referenceType: "lot", referenceId: id, skipLots: true });
    return { written_off: qty };
  });
}

/** Recall: where a lot number came from and which sales used it. */
export function traceLot(ctx: Ctx, lotNumber: string) {
  const lots = ctx.db.all<{ id: string; product_id: string; product_name: string; location_id: string; best_before: string | null; received_quantity: number; quantity: number; received_at: string; supplier_id: string | null; supplier_name: string | null; source_id: string | null }>(
    "SELECT l.*, p.name AS product_name, s.name AS supplier_name FROM stock_lots l JOIN products p ON p.id = l.product_id LEFT JOIN suppliers s ON s.id = l.supplier_id WHERE l.lot_number = ? ORDER BY l.received_at",
    lotNumber,
  );
  return lots.map((l) => {
    const uses = ctx.db.all<{ quantity: number; ref_type: string; ref_id: string | null; created_at: string; order_number: number | null; customer_id: string | null }>(
      "SELECT c.quantity, c.ref_type, c.ref_id, c.created_at, o.number AS order_number, o.customer_id FROM lot_consumptions c LEFT JOIN orders o ON c.ref_type = 'order' AND o.id = c.ref_id WHERE c.lot_id = ? ORDER BY c.created_at",
      l.id,
    );
    return { ...l, uses, sold: uses.filter((u) => u.ref_type === "order").reduce((s, u) => s + u.quantity, 0), customers: [...new Set(uses.map((u) => u.customer_id).filter(Boolean))] };
  });
}
