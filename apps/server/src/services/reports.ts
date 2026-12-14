import { labourCost, menuEngineering as classifyMenu, VAT_RATES, VatId } from "@payrio/core";
import type { Ctx } from "../context.js";
import { recipeCost, wasteReport } from "./foodcost.js";
import { haccpLog, teamQuality } from "./quality.js";

export interface ReportFilter {
  from: string;
  to: string;
  locationId?: string;
}

function scope(f: ReportFilter, alias = "o") {
  const where = [`${alias}.status IN ('paid', 'refunded', 'partially_refunded')`, `${alias}.training = 0`, `${alias}.closed_at >= ?`, `${alias}.closed_at < ?`];
  const params: unknown[] = [f.from, f.to];
  if (f.locationId) (where.push(`${alias}.location_id = ?`), params.push(f.locationId));
  return { where: where.join(" AND "), params };
}

/** Headline KPIs: revenue, net, tax, orders, average ticket, guests, tips, discounts, refunds. */
export function salesSummary(ctx: Ctx, f: ReportFilter) {
  const { where, params } = scope(f);
  const s = ctx.db.get<Record<string, number>>(
    `SELECT COUNT(CASE WHEN refund_of IS NULL THEN 1 END) AS orders,
            COALESCE(SUM(total), 0) AS gross,
            COALESCE(SUM(CASE WHEN refund_of IS NOT NULL THEN total END), 0) AS refunds,
            COALESCE(SUM(discount_total), 0) AS discounts,
            COALESCE(SUM(service_charge), 0) AS service_charge,
            COALESCE(SUM(tip), 0) AS tips,
            COALESCE(SUM(CASE WHEN refund_of IS NULL THEN guests END), 0) AS guests
       FROM orders o WHERE ${where}`,
    ...params,
  )!;
  const taxes = ctx.db.all<{ vat_id: number; gross: number; net: number; tax: number }>(
    `SELECT json_extract(t.value, '$.vatId') AS vat_id, SUM(json_extract(t.value, '$.gross')) AS gross, SUM(json_extract(t.value, '$.net')) AS net, SUM(json_extract(t.value, '$.tax')) AS tax
       FROM orders o, json_each(o.taxes_json) t WHERE ${where} GROUP BY 1 ORDER BY 1`,
    ...params,
  );
  const net = taxes.reduce((a, t) => a + t.net, 0);
  const cogs = ctx.db.get<{ c: number }>(
    `SELECT COALESCE(SUM(l.quantity * COALESCE(l.unit_cost, p.cost, 0)), 0) AS c FROM order_lines l JOIN orders o ON o.id = l.order_id LEFT JOIN products p ON p.id = l.product_id WHERE ${where} AND l.status != 'voided'`,
    ...params,
  )!.c;
  return {
    ...s,
    net,
    tax: taxes.reduce((a, t) => a + t.tax, 0),
    average_ticket: s.orders ? Math.round((s.gross - s.refunds) / s.orders) : 0,
    average_per_guest: s.guests ? Math.round((s.gross - s.refunds) / s.guests) : 0,
    cost_of_goods: Math.round(cogs),
    gross_profit: net - Math.round(cogs),
    taxes,
  };
}

export function salesByPeriod(ctx: Ctx, f: ReportFilter, granularity: "hour" | "day" | "week" | "month" | "weekday") {
  const { where, params } = scope(f);
  const fmt = { hour: "%H", day: "%Y-%m-%d", week: "%Y-W%W", month: "%Y-%m", weekday: "%w" }[granularity];
  return ctx.db.all(
    `SELECT strftime('${fmt}', closed_at, 'localtime') AS period, COUNT(CASE WHEN refund_of IS NULL THEN 1 END) AS orders, SUM(total) AS gross, SUM(guests) AS guests
       FROM orders o WHERE ${where} GROUP BY 1 ORDER BY 1`,
    ...params,
  );
}

export function salesByProduct(ctx: Ctx, f: ReportFilter, limit = 100) {
  const { where, params } = scope(f);
  return ctx.db.all(
    `SELECT l.product_id, l.name, c.name AS category, SUM(l.quantity) AS quantity, SUM(l.total) AS gross,
            SUM(l.quantity * COALESCE(p.cost, 0)) AS cost
       FROM order_lines l JOIN orders o ON o.id = l.order_id LEFT JOIN products p ON p.id = l.product_id LEFT JOIN categories c ON c.id = p.category_id
      WHERE ${where} AND l.status != 'voided' GROUP BY l.product_id, l.name ORDER BY gross DESC LIMIT ?`,
    ...params,
    limit,
  );
}

export function salesByCategory(ctx: Ctx, f: ReportFilter) {
  const { where, params } = scope(f);
  return ctx.db.all(
    `SELECT COALESCE(c.name, 'Uncategorised') AS category, SUM(l.quantity) AS quantity, SUM(l.total) AS gross
       FROM order_lines l JOIN orders o ON o.id = l.order_id LEFT JOIN products p ON p.id = l.product_id LEFT JOIN categories c ON c.id = p.category_id
      WHERE ${where} AND l.status != 'voided' GROUP BY 1 ORDER BY gross DESC`,
    ...params,
  );
}

export function salesByEmployee(ctx: Ctx, f: ReportFilter) {
  const { where, params } = scope(f);
  return ctx.db.all(
    `SELECT o.employee_id, COALESCE(e.first_name || ' ' || COALESCE(e.last_name, ''), 'Online') AS employee, COUNT(*) AS orders, SUM(o.total) AS gross, SUM(o.tip) AS tips,
            SUM(o.discount_total) AS discounts, SUM(o.guests) AS guests
       FROM orders o LEFT JOIN employees e ON e.id = o.employee_id WHERE ${where} GROUP BY o.employee_id ORDER BY gross DESC`,
    ...params,
  );
}

export function salesByPaymentMethod(ctx: Ctx, f: ReportFilter) {
  const { where, params } = scope(f);
  return ctx.db.all(
    `SELECT p.method, COUNT(*) AS count, SUM(p.amount) AS amount, SUM(p.tip) AS tips FROM payments p JOIN orders o ON o.id = p.order_id
      WHERE ${where} AND p.status = 'completed' GROUP BY p.method ORDER BY amount DESC`,
    ...params,
  );
}

export function salesByType(ctx: Ctx, f: ReportFilter) {
  const { where, params } = scope(f);
  return ctx.db.all(`SELECT o.type, o.source, COUNT(*) AS orders, SUM(o.total) AS gross FROM orders o WHERE ${where} GROUP BY 1, 2 ORDER BY gross DESC`, ...params);
}

/** Voids, discounts, refunds and price overrides for loss prevention. */
export function exceptions(ctx: Ctx, f: ReportFilter) {
  return ctx.db.all(
    `SELECT a.created_at, a.action, a.entity, a.entity_id, a.data_json, e.first_name AS employee FROM audit_log a LEFT JOIN employees e ON e.id = a.employee_id
      WHERE a.action IN ('void_line', 'order_discount', 'line_discount', 'refund', 'price_override', 'cancel_order', 'cash_movement') AND a.created_at >= ? AND a.created_at < ?
      ORDER BY a.created_at DESC LIMIT 1000`,
    f.from,
    f.to,
  );
}

export function kitchenPerformance(ctx: Ctx, f: ReportFilter) {
  return ctx.db.all(
    `SELECT ks.name AS station, COUNT(*) AS tickets,
            ROUND(AVG((julianday(kt.ready_at) - julianday(kt.created_at)) * 86400)) AS avg_seconds,
            ROUND(MAX((julianday(kt.ready_at) - julianday(kt.created_at)) * 86400)) AS max_seconds
       FROM kitchen_tickets kt LEFT JOIN kitchen_stations ks ON ks.id = kt.station_id JOIN orders o ON o.id = kt.order_id
      WHERE kt.ready_at IS NOT NULL AND kt.created_at >= ? AND kt.created_at < ? ${f.locationId ? "AND o.location_id = ?" : ""}
      GROUP BY kt.station_id`,
    ...(f.locationId ? [f.from, f.to, f.locationId] : [f.from, f.to]),
  );
}

/** Labour cost in relation to net sales. */
export function labourReport(ctx: Ctx, f: ReportFilter) {
  const entries = ctx.db.all<{ clock_in: string; clock_out: string | null; breaks: { start: string; end?: string | null }[]; hourly_wage: number }>(
    `SELECT te.*, e.hourly_wage FROM time_entries te JOIN employees e ON e.id = te.employee_id WHERE te.clock_in >= ? AND te.clock_in < ? ${f.locationId ? "AND te.location_id = ?" : ""}`,
    ...(f.locationId ? [f.from, f.to, f.locationId] : [f.from, f.to]),
  );
  const cost = entries.reduce((a, e) => a + labourCost([{ clockIn: e.clock_in, clockOut: e.clock_out, breaks: e.breaks }], e.hourly_wage), 0);
  const net = salesSummary(ctx, f).net;
  return { labour_cost: cost, net_sales: net, labour_percent: net ? Math.round((cost / net) * 10000) / 100 : 0 };
}

export function inventoryValuation(ctx: Ctx, locationId?: string) {
  return ctx.db.all(
    `SELECT l.name AS location, COUNT(*) AS products, SUM(il.on_hand) AS units, SUM(il.on_hand * il.avg_cost) AS value
       FROM inventory_levels il JOIN locations l ON l.id = il.location_id ${locationId ? "WHERE il.location_id = ?" : ""} GROUP BY il.location_id`,
    ...(locationId ? [locationId] : []),
  );
}

/** ABC analysis: A = top 80 % of revenue, B = next 15 %, C = rest. */
export function abcAnalysis(ctx: Ctx, f: ReportFilter) {
  const rows = salesByProduct(ctx, f, 10_000) as { gross: number }[];
  const total = rows.reduce((a, r) => a + r.gross, 0);
  let cum = 0;
  return rows.map((r) => {
    cum += r.gross;
    const share = total ? cum / total : 0;
    return { ...r, cumulative_share: Math.round(share * 10000) / 100, class: share <= 0.8 ? "A" : share <= 0.95 ? "B" : "C" };
  });
}

/**
 * Menu engineering for dishes sold in the period: units, net revenue, food cost (cost at the
 * time of sale, else the current recipe cost), contribution margin and the star / plowhorse /
 * puzzle / dog classification with a recommendation.
 */
export function menuEngineering(ctx: Ctx, f: ReportFilter) {
  const { where, params } = scope(f);
  const rows = ctx.db.all<{ product_id: string; name: string; category: string | null; quantity: number; gross: number; vat_id: VatId; cost_known: number; cost_sum: number }>(
    `SELECT l.product_id, p.name, c.name AS category, l.vat_id, SUM(l.quantity) AS quantity, SUM(l.total) AS gross,
            SUM(CASE WHEN l.unit_cost IS NOT NULL THEN l.quantity END) AS cost_known, SUM(l.quantity * l.unit_cost) AS cost_sum
       FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN products p ON p.id = l.product_id LEFT JOIN categories c ON c.id = p.category_id
      WHERE ${where} AND o.refund_of IS NULL AND l.status != 'voided' AND p.kind NOT IN ('gift_card', 'service', 'ingredient')
      GROUP BY l.product_id, l.vat_id`,
    ...params,
  );
  const byProduct = new Map<string, { id: string; name: string; category: string | null; sold: number; netRevenue: number; cost: number }>();
  for (const r of rows) {
    const net = Math.round((r.gross * 100) / (100 + (VAT_RATES[r.vat_id] ?? 0)));
    const unknownQty = r.quantity - (r.cost_known ?? 0);
    const cost = (r.cost_sum ?? 0) + (unknownQty > 0 ? unknownQty * recipeCost(ctx, r.product_id, f.locationId) : 0);
    const x = byProduct.get(r.product_id) ?? { id: r.product_id, name: r.name, category: r.category, sold: 0, netRevenue: 0, cost: 0 };
    x.sold += r.quantity;
    x.netRevenue += net;
    x.cost += cost;
    byProduct.set(r.product_id, x);
  }
  const result = classifyMenu([...byProduct.values()].map((x) => ({ ...x, cost: Math.round(x.cost) })));
  const counts = { star: 0, plowhorse: 0, puzzle: 0, dog: 0 };
  for (const i of result.items) counts[i.class]++;
  const netRevenue = result.items.reduce((a, i) => a + i.netRevenue, 0);
  const cost = result.items.reduce((a, i) => a + i.cost, 0);
  return { ...result, counts, netRevenue, cost, foodCostPercent: netRevenue ? Math.round((cost / netRevenue) * 1000) / 10 : 0 };
}

export function topCustomers(ctx: Ctx, f: ReportFilter, limit = 50) {
  const { where, params } = scope(f);
  return ctx.db.all(
    `SELECT c.id, c.customer_number, TRIM(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')) AS name, c.company, COUNT(*) AS orders, SUM(o.total) AS gross, c.loyalty_points
       FROM orders o JOIN customers c ON c.id = o.customer_id WHERE ${where} GROUP BY c.id ORDER BY gross DESC LIMIT ?`,
    ...params,
    limit,
  );
}

export function reservationStats(ctx: Ctx, f: ReportFilter) {
  return ctx.db.all(
    `SELECT status, source, COUNT(*) AS count, SUM(party_size) AS covers FROM reservations WHERE starts_at >= ? AND starts_at < ? ${f.locationId ? "AND location_id = ?" : ""} GROUP BY status, source`,
    ...(f.locationId ? [f.from, f.to, f.locationId] : [f.from, f.to]),
  );
}

export function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(";"), ...rows.map((r) => cols.map((c) => esc(r[c])).join(";"))].join("\n");
}

// ---------------------------------------------------------------------------
// Report registry, drilldown, saved/scheduled reports
// ---------------------------------------------------------------------------

export type ReportParams = Record<string, string | undefined>;

export const REPORTS: Record<string, (ctx: Ctx, f: ReportFilter, q: ReportParams) => unknown> = {
  summary: (ctx, f) => salesSummary(ctx, f),
  period: (ctx, f, q) => salesByPeriod(ctx, f, (q.granularity as "day") ?? "day"),
  products: (ctx, f) => salesByProduct(ctx, f),
  categories: (ctx, f) => salesByCategory(ctx, f),
  employees: (ctx, f) => salesByEmployee(ctx, f),
  payments: (ctx, f) => salesByPaymentMethod(ctx, f),
  types: (ctx, f) => salesByType(ctx, f),
  channels: (ctx, f) => salesByChannel(ctx, f),
  exceptions: (ctx, f) => exceptions(ctx, f),
  kitchen: (ctx, f) => kitchenPerformance(ctx, f),
  labour: (ctx, f) => labourReport(ctx, f),
  abc: (ctx, f) => abcAnalysis(ctx, f),
  customers: (ctx, f) => topCustomers(ctx, f),
  reservations: (ctx, f) => reservationStats(ctx, f),
  inventory: (ctx, f) => inventoryValuation(ctx, f.locationId),
  menu_engineering: (ctx, f) => menuEngineering(ctx, f).items,
  waste: (ctx, f) => wasteReport(ctx, f.from, f.to, f.locationId).entries,
  haccp: (ctx, f) => haccpLog(ctx, f.from, f.to, f.locationId).rows,
  team_quality: (ctx, f) => teamQuality(ctx, f.from, f.to, f.locationId).employees,
  drilldown: (ctx, f, q) => drilldown(ctx, f, (q.dimension as DrillDimension) ?? "product", q.value ?? ""),
};

/** Sales per channel: POS, QR, web shop, delivery platforms, external shops. */
export function salesByChannel(ctx: Ctx, f: ReportFilter) {
  const { where, params } = scope(f);
  return ctx.db.all(
    `SELECT o.source AS channel, COUNT(CASE WHEN refund_of IS NULL THEN 1 END) AS orders, SUM(o.total) AS gross, ROUND(AVG(CASE WHEN refund_of IS NULL THEN o.total END)) AS average_ticket
       FROM orders o WHERE ${where} GROUP BY 1 ORDER BY gross DESC`,
    ...params,
  );
}

export type DrillDimension = "product" | "category" | "employee" | "payment" | "hour" | "channel" | "type";

/** The orders behind one row of a report (click on a row in the back office). */
export function drilldown(ctx: Ctx, f: ReportFilter, dimension: DrillDimension, value: string) {
  const { where, params } = scope(f);
  const cond: Record<DrillDimension, string> = {
    product: "EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id = o.id AND l.status != 'voided' AND (l.product_id = ? OR l.name = ?))",
    category: "EXISTS (SELECT 1 FROM order_lines l JOIN products p ON p.id = l.product_id LEFT JOIN categories c ON c.id = p.category_id WHERE l.order_id = o.id AND (c.id = ? OR c.name = ?))",
    employee: "(o.employee_id = ? OR ? = '')",
    payment: "EXISTS (SELECT 1 FROM payments pay WHERE pay.order_id = o.id AND pay.method = ? AND ? = ?)",
    hour: "strftime('%H', o.closed_at, 'localtime') = ? AND ? = ?",
    channel: "o.source = ? AND ? = ?",
    type: "o.type = ? AND ? = ?",
  };
  const extra = dimension === "payment" || dimension === "hour" || dimension === "channel" || dimension === "type" ? [value, value, value] : [value, value];
  return ctx.db.all(
    `SELECT o.id, o.number, o.receipt_number, o.closed_at, o.type, o.source, o.total, o.tip, o.guests, e.first_name AS employee, t.name AS table_name
       FROM orders o LEFT JOIN employees e ON e.id = o.employee_id LEFT JOIN tables t ON t.id = o.table_id
      WHERE ${where} AND ${cond[dimension]} ORDER BY o.closed_at DESC LIMIT 500`,
    ...params,
    ...extra,
  );
}

/** Date range for a saved report ("last_7_days" ...), in UTC days. */
export function presetRange(preset: string, now = new Date()): { from: string; to: string } {
  const day = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const today = day(now);
  const add = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
  switch (preset) {
    case "yesterday": return { from: add(today, -1).toISOString(), to: today.toISOString() };
    case "last_7_days": return { from: add(today, -7).toISOString(), to: today.toISOString() };
    case "last_30_days": return { from: add(today, -30).toISOString(), to: today.toISOString() };
    case "this_month": return { from: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)).toISOString(), to: add(today, 1).toISOString() };
    case "last_month": return { from: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1)).toISOString(), to: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)).toISOString() };
    default: return { from: today.toISOString(), to: add(today, 1).toISOString() };
  }
}

/** Flattens report output into rows for CSV/XLSX. */
export function reportRows(data: unknown): Record<string, unknown>[] {
  if (Array.isArray(data)) return data as Record<string, unknown>[];
  if (data && typeof data === "object") {
    const flat: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) if (typeof v !== "object" || v === null) flat[k] = v;
    return [flat];
  }
  return [];
}
