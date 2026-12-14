import { eventImpactPercent, matchTrend, MarketSignal, simulateSignals, SignalKind, trendDemandFactor } from "@payrio/core";
import type { Ctx } from "../context.js";
import { Db } from "../db/index.js";
import { notFound } from "../errors.js";
import { getIntegration, isConfigured, logIntegration } from "../integrations/config.js";
import { aiTrendScan, googleTrends, predictHqEvents, providersAllowed, schoolHolidays, ticketmasterEvents } from "../integrations/signals.js";
import { geocode, weatherEnabled } from "../integrations/weather.js";
import { defaultTasks } from "./event-planning.js";
import { locationProfile, saveLocationProfile, todayLocal } from "./forecast.js";

/**
 * Market signals per location: what happens around the business (events, school holidays) and
 * what guests are interested in (search, food, drink and social trends). They feed the
 * forecast (day factors, product mix), the recommendations and the social media planner.
 */

const DAY = 86_400_000;
const addDays = (date: string, n: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);

export interface SignalRow extends MarketSignal {
  id: string;
  location_id: string;
  impact_percent: number | null;
  status: "active" | "ignored" | "imported";
  event_id: string | null;
  fetched_at: string;
}

const TREND_KINDS: SignalKind[] = ["search_trend", "food_trend", "drink_trend", "social_trend"];

/** Signals for a location (optionally of some kinds, or overlapping a date range). */
export function listSignals(ctx: Ctx, locationId: string, opts: { kinds?: SignalKind[]; from?: string; to?: string; includeIgnored?: boolean } = {}): SignalRow[] {
  const where = ["location_id = ?"];
  const params: unknown[] = [locationId];
  if (opts.kinds?.length) (where.push(`kind IN (${opts.kinds.map(() => "?").join(",")})`), params.push(...opts.kinds));
  if (!opts.includeIgnored) where.push("status != 'ignored'");
  if (opts.from) (where.push("(ends_on IS NULL OR ends_on >= ?)"), params.push(opts.from));
  if (opts.to) (where.push("(starts_on IS NULL OR starts_on <= ?)"), params.push(opts.to));
  return ctx.db.all<SignalRow>(
    `SELECT * FROM market_signals WHERE ${where.join(" AND ")} ORDER BY CASE WHEN kind IN ('local_event', 'school_holiday') THEN starts_on END, COALESCE(change_percent, 0) DESC, COALESCE(score, 0) DESC`,
    ...params,
  );
}

function upsert(ctx: Ctx, locationId: string, s: MarketSignal) {
  const impact = s.kind === "local_event" ? eventImpactPercent(s) : null;
  ctx.db.run(
    `INSERT INTO market_signals (id, location_id, kind, source, external_id, title, category, keyword, starts_on, ends_on, attendance, distance_km, score, change_percent, impact_percent, url, description, simulated, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(location_id, source, external_id) DO UPDATE SET title = excluded.title, category = excluded.category, keyword = excluded.keyword, starts_on = excluded.starts_on,
       ends_on = excluded.ends_on, attendance = excluded.attendance, distance_km = excluded.distance_km, score = excluded.score, change_percent = excluded.change_percent,
       impact_percent = excluded.impact_percent, url = excluded.url, description = excluded.description, fetched_at = excluded.fetched_at`,
    Db.id(), locationId, s.kind, s.source, s.external_id, s.title, s.category ?? "", s.keyword ?? null, s.starts_on ?? null, s.ends_on ?? null,
    s.attendance ?? null, s.distance_km ?? null, s.score ?? null, s.change_percent ?? null, impact, s.url ?? null, s.description ?? null, s.simulated ? 1 : 0, new Date().toISOString(),
  );
}

/** Which providers are set up (and allowed to call out). */
export function signalSources(ctx: Ctx) {
  const s = getIntegration(ctx.db, "signals");
  const net = providersAllowed(ctx.db);
  const ai = !!s.aiTrendScan && (isConfigured(ctx.db, "anthropic") || !!process.env.ANTHROPIC_API_KEY || !!process.env.ANTHROPIC_AUTH_TOKEN);
  return {
    enabled: s.enabled !== false,
    demoData: s.demoData !== false,
    events: net && s.predicthqToken ? "predicthq" : net && s.ticketmasterKey ? "ticketmaster" : null,
    schoolHolidays: net && s.schoolHolidays !== false ? "openholidays" : null,
    searchTrends: net && s.serpApiKey ? "serpapi" : null,
    aiTrends: net && ai ? "ai_scan" : null,
    publishing: isConfigured(ctx.db, "social") ? "meta" : null,
  };
}

/** Menu items with their category (for trend matching and search terms). */
export function menuProducts(ctx: Ctx) {
  // restaurant/bar items only: sold through a kitchen or bar station (not shop articles, ingredients or deposits)
  return ctx.db.all<{ id: string; name: string; category: string | null; price: number }>(
    `SELECT p.id, p.name, c.name AS category, p.price FROM products p LEFT JOIN categories c ON c.id = p.category_id
      WHERE p.active = 1 AND p.price > 0 AND COALESCE(p.is_deposit, 0) = 0 AND p.kind IN ('standard', 'combo')
        AND COALESCE(p.kitchen_station_id, c.kitchen_station_id) IS NOT NULL ORDER BY p.name`,
  );
}

/** Best sellers of the last 8 weeks (search terms for Google Trends). */
function topSellers(ctx: Ctx, locationId: string, n: number) {
  return ctx.db.all<{ name: string }>(
    `SELECT p.name FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN products p ON p.id = l.product_id
      WHERE o.location_id = ? AND o.status = 'paid' AND o.closed_at >= ? GROUP BY p.id ORDER BY SUM(l.quantity) DESC LIMIT ?`,
    locationId, new Date(Date.now() - 56 * DAY).toISOString(), n,
  ).map((r) => r.name.replace(/\s*\d+([,.]\d+)?\s*(l|ml|cl|g|kg)\b.*$/i, "").trim());
}

/**
 * Fetches all signals for a location from the configured providers. Kinds without a provider
 * get demo data from the simulator (if demoData is on). Never throws; errors are logged.
 */
export async function refreshSignals(ctx: Ctx, locationId: string) {
  const cfg = getIntegration(ctx.db, "signals");
  const src = signalSources(ctx);
  const today = todayLocal();
  let profile = locationProfile(ctx, locationId);
  const loc = ctx.db.get<{ kind: string }>("SELECT kind FROM locations WHERE id = ?", locationId);
  const errors: string[] = [];
  const real = new Map<SignalKind, MarketSignal[]>();
  const add = (kind: SignalKind, xs: MarketSignal[]) => real.set(kind, [...(real.get(kind) ?? []), ...xs]);
  const attempt = async (name: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      logIntegration(ctx.db, "signals", "out", name, "ok");
    } catch (e) {
      errors.push(`${name}: ${(e as Error).message}`);
      logIntegration(ctx.db, "signals", "out", name, "error", (e as Error).message);
    }
  };

  if (src.events) {
    if ((profile.latitude == null || profile.longitude == null) && profile.city && weatherEnabled(ctx.db)) {
      await attempt("geocode", async () => {
        const g = await geocode(ctx.db, profile.city!, profile.country);
        if (g) profile = saveLocationProfile(ctx, locationId, { latitude: g.latitude, longitude: g.longitude });
      });
    }
    if (profile.latitude != null && profile.longitude != null) {
      const at = { lat: profile.latitude, lon: profile.longitude };
      await attempt(src.events, async () => add("local_event", src.events === "predicthq" ? await predictHqEvents(ctx.db, at, today, addDays(today, 45)) : await ticketmasterEvents(ctx.db, at, today, addDays(today, 45))));
    } else errors.push("Keine Koordinaten für den Standort: lokale Events brauchen Ort oder Koordinaten im Prognose-Profil.");
  }
  if (src.schoolHolidays && profile.region) {
    await attempt("openholidays", async () => add("school_holiday", await schoolHolidays(profile.country, profile.region!, addDays(today, -365), addDays(today, 180))));
  }
  if (src.searchTrends) {
    const terms = [...new Set([...topSellers(ctx, locationId, 10), ...(cfg.keywords ?? [])])].slice(0, 20);
    if (terms.length) await attempt("serpapi", async () => add("search_trend", await googleTrends(ctx.db, terms, profile.region ?? profile.country)));
  }
  if (src.aiTrends) {
    await attempt("ai_scan", async () => {
      for (const t of await aiTrendScan(ctx.db, { city: profile.city, country: profile.country, kind: loc?.kind ?? "hospitality", menu: menuProducts(ctx).map((p) => p.name) })) add(t.kind, [t]);
    });
  }

  // trends are snapshots: replace the previous result of the same source
  ctx.db.tx(() => {
    for (const [kind, xs] of real) {
      const sources = [...new Set(xs.map((x) => x.source))];
      if (TREND_KINDS.includes(kind)) ctx.db.run(`DELETE FROM market_signals WHERE location_id = ? AND kind = ? AND source IN (${sources.map(() => "?").join(",")})`, locationId, kind, ...sources);
      for (const x of xs) upsert(ctx, locationId, x);
    }
    // demo data only where no real provider delivers
    const realKinds = new Set(real.keys());
    if (src.events) realKinds.add("local_event");
    if (src.searchTrends) realKinds.add("search_trend");
    if (src.aiTrends) ["food_trend", "drink_trend", "social_trend"].forEach((k) => realKinds.add(k as SignalKind));
    if (src.schoolHolidays && profile.region) realKinds.add("school_holiday");
    for (const k of realKinds) ctx.db.run("DELETE FROM market_signals WHERE location_id = ? AND kind = ? AND simulated = 1", locationId, k);
    if (src.demoData) {
      const sim = simulateSignals({ seed: locationId, city: profile.city, from: today, to: addDays(today, 45), today, products: menuProducts(ctx) }).filter((x) => !realKinds.has(x.kind));
      const simTrendKinds = [...new Set(sim.filter((x) => TREND_KINDS.includes(x.kind)).map((x) => x.kind))];
      for (const k of simTrendKinds) ctx.db.run("DELETE FROM market_signals WHERE location_id = ? AND kind = ? AND simulated = 1", locationId, k);
      for (const x of sim) upsert(ctx, locationId, x);
    } else ctx.db.run("DELETE FROM market_signals WHERE location_id = ? AND simulated = 1", locationId);
    // past events are not needed any more (holidays are kept a year for learning)
    ctx.db.run("DELETE FROM market_signals WHERE location_id = ? AND kind = 'local_event' AND ends_on < ? AND status != 'imported'", locationId, addDays(today, -60));
  });
  ctx.db.setSetting(`signals.refreshed.${locationId}`, new Date().toISOString());
  return { refreshed_at: new Date().toISOString(), sources: src, errors, count: ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM market_signals WHERE location_id = ?", locationId)!.n };
}

/** Background job: refresh signals of all open restaurant/bar locations. */
export async function refreshAllSignals(ctx: Ctx) {
  if (getIntegration(ctx.db, "signals").enabled === false) return;
  for (const l of ctx.db.all<{ id: string }>("SELECT id FROM locations WHERE active = 1 AND kind != 'retail'")) await refreshSignals(ctx, l.id);
}

/** Refreshes if the last refresh is older than `maxAgeHours` (or never happened). */
export async function ensureSignals(ctx: Ctx, locationId: string, maxAgeHours = 12) {
  const cfg = getIntegration(ctx.db, "signals");
  if (cfg.enabled === false) return;
  const last = ctx.db.getSetting<string | null>(`signals.refreshed.${locationId}`, null);
  if (last && Date.now() - new Date(last).getTime() < maxAgeHours * 3600_000) return;
  await refreshSignals(ctx, locationId);
}

export function setSignalStatus(ctx: Ctx, id: string, patch: { status?: "active" | "ignored"; impact_percent?: number | null }) {
  const s = ctx.db.get<SignalRow>("SELECT * FROM market_signals WHERE id = ?", id);
  if (!s) throw notFound("signal");
  if (patch.status) ctx.db.run("UPDATE market_signals SET status = ? WHERE id = ?", patch.status, id);
  if (patch.impact_percent !== undefined) ctx.db.run("UPDATE market_signals SET impact_percent = ? WHERE id = ?", patch.impact_percent, id);
  return ctx.db.get<SignalRow>("SELECT * FROM market_signals WHERE id = ?", id)!;
}

const EVENT_KIND: Record<string, string> = { sports: "sports", festival: "festival", christmas_market: "festival", fair: "fair", concert: "local_event", conference: "fair" };

/** Copies a local event into the event planner (with tasks); the forecast then uses the event. */
export function importSignalAsEvent(ctx: Ctx, id: string, employeeId?: string) {
  const s = ctx.db.get<SignalRow>("SELECT * FROM market_signals WHERE id = ?", id);
  if (!s || s.kind !== "local_event") throw notFound("signal");
  if (s.event_id && ctx.db.get("SELECT id FROM business_events WHERE id = ?", s.event_id)) return ctx.db.get("SELECT * FROM business_events WHERE id = ?", s.event_id);
  const kind = EVENT_KIND[s.category] ?? "local_event";
  const e = ctx.db.insert<{ id: string }>("business_events", {
    location_id: s.location_id, name: s.title, kind, status: "planned", starts_at: `${s.starts_on}T00:00`, ends_at: `${s.ends_on ?? s.starts_on}T23:59`,
    impact_percent: s.impact_percent ?? eventImpactPercent(s), tasks: defaultTasks(kind as never), menu: [],
    notes: [s.description, s.attendance ? `Erwartete Besucher: ${s.attendance}` : null, s.distance_km != null ? `Entfernung: ${s.distance_km} km` : null, s.url].filter(Boolean).join("\n"),
    created_by: employeeId ?? null,
  });
  ctx.db.run("UPDATE market_signals SET status = 'imported', event_id = ? WHERE id = ?", e.id, id);
  return ctx.db.get("SELECT * FROM business_events WHERE id = ?", e.id);
}

// ---------------------------------------------------------------------------- for the forecast

export interface DaySignals {
  events: { id: string; title: string; category: string; impact_percent: number; attendance: number | null; distance_km: number | null; simulated: boolean }[];
  schoolHoliday: string | null;
}

/** Active local events and school holidays per date between from and to. */
export function signalsByDate(ctx: Ctx, locationId: string, from: string, to: string): Map<string, DaySignals> {
  const m = new Map<string, DaySignals>();
  const get = (d: string) => m.get(d) ?? (m.set(d, { events: [], schoolHoliday: null }), m.get(d)!);
  for (const s of listSignals(ctx, locationId, { kinds: ["local_event", "school_holiday"], from, to })) {
    if (s.status !== "active" || !s.starts_on) continue;
    const start = s.starts_on < from ? from : s.starts_on;
    const end = (s.ends_on ?? s.starts_on) > to ? to : (s.ends_on ?? s.starts_on);
    for (let d = start; d <= end; d = addDays(d, 1)) {
      if (s.kind === "school_holiday") get(d).schoolHoliday ??= s.title;
      else if ((s.impact_percent ?? 0) > 0) get(d).events.push({ id: s.id, title: s.title, category: s.category, impact_percent: s.impact_percent ?? 0, attendance: s.attendance ?? null, distance_km: s.distance_km ?? null, simulated: !!s.simulated });
    }
  }
  return m;
}

export interface ProductTrend {
  product_id: string;
  name: string;
  factor: number;
  signal: { id: string; title: string; kind: SignalKind; change_percent: number | null; score: number | null; simulated: boolean };
}

/** Menu items linked to active trends, with the demand factor of the strongest trend. */
export function productTrends(ctx: Ctx, locationId: string): ProductTrend[] {
  const trends = listSignals(ctx, locationId, { kinds: ["search_trend", "food_trend", "drink_trend"] }).filter((s) => s.status === "active" && s.change_percent != null);
  if (!trends.length) return [];
  const products = menuProducts(ctx);
  const best = new Map<string, ProductTrend>();
  for (const t of trends) {
    for (const p of matchTrend(t, products)) {
      const factor = trendDemandFactor(t.change_percent);
      const cur = best.get(p.product_id);
      if (!cur || Math.abs(factor - 1) > Math.abs(cur.factor - 1))
        best.set(p.product_id, { product_id: p.product_id, name: p.name, factor, signal: { id: t.id, title: t.title, kind: t.kind, change_percent: t.change_percent ?? null, score: t.score ?? null, simulated: !!t.simulated } });
    }
  }
  return [...best.values()].sort((a, b) => b.factor - a.factor);
}
