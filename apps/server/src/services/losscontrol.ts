import { EmployeeLossStats, EscPos, pourVariance, PourInput, riskScores } from "@payrio/core";
import type { Ctx } from "../context.js";
import { badRequest, notFound } from "../errors.js";
import { audit } from "./audit.js";
import { shiftReport } from "./closing.js";
import { queueJob } from "./printing.js";

/**
 * Loss prevention: no-sale drawer openings, blind cash counts, risk scores per employee from
 * voids, discounts, refunds and cash differences, automatic alerts on suspicious patterns,
 * the bar reconciliation (poured vs. sold) and the tamper-evident audit trail.
 */

export interface LossSettings {
  /** Staff count the drawer without seeing the expected amount (X report hides it). */
  blindCashCounts: boolean;
  /** Cash differences up to this amount (cents) are tolerated. */
  cashTolerance: number;
  maxNoSalesPerDay: number;
  voidPercentAlert: number;
  discountPercentAlert: number;
  refundPercentAlert: number;
  noSalePer100Alert: number;
  /** Cash refunds from this amount (cents) raise an alert. */
  cashRefundAlert: number;
  /** A void this many minutes after the item was sent counts as late (item probably served). */
  lateVoidMinutes: number;
  lateVoidsPerDay: number;
  /** Bar reconciliation: tolerated gap in percent of what was sold. */
  pourTolerancePercent: number;
  /** Control checks */
  stockSampleSize: number;
  stockSamplesPerDay: number;
  receiptRecheckPercent: number;
  cashAuditsPerWeek: number;
  managementAuditsPerMonth: number;
  /** Goods receiving: count deliveries without seeing the ordered quantity. */
  blindReceiving: boolean;
  /** Create a claim to the supplier automatically when a delivery has differences. */
  autoClaim: boolean;
  /** The person who ordered may not receive the same delivery. */
  receivingFourEyes: boolean;
  /** Items of a management audit */
  auditChecklist: string[];
}

export const DEFAULT_LOSS_SETTINGS: LossSettings = {
  blindCashCounts: true,
  cashTolerance: 500,
  maxNoSalesPerDay: 5,
  voidPercentAlert: 3,
  discountPercentAlert: 8,
  refundPercentAlert: 3,
  noSalePer100Alert: 5,
  cashRefundAlert: 5000,
  lateVoidMinutes: 30,
  lateVoidsPerDay: 3,
  pourTolerancePercent: 5,
  stockSampleSize: 5,
  stockSamplesPerDay: 1,
  receiptRecheckPercent: 20,
  cashAuditsPerWeek: 2,
  managementAuditsPerMonth: 1,
  blindReceiving: false,
  autoClaim: true,
  receivingFourEyes: false,
  auditChecklist: [
    "Cash drawer locked, keys and safe code only with authorised staff",
    "Voids, discounts and refunds of the last days reviewed with the team",
    "Storage rooms, bar stock and cold rooms locked outside delivery times",
    "Delivery notes and claims filed, open claims followed up",
    "Waste log plausible (reasons, photos, quantities)",
    "Spirits: open bottles checked against the bar count",
    "Cameras and alarm system working",
  ],
};

export function lossSettings(ctx: Ctx): LossSettings {
  return { ...DEFAULT_LOSS_SETTINGS, ...ctx.db.getSetting<Partial<LossSettings>>("loss_control", {}) };
}

/** Whether the employee may see expected cash and differences (managers, owners). */
export const seesExpectedCash = (ctx: Ctx, perms: string[]) => !lossSettings(ctx).blindCashCounts || perms.includes("loss.view") || perms.includes("reports.view");

// ---------------------------------------------------------------------------
// Drawer and cash
// ---------------------------------------------------------------------------

/** Opens the drawer without a sale. The reason and the person are logged. */
export function noSale(ctx: Ctx, registerId: string, reason: string, employeeId: string, approverId: string | null) {
  const reg = ctx.db.byId<{ id: string; location_id: string; receipt_printer_id: string | null }>("registers", registerId);
  if (!reg) throw notFound("register");
  if (!reason.trim()) throw badRequest("Reason required");
  const row = ctx.db.insert<{ id: string }>("drawer_openings", { register_id: registerId, location_id: reg.location_id, employee_id: employeeId, approver_id: approverId, reason: reason.trim() });
  queueJob(ctx, reg.receipt_printer_id, "drawer", new EscPos().init().drawer().build(), `NO SALE – ${reason}`);
  audit(ctx, employeeId, "no_sale", "register", registerId, { reason, approver: approverId });
  // too many openings today raise an alert straight away
  const s = lossSettings(ctx);
  const today = new Date().toISOString().slice(0, 10);
  const n = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM drawer_openings WHERE employee_id = ? AND created_at >= ?", employeeId, today)!.n;
  if (n > s.maxNoSalesPerDay) raiseAlert(ctx, { rule: "no_sales", severity: "medium", employeeId, locationId: reg.location_id, key: `no_sales:${employeeId}:${today}`, data: { count: n, limit: s.maxNoSalesPerDay } });
  return row;
}

/**
 * Cash count of a register during the business day. Blind: staff enter what they count and do
 * not see what the system expects; the difference is stored and checked against the tolerance.
 */
export function recordCashCount(
  ctx: Ctx,
  input: { registerId: string; counted: number; denominations?: Record<string, number> | null; kind: "spot" | "shift_end" | "audit"; note?: string | null; responsibleEmployeeId?: string | null; controlCheckId?: string | null },
  employeeId: string,
) {
  const reg = ctx.db.byId<{ location_id: string }>("registers", input.registerId);
  if (!reg) throw notFound("register");
  if (input.kind === "audit" && input.responsibleEmployeeId && input.responsibleEmployeeId === employeeId) throw badRequest("Four-eyes principle: a different employee must do this check");
  const expected = shiftReport(ctx, input.registerId).expectedCash;
  const difference = input.counted - expected;
  const s = lossSettings(ctx);
  const row = ctx.db.insert<{ id: string }>("cash_counts", {
    register_id: input.registerId, location_id: reg.location_id, kind: input.kind, blind: s.blindCashCounts, expected, counted: input.counted, difference,
    denominations: input.denominations ?? null, employee_id: employeeId, responsible_employee_id: input.responsibleEmployeeId ?? (input.kind === "audit" ? null : employeeId),
    control_check_id: input.controlCheckId ?? null, note: input.note ?? null,
  });
  audit(ctx, employeeId, "cash_count", "register", input.registerId, { kind: input.kind, counted: input.counted, expected, difference });
  if (difference < -s.cashTolerance) {
    raiseAlert(ctx, {
      rule: "cash_shortage", severity: difference < -s.cashTolerance * 4 ? "high" : "medium", employeeId: input.responsibleEmployeeId ?? employeeId, locationId: reg.location_id,
      key: `cash_count:${row.id}`, amount: difference, data: { registerId: input.registerId, kind: input.kind, expected, counted: input.counted },
    });
  }
  return ctx.db.byId<Record<string, unknown>>("cash_counts", row.id)!;
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

export const ALERT_RULES = [
  "high_risk", "no_sales", "cash_shortage", "self_refund", "cash_refund", "late_voids", "pour_variance",
  "control_deviation", "receipt_recheck", "temperature", "delivery_shortage", "count_loss",
] as const;
export type AlertRule = (typeof ALERT_RULES)[number];

/** Stores an alert once (dedupe key) and notifies the back office in real time. */
export function raiseAlert(ctx: Ctx, a: { rule: AlertRule; severity: "low" | "medium" | "high"; key: string; employeeId?: string | null; locationId?: string | null; amount?: number | null; data?: Record<string, unknown> }) {
  const exists = ctx.db.get<{ id: string }>("SELECT id FROM loss_alerts WHERE dedupe_key = ?", a.key);
  if (exists) return null;
  const row = ctx.db.insert<{ id: string }>("loss_alerts", {
    rule: a.rule, severity: a.severity, dedupe_key: a.key, employee_id: a.employeeId ?? null, location_id: a.locationId ?? null, amount: a.amount ?? null, data: a.data ?? {},
  });
  ctx.events.publish({ type: "loss.alert", locationId: a.locationId ?? null, alertId: row.id, severity: a.severity });
  ctx.events.domain("loss.alert", { id: row.id, rule: a.rule, severity: a.severity, employeeId: a.employeeId ?? null, locationId: a.locationId ?? null, amount: a.amount ?? null });
  return row;
}

export function listAlerts(ctx: Ctx, f: { status?: string; locationId?: string; employeeId?: string; from?: string; to?: string }) {
  return ctx.db.all(
    `SELECT a.*, e.first_name || COALESCE(' ' || e.last_name, '') AS employee, r.first_name AS reviewer, l.name AS location_name
       FROM loss_alerts a LEFT JOIN employees e ON e.id = a.employee_id LEFT JOIN employees r ON r.id = a.reviewed_by LEFT JOIN locations l ON l.id = a.location_id
      WHERE (? IS NULL OR a.status = ?) AND (? IS NULL OR a.location_id = ? OR a.location_id IS NULL) AND (? IS NULL OR a.employee_id = ?)
        AND (? IS NULL OR a.created_at >= ?) AND (? IS NULL OR a.created_at < ?)
      ORDER BY CASE a.status WHEN 'open' THEN 0 ELSE 1 END, CASE a.severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, a.created_at DESC LIMIT 500`,
    f.status ?? null, f.status ?? null, f.locationId ?? null, f.locationId ?? null, f.employeeId ?? null, f.employeeId ?? null, f.from ?? null, f.from ?? null, f.to ?? null, f.to ?? null,
  );
}

export function reviewAlert(ctx: Ctx, id: string, status: "reviewed" | "confirmed" | "dismissed", note: string | null, employeeId: string) {
  const a = ctx.db.byId("loss_alerts", id);
  if (!a) throw notFound("alert");
  ctx.db.update("loss_alerts", id, { status, review_note: note, reviewed_by: employeeId, reviewed_at: new Date().toISOString() });
  audit(ctx, employeeId, "loss_alert_review", "loss_alert", id, { status, note });
  return ctx.db.byId("loss_alerts", id);
}

// ---------------------------------------------------------------------------
// Employee statistics and risk score
// ---------------------------------------------------------------------------

/** Voids, discounts, refunds, drawer openings and cash differences per employee in a period. */
export function employeeLossStats(ctx: Ctx, from: string, to: string, locationId?: string | null): EmployeeLossStats[] {
  const { db } = ctx;
  const loc = locationId ?? null;
  const s = lossSettings(ctx);
  const stats = new Map<string, EmployeeLossStats>();
  const get = (id: string | null) => {
    if (!id) return null;
    let e = stats.get(id);
    if (!e) {
      const emp = db.get<{ first_name: string; last_name: string | null }>("SELECT first_name, last_name FROM employees WHERE id = ?", id);
      if (!emp) return null;
      e = {
        employeeId: id, name: `${emp.first_name} ${emp.last_name ?? ""}`.trim(), orders: 0, revenue: 0, voids: 0, voidAmount: 0, corrections: 0, cancellations: 0, discounts: 0, discountAmount: 0,
        refunds: 0, refundAmount: 0, cashRefundAmount: 0, selfRefunds: 0, priceOverrides: 0, noSales: 0, lateVoids: 0, cashCounts: 0, cashDifference: 0, shortages: 0,
      };
      stats.set(id, e);
    }
    return e;
  };

  // sales and explicit discounts (loyalty and group discounts are not counted as risk)
  for (const r of db.all<{ employee_id: string; orders: number; revenue: number; discounts: number; discount_amount: number }>(
    `SELECT o.employee_id, COUNT(*) AS orders, COALESCE(SUM(o.total - o.tip), 0) AS revenue,
            SUM(CASE WHEN o.discount_json IS NOT NULL OR EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id = o.id AND l.discount_json IS NOT NULL) THEN 1 ELSE 0 END) AS discounts,
            SUM(CASE WHEN o.discount_json IS NOT NULL OR EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id = o.id AND l.discount_json IS NOT NULL) THEN o.discount_total ELSE 0 END) AS discount_amount
       FROM orders o WHERE o.status IN ('paid', 'partially_refunded', 'refunded') AND o.refund_of IS NULL AND o.training = 0
        AND o.closed_at >= ? AND o.closed_at < ? AND (? IS NULL OR o.location_id = ?) AND o.employee_id IS NOT NULL GROUP BY o.employee_id`,
    from, to, loc, loc,
  )) {
    const e = get(r.employee_id);
    if (!e) continue;
    e.orders = r.orders;
    e.revenue = r.revenue;
    e.discounts = r.discounts;
    e.discountAmount = r.discount_amount;
  }

  // voids (from the audit log: who voided, sent or not, and how long after sending)
  const lateMs = s.lateVoidMinutes * 60_000;
  for (const r of db.all<{ employee_id: string; sent: number | null; total: number | null; created_at: string; sent_at: string | null; location_id: string | null }>(
    `SELECT a.employee_id, json_extract(a.data_json, '$.sent') AS sent, json_extract(a.data_json, '$.total') AS total, a.created_at, l.sent_at, o.location_id
       FROM audit_log a LEFT JOIN order_lines l ON l.id = a.entity_id LEFT JOIN orders o ON o.id = l.order_id
      WHERE a.action = 'void_line' AND a.created_at >= ? AND a.created_at < ? AND (? IS NULL OR o.location_id = ?)`,
    from, to, loc, loc,
  )) {
    const e = get(r.employee_id);
    if (!e) continue;
    if (r.sent) {
      e.voids++;
      e.voidAmount += Math.abs(r.total ?? 0);
      if (r.sent_at && Date.parse(r.created_at) - Date.parse(r.sent_at) > lateMs) e.lateVoids++;
    } else e.corrections++;
  }
  for (const r of db.all<{ employee_id: string; n: number }>(
    `SELECT a.employee_id, COUNT(*) AS n FROM audit_log a LEFT JOIN orders o ON o.id = a.entity_id
      WHERE a.action = 'cancel_order' AND a.created_at >= ? AND a.created_at < ? AND (? IS NULL OR o.location_id = ?) GROUP BY a.employee_id`,
    from, to, loc, loc,
  )) {
    const e = get(r.employee_id);
    if (e) e.cancellations = r.n;
  }
  for (const r of db.all<{ employee_id: string; n: number }>(
    `SELECT a.employee_id, COUNT(*) AS n FROM audit_log a LEFT JOIN orders o ON o.id = a.entity_id
      WHERE a.action = 'price_override' AND a.created_at >= ? AND a.created_at < ? AND (? IS NULL OR o.location_id = ?) GROUP BY a.employee_id`,
    from, to, loc, loc,
  )) {
    const e = get(r.employee_id);
    if (e) e.priceOverrides = r.n;
  }

  // refunds: amount, cash paid out, own sales refunded without a manager
  for (const r of refundRows(ctx, from, to, loc)) {
    const e = get(r.employee_id);
    if (!e) continue;
    e.refunds++;
    e.refundAmount += Math.abs(r.total);
    e.cashRefundAmount += Math.abs(r.cash);
    if (r.self) e.selfRefunds++;
  }

  for (const r of db.all<{ employee_id: string; n: number }>(
    "SELECT employee_id, COUNT(*) AS n FROM drawer_openings WHERE created_at >= ? AND created_at < ? AND (? IS NULL OR location_id = ?) GROUP BY employee_id",
    from, to, loc, loc,
  )) {
    const e = get(r.employee_id);
    if (e) e.noSales = r.n;
  }

  // cash differences: counts during the day and Z reports, charged to the person responsible for the drawer
  const tol = s.cashTolerance;
  const diffs = [
    ...db.all<{ emp: string; difference: number }>(
      "SELECT COALESCE(responsible_employee_id, employee_id) AS emp, difference FROM cash_counts WHERE created_at >= ? AND created_at < ? AND (? IS NULL OR location_id = ?)",
      from, to, loc, loc,
    ),
    ...db.all<{ emp: string; difference: number }>(
      "SELECT c.employee_id AS emp, c.difference FROM closings c JOIN registers r ON r.id = c.register_id WHERE c.created_at >= ? AND c.created_at < ? AND (? IS NULL OR r.location_id = ?)",
      from, to, loc, loc,
    ),
  ];
  for (const d of diffs) {
    const e = get(d.emp);
    if (!e) continue;
    e.cashCounts++;
    e.cashDifference += d.difference;
    if (d.difference < -tol) e.shortages++;
  }
  return [...stats.values()];
}

function refundRows(ctx: Ctx, from: string, to: string, loc: string | null) {
  return ctx.db
    .all<{ id: string; employee_id: string; total: number; cash: number; original_employee: string | null; approver: string | null; location_id: string; closed_at: string }>(
      `SELECT r.id, r.employee_id, r.total, r.location_id, r.closed_at, o.employee_id AS original_employee,
              COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.order_id = r.id AND p.method = 'cash' AND p.status = 'completed'), 0) AS cash,
              (SELECT json_extract(a.data_json, '$.approver') FROM audit_log a WHERE a.action = 'refund' AND json_extract(a.data_json, '$.refundId') = r.id LIMIT 1) AS approver
         FROM orders r JOIN orders o ON o.id = r.refund_of
        WHERE r.status = 'paid' AND r.training = 0 AND r.closed_at >= ? AND r.closed_at < ? AND (? IS NULL OR r.location_id = ?) AND r.employee_id IS NOT NULL`,
      from, to, loc, loc,
    )
    .map((r) => ({ ...r, self: r.original_employee === r.employee_id && !r.approver }));
}

export function riskOverview(ctx: Ctx, from: string, to: string, locationId?: string | null) {
  const s = lossSettings(ctx);
  const stats = employeeLossStats(ctx, from, to, locationId);
  const risks = riskScores(stats, s);
  const byId = new Map(stats.map((x) => [x.employeeId, x]));
  const employees = risks.map((r) => ({ ...r, stats: byId.get(r.employeeId)! }));
  const sum = (k: keyof EmployeeLossStats) => stats.reduce((a, x) => a + (x[k] as number), 0);
  const loc = locationId ?? null;
  const waste = ctx.db.get<{ s: number; theft: number }>(
    "SELECT COALESCE(SUM(value), 0) AS s, COALESCE(SUM(CASE WHEN reason = 'theft' THEN value ELSE 0 END), 0) AS theft FROM waste_entries WHERE created_at >= ? AND created_at < ? AND (? IS NULL OR location_id = ?)",
    from, to, loc, loc,
  )!;
  const claims = ctx.db.get<{ open: number; amount: number }>(
    "SELECT COUNT(*) AS open, COALESCE(SUM(amount), 0) AS amount FROM supplier_claims WHERE status IN ('draft', 'sent') AND (? IS NULL OR location_id = ?)",
    loc, loc,
  )!;
  return {
    from, to,
    totals: {
      revenue: sum("revenue"), voids: sum("voids"), voidAmount: sum("voidAmount"), discounts: sum("discounts"), discountAmount: sum("discountAmount"),
      refunds: sum("refunds"), refundAmount: sum("refundAmount"), noSales: sum("noSales"), cashDifference: sum("cashDifference"), shortages: sum("shortages"),
      wasteValue: waste.s, theftValue: waste.theft, openClaims: claims.open, openClaimAmount: claims.amount,
    },
    openAlerts: ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM loss_alerts WHERE status = 'open' AND (? IS NULL OR location_id = ? OR location_id IS NULL)", loc, loc)!.n,
    openChecks: ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM control_checks WHERE status = 'open' AND (? IS NULL OR location_id = ?)", loc, loc)!.n,
    employees,
  };
}

/**
 * Looks for suspicious patterns and stores them as alerts (idempotent, run by the job runner
 * every hour and on demand). Windows: the current day for daily rules, 7 days for the risk score.
 */
export function scanLossPatterns(ctx: Ctx, now = new Date()) {
  const s = lossSettings(ctx);
  const day = now.toISOString().slice(0, 10);
  const dayStart = `${day}T00:00:00.000Z`;
  const end = now.toISOString();
  let created = 0;
  const add = (a: Parameters<typeof raiseAlert>[1]) => void (raiseAlert(ctx, a) && created++);
  const locations = ctx.db.all<{ id: string }>("SELECT id FROM locations WHERE active = 1");

  for (const { id: loc } of locations) {
    // risk score over the last 7 days, once per employee and ISO week
    const weekFrom = new Date(now.getTime() - 7 * 86_400_000).toISOString();
    const week = isoWeek(now);
    for (const r of riskScores(employeeLossStats(ctx, weekFrom, end, loc), s)) {
      if (r.level === "high") add({ rule: "high_risk", severity: "high", employeeId: r.employeeId, locationId: loc, key: `high_risk:${loc}:${r.employeeId}:${week}`, data: { score: r.score, factors: r.factors } });
    }
    // refunds today: own sales without a manager, large cash refunds
    for (const r of refundRows(ctx, dayStart, end, loc)) {
      if (r.self) add({ rule: "self_refund", severity: "medium", employeeId: r.employee_id, locationId: loc, key: `self_refund:${r.id}`, amount: r.total, data: { orderId: r.id } });
      if (Math.abs(r.cash) >= s.cashRefundAlert) add({ rule: "cash_refund", severity: "medium", employeeId: r.employee_id, locationId: loc, key: `cash_refund:${r.id}`, amount: r.cash, data: { orderId: r.id } });
    }
    // late voids today
    for (const e of employeeLossStats(ctx, dayStart, end, loc)) {
      if (e.lateVoids >= s.lateVoidsPerDay) add({ rule: "late_voids", severity: "medium", employeeId: e.employeeId, locationId: loc, key: `late_voids:${e.employeeId}:${day}`, data: { count: e.lateVoids, minutes: s.lateVoidMinutes } });
      if (e.noSales > s.maxNoSalesPerDay) add({ rule: "no_sales", severity: "medium", employeeId: e.employeeId, locationId: loc, key: `no_sales:${e.employeeId}:${day}`, data: { count: e.noSales, limit: s.maxNoSalesPerDay } });
    }
  }
  // Z reports with a shortage
  for (const c of ctx.db.all<{ id: string; employee_id: string; difference: number; location_id: string; register_id: string }>(
    "SELECT c.id, c.employee_id, c.difference, r.location_id, c.register_id FROM closings c JOIN registers r ON r.id = c.register_id WHERE c.created_at >= ? AND c.difference < ?",
    new Date(now.getTime() - 2 * 86_400_000).toISOString(), -s.cashTolerance,
  )) {
    add({ rule: "cash_shortage", severity: c.difference < -s.cashTolerance * 4 ? "high" : "medium", employeeId: c.employee_id, locationId: c.location_id, key: `closing:${c.id}`, amount: c.difference, data: { registerId: c.register_id, kind: "closing" } });
  }
  // stock counts completed in the last two days: bar and high-value items with a gap
  for (const c of ctx.db.all<{ id: string; location_id: string }>("SELECT id, location_id FROM stock_counts WHERE status = 'completed' AND completed_at >= ?", new Date(now.getTime() - 2 * 86_400_000).toISOString())) {
    const rec = barReconciliation(ctx, c.id, { barOnly: false });
    for (const l of rec.lines.filter((x) => x.status === "critical" && x.value >= 1000)) {
      add({ rule: "pour_variance", severity: l.value >= 5000 ? "high" : "medium", locationId: c.location_id, key: `pour:${c.id}:${l.productId}`, amount: -l.value, data: { countId: c.id, productId: l.productId, name: l.name, variance: l.variance, variancePercent: l.variancePercent, missingPours: l.missingPours } });
    }
  }
  return { created };
}

function isoWeek(d: Date) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `${t.getUTCFullYear()}-W${Math.ceil(((t.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)}`;
}

// ---------------------------------------------------------------------------
// Bar reconciliation (poured vs. sold)
// ---------------------------------------------------------------------------

/**
 * Compares, between the previous completed count and this one, what left the stock (counted)
 * with what was sold through the POS and booked as waste. `barOnly` limits it to bottles
 * (products with a bottle size or a full/empty weight for the bar count).
 */
export function barReconciliation(ctx: Ctx, countId: string, opts: { barOnly?: boolean; categoryId?: string | null } = {}) {
  const { db } = ctx;
  const count = db.byId<{ id: string; location_id: string; created_at: string; completed_at: string | null; status: string; name: string | null }>("stock_counts", countId);
  if (!count) throw notFound("stock count");
  const prev = db.get<{ id: string; completed_at: string; created_at: string }>(
    "SELECT id, completed_at, created_at FROM stock_counts WHERE location_id = ? AND status = 'completed' AND completed_at < ? AND id != ? ORDER BY completed_at DESC LIMIT 1",
    count.location_id, count.created_at, countId,
  );
  const s = lossSettings(ctx);
  const lines = db.all<{ product_id: string; name: string; unit: string; counted: number | null; expected: number; cost: number; avg_cost: number | null; bottle_ml: number | null; pour_ml: number | null; full_weight_g: number | null; category_id: string | null }>(
    `SELECT l.product_id, p.name, p.unit, l.counted, l.expected, p.cost, il.avg_cost, p.bottle_ml, p.pour_ml, p.full_weight_g, p.category_id
       FROM stock_count_lines l JOIN products p ON p.id = l.product_id LEFT JOIN inventory_levels il ON il.product_id = l.product_id AND il.location_id = ?
      WHERE l.count_id = ? AND l.counted IS NOT NULL`,
    count.location_id, countId,
  ).filter((l) => (!opts.barOnly || l.bottle_ml != null || l.full_weight_g != null) && (!opts.categoryId || l.category_id === opts.categoryId));
  const since = prev?.completed_at ?? "0000";
  const until = count.created_at;
  const inputs: PourInput[] = [];
  for (const l of lines) {
    const prevLine = prev ? db.get<{ counted: number | null }>("SELECT counted FROM stock_count_lines WHERE count_id = ? AND product_id = ?", prev.id, l.product_id) : undefined;
    const mv = db.all<{ type: string; q: number }>(
      "SELECT type, SUM(quantity) AS q FROM stock_movements WHERE product_id = ? AND location_id = ? AND created_at > ? AND created_at <= ? GROUP BY type",
      l.product_id, count.location_id, since, until,
    );
    const sumOf = (...types: string[]) => mv.filter((m) => types.includes(m.type)).reduce((a, m) => a + m.q, 0);
    // without a previous count the opening is what the system expected then
    const opening = prevLine?.counted ?? l.expected - mv.reduce((a, m) => a + m.q, 0);
    inputs.push({
      productId: l.product_id, name: l.name, unit: l.unit, opening, received: sumOf("receipt"), transfers: sumOf("transfer_in", "transfer_out"),
      closing: l.counted!, sold: -sumOf("sale", "production", "return"), waste: -sumOf("waste"), unitCost: l.avg_cost ?? l.cost, bottleMl: l.bottle_ml, pourMl: l.pour_ml,
    });
  }
  return { countId, countName: count.name, locationId: count.location_id, since: prev?.completed_at ?? null, until, tolerancePercent: s.pourTolerancePercent, ...pourVariance(inputs, s.pourTolerancePercent) };
}

// ---------------------------------------------------------------------------
// Audit trail
// ---------------------------------------------------------------------------

export function auditTrail(ctx: Ctx, f: { from: string; to: string; employeeId?: string; action?: string; q?: string }) {
  return ctx.db.all(
    `SELECT a.id, a.created_at, a.action, a.entity, a.entity_id, a.data_json, a.employee_id, e.first_name || COALESCE(' ' || e.last_name, '') AS employee, a.hash
       FROM audit_log a LEFT JOIN employees e ON e.id = a.employee_id
      WHERE a.created_at >= ? AND a.created_at < ? AND (? IS NULL OR a.employee_id = ?) AND (? IS NULL OR a.action = ?)
        AND (? IS NULL OR a.data_json LIKE ? OR a.entity_id = ?)
      ORDER BY a.rowid DESC LIMIT 2000`,
    f.from, f.to, f.employeeId ?? null, f.employeeId ?? null, f.action ?? null, f.action ?? null, f.q ?? null, `%${f.q ?? ""}%`, f.q ?? null,
  );
}
