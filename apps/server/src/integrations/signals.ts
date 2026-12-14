import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { MarketSignal } from "@payrio/core";
import type { Db } from "../db/index.js";
import { AI_MODEL, aiClient } from "./ai.js";
import { getIntegration } from "./config.js";
import { http } from "./http.js";

/**
 * Providers for market signals. Each returns MarketSignal[] and throws on errors (the caller
 * logs and falls back to the simulator for that kind of signal).
 *
 *  - PredictHQ        local events with predicted attendance   https://docs.predicthq.com/api/events/search-events
 *  - Ticketmaster     local events (Discovery API v2)            https://developer.ticketmaster.com
 *  - OpenHolidays     school holidays (free, no key)             https://openholidaysapi.org
 *  - SerpApi          Google Trends interest over time           https://serpapi.com/google-trends-api
 *  - Claude           food, drink and social trends (web search)
 */

const haversineKm = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(x)) * 10) / 10;
};

/** Network providers stay off in tests unless a test configures them explicitly. */
export const providersAllowed = (db: Db) => process.env.NODE_ENV !== "test" || db.getSetting("integration.signals", null) !== null;

// ---------------------------------------------------------------------------- local events

const PHQ_CATEGORIES = "concerts,sports,festivals,expos,conferences,performing-arts,community";
const PHQ_MAP: Record<string, string> = { concerts: "concert", sports: "sports", festivals: "festival", expos: "fair", conferences: "conference", "performing-arts": "performing_arts", community: "community" };

export async function predictHqEvents(db: Db, at: { lat: number; lon: number }, from: string, to: string): Promise<MarketSignal[]> {
  const s = getIntegration(db, "signals");
  const url = new URL("https://api.predicthq.com/v1/events/");
  url.searchParams.set("within", `${s.radiusKm ?? 5}km@${at.lat},${at.lon}`);
  url.searchParams.set("active.gte", from);
  url.searchParams.set("active.lte", to);
  url.searchParams.set("category", PHQ_CATEGORIES);
  url.searchParams.set("state", "active,predicted");
  url.searchParams.set("sort", "-phq_attendance");
  url.searchParams.set("limit", "200");
  const r = await http<{ results?: { id: string; title: string; category: string; start: string; end?: string; phq_attendance?: number | null; location?: [number, number]; description?: string }[] }>(url.toString(), {
    headers: { authorization: `Bearer ${s.predicthqToken}` },
    timeoutMs: 20_000,
  });
  return (r.data.results ?? []).map((e) => ({
    kind: "local_event" as const, source: "predicthq", external_id: e.id, title: e.title, category: PHQ_MAP[e.category] ?? e.category,
    starts_on: e.start.slice(0, 10), ends_on: (e.end ?? e.start).slice(0, 10), attendance: e.phq_attendance ?? null,
    distance_km: e.location ? haversineKm(at, { lon: e.location[0], lat: e.location[1] }) : null, description: e.description?.slice(0, 500) ?? null,
  }));
}

/** Ticketmaster has no attendance; a typical size per segment is used instead. */
const TM_SIZE: Record<string, [string, number]> = { Sports: ["sports", 15000], Music: ["concert", 3000], "Arts & Theatre": ["performing_arts", 800], Film: ["community", 300], Miscellaneous: ["community", 1500] };

export async function ticketmasterEvents(db: Db, at: { lat: number; lon: number }, from: string, to: string): Promise<MarketSignal[]> {
  const s = getIntegration(db, "signals");
  const url = new URL("https://app.ticketmaster.com/discovery/v2/events.json");
  url.searchParams.set("apikey", s.ticketmasterKey!);
  url.searchParams.set("latlong", `${at.lat},${at.lon}`);
  url.searchParams.set("radius", String(s.radiusKm ?? 5));
  url.searchParams.set("unit", "km");
  url.searchParams.set("startDateTime", `${from}T00:00:00Z`);
  url.searchParams.set("endDateTime", `${to}T23:59:59Z`);
  url.searchParams.set("size", "100");
  url.searchParams.set("sort", "date,asc");
  type TmEvent = { id: string; name: string; url?: string; distance?: number; dates?: { start?: { localDate?: string } }; classifications?: { segment?: { name?: string } }[]; _embedded?: { venues?: { location?: { latitude: string; longitude: string } }[] } };
  const r = await http<{ _embedded?: { events?: TmEvent[] } }>(url.toString(), { timeoutMs: 20_000 });
  return (r.data._embedded?.events ?? []).filter((e) => e.dates?.start?.localDate).map((e) => {
    const [category, size] = TM_SIZE[e.classifications?.[0]?.segment?.name ?? ""] ?? ["community", 1500];
    const v = e._embedded?.venues?.[0]?.location;
    return {
      kind: "local_event" as const, source: "ticketmaster", external_id: e.id, title: e.name, category, url: e.url ?? null,
      starts_on: e.dates!.start!.localDate!, ends_on: e.dates!.start!.localDate!, attendance: size,
      distance_km: e.distance ?? (v ? haversineKm(at, { lat: Number(v.latitude), lon: Number(v.longitude) }) : null),
    };
  });
}

// ---------------------------------------------------------------------------- school holidays

export async function schoolHolidays(country: string, region: string, from: string, to: string): Promise<MarketSignal[]> {
  const url = new URL("https://openholidaysapi.org/SchoolHolidays");
  url.searchParams.set("countryIsoCode", country);
  url.searchParams.set("subdivisionCode", region);
  url.searchParams.set("languageIsoCode", "DE");
  url.searchParams.set("validFrom", from);
  url.searchParams.set("validTo", to);
  const r = await http<{ id: string; startDate: string; endDate: string; name?: { language: string; text: string }[] }[]>(url.toString(), { timeoutMs: 15_000 });
  return (Array.isArray(r.data) ? r.data : []).map((h) => ({
    kind: "school_holiday" as const, source: "openholidays", external_id: h.id, title: h.name?.find((n) => n.language === "DE")?.text ?? h.name?.[0]?.text ?? "Schulferien",
    category: "school_holiday", starts_on: h.startDate, ends_on: h.endDate,
  }));
}

// ---------------------------------------------------------------------------- search trends

/**
 * Google Trends interest over the last 3 months via SerpApi, up to 5 terms per request.
 * change_percent compares the last 4 weeks with the weeks before.
 */
export async function googleTrends(db: Db, keywords: string[], geo: string): Promise<MarketSignal[]> {
  const s = getIntegration(db, "signals");
  const out: MarketSignal[] = [];
  for (let i = 0; i < keywords.length; i += 5) {
    const batch = keywords.slice(i, i + 5);
    const url = new URL("https://serpapi.com/search.json");
    url.searchParams.set("engine", "google_trends");
    url.searchParams.set("q", batch.join(","));
    url.searchParams.set("geo", geo);
    url.searchParams.set("date", "today 3-m");
    url.searchParams.set("data_type", "TIMESERIES");
    url.searchParams.set("api_key", s.serpApiKey!);
    const r = await http<{ interest_over_time?: { timeline_data?: { values?: { query: string; extracted_value?: number }[] }[] } }>(url.toString(), { timeoutMs: 30_000 });
    const timeline = r.data.interest_over_time?.timeline_data ?? [];
    for (const k of batch) {
      const series = timeline.map((t) => t.values?.find((v) => v.query === k)?.extracted_value ?? 0);
      if (!series.length) continue;
      const recent = series.slice(-4);
      const before = series.slice(0, -4);
      const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
      const change = avg(before) > 0 ? Math.round(((avg(recent) - avg(before)) / avg(before)) * 100) : null;
      out.push({ kind: "search_trend", source: "serpapi", external_id: `gt-${k.toLowerCase()}`, title: k, category: "search", keyword: k, score: Math.round(avg(recent)), change_percent: change, url: `https://trends.google.com/trends/explore?geo=${geo}&q=${encodeURIComponent(k)}` });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------- AI trend scan

const AiTrends = z.object({
  trends: z.array(
    z.object({
      kind: z.enum(["food_trend", "drink_trend", "social_trend"]),
      title: z.string(),
      keyword: z.string(),
      category: z.string().default(""),
      momentum: z.enum(["rising", "stable", "falling"]).default("rising"),
      description: z.string().default(""),
      url: z.string().nullish(),
    }),
  ),
});

/** Client factory; tests replace it with a fake. */
export let trendClient: (db: Db) => Pick<Anthropic, "beta"> = (db) => aiClient(db);
export function setTrendClient(f: typeof trendClient) {
  trendClient = f;
}

/**
 * Asks Claude (with web search) for current food, drink and social media trends that matter
 * for a restaurant or bar in the city. Returns at most 12 trends.
 */
export async function aiTrendScan(db: Db, opts: { city: string | null; country: string; kind: string; menu: string[] }): Promise<MarketSignal[]> {
  const prompt = `You research trends for a ${opts.kind === "retail" ? "shop" : "restaurant/bar"} in ${opts.city ?? "the city"} (${opts.country}).
Search the web for what is trending right now (last 4–6 weeks) in food, drinks and social media content for hospitality in this city and country:
dishes, drinks, ingredients, hashtags and video formats on Instagram and TikTok. Menu for context: ${opts.menu.slice(0, 40).join(", ")}.
Answer ONLY with JSON: {"trends":[{"kind":"food_trend|drink_trend|social_trend","title":"short German title","keyword":"search term or hashtag","category":"food|drink|format|hashtag","momentum":"rising|stable|falling","description":"one German sentence why it matters and how to use it","url":"source"}]}. 6 to 12 trends.`;
  const res = await trendClient(db).beta.messages.create({
    model: AI_MODEL,
    max_tokens: 8000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low" },
    tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 5 }],
    messages: [{ role: "user", content: prompt }],
  } as unknown as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming);
  const text = (res.content as { type: string; text?: string }[]).filter((b) => b.type === "text").map((b) => b.text).join("\n");
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  const parsed = AiTrends.safeParse(JSON.parse(json || "{}"));
  if (!parsed.success) throw new Error("AI trend scan returned no usable trends");
  const change = { rising: 40, stable: 0, falling: -25 } as const;
  return parsed.data.trends.slice(0, 12).map((t) => ({
    kind: t.kind, source: "ai_scan", external_id: `ai-${t.keyword.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-")}`, title: t.title, keyword: t.keyword,
    category: t.category || (t.kind === "social_trend" ? "format" : t.kind === "drink_trend" ? "drink" : "food"), change_percent: change[t.momentum], score: t.momentum === "rising" ? 70 : 50,
    description: t.description, url: t.url ?? null,
  }));
}
