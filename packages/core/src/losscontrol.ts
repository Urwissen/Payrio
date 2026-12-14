/**
 * Loss prevention, control checks and goods receiving: the pure calculations.
 *
 *  - riskScores: compares every employee's voids, discounts, refunds, no-sale drawer openings
 *    and cash differences with the team and with fixed limits and turns them into a score 0–100.
 *  - pourVariance: bar reconciliation between two stock counts, poured (actual usage) vs. sold.
 *  - weightedSample: random spot checks that favour valuable and theft-prone items.
 *  - temperatureStatus / receiptDiscrepancies: goods receiving checks and the claim to the supplier.
 */

// ---------------------------------------------------------------------------
// Risk score per employee
// ---------------------------------------------------------------------------

export interface EmployeeLossStats {
  employeeId: string;
  name: string;
  orders: number;
  /** Net sales in cents */
  revenue: number;
  /** Voids of items already sent to the kitchen/bar */
  voids: number;
  voidAmount: number;
  /** Removed before sending (corrections, not counted as risk) */
  corrections: number;
  cancellations: number;
  discounts: number;
  discountAmount: number;
  refunds: number;
  refundAmount: number;
  cashRefundAmount: number;
  /** Refunds of the employee's own sales without manager approval */
  selfRefunds: number;
  priceOverrides: number;
  /** Drawer opened without a sale */
  noSales: number;
  /** Voids long after the item was sent (item probably served) */
  lateVoids: number;
  cashCounts: number;
  /** Sum of all cash count differences (negative = shortage) */
  cashDifference: number;
  shortages: number;
}

export interface LossLimits {
  /** Voids in percent of revenue */
  voidPercentAlert: number;
  discountPercentAlert: number;
  refundPercentAlert: number;
  /** No-sale drawer openings per 100 orders */
  noSalePer100Alert: number;
  /** Cash shortages below this (cents, positive) count */
  cashTolerance: number;
}

export const DEFAULT_LOSS_LIMITS: LossLimits = { voidPercentAlert: 3, discountPercentAlert: 8, refundPercentAlert: 3, noSalePer100Alert: 5, cashTolerance: 500 };

export type RiskLevel = "low" | "medium" | "high";

export interface RiskFactor {
  key: "voids" | "discounts" | "refunds" | "no_sales" | "cash" | "self_refunds" | "late_voids";
  /** The employee's value (percent, per 100 orders or cents) */
  value: number;
  /** The team average of the same value */
  team: number;
  /** Points contributed to the score */
  points: number;
}

export interface EmployeeRisk {
  employeeId: string;
  name: string;
  score: number;
  level: RiskLevel;
  factors: RiskFactor[];
}

const WEIGHTS: Record<RiskFactor["key"], number> = { voids: 22, discounts: 18, refunds: 18, no_sales: 14, cash: 18, self_refunds: 6, late_voids: 4 };

const pct = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);
const round1 = (n: number) => Math.round(n * 10) / 10;

function metrics(s: EmployeeLossStats): Record<RiskFactor["key"], number> {
  return {
    voids: pct(s.voidAmount, s.revenue),
    discounts: pct(s.discountAmount, s.revenue),
    refunds: pct(s.refundAmount, s.revenue),
    no_sales: s.orders > 0 ? (s.noSales / s.orders) * 100 : s.noSales * 100,
    cash: Math.max(0, -s.cashDifference),
    self_refunds: s.selfRefunds,
    late_voids: s.lateVoids,
  };
}

/**
 * Risk score 0–100 per employee. Every factor gives points for being far above the team
 * (z-score, needs at least three people) and for being above the fixed limit; the higher of
 * both counts. Employees with very few orders are damped so a single void does not raise an
 * alarm. The score is a hint where to look, not proof.
 */
export function riskScores(stats: EmployeeLossStats[], limits: LossLimits = DEFAULT_LOSS_LIMITS): EmployeeRisk[] {
  const m = stats.map(metrics);
  const keys = Object.keys(WEIGHTS) as RiskFactor["key"][];
  const team = {} as Record<RiskFactor["key"], { mean: number; sd: number }>;
  for (const k of keys) {
    const vals = m.map((x) => x[k]);
    const mean = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
    const sd = vals.length ? Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length) : 0;
    team[k] = { mean, sd };
  }
  const limitFor: Record<RiskFactor["key"], number> = {
    voids: limits.voidPercentAlert,
    discounts: limits.discountPercentAlert,
    refunds: limits.refundPercentAlert,
    no_sales: limits.noSalePer100Alert,
    cash: limits.cashTolerance,
    self_refunds: 1,
    late_voids: 3,
  };
  return stats
    .map((s, i) => {
      const activity = Math.min(1, s.orders / 20);
      const factors: RiskFactor[] = keys.map((k) => {
        const v = m[i][k];
        const { mean, sd } = team[k];
        const z = stats.length >= 3 && sd > 0 ? (v - mean) / sd : 0;
        const relative = Math.min(1, Math.max(0, z / 2.5));
        const absolute = v > 0 && limitFor[k] > 0 ? Math.min(1, Math.max(0, (v / limitFor[k] - 0.5) / 1.5)) : 0;
        const points = Math.round(WEIGHTS[k] * Math.max(relative, absolute) * (k === "voids" || k === "discounts" || k === "refunds" ? activity : 1));
        return { key: k, value: round1(v), team: round1(mean), points };
      });
      const score = Math.min(100, factors.reduce((a, f) => a + f.points, 0));
      const level: RiskLevel = score >= 50 ? "high" : score >= 25 ? "medium" : "low";
      return { employeeId: s.employeeId, name: s.name, score, level, factors: factors.filter((f) => f.points > 0).sort((a, b) => b.points - a.points) };
    })
    .sort((a, b) => b.score - a.score);
}

// ---------------------------------------------------------------------------
// Bar reconciliation: poured vs. sold
// ---------------------------------------------------------------------------

export interface PourInput {
  productId: string;
  name: string;
  unit: string;
  /** Counted at the start (previous count) */
  opening: number;
  received: number;
  /** Net transfers (in − out) */
  transfers: number;
  /** Counted at the end */
  closing: number;
  /** Sold through the POS (recipe usage booked automatically) */
  sold: number;
  /** Recorded waste (spillage, breakage, staff drinks) */
  waste: number;
  unitCost: number;
  /** Bottle size and pour size in ml, to express the gap in pours */
  bottleMl?: number | null;
  pourMl?: number | null;
}

export interface PourLine extends PourInput {
  /** What really left the stock: opening + received + transfers − closing */
  used: number;
  /** used − sold − waste; positive = poured but not sold (missing) */
  variance: number;
  variancePercent: number | null;
  value: number;
  missingPours: number | null;
  status: "ok" | "warning" | "critical";
}

const r4 = (n: number) => Math.round(n * 10000) / 10000;

export function pourVariance(lines: PourInput[], tolerancePercent = 5): { lines: PourLine[]; soldValue: number; missingValue: number; variancePercent: number } {
  const out = lines.map((l): PourLine => {
    const used = r4(l.opening + l.received + l.transfers - l.closing);
    const accounted = l.sold + l.waste;
    const variance = r4(used - accounted);
    const variancePercent = accounted > 0 ? round1((variance / accounted) * 100) : variance > 0 ? 100 : null;
    const missingPours = l.bottleMl && l.pourMl && l.pourMl > 0 ? Math.round((variance * l.bottleMl) / l.pourMl) : null;
    const abs = Math.abs(variancePercent ?? 0);
    const status = variance <= 0 && abs <= tolerancePercent ? "ok" : abs > tolerancePercent * 2 ? "critical" : abs > tolerancePercent ? "warning" : "ok";
    return { ...l, used, variance, variancePercent, value: Math.round(variance * l.unitCost), missingPours, status };
  });
  const soldValue = Math.round(out.reduce((a, l) => a + (l.sold + l.waste) * l.unitCost, 0));
  const missingValue = out.reduce((a, l) => a + Math.max(0, l.value), 0);
  return { lines: out.sort((a, b) => b.value - a.value), soldValue, missingValue, variancePercent: soldValue > 0 ? round1((missingValue / soldValue) * 100) : 0 };
}

// ---------------------------------------------------------------------------
// Random spot checks (four-eyes principle)
// ---------------------------------------------------------------------------

/**
 * Picks n items at random without replacement; items with a higher weight (stock value,
 * theft-prone, earlier differences) are picked more often, but every item can be picked.
 */
export function weightedSample<T extends { weight: number }>(items: T[], n: number, random: () => number = Math.random): T[] {
  const pool = items.map((i) => ({ item: i, w: Math.max(0.0001, i.weight) }));
  const out: T[] = [];
  while (out.length < n && pool.length) {
    const total = pool.reduce((a, p) => a + p.w, 0);
    let x = random() * total;
    let idx = pool.findIndex((p) => (x -= p.w) <= 0);
    if (idx < 0) idx = pool.length - 1;
    out.push(pool[idx].item);
    pool.splice(idx, 1);
  }
  return out;
}

/** Someone else than the excluded employees (four-eyes principle), chosen at random. */
export function pickOtherPerson(candidates: string[], excluded: (string | null | undefined)[], random: () => number = Math.random): string | null {
  const ok = candidates.filter((c) => !excluded.includes(c));
  return ok.length ? ok[Math.floor(random() * ok.length)] : null;
}

// ---------------------------------------------------------------------------
// Goods receiving
// ---------------------------------------------------------------------------

export type TemperatureStatus = "ok" | "low" | "high";

export function temperatureStatus(value: number | null | undefined, min: number | null | undefined, max: number | null | undefined): TemperatureStatus | null {
  if (value == null) return null;
  if (min != null && value < min) return "low";
  if (max != null && value > max) return "high";
  return "ok";
}

export const QUALITY_ISSUES = ["damaged", "wrong_item", "expired", "temperature", "quality", "missing"] as const;
export type QualityIssue = (typeof QUALITY_ISSUES)[number];

export interface ReceiptLineInput {
  lineId: string;
  productId: string;
  name: string;
  /** Still open on the purchase order (null = not ordered) */
  ordered: number | null;
  delivered: number;
  rejected: number;
  /** Price agreed on the purchase order */
  orderedUnitCost: number;
  /** Price on the delivery note / invoice (null = as ordered) */
  invoicedUnitCost: number | null;
  issue?: string | null;
}

export type DiscrepancyKind = "short" | "over" | "rejected" | "price" | "unordered";

export interface Discrepancy {
  lineId: string;
  productId: string;
  name: string;
  kind: DiscrepancyKind;
  quantity: number;
  unitCost: number;
  /** Amount to claim from the supplier (0 for over-deliveries and unordered goods, which are only noted) */
  amount: number;
  issue?: string | null;
}

/**
 * Differences between order and delivery. Claimable: missing quantity (short), goods sent back
 * (rejected: damaged, too warm, expired …) and a higher price than agreed on the accepted quantity.
 */
export function receiptDiscrepancies(lines: ReceiptLineInput[]): Discrepancy[] {
  const out: Discrepancy[] = [];
  for (const l of lines) {
    const base = { lineId: l.lineId, productId: l.productId, name: l.name };
    const accepted = Math.max(0, l.delivered - l.rejected);
    if (l.ordered == null) {
      if (l.delivered > 0) out.push({ ...base, kind: "unordered", quantity: l.delivered, unitCost: l.invoicedUnitCost ?? l.orderedUnitCost, amount: 0 });
    } else if (l.delivered < l.ordered - 1e-9) {
      out.push({ ...base, kind: "short", quantity: r4(l.ordered - l.delivered), unitCost: l.orderedUnitCost, amount: Math.round((l.ordered - l.delivered) * l.orderedUnitCost) });
    } else if (l.delivered > l.ordered + 1e-9) {
      out.push({ ...base, kind: "over", quantity: r4(l.delivered - l.ordered), unitCost: l.orderedUnitCost, amount: 0 });
    }
    if (l.rejected > 0) out.push({ ...base, kind: "rejected", quantity: l.rejected, unitCost: l.invoicedUnitCost ?? l.orderedUnitCost, amount: Math.round(l.rejected * (l.invoicedUnitCost ?? l.orderedUnitCost)), issue: l.issue ?? null });
    if (l.ordered != null && l.invoicedUnitCost != null && l.invoicedUnitCost > l.orderedUnitCost && accepted > 0) {
      out.push({ ...base, kind: "price", quantity: accepted, unitCost: l.invoicedUnitCost - l.orderedUnitCost, amount: Math.round(accepted * (l.invoicedUnitCost - l.orderedUnitCost)) });
    }
  }
  return out;
}
