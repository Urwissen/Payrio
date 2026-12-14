/**
 * Demand forecast for restaurants and bars, with learned calendar, weather and event factors.
 *
 * The model is deliberately simple and explainable, so a manager can see why a day is
 * forecast high or low:
 *   forecast = weekday baseline × calendar/weather/event factors (+ guests of own events)
 *
 *  - Baseline: exponentially weighted average of the same weekday over the last weeks,
 *    using only "normal" days (no holiday, occasion, event or closure).
 *  - Factors: learned from history as the median ratio actual / baseline on days with the
 *    same tag (e.g. "holiday:easter_monday", "weather:rain"), shrunk toward a prior while
 *    there are only a few samples.
 *  - Range: spread of actual / baseline on normal days (80 % interval).
 */

export interface DayActual {
  /** YYYY-MM-DD */
  date: string;
  revenue: number;
  orders: number;
  guests: number;
  /** tags describing the day, e.g. ["holiday:christmas_day", "weather:rain"] */
  tags: string[];
}

export interface DayTarget {
  date: string;
  tags: string[];
  /** multiplicative adjustments not learned from history (e.g. local events with a stated impact) */
  extraFactors?: { label: string; factor: number }[];
  /** additive demand (e.g. a private party with known guests) */
  extraDemand?: { label: string; revenue: number; orders: number; guests: number }[];
  /** the location is closed this day (closure event or no opening hours) */
  closed?: boolean;
}

export interface FactorExplanation {
  tag: string;
  label: string;
  factor: number;
  /** how many past days the factor was learned from (0 = prior only) */
  samples: number;
}

export interface DayForecast {
  date: string;
  weekday: number;
  revenue: number;
  orders: number;
  guests: number;
  low: number;
  high: number;
  baseline: { revenue: number; orders: number; guests: number; samples: number };
  factors: FactorExplanation[];
  extra: { label: string; revenue: number; orders: number; guests: number }[];
  confidence: "low" | "medium" | "high";
  closed: boolean;
}

/** Tags that make a day "special" so it does not count towards the weekday baseline. */
const SPECIAL_PREFIXES = ["holiday:", "occasion:", "bridge:", "event:", "closure"];
const STRONG_WEATHER = new Set(["weather:rain", "weather:heavy_rain", "weather:snow", "weather:hot"]);
export const isSpecial = (tags: string[]) => tags.some((t) => SPECIAL_PREFIXES.some((p) => t.startsWith(p)));

/**
 * Starting assumptions while there is no history for a tag. They are mild on purpose:
 * the learned value replaces them after a few occurrences.
 */
export const FACTOR_PRIORS: Record<string, { factor: number; label: string }> = {
  "weather:rain": { factor: 0.92, label: "Regen" },
  "weather:heavy_rain": { factor: 0.82, label: "Starkregen" },
  "weather:hot": { factor: 1.08, label: "Heiß (≥ 25 °C)" },
  "weather:warm": { factor: 1.04, label: "Warm (18–25 °C)" },
  "weather:cold": { factor: 0.96, label: "Kalt (< 3 °C)" },
  "weather:snow": { factor: 0.85, label: "Schnee" },
  "occasion:valentines_day": { factor: 1.3, label: "Valentinstag" },
  "occasion:mothers_day": { factor: 1.25, label: "Muttertag" },
  "occasion:new_years_eve": { factor: 1.2, label: "Silvester" },
  "occasion:christmas_eve": { factor: 0.55, label: "Heiligabend" },
  "occasion:halloween": { factor: 1.05, label: "Halloween" },
  "occasion:weiberfastnacht": { factor: 1.1, label: "Weiberfastnacht" },
  "occasion:rose_monday": { factor: 1.05, label: "Rosenmontag" },
  "holiday:ascension": { factor: 1.15, label: "Christi Himmelfahrt / Vatertag" },
  "bridge:bridge_day": { factor: 1.05, label: "Brückentag" },
  "event:sports": { factor: 1.15, label: "Sportereignis" },
  "event:festival": { factor: 1.15, label: "Stadtfest / Festival" },
  "event:fair": { factor: 1.1, label: "Messe" },
  "event:local_event": { factor: 1.05, label: "Lokales Event" },
  "event:promotion": { factor: 1.08, label: "Aktion" },
  school_holiday: { factor: 0.97, label: "Schulferien" },
};
const DEFAULT_HOLIDAY_PRIOR = 0.95;
/** weight of the prior in "virtual samples" */
const PRIOR_WEIGHT = 2;

const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export interface Baseline {
  revenue: number;
  orders: number;
  guests: number;
  samples: number;
}

/**
 * Weighted average of the same weekday before `date` (most recent week weighs most).
 * Falls back to the average of all recent normal days when the weekday has no history.
 */
export function weekdayBaseline(history: DayActual[], date: string, weeks = 8, decay = 0.8): Baseline {
  const wd = weekdayOf(date);
  const cutoff = new Date(new Date(`${date}T00:00:00Z`).getTime() - weeks * 7 * 86_400_000).toISOString().slice(0, 10);
  const prior = history.filter((d) => d.date < date && d.date >= cutoff && !isSpecial(d.tags) && d.revenue > 0);
  // prefer days without notable weather so weather factors are measured against a "plain" day
  const plain = (xs: DayActual[]) => {
    const p = xs.filter((d) => !d.tags.some((t) => STRONG_WEATHER.has(t)));
    return p.length >= 3 ? p : xs;
  };
  const same = plain(prior.filter((d) => weekdayOf(d.date) === wd));
  const pick = same.length ? same : plain(prior);
  if (!pick.length) return { revenue: 0, orders: 0, guests: 0, samples: 0 };
  let w = 0;
  const acc = { revenue: 0, orders: 0, guests: 0 };
  for (const d of pick) {
    const ageWeeks = Math.floor((new Date(`${date}T00:00:00Z`).getTime() - new Date(`${d.date}T00:00:00Z`).getTime()) / (7 * 86_400_000));
    const weight = Math.pow(decay, ageWeeks);
    w += weight;
    acc.revenue += d.revenue * weight;
    acc.orders += d.orders * weight;
    acc.guests += d.guests * weight;
  }
  return { revenue: acc.revenue / w, orders: acc.orders / w, guests: acc.guests / w, samples: same.length ? same.length : 0 };
}

export interface LearnedFactor {
  factor: number;
  samples: number;
}

/** Learns factor per tag as median of actual / baseline on past days carrying the tag. */
export function learnFactors(history: DayActual[]): Map<string, LearnedFactor> {
  const ratios = new Map<string, number[]>();
  for (const d of history) {
    if (!d.tags.length) continue;
    const b = weekdayBaseline(history, d.date);
    if (b.revenue <= 0) continue;
    const r = d.revenue / b.revenue;
    for (const t of d.tags) {
      if (t === "closure") continue;
      // weather on special days is confounded with the special day: learn weather only from otherwise normal days
      if (t.startsWith("weather:") && isSpecial(d.tags)) continue;
      ratios.set(t, [...(ratios.get(t) ?? []), r]);
    }
  }
  const out = new Map<string, LearnedFactor>();
  for (const [t, rs] of ratios) out.set(t, { factor: median(rs), samples: rs.length });
  return out;
}

function priorFor(tag: string): number {
  if (FACTOR_PRIORS[tag]) return FACTOR_PRIORS[tag].factor;
  if (tag.startsWith("holiday:")) return DEFAULT_HOLIDAY_PRIOR;
  return 1;
}

/** Blends a learned factor with its prior; clamps to a sane range. */
export function blendedFactor(tag: string, learned?: LearnedFactor): FactorExplanation {
  const prior = priorFor(tag);
  const n = learned?.samples ?? 0;
  const raw = n ? (n * learned!.factor + PRIOR_WEIGHT * prior) / (n + PRIOR_WEIGHT) : prior;
  const factor = Math.min(3, Math.max(0.2, raw));
  return { tag, label: FACTOR_PRIORS[tag]?.label ?? tag.replace(/^[a-z]+:/, ""), factor: Math.round(factor * 1000) / 1000, samples: n };
}

/** Spread of actual / baseline on normal days, as a relative standard deviation. */
export function relativeSpread(history: DayActual[]): number {
  const rs: number[] = [];
  for (const d of history) {
    if (isSpecial(d.tags) || d.revenue <= 0) continue;
    const b = weekdayBaseline(history, d.date);
    if (b.samples >= 2 && b.revenue > 0) rs.push(d.revenue / b.revenue);
  }
  if (rs.length < 4) return 0.3;
  const mean = rs.reduce((a, b) => a + b, 0) / rs.length;
  const sd = Math.sqrt(rs.reduce((a, b) => a + (b - mean) ** 2, 0) / (rs.length - 1));
  return Math.min(0.6, Math.max(0.05, sd));
}

/** Forecast for a list of target days from history. */
export function forecastDays(history: DayActual[], targets: DayTarget[], labels: Record<string, string> = {}): DayForecast[] {
  const learned = learnFactors(history);
  const spread = relativeSpread(history);
  return targets.map((t) => {
    const base = weekdayBaseline(history, t.date);
    const factors = t.tags.filter((tag) => tag !== "closure").map((tag) => {
      const f = blendedFactor(tag, learned.get(tag));
      return labels[tag] ? { ...f, label: labels[tag] } : f;
    });
    for (const x of t.extraFactors ?? []) factors.push({ tag: "manual", label: x.label, factor: x.factor, samples: 0 });
    const mult = factors.reduce((a, f) => a * f.factor, 1);
    const extra = t.extraDemand ?? [];
    const add = extra.reduce((a, x) => ({ revenue: a.revenue + x.revenue, orders: a.orders + x.orders, guests: a.guests + x.guests }), { revenue: 0, orders: 0, guests: 0 });
    const closed = !!t.closed;
    const revenue = closed ? add.revenue : base.revenue * mult + add.revenue;
    const orders = closed ? add.orders : base.orders * mult + add.orders;
    const guests = closed ? add.guests : base.guests * mult + add.guests;
    const z = 1.28;
    const confidence: DayForecast["confidence"] = base.samples >= 6 && spread < 0.2 ? "high" : base.samples >= 3 ? "medium" : "low";
    return {
      date: t.date,
      weekday: weekdayOf(t.date),
      revenue: Math.round(revenue),
      orders: Math.round(orders * 10) / 10,
      guests: Math.round(guests * 10) / 10,
      low: Math.round(Math.max(0, revenue * (1 - z * spread))),
      high: Math.round(revenue * (1 + z * spread)),
      baseline: { revenue: Math.round(base.revenue), orders: Math.round(base.orders * 10) / 10, guests: Math.round(base.guests * 10) / 10, samples: base.samples },
      factors,
      extra,
      confidence,
      closed,
    };
  });
}

/** Weather tags from a daily weather record. */
export function weatherTags(w: { temp_max?: number | null; precipitation_mm?: number | null; weather_code?: number | null } | undefined): string[] {
  if (!w) return [];
  const tags: string[] = [];
  const code = w.weather_code ?? 0;
  const rain = w.precipitation_mm ?? 0;
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) tags.push("weather:snow");
  else if (rain >= 10) tags.push("weather:heavy_rain");
  else if (rain >= 2) tags.push("weather:rain");
  if (w.temp_max != null) {
    if (w.temp_max >= 25) tags.push("weather:hot");
    else if (w.temp_max >= 18) tags.push("weather:warm");
    else if (w.temp_max < 3) tags.push("weather:cold");
  }
  return tags;
}

export interface StaffingRatios {
  /** guests one service employee can handle per hour */
  guestsPerServer: number;
  /** orders one bar employee can handle per hour */
  ordersPerBartender: number;
  /** orders one cook can handle per hour */
  ordersPerCook: number;
  minService: number;
  minBar: number;
  minKitchen: number;
}

export const DEFAULT_STAFFING: StaffingRatios = { guestsPerServer: 14, ordersPerBartender: 22, ordersPerCook: 16, minService: 1, minBar: 0, minKitchen: 1 };

export interface StaffHourNeed {
  hour: number;
  orders: number;
  guests: number;
  service: number;
  bar: number;
  kitchen: number;
  total: number;
}

/**
 * Staff needed per hour from the hourly share of a day's orders and guests.
 * `shares` holds the fraction of the day's orders/guests per hour (summing to 1).
 */
export function staffingNeeds(day: { orders: number; guests: number }, shares: { hour: number; orders: number; guests: number }[], r: StaffingRatios = DEFAULT_STAFFING): StaffHourNeed[] {
  return shares.map((s) => {
    const orders = day.orders * s.orders;
    const guests = day.guests * s.guests;
    const open = orders >= 0.5 || guests >= 0.5;
    const service = open ? Math.max(r.minService, Math.ceil(guests / r.guestsPerServer)) : 0;
    const bar = open ? Math.max(r.minBar, Math.ceil(orders / r.ordersPerBartender)) : 0;
    const kitchen = open ? Math.max(r.minKitchen, Math.ceil(orders / r.ordersPerCook)) : 0;
    return { hour: s.hour, orders: Math.round(orders * 10) / 10, guests: Math.round(guests * 10) / 10, service, bar, kitchen, total: service + bar + kitchen };
  });
}
