import { addDays, forecastRange, forecastReorder } from "@payrio/core";
import type { Ctx } from "../context.js";
import { notFound } from "../errors.js";
import { formatMoney } from "@payrio/core";
import { createPurchaseOrder, getPurchaseOrder, setPurchaseOrderStatus, stockLevels } from "./inventory.js";
import { queueMessage } from "./messaging.js";

/**
 * Automatic reordering: forecast consumption per stock item from the same weekdays of the
 * last weeks (sales, recipe usage and waste), cover the supplier's lead time plus the order
 * cycle with a safety margin, round to pack sizes and create (and optionally send) purchase
 * orders per supplier.
 */

export interface ReorderSettings {
  /** Weeks of history for the forecast */
  lookbackWeeks: number;
  /** Days until the next order (order cycle) covered on top of the lead time */
  coverageDays: number;
  safetyPercent: number;
  /** Run every day at `runAt` (location time) */
  autoRun: boolean;
  /** Send the created orders to the supplier by e-mail right away */
  autoSend: boolean;
  runAt: string;
  /** Buy every item from the cheapest supplier instead of the default supplier */
  preferCheapest: boolean;
}

export const DEFAULT_REORDER: ReorderSettings = { lookbackWeeks: 4, coverageDays: 2, safetyPercent: 20, autoRun: false, autoSend: false, runAt: "06:00", preferCheapest: false };
export const reorderSettings = (ctx: Ctx): ReorderSettings => ({ ...DEFAULT_REORDER, ...ctx.db.getSetting<Partial<ReorderSettings>>("reordering", {}) });

/** Daily consumption (positive numbers) of a product at a location. */
function dailyUsage(ctx: Ctx, productId: string, locationId: string, since: string) {
  return ctx.db.all<{ date: string; value: number }>(
    `SELECT substr(created_at, 1, 10) AS date, -SUM(quantity) AS value FROM stock_movements
      WHERE product_id = ? AND location_id = ? AND type IN ('sale', 'production', 'waste') AND created_at >= ?
      GROUP BY substr(created_at, 1, 10)`,
    productId, locationId, since,
  );
}

interface SupplierChoice {
  supplier_id: string;
  supplier_name: string;
  email: string | null;
  lead_time_days: number;
  min_order_value: number;
  cost: number;
  pack_size: number;
  supplier_sku: string | null;
}

function supplierOptions(ctx: Ctx, productId: string, defaultSupplierId: string | null): SupplierChoice[] {
  const rows = ctx.db.all<SupplierChoice>(
    `SELECT s.id AS supplier_id, s.name AS supplier_name, s.email, COALESCE(s.lead_time_days, 2) AS lead_time_days, COALESCE(s.min_order_value, 0) AS min_order_value,
            COALESCE(sp.cost, p.cost) AS cost, COALESCE(sp.pack_size, 1) AS pack_size, sp.supplier_sku
       FROM suppliers s JOIN products p ON p.id = ?
       LEFT JOIN supplier_products sp ON sp.supplier_id = s.id AND sp.product_id = p.id
      WHERE s.active = 1 AND (s.id = ? OR sp.product_id IS NOT NULL)
      ORDER BY CASE WHEN s.id = ? THEN 0 ELSE 1 END, COALESCE(sp.cost, p.cost)`,
    productId, defaultSupplierId, defaultSupplierId,
  );
  return rows;
}

/** Order proposals per supplier with the forecast behind every line. */
export function reorderSuggestions(ctx: Ctx, locationId: string, today = new Date().toISOString().slice(0, 10)) {
  const s = reorderSettings(ctx);
  const since = addDays(today, -7 * s.lookbackWeeks);
  const bySupplier = new Map<string, { supplierId: string; supplierName: string; email: string | null; leadTimeDays: number; minOrderValue: number; lines: unknown[]; total: number }>();
  const withoutSupplier: unknown[] = [];
  let savings = 0;
  for (const r of stockLevels(ctx, locationId)) {
    const options = supplierOptions(ctx, r.product_id, r.default_supplier_id);
    const cheapest = [...options].sort((a, b) => a.cost / a.pack_size - b.cost / b.pack_size || a.cost - b.cost)[0];
    const sup = s.preferCheapest ? cheapest : options[0];
    const horizon = (sup?.lead_time_days ?? 2) + s.coverageDays;
    const history = dailyUsage(ctx, r.product_id, locationId, since);
    const forecastUsage = Number(forecastRange(history, today, horizon, { weeks: s.lookbackWeeks, observedSince: history.length ? since : undefined }).toFixed(3));
    const perDay = horizon ? forecastUsage / horizon : 0;
    const shelfLife = ctx.db.get<{ shelf_life_days: number | null }>("SELECT shelf_life_days FROM products WHERE id = ?", r.product_id)?.shelf_life_days ?? null;
    const result = forecastReorder({
      onHand: r.on_hand, onOrder: r.on_order, forecastUsage, safetyPercent: s.safetyPercent,
      reorderPoint: r.reorder_point || undefined, maxStock: r.max_stock ?? undefined, packSize: sup?.pack_size,
      maxUsable: shelfLife && perDay > 0 ? perDay * shelfLife : undefined,
    });
    if (result.quantity <= 0) continue;
    // price comparison: what the same quantity costs at the cheapest supplier
    const unitCost = sup?.cost ?? r.avg_cost;
    const cheaper = cheapest && sup && cheapest.supplier_id !== sup.supplier_id && cheapest.cost < unitCost ? { supplierId: cheapest.supplier_id, supplierName: cheapest.supplier_name, unitCost: cheapest.cost, saving: Math.round(result.quantity * (unitCost - cheapest.cost)) } : null;
    if (cheaper) savings += cheaper.saving;
    const line = {
      productId: r.product_id, name: r.name, unit: r.unit, onHand: r.on_hand, onOrder: r.on_order, reorderPoint: r.reorder_point,
      forecastUsage, dailyUsage: Number(perDay.toFixed(3)), horizonDays: horizon, shelfLifeDays: shelfLife, cappedByShelfLife: !!result.cappedByShelfLife,
      quantity: result.quantity, reason: result.reason, unitCost, packSize: sup?.pack_size ?? 1, supplierSku: sup?.supplier_sku ?? null,
      daysLeft: perDay > 0 ? Math.round((r.on_hand / perDay) * 10) / 10 : null,
      cheaper, alternatives: options.length,
    };
    if (!sup) {
      withoutSupplier.push(line);
      continue;
    }
    const g = bySupplier.get(sup.supplier_id) ?? { supplierId: sup.supplier_id, supplierName: sup.supplier_name, email: sup.email, leadTimeDays: sup.lead_time_days, minOrderValue: sup.min_order_value, lines: [], total: 0 };
    g.lines.push(line);
    g.total += Math.round(line.quantity * line.unitCost);
    bySupplier.set(sup.supplier_id, g);
  }
  const suppliers = [...bySupplier.values()].map((g) => ({ ...g, belowMinimum: g.minOrderValue > 0 && g.total < g.minOrderValue }));
  return { settings: s, suppliers, withoutSupplier, total: suppliers.reduce((a, g) => a + g.total, 0), possibleSavings: savings };
}

/** Creates purchase orders from the suggestions; `send` marks them ordered and e-mails the supplier. */
export function runReorder(ctx: Ctx, locationId: string, opts: { send?: boolean; supplierIds?: string[]; employeeId?: string } = {}) {
  const sug = reorderSuggestions(ctx, locationId);
  const created = [];
  for (const g of sug.suppliers) {
    if (opts.supplierIds && !opts.supplierIds.includes(g.supplierId)) continue;
    const lines = (g.lines as { productId: string; quantity: number; unitCost: number }[]).map((l) => ({ productId: l.productId, quantity: l.quantity, unitCost: l.unitCost }));
    const po = createPurchaseOrder(ctx, { supplierId: g.supplierId, locationId, lines, notes: "Automatic reorder (forecast)" }, opts.employeeId) as unknown as { id: string };
    if (opts.send) sendPurchaseOrder(ctx, po.id);
    created.push(getPurchaseOrder(ctx, po.id));
  }
  return created;
}

/** Marks a draft purchase order as ordered and e-mails it to the supplier (if an address is known). */
export function sendPurchaseOrder(ctx: Ctx, id: string) {
  const po = getPurchaseOrder(ctx, id) as unknown as { status: string; number: string; supplier_id: string; location_name: string; lines: { name: string; quantity: number; unit_cost: number; supplier_sku?: string | null; product_id: string }[]; total: number };
  if (po.status === "draft") setPurchaseOrderStatus(ctx, id, "ordered");
  const supplier = ctx.db.byId<{ name: string; email: string | null; customer_number: string | null }>("suppliers", po.supplier_id);
  if (!supplier) throw notFound("supplier");
  if (!supplier.email) return { emailed: false };
  const company = ctx.db.getSetting<{ name?: string }>("company", {});
  const loc = po.location_name;
  const rows = po.lines.map((l) => {
    const sku = ctx.db.get<{ supplier_sku: string | null }>("SELECT supplier_sku FROM supplier_products WHERE supplier_id = ? AND product_id = ?", po.supplier_id, l.product_id)?.supplier_sku;
    return `${String(l.quantity).padStart(6)} × ${l.name}${sku ? ` (Art.-Nr. ${sku})` : ""}`;
  });
  queueMessage(ctx, {
    channel: "email",
    recipient: supplier.email,
    subject: `Bestellung ${po.number} – ${company.name ?? "Payrio"}`,
    body: [
      `Guten Tag,`,
      ``,
      `bitte liefern Sie folgende Artikel an ${loc}${supplier.customer_number ? ` (Kundennummer ${supplier.customer_number})` : ""}:`,
      ``,
      ...rows,
      ``,
      `Bestellwert (netto, Richtwert): ${formatMoney(po.total)}`,
      ``,
      `Vielen Dank!`,
      company.name ?? "",
    ].join("\n"),
    purpose: "purchase_order",
    referenceId: id,
  });
  return { emailed: true };
}

/** Background job: daily automatic reorder at the configured time. */
export function autoReorderJob(ctx: Ctx, now = new Date()) {
  const s = reorderSettings(ctx);
  if (!s.autoRun) return 0;
  let runs = 0;
  for (const loc of ctx.db.all<{ id: string; timezone: string }>("SELECT id, timezone FROM locations WHERE active = 1")) {
    const localTime = now.toLocaleTimeString("en-GB", { timeZone: loc.timezone || "Europe/Berlin", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const localDate = now.toLocaleDateString("sv-SE", { timeZone: loc.timezone || "Europe/Berlin" });
    if (localTime < s.runAt) continue;
    const key = `reorder_last_run:${loc.id}`;
    if (ctx.db.getSetting<string | null>(key, null) === localDate) continue;
    ctx.db.setSetting(key, localDate);
    runs += runReorder(ctx, loc.id, { send: s.autoSend }).length;
  }
  return runs;
}
