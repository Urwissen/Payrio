import {
  calendarBetween, CalendarDay, DayActual, DayForecast, DayTarget, DEFAULT_STAFFING, forecastDays, StaffHourNeed, isSpecial, learnFactors, blendedFactor,
  StaffingRatios, staffingNeeds, weatherTags,
} from "@payrio/core";
import type { Ctx } from "../context.js";
import { notFound } from "../errors.js";
import { getIntegration } from "../integrations/config.js";
import { productTrends, signalsByDate } from "./market.js";
import { geocode, logWeatherError, refreshForecastWeather, refreshObservedWeather, storedWeather, WeatherDay, weatherEnabled, weatherText } from "../integrations/weather.js";

/**
 * Demand forecast per location and day, and what follows from it: staff per hour,
 * product quantities and ingredient needs. Other modules (shift planning, reordering,
 * event planning, the AI assistant) build on the exported functions:
 *   forecastRange()           daily revenue / orders / guests with explanation
 *   staffingForDay()          staff needed per hour vs. published shifts
 *   forecastProductDemand()   expected quantities per product and ingredient
 */

const DAY = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (date: string, n: number) => isoDay(new Date(new Date(`${date}T00:00:00Z`).getTime() + n * DAY));
export const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export interface LocationProfile {
  location_id: string;
  name: string;
  city: string | null;
  country: string;
  region: string | null;
  latitude: number | null;
  longitude: number | null;
  seats: number | null;
  staffing: StaffingRatios;
}

/** Holiday country from the location (ISO3 like DEU) or the locale setting. */
function countryOf(ctx: Ctx, loc: { country?: string | null }): string {
  const c = (loc.country ?? "").toUpperCase();
  const map: Record<string, string> = { DEU: "DE", DE: "DE", AUT: "AT", AT: "AT", CHE: "CH", CH: "CH" };
  return map[c] ?? getIntegration(ctx.db, "locale").country ?? "DE";
}

export function locationProfile(ctx: Ctx, locationId: string): LocationProfile {
  const loc = ctx.db.get<{ id: string; name: string; city: string | null; country: string | null }>("SELECT id, name, city, country FROM locations WHERE id = ?", locationId);
  if (!loc) throw notFound("location");
  const p = ctx.db.get<{ latitude: number | null; longitude: number | null; region: string | null; seats: number | null; staffing: Partial<StaffingRatios> }>("SELECT * FROM location_profiles WHERE location_id = ?", locationId);
  return {
    location_id: loc.id, name: loc.name, city: loc.city, country: countryOf(ctx, loc), region: p?.region ?? null,
    latitude: p?.latitude ?? null, longitude: p?.longitude ?? null, seats: p?.seats ?? null,
    staffing: { ...DEFAULT_STAFFING, ...(p?.staffing ?? {}) },
  };
}

export function saveLocationProfile(ctx: Ctx, locationId: string, data: { latitude?: number | null; longitude?: number | null; region?: string | null; seats?: number | null; staffing?: Partial<StaffingRatios> }) {
  locationProfile(ctx, locationId);
  ctx.db.run("INSERT OR IGNORE INTO location_profiles (location_id) VALUES (?)", locationId);
  const row: Record<string, unknown> = { updated_at: new Date().toISOString() };
  for (const k of ["latitude", "longitude", "region", "seats"] as const) if (data[k] !== undefined) row[k] = data[k];
  if (data.staffing) row.staffing_json = JSON.stringify({ ...(ctx.db.get<{ staffing: object }>("SELECT staffing_json FROM location_profiles WHERE location_id = ?", locationId)?.staffing ?? {}), ...data.staffing });
  const keys = Object.keys(row);
  ctx.db.run(`UPDATE location_profiles SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE location_id = ?`, ...keys.map((k) => row[k]), locationId);
  return locationProfile(ctx, locationId);
}

// ---------------------------------------------------------------------------- history

/** Revenue, orders and guests per local calendar day (paid orders, refunds netted). */
export function dailyActuals(ctx: Ctx, locationId: string, from: string, to: string): { date: string; revenue: number; orders: number; guests: number }[] {
  return ctx.db.all(
    `SELECT strftime('%Y-%m-%d', closed_at, 'localtime') AS date, COALESCE(SUM(total), 0) AS revenue,
            COUNT(CASE WHEN refund_of IS NULL THEN 1 END) AS orders, COALESCE(SUM(CASE WHEN refund_of IS NULL THEN guests END), 0) AS guests
       FROM orders WHERE location_id = ? AND status IN ('paid', 'refunded', 'partially_refunded') AND training = 0
        AND closed_at >= ? AND closed_at < ? GROUP BY 1 ORDER BY 1`,
    locationId, new Date(`${from}T00:00:00`).toISOString(), new Date(new Date(`${to}T00:00:00`).getTime() + DAY).toISOString(),
  );
}

interface EventRow {
  id: string;
  location_id: string | null;
  name: string;
  kind: string;
  status: string;
  starts_at: string;
  ends_at: string;
  expected_guests: number | null;
  impact_percent: number | null;
  ticket_price: number;
}

function eventsBetween(ctx: Ctx, locationId: string, from: string, to: string): EventRow[] {
  return ctx.db.all<EventRow>(
    `SELECT id, location_id, name, kind, status, starts_at, ends_at, expected_guests, impact_percent, ticket_price FROM business_events
      WHERE status != 'cancelled' AND (location_id IS NULL OR location_id = ?) AND starts_at < ? AND ends_at >= ? ORDER BY starts_at`,
    locationId, `${addDays(to, 1)}T23:59:59`, `${from}T00:00:00`,
  );
}

const eventDates = (e: EventRow) => {
  const out: string[] = [];
  for (let d = e.starts_at.slice(0, 10); d <= e.ends_at.slice(0, 10); d = addDays(d, 1)) out.push(d);
  return out;
};

/** Events whose demand is added on top (own guests) vs. scaling the whole day (local events). */
const ADDITIVE = new Set(["own_event", "private_party", "catering"]);

function calendarTags(cal: CalendarDay[]): Map<string, { tags: string[]; names: string[] }> {
  const m = new Map<string, { tags: string[]; names: string[] }>();
  for (const c of cal) {
    const e = m.get(c.date) ?? { tags: [], names: [] };
    e.tags.push(c.kind === "public_holiday" ? `holiday:${c.key}` : c.kind === "bridge_day" ? "bridge:bridge_day" : `occasion:${c.key}`);
    e.names.push(c.name);
    m.set(c.date, e);
  }
  return m;
}

// ---------------------------------------------------------------------------- weather

const lastWeatherRefresh = new Map<string, number>();

/** Makes sure coordinates exist and cached weather is fresh. Never throws. */
export async function ensureWeather(ctx: Ctx, p: LocationProfile, historyFrom: string): Promise<LocationProfile> {
  if (!weatherEnabled(ctx.db)) return p;
  let profile = p;
  // at most one refresh (or failed attempt) per location every 3 hours
  const last = lastWeatherRefresh.get(p.location_id) ?? 0;
  if (Date.now() - last < 3 * 3600_000) return p;
  lastWeatherRefresh.set(p.location_id, Date.now());
  try {
    if ((profile.latitude == null || profile.longitude == null) && profile.city) {
      const g = await geocode(ctx.db, profile.city, profile.country);
      if (g) profile = saveLocationProfile(ctx, p.location_id, { latitude: g.latitude, longitude: g.longitude });
    }
    if (profile.latitude == null || profile.longitude == null) return profile;
    await refreshForecastWeather(ctx.db, p.location_id, profile.latitude, profile.longitude);
    // observed history: fill once from the first sale on, then keep the last weeks fresh
    const today = todayLocal();
    const observed = ctx.db.get<{ n: number; min: string | null }>("SELECT COUNT(*) AS n, MIN(date) AS min FROM weather_daily WHERE location_id = ? AND kind = 'observed' AND date >= ?", p.location_id, historyFrom);
    const firstSale = ctx.db.get<{ d: string | null }>("SELECT MIN(strftime('%Y-%m-%d', closed_at, 'localtime')) AS d FROM orders WHERE location_id = ? AND closed_at IS NOT NULL", p.location_id)?.d;
    const start = firstSale && firstSale > historyFrom ? firstSale : historyFrom;
    const from = observed && observed.n > 0 && observed.min && observed.min <= start ? addDays(today, -21) : start;
    const to = addDays(today, -2);
    if (from <= to) await refreshObservedWeather(ctx.db, p.location_id, profile.latitude, profile.longitude, from, to);
  } catch (e) {
    logWeatherError(ctx.db, "refresh", e);
  }
  return profile;
}

// ---------------------------------------------------------------------------- forecast

/**
 * Day factors for local events found by the market signals. Several events on one day add up
 * with diminishing effect and are capped at +60 %.
 */
function externalFactors(events: { title: string; impact_percent: number }[]): { label: string; factor: number }[] {
  if (!events.length) return [];
  const sorted = [...events].sort((a, b) => b.impact_percent - a.impact_percent);
  let total = 0;
  sorted.forEach((e, i) => (total += e.impact_percent / (i + 1)));
  const factor = 1 + Math.min(60, total) / 100;
  const label = sorted.length === 1 ? `🎟️ ${sorted[0].title}` : `🎟️ ${sorted[0].title} +${sorted.length - 1}`;
  return [{ label, factor: Math.round(factor * 1000) / 1000 }];
}

export interface ForecastDay extends DayForecast {
  weather: (WeatherDay & { text: string }) | null;
  calendar: string[];
  events: { id: string; name: string; kind: string; expected_guests: number | null; impact_percent: number | null }[];
  reservations: { count: number; covers: number };
  /** external signals of the day: local events nearby (with expected impact) and school holidays */
  signals: { events: { id: string; title: string; category: string; impact_percent: number; attendance: number | null; distance_km: number | null; simulated: boolean }[]; school_holiday: string | null };
}

export interface ForecastResult {
  location: { id: string; name: string; city: string | null };
  generated_at: string;
  history_days: number;
  days: ForecastDay[];
  /** hourly share of orders and guests per weekday (0 = Sunday) */
  hourly: Record<number, { hour: number; orders: number; guests: number }[]>;
  learned: { tag: string; label: string; factor: number; samples: number }[];
  notes: string[];
}

/** Share of orders and guests per hour for each weekday, from the last 8 weeks. */
export function hourlyShares(ctx: Ctx, locationId: string, before: string): Record<number, { hour: number; orders: number; guests: number }[]> {
  const rows = ctx.db.all<{ wd: string; hour: string; orders: number; guests: number }>(
    `SELECT strftime('%w', closed_at, 'localtime') AS wd, strftime('%H', closed_at, 'localtime') AS hour, COUNT(*) AS orders, COALESCE(SUM(guests), 0) AS guests
       FROM orders WHERE location_id = ? AND status IN ('paid', 'partially_refunded') AND refund_of IS NULL AND training = 0 AND closed_at >= ? AND closed_at < ?
      GROUP BY 1, 2`,
    locationId, new Date(new Date(`${before}T00:00:00`).getTime() - 56 * DAY).toISOString(), new Date(`${before}T00:00:00`).toISOString(),
  );
  const all = new Map<number, { orders: number; guests: number }>();
  for (const r of rows) {
    const h = Number(r.hour);
    const a = all.get(h) ?? { orders: 0, guests: 0 };
    all.set(h, { orders: a.orders + r.orders, guests: a.guests + r.guests });
  }
  const normalise = (m: Map<number, { orders: number; guests: number }>) => {
    const to = [...m.values()].reduce((a, x) => a + x.orders, 0) || 1;
    const tg = [...m.values()].reduce((a, x) => a + x.guests, 0) || 1;
    return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([hour, x]) => ({ hour, orders: x.orders / to, guests: x.guests / tg }));
  };
  const out: Record<number, { hour: number; orders: number; guests: number }[]> = {};
  for (let wd = 0; wd < 7; wd++) {
    const m = new Map<number, { orders: number; guests: number }>();
    for (const r of rows.filter((x) => Number(x.wd) === wd)) m.set(Number(r.hour), { orders: r.orders, guests: r.guests });
    // fewer than ~20 orders on this weekday: use the profile over all days
    out[wd] = [...m.values()].reduce((a, x) => a + x.orders, 0) >= 20 ? normalise(m) : normalise(all);
  }
  return out;
}

/**
 * Forecast for `days` days starting at `from` (YYYY-MM-DD, local). Uses up to a year of history.
 */
export async function forecastRange(ctx: Ctx, opts: { locationId: string; from?: string; days?: number; refreshWeather?: boolean }): Promise<ForecastResult> {
  const from = opts.from ?? todayLocal();
  const n = Math.min(Math.max(opts.days ?? 7, 1), 31);
  const to = addDays(from, n - 1);
  const historyFrom = addDays(from, -365);
  let profile = locationProfile(ctx, opts.locationId);
  if (opts.refreshWeather !== false) profile = await ensureWeather(ctx, profile, historyFrom);

  const cal = calendarTags(calendarBetween(historyFrom, to, profile.country, profile.region));
  const weather = new Map(storedWeather(ctx.db, opts.locationId, historyFrom, to).map((w) => [w.date, w]));
  const events = eventsBetween(ctx, opts.locationId, historyFrom, to);
  const eventsByDate = new Map<string, EventRow[]>();
  for (const e of events) for (const d of eventDates(e)) eventsByDate.set(d, [...(eventsByDate.get(d) ?? []), e]);

  const external = signalsByDate(ctx, opts.locationId, historyFrom, to);
  const tagsFor = (date: string) => {
    const tags = [...(cal.get(date)?.tags ?? []), ...weatherTags(weather.get(date))];
    if (external.get(date)?.schoolHoliday) tags.push("school_holiday");
    for (const e of eventsByDate.get(date) ?? []) {
      if (e.kind === "closure") tags.push("closure");
      else if (ADDITIVE.has(e.kind)) tags.push(`event:${e.kind}`);
      // local events with a stated impact are applied as a manual factor instead of a learned tag
      else if (e.impact_percent == null) tags.push(`event:${e.kind}`);
    }
    return [...new Set(tags)];
  };

  const actuals = dailyActuals(ctx, opts.locationId, historyFrom, addDays(from, -1));
  const history: DayActual[] = actuals.map((a) => ({ ...a, tags: tagsFor(a.date) }));

  // closed weekdays: no sales on that weekday in the last 8 weeks while other days had sales
  const recent = actuals.filter((a) => a.date >= addDays(from, -56));
  const openWeekdays = new Set(recent.map((a) => new Date(`${a.date}T00:00:00Z`).getUTCDay()));
  const spanDays = recent.length ? (new Date(`${from}T00:00:00Z`).getTime() - new Date(`${recent[0].date}T00:00:00Z`).getTime()) / DAY : 0;

  // average spend per guest and guests per order (for own events)
  const last8 = recent.reduce((a, x) => ({ revenue: a.revenue + x.revenue, guests: a.guests + x.guests, orders: a.orders + x.orders }), { revenue: 0, guests: 0, orders: 0 });
  const spendPerGuest = last8.guests ? last8.revenue / last8.guests : 2500;
  const guestsPerOrder = last8.orders ? last8.guests / last8.orders : 2;

  const targets: DayTarget[] = [];
  const labels: Record<string, string> = {};
  for (const c of cal.values()) c.tags.forEach((tag, i) => (labels[tag] = c.names[i].replace(/^Brückentag \(.*\)$/, "Brückentag")));
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const tags = tagsFor(d);
    const evs = eventsByDate.get(d) ?? [];
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
    const closed = tags.includes("closure") || (spanDays >= 21 && openWeekdays.size > 0 && !openWeekdays.has(wd));
    targets.push({
      date: d,
      tags,
      closed,
      extraFactors: [
        ...evs.filter((e) => !ADDITIVE.has(e.kind) && e.kind !== "closure" && e.impact_percent != null).map((e) => ({ label: e.name, factor: 1 + (e.impact_percent ?? 0) / 100 })),
        ...externalFactors(external.get(d)?.events ?? []),
      ],
      extraDemand: evs.filter((e) => ADDITIVE.has(e.kind) && (e.expected_guests ?? 0) > 0).map((e) => {
        const g = e.expected_guests! / eventDates(e).length;
        const perGuest = Math.max(e.ticket_price ?? 0, spendPerGuest);
        return { label: e.name, guests: g, orders: g / guestsPerOrder, revenue: g * perGuest };
      }),
    });
  }
  // additive events are counted as extra demand, not as a factor, unless we learned something about them
  for (const t of targets) t.tags = t.tags.filter((tag) => !["event:own_event", "event:private_party", "event:catering"].includes(tag));

  const days = forecastDays(history, targets, labels);
  const hourly = hourlyShares(ctx, opts.locationId, from);

  const resv = ctx.db.all<{ date: string; count: number; covers: number }>(
    `SELECT strftime('%Y-%m-%d', starts_at, 'localtime') AS date, COUNT(*) AS count, SUM(party_size) AS covers FROM reservations
      WHERE location_id = ? AND status IN ('booked', 'confirmed', 'arrived', 'seated') AND starts_at >= ? AND starts_at < ? GROUP BY 1`,
    opts.locationId, new Date(`${from}T00:00:00`).toISOString(), new Date(new Date(`${to}T00:00:00`).getTime() + DAY).toISOString(),
  );
  const resvByDate = new Map(resv.map((r) => [r.date, r]));

  const result: ForecastDay[] = days.map((d) => {
    const r = resvByDate.get(d.date) ?? { count: 0, covers: 0 };
    const day: ForecastDay = {
      ...d,
      weather: weather.get(d.date) ? { ...weather.get(d.date)!, text: weatherText(weather.get(d.date)!.weather_code) } : null,
      calendar: cal.get(d.date)?.names ?? [],
      events: (eventsByDate.get(d.date) ?? []).map((e) => ({ id: e.id, name: e.name, kind: e.kind, expected_guests: e.expected_guests, impact_percent: e.impact_percent })),
      reservations: { count: r.count, covers: r.covers ?? 0 },
      signals: { events: external.get(d.date)?.events ?? [], school_holiday: external.get(d.date)?.schoolHoliday ?? null },
    };
    // booked covers are a floor: reservations plus a share of walk-ins
    if (!d.closed && r.covers && r.covers * 1.1 > d.guests && d.guests > 0) {
      const f = (r.covers * 1.1) / d.guests;
      day.guests = Math.round(r.covers * 11) / 10;
      day.orders = Math.round(d.orders * f * 10) / 10;
      day.revenue = Math.round(d.revenue * f);
      day.high = Math.max(day.high, day.revenue);
      day.low = Math.max(day.low, Math.round(d.low * f));
      day.factors = [...d.factors, { tag: "reservations", label: `${r.covers} reservierte Gäste`, factor: Math.round(f * 1000) / 1000, samples: 0 }];
    }
    return day;
  });

  const learned = [...learnFactors(history).entries()].filter(([, v]) => v.samples > 0).map(([tag, v]) => {
    const b = blendedFactor(tag, v);
    return { ...b, label: labels[tag] ?? b.label };
  }).sort((a, b) => b.samples - a.samples);

  const notes: string[] = [];
  const normalDays = history.filter((h) => !isSpecial(h.tags)).length;
  if (normalDays < 14) notes.push("Wenig Verkaufshistorie: Die Prognose wird mit jeder Woche genauer.");
  if (!weatherEnabled(ctx.db)) notes.push("Wetter ist deaktiviert (Integrationen → Wetter).");
  else if (profile.latitude == null) notes.push("Keine Koordinaten für den Standort: Wetter fließt nicht ein. Bitte Ort oder Koordinaten im Prognose-Profil hinterlegen.");
  if (!profile.region && profile.country === "DE") notes.push("Kein Bundesland gesetzt: nur bundesweite Feiertage werden berücksichtigt.");

  return {
    location: { id: profile.location_id, name: profile.name, city: profile.city },
    generated_at: new Date().toISOString(),
    history_days: actuals.length,
    days: result,
    hourly,
    learned,
    notes,
  };
}

// ---------------------------------------------------------------------------- staffing

export interface StaffingDay {
  date: string;
  forecast: { revenue: number; orders: number; guests: number };
  hours: (StaffHourNeed & { scheduled: number; gap: number })[];
  peak: { hour: number; total: number } | null;
  staff_hours_needed: number;
  staff_hours_scheduled: number;
  estimated_labour_cost: number;
  labour_percent: number | null;
}

/** Staff needed per hour for a forecast day, compared with the shifts already planned. */
export function staffingForDay(ctx: Ctx, locationId: string, day: ForecastDay, hourly: ForecastResult["hourly"]): StaffingDay {
  const profile = locationProfile(ctx, locationId);
  const needs = day.closed && !day.extra.length ? [] : staffingNeeds(day, hourly[day.weekday] ?? [], profile.staffing);
  const shifts = ctx.db.all<{ starts_at: string; ends_at: string }>(
    "SELECT starts_at, ends_at FROM shifts WHERE location_id = ? AND starts_at < ? AND ends_at > ?",
    locationId, new Date(new Date(`${day.date}T00:00:00`).getTime() + DAY).toISOString(), new Date(`${day.date}T00:00:00`).toISOString(),
  );
  const scheduledAt = (hour: number) => {
    const start = new Date(`${day.date}T${String(hour).padStart(2, "0")}:00:00`).getTime();
    return shifts.filter((s) => new Date(s.starts_at).getTime() < start + 3600_000 && new Date(s.ends_at).getTime() > start).length;
  };
  const hours = needs.map((h) => ({ ...h, scheduled: scheduledAt(h.hour), gap: scheduledAt(h.hour) - h.total }));
  const wage = ctx.db.get<{ w: number | null }>("SELECT AVG(hourly_wage) AS w FROM employees WHERE active = 1 AND hourly_wage > 0")?.w ?? 1400;
  const needed = hours.reduce((a, h) => a + h.total, 0);
  const cost = Math.round(needed * wage);
  const peak = hours.length ? hours.reduce((a, h) => (h.total > a.total ? h : a)) : null;
  return {
    date: day.date,
    forecast: { revenue: day.revenue, orders: day.orders, guests: day.guests },
    hours,
    peak: peak ? { hour: peak.hour, total: peak.total } : null,
    staff_hours_needed: needed,
    staff_hours_scheduled: hours.reduce((a, h) => a + h.scheduled, 0),
    estimated_labour_cost: cost,
    // revenue is gross; labour percent against net is shown by the labour report
    labour_percent: day.revenue ? Math.round((cost / day.revenue) * 1000) / 10 : null,
  };
}

/** Staffing needs for several days (for shift planning). */
export async function staffingRange(ctx: Ctx, opts: { locationId: string; from?: string; days?: number }) {
  const f = await forecastRange(ctx, opts);
  return { location: f.location, days: f.days.map((d) => staffingForDay(ctx, opts.locationId, d, f.hourly)) };
}

// ---------------------------------------------------------------------------- products & ingredients

export interface ProductDemand {
  product_id: string;
  name: string;
  unit: string;
  quantity: number;
  /** a food/drink/search trend changed the expected quantity */
  trend?: { title: string; factor: number; change_percent: number | null };
}

export interface IngredientNeed extends ProductDemand {
  on_hand: number;
  shortfall: number;
  unit_cost: number;
  supplier: string | null;
  lead_time_days: number | null;
}

/** Quantity per order for each product on a weekday (last 8 weeks, normal days). */
function productRates(ctx: Ctx, locationId: string, before: string) {
  const since = new Date(new Date(`${before}T00:00:00`).getTime() - 56 * DAY).toISOString();
  const until = new Date(`${before}T00:00:00`).toISOString();
  const lines = ctx.db.all<{ wd: string; product_id: string; name: string; unit: string; qty: number }>(
    `SELECT strftime('%w', o.closed_at, 'localtime') AS wd, l.product_id, p.name, p.unit, SUM(l.quantity) AS qty
       FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN products p ON p.id = l.product_id
      WHERE o.location_id = ? AND o.status IN ('paid', 'partially_refunded') AND o.refund_of IS NULL AND o.training = 0 AND l.status != 'voided'
        AND o.closed_at >= ? AND o.closed_at < ? GROUP BY 1, 2`,
    locationId, since, until,
  );
  const orders = ctx.db.all<{ wd: string; n: number }>(
    `SELECT strftime('%w', closed_at, 'localtime') AS wd, COUNT(*) AS n FROM orders WHERE location_id = ? AND status IN ('paid', 'partially_refunded') AND refund_of IS NULL AND training = 0 AND closed_at >= ? AND closed_at < ? GROUP BY 1`,
    locationId, since, until,
  );
  const ordersByWd = new Map(orders.map((o) => [Number(o.wd), o.n]));
  const totalOrders = orders.reduce((a, o) => a + o.n, 0);
  const rates = new Map<number, Map<string, { name: string; unit: string; perOrder: number }>>();
  const overall = new Map<string, { name: string; unit: string; qty: number }>();
  for (const l of lines) {
    const wd = Number(l.wd);
    const m = rates.get(wd) ?? new Map();
    m.set(l.product_id, { name: l.name, unit: l.unit, perOrder: l.qty / (ordersByWd.get(wd) || 1) });
    rates.set(wd, m);
    const o = overall.get(l.product_id) ?? { name: l.name, unit: l.unit, qty: 0 };
    overall.set(l.product_id, { ...o, qty: o.qty + l.qty });
  }
  return (wd: number) => {
    if ((ordersByWd.get(wd) ?? 0) >= 20) return rates.get(wd)!;
    return new Map([...overall.entries()].map(([id, o]) => [id, { name: o.name, unit: o.unit, perOrder: o.qty / (totalOrders || 1) }]));
  };
}

/**
 * Expected product quantities and ingredient needs for forecast days, plus optional extra
 * product quantities (e.g. an event menu). Ingredients come from recipes (product_components).
 */
export function productDemandFor(ctx: Ctx, locationId: string, days: ForecastDay[], extra: { productId: string; quantity: number }[] = []) {
  const before = days[0]?.date ?? todayLocal();
  const rateFor = productRates(ctx, locationId, before);
  const products = new Map<string, ProductDemand>();
  const add = (id: string, name: string, unit: string, q: number) => {
    const p = products.get(id) ?? { product_id: id, name, unit, quantity: 0 };
    p.quantity += q;
    products.set(id, p);
  };
  // trends shift the product mix of future days
  const today = todayLocal();
  const trends = new Map(productTrends(ctx, locationId).map((t) => [t.product_id, t]));
  for (const d of days) {
    if (d.closed && !d.extra.length) continue;
    for (const [id, r] of rateFor(d.weekday)) add(id, r.name, r.unit, r.perOrder * d.orders * (d.date >= today ? (trends.get(id)?.factor ?? 1) : 1));
  }
  for (const [id, t] of trends) {
    const p = products.get(id);
    if (p && t.factor !== 1) p.trend = { title: t.signal.title, factor: t.factor, change_percent: t.signal.change_percent };
  }
  for (const x of extra) {
    const p = ctx.db.get<{ name: string; unit: string }>("SELECT name, unit FROM products WHERE id = ?", x.productId);
    if (p) add(x.productId, p.name, p.unit, x.quantity);
  }
  const productList = [...products.values()].map((p) => ({ ...p, quantity: Math.round(p.quantity * 10) / 10 })).filter((p) => p.quantity > 0).sort((a, b) => b.quantity - a.quantity);

  // expand recipes to ingredients; products without a recipe that track stock count themselves
  const need = new Map<string, number>();
  const expand = (productId: string, qty: number, depth = 0) => {
    const comps = ctx.db.all<{ component_id: string; quantity: number; waste_percent: number | null }>("SELECT component_id, quantity, waste_percent FROM product_components WHERE product_id = ?", productId);
    if (!comps.length || depth > 3) {
      need.set(productId, (need.get(productId) ?? 0) + qty);
      return;
    }
    for (const c of comps) expand(c.component_id, qty * c.quantity * (1 + (c.waste_percent ?? 0) / 100), depth + 1);
  };
  for (const p of products.values()) expand(p.product_id, p.quantity);

  const ingredients: IngredientNeed[] = [];
  for (const [id, qty] of need) {
    const row = ctx.db.get<{ name: string; unit: string; track_stock: boolean; cost: number; on_hand: number | null; avg_cost: number | null; supplier: string | null; lead: number | null }>(
      `SELECT p.name, p.unit, p.track_stock, p.cost, il.on_hand, il.avg_cost, s.name AS supplier, s.lead_time_days AS lead
         FROM products p LEFT JOIN inventory_levels il ON il.product_id = p.id AND il.location_id = ? LEFT JOIN suppliers s ON s.id = p.default_supplier_id WHERE p.id = ?`,
      locationId, id,
    );
    if (!row?.track_stock) continue;
    const onHand = row.on_hand ?? 0;
    const q = Math.round(qty * 1000) / 1000;
    ingredients.push({ product_id: id, name: row.name, unit: row.unit, quantity: q, on_hand: onHand, shortfall: Math.max(0, Math.round((q - onHand) * 1000) / 1000), unit_cost: row.avg_cost || row.cost, supplier: row.supplier, lead_time_days: row.lead });
  }
  ingredients.sort((a, b) => b.shortfall - a.shortfall || b.quantity - a.quantity);
  return { products: productList, ingredients };
}

/** Expected product and ingredient demand for the next days (for purchasing and prep). */
export async function forecastProductDemand(ctx: Ctx, opts: { locationId: string; from?: string; days?: number }) {
  const f = await forecastRange(ctx, opts);
  return { location: f.location, from: f.days[0]?.date, to: f.days.at(-1)?.date, ...productDemandFor(ctx, opts.locationId, f.days) };
}

// ---------------------------------------------------------------------------- accuracy & snapshots

/** Stores the forecast of upcoming days so accuracy can be measured once they are over. */
export async function snapshotForecasts(ctx: Ctx) {
  const locations = ctx.db.all<{ id: string }>("SELECT id FROM locations WHERE active = 1 AND kind != 'retail'");
  const tomorrow = addDays(todayLocal(), 1);
  for (const l of locations) {
    const f = await forecastRange(ctx, { locationId: l.id, from: tomorrow, days: 7 });
    for (const d of f.days) {
      ctx.db.run(
        `INSERT INTO forecast_snapshots (location_id, date, revenue, orders, guests, factors_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(location_id, date) DO UPDATE SET revenue = excluded.revenue, orders = excluded.orders, guests = excluded.guests, factors_json = excluded.factors_json, created_at = excluded.created_at`,
        l.id, d.date, d.revenue, d.orders, d.guests, JSON.stringify(d.factors), new Date().toISOString(),
      );
    }
  }
}

/** Forecast vs. actual for past days that had a snapshot. MAPE = mean absolute percentage error. */
export function forecastAccuracy(ctx: Ctx, locationId: string, days = 28) {
  const from = addDays(todayLocal(), -days);
  const to = addDays(todayLocal(), -1);
  const snaps = ctx.db.all<{ date: string; revenue: number; guests: number }>("SELECT date, revenue, guests FROM forecast_snapshots WHERE location_id = ? AND date >= ? AND date <= ? ORDER BY date", locationId, from, to);
  const actual = new Map(dailyActuals(ctx, locationId, from, to).map((a) => [a.date, a]));
  const rows = snaps.map((s) => {
    const a = actual.get(s.date);
    const rev = a?.revenue ?? 0;
    return { date: s.date, forecast: s.revenue, actual: rev, error_percent: rev ? Math.round(((s.revenue - rev) / rev) * 1000) / 10 : null };
  });
  const errs = rows.filter((r) => r.error_percent != null).map((r) => Math.abs(r.error_percent!));
  return { days: rows, mape: errs.length ? Math.round((errs.reduce((a, b) => a + b, 0) / errs.length) * 10) / 10 : null, bias: errs.length ? Math.round((rows.filter((r) => r.error_percent != null).reduce((a, r) => a + r.error_percent!, 0) / errs.length) * 10) / 10 : null };
}
