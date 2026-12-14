/**
 * Demand forecasting for staffing and purchasing.
 *
 * The method is deliberately simple and explainable for a restaurant manager:
 * the same weekday of the last N weeks, more recent weeks weighted higher. While there
 * is little history, the forecast is blended with a manual baseline (expected revenue
 * per weekday), so a new location gets a usable plan from day one.
 */

const DAY_MS = 86_400_000;

export const addDays = (isoDate: string, days: number) => new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
export const weekdayOf = (isoDate: string) => new Date(`${isoDate}T00:00:00Z`).getUTCDay();

/** Monday of the week that contains the date. */
export function weekStart(isoDate: string): string {
  const wd = weekdayOf(isoDate);
  return addDays(isoDate, wd === 0 ? -6 : 1 - wd);
}

export interface DayValue {
  date: string;
  value: number;
}

export interface WeekdayForecastOptions {
  /** How many past same weekdays to look at (default 6) */
  weeks?: number;
  /** First date with recorded data; earlier days are "unknown", not zero */
  observedSince?: string;
  /** Value to use when there is not enough history */
  baseline?: number;
  /** Number of observations needed before the baseline is ignored (default 3) */
  minObservations?: number;
}

/**
 * Forecast for one day from the same weekday in previous weeks. Weights are linear:
 * last week counts N times, the oldest week once. Days on or after `observedSince`
 * without a value count as zero (closed or no sales).
 */
export function forecastDay(history: DayValue[], date: string, opts: WeekdayForecastOptions = {}): number {
  const weeks = opts.weeks ?? 6;
  const byDate = new Map<string, number>();
  for (const h of history) byDate.set(h.date, (byDate.get(h.date) ?? 0) + h.value);
  const firstObserved = opts.observedSince ?? [...byDate.keys()].sort()[0];
  let weighted = 0;
  let weights = 0;
  let observations = 0;
  for (let w = 1; w <= weeks; w++) {
    const d = addDays(date, -7 * w);
    if (!firstObserved || d < firstObserved) continue;
    const weight = weeks - w + 1;
    weighted += (byDate.get(d) ?? 0) * weight;
    weights += weight;
    observations++;
  }
  const historic = weights ? weighted / weights : 0;
  const min = opts.minObservations ?? 3;
  if (opts.baseline == null || observations >= min) return observations ? historic : (opts.baseline ?? 0);
  // blend: the more weeks we have seen, the less the manual baseline counts
  const share = observations / min;
  return historic * share + opts.baseline * (1 - share);
}

/** Sum of daily forecasts for `days` consecutive days starting at `from`. */
export function forecastRange(history: DayValue[], from: string, days: number, opts: WeekdayForecastOptions = {}): number {
  let total = 0;
  for (let i = 0; i < days; i++) total += forecastDay(history, addDays(from, i), opts);
  return total;
}

export interface HourValue {
  date: string;
  hour: number;
  value: number;
}

/** Default share of daily revenue per hour for a restaurant (lunch and dinner peak). */
export const DEFAULT_HOUR_PROFILE: number[] = (() => {
  const w = [0, 0, 0, 0, 0, 0, 0, 0.2, 0.4, 0.6, 0.8, 1.6, 3, 2.6, 1.2, 0.8, 1, 1.6, 2.8, 3.2, 2.6, 1.6, 0.8, 0.3];
  const s = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / s);
})();

/**
 * Hourly forecast (24 values) for a day: each hour from the same weekday and hour of
 * previous weeks; with too little history the daily baseline is spread over the hour profile.
 */
export function forecastHours(history: HourValue[], date: string, opts: WeekdayForecastOptions & { profile?: number[]; openHours?: [number, number] } = {}): number[] {
  const profile = normaliseProfile(opts.profile ?? DEFAULT_HOUR_PROFILE, opts.openHours);
  const out: number[] = [];
  for (let h = 0; h < 24; h++) {
    const series = history.filter((x) => x.hour === h).map((x) => ({ date: x.date, value: x.value }));
    const observedSince = opts.observedSince ?? history.map((x) => x.date).sort()[0];
    out.push(forecastDay(series, date, { ...opts, observedSince, baseline: opts.baseline != null ? opts.baseline * profile[h] : undefined }));
  }
  return out.map((v) => Math.max(0, Math.round(v)));
}

/** Restricts a profile to the opening hours and rescales it to sum to 1. */
export function normaliseProfile(profile: number[], openHours?: [number, number]): number[] {
  const p = profile.map((v, h) => (openHours && !isOpen(h, openHours) ? 0 : v));
  const s = p.reduce((a, b) => a + b, 0);
  if (s > 0) return p.map((v) => v / s);
  // nothing left: spread evenly over the opening hours
  const open: number[] = p.map((_, h) => (openHours && !isOpen(h, openHours) ? 0 : 1));
  const n = open.reduce((a, b) => a + b, 0) || 1;
  return open.map((v) => v / n);
}

/** Opening hours [from, to) in whole hours; `to` may be past midnight (e.g. [18, 26]). */
export function isOpen(hour: number, [from, to]: [number, number]): boolean {
  if (to <= 24) return hour >= from && hour < to;
  return hour >= from || hour < to - 24;
}

export interface ForecastReorderInput {
  onHand: number;
  onOrder: number;
  /** Forecast consumption until the next delivery after this one (lead time + order cycle) */
  forecastUsage: number;
  /** Safety stock on top of the forecast, in percent of the forecast (default 20) */
  safetyPercent?: number;
  /** Fixed reorder point and max stock from the product, used as a floor */
  reorderPoint?: number;
  maxStock?: number;
  packSize?: number;
  /** Most that can be used before it spoils (daily usage x shelf life); caps the target */
  maxUsable?: number;
}

export interface ForecastReorderResult {
  quantity: number;
  target: number;
  reason: "forecast" | "reorder_point" | "none";
  /** The shelf life limited the order (less waste from spoiled goods) */
  cappedByShelfLife?: boolean;
}

/**
 * Order quantity from a usage forecast: enough to cover forecast usage plus safety stock,
 * at least up to the reorder point, never above max stock, rounded up to full packs.
 */
export function forecastReorder(i: ForecastReorderInput): ForecastReorderResult {
  const available = i.onHand + i.onOrder;
  const safety = (i.forecastUsage * (i.safetyPercent ?? 20)) / 100;
  let target = i.forecastUsage + safety;
  let reason: ForecastReorderResult["reason"] = "forecast";
  if (i.reorderPoint && available <= i.reorderPoint && target < i.reorderPoint * 2) {
    target = Math.max(target, i.maxStock ?? i.reorderPoint * 2);
    reason = "reorder_point";
  }
  if (i.maxStock != null && i.maxStock > 0) target = Math.min(target, i.maxStock);
  let capped = false;
  if (i.maxUsable != null && i.maxUsable > 0 && target > i.maxUsable) {
    target = i.maxUsable;
    capped = true;
  }
  const need = target - available;
  if (need <= 0.0001) return { quantity: 0, target: round(target), reason: "none", cappedByShelfLife: capped };
  const pack = i.packSize && i.packSize > 0 ? i.packSize : 1;
  // with a shelf life cap, round down to full packs (at least one) instead of up
  const packs = capped ? Math.max(1, Math.floor(round(need / pack))) : Math.ceil(round(need / pack));
  return { quantity: round(packs * pack), target: round(target), reason, cappedByShelfLife: capped };
}

const round = (n: number) => Math.round(n * 1000) / 1000;
