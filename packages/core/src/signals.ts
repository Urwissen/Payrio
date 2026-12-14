/**
 * External market signals for planning: local events nearby, school holidays, search trends
 * (Google Trends) and food, drink and social media trends. Pure functions only; fetching lives
 * in the server. The same model works with real providers and with the built-in simulator
 * (demo data until API keys are set).
 *
 *  - Local events change the demand of a whole day: eventImpactPercent() turns attendance and
 *    distance into an expected change in percent.
 *  - Trends change the product mix: matchTrends() links a trend to menu items, and
 *    trendDemandFactor() turns the change of interest into a mild uplift for those items.
 */

export type SignalKind = "local_event" | "school_holiday" | "search_trend" | "food_trend" | "drink_trend" | "social_trend";

export interface MarketSignal {
  kind: SignalKind;
  /** predicthq, ticketmaster, openholidays, serpapi, ai_scan, simulator, manual */
  source: string;
  /** stable id at the source, used to update instead of duplicate */
  external_id: string;
  title: string;
  /** events: sports, concert, festival, fair, conference, community …; trends: food, drink, format, hashtag */
  category: string;
  /** search term or hashtag the trend is about */
  keyword?: string | null;
  /** YYYY-MM-DD */
  starts_on?: string | null;
  ends_on?: string | null;
  /** expected visitors of an event */
  attendance?: number | null;
  distance_km?: number | null;
  /** interest 0–100 (trends) */
  score?: number | null;
  /** change of interest vs. the previous period in percent (trends) */
  change_percent?: number | null;
  url?: string | null;
  description?: string | null;
  simulated?: boolean;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

import { easterSunday } from "./holidays.js";

/**
 * Expected change of a restaurant's or bar's demand in percent caused by an event nearby.
 * Grows with the logarithm of the attendance and falls with distance. Sports and concerts
 * bring guests before and after; conferences mostly at lunch and after work.
 */
export function eventImpactPercent(e: { attendance?: number | null; distance_km?: number | null; category?: string | null }): number {
  const attendance = Math.max(0, e.attendance ?? 1500);
  if (attendance < 300) return 0;
  const d = e.distance_km ?? 2;
  const proximity = d <= 0.5 ? 1 : d <= 1.5 ? 0.8 : d <= 3 ? 0.55 : d <= 6 ? 0.3 : d <= 10 ? 0.15 : 0.05;
  const size = 4 * Math.log2(attendance / 300);
  const cat = (e.category ?? "").toLowerCase();
  const weight = ["sports", "concert", "festival", "expo", "fair", "christmas_market"].includes(cat) ? 1.2 : cat === "conference" ? 0.9 : cat === "community" ? 0.7 : 1;
  return Math.round(clamp(size * proximity * weight, 0, 60));
}

/** Multiplier for menu items linked to a trend (+25 % at most, −15 % at least). */
export function trendDemandFactor(changePercent: number | null | undefined): number {
  return Math.round((1 + clamp((changePercent ?? 0) / 400, -0.15, 0.25)) * 1000) / 1000;
}

/** Lower case, umlauts folded, only letters and digits (for matching across languages). */
export function normaliseTerm(s: string): string {
  return s
    .toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const STOP = new Set(["the", "and", "mit", "und", "der", "die", "das", "vom", "von", "fass", "glas", "flasche", "klein", "gross", "hausgemacht"]);

/** Words of a term that carry meaning (4+ letters, no filler words). */
function tokens(s: string): string[] {
  return normaliseTerm(s).split(" ").filter((w) => w.length >= 4 && !STOP.has(w));
}

/**
 * Whether a product name (or category) is about a trend keyword. A keyword matches when the
 * product contains it as a whole, or every meaningful word of the keyword appears in the
 * product (word stems: "Burger" matches "Smash Burger"; "Spritz" matches "Aperol Spritz").
 */
export function termMatches(keyword: string, text: string): boolean {
  const k = normaliseTerm(keyword);
  const t = normaliseTerm(text);
  if (!k || !t) return false;
  if (` ${t} `.includes(` ${k} `)) return true;
  const kt = tokens(keyword);
  if (!kt.length) return false;
  const tt = tokens(text);
  return kt.every((w) => tt.some((x) => x === w || (w.length >= 5 && (x.startsWith(w) || w.startsWith(x)) && Math.min(x.length, w.length) >= 5)));
}

export interface TrendProductMatch {
  product_id: string;
  name: string;
  category?: string | null;
}

/** Products linked to a trend, by product name or category name. */
export function matchTrend(signal: Pick<MarketSignal, "keyword" | "title">, products: { id: string; name: string; category?: string | null }[]): TrendProductMatch[] {
  const keys = [signal.keyword, signal.title].filter((x): x is string => !!x);
  return products
    .filter((p) => keys.some((k) => termMatches(k, p.name) || (p.category ? termMatches(k, p.category) : false)))
    .map((p) => ({ product_id: p.id, name: p.name, category: p.category ?? null }));
}

/**
 * Time to publish a social post for a day: about two hours before the busiest hour (people
 * decide where to go), but not before 08:00 or after 20:00.
 */
export function bestPostTime(shares: { hour: number; orders: number }[] | undefined, prefer: "lunch" | "evening" | "peak" = "peak"): string {
  const list = shares ?? [];
  const pick = (xs: typeof list) => (xs.length ? xs.reduce((a, b) => (b.orders > a.orders ? b : a)) : null);
  const peak = prefer === "lunch" ? pick(list.filter((s) => s.hour >= 11 && s.hour <= 14)) : prefer === "evening" ? pick(list.filter((s) => s.hour >= 17)) : pick(list);
  const fallback = prefer === "lunch" ? 12 : 19;
  const hour = clamp((peak?.hour ?? fallback) - 2, 8, 20);
  return `${String(hour).padStart(2, "0")}:${prefer === "lunch" || hour < 12 ? "30" : "00"}`;
}

/** Hashtags for a post: trend keywords, the city and the topic. At most 8, no duplicates. */
export function hashtagsFor(opts: { city?: string | null; keywords?: (string | null | undefined)[]; extra?: string[] }): string[] {
  const tag = (s: string) => {
    const words = s.replace(/^#/, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const t = words.map((w, i) => (i === 0 ? w : w[0].toUpperCase() + w.slice(1))).join("");
    return t ? `#${t}` : "";
  };
  const city = opts.city ? opts.city.replace(/\s+/g, "") : null;
  const all = [...(opts.keywords ?? []).filter((x): x is string => !!x).map(tag), ...(opts.extra ?? []).map(tag), ...(city ? [`#${city}`, `#${city}Food`, `#${city}Eats`] : [])];
  const seen = new Set<string>();
  return all.filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase())).slice(0, 8);
}

// ---------------------------------------------------------------------------- simulator

/** Small deterministic random generator (mulberry32) seeded from a string. */
export function seededRandom(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY = 86_400_000;
const addDays = (date: string, n: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const monthOf = (date: string) => Number(date.slice(5, 7));

interface TrendTemplate {
  kind: SignalKind;
  keyword: string;
  title: string;
  category: string;
  description: string;
  /** months (1–12) when the trend peaks; empty = all year */
  season?: number[];
  base: number;
}

/** Food, drink and social trends the simulator draws from (realistic, seasonal). */
const TRENDS: TrendTemplate[] = [
  { kind: "drink_trend", keyword: "Glühwein", title: "Glühwein & heiße Drinks", category: "drink", description: "Suchinteresse steigt mit Weihnachtsmärkten und Kälte.", season: [11, 12], base: 70 },
  { kind: "drink_trend", keyword: "Spritz", title: "Spritz-Varianten (Hugo, Limoncello, Aperol)", category: "drink", description: "Terrassen-Klassiker, starker Anstieg ab 20 °C.", season: [5, 6, 7, 8], base: 65 },
  { kind: "drink_trend", keyword: "Espresso Martini", title: "Espresso Martini", category: "drink", description: "Beliebter Cocktail für Bar und Afterwork.", base: 55 },
  { kind: "drink_trend", keyword: "Alkoholfreies Bier", title: "Alkoholfrei: Bier, Mocktails, Zero-Spirits", category: "drink", description: "Wächst ganzjährig, Spitze im Dry January.", season: [1], base: 60 },
  { kind: "drink_trend", keyword: "Matcha", title: "Matcha (Latte, Iced, Tonic)", category: "drink", description: "Vor allem bei 18–34-Jährigen auf Instagram und TikTok.", base: 58 },
  { kind: "food_trend", keyword: "Smash Burger", title: "Smash Burger", category: "food", description: "Dünn gepresste Patties mit Kruste, viral auf TikTok.", base: 62 },
  { kind: "food_trend", keyword: "Dubai Schokolade", title: "Dubai-Schokolade & Pistazie", category: "food", description: "Pistaziencreme mit Kadayif in Desserts, Crêpes und Drinks.", base: 75 },
  { kind: "food_trend", keyword: "Bowl", title: "Bowls & Poke", category: "food", description: "Leichte Mittagsgerichte, stark bei Lieferung.", season: [1, 5, 6, 7], base: 50 },
  { kind: "food_trend", keyword: "Vegan", title: "Vegan & Veganuary", category: "food", description: "Pflanzliche Gerichte, Höhepunkt im Januar.", season: [1], base: 52 },
  { kind: "food_trend", keyword: "Gans", title: "Gänsebraten & Festtagsmenü", category: "food", description: "Saisonales Suchinteresse für Firmen- und Familienessen.", season: [11, 12], base: 60 },
  { kind: "food_trend", keyword: "Brunch", title: "Brunch am Wochenende", category: "food", description: "Konstant hohes Interesse am Samstag und Sonntag.", base: 64 },
  { kind: "social_trend", keyword: "behindthescenes", title: "Behind-the-Scenes-Reels aus der Küche", category: "format", description: "Kurze Videos aus Küche und Bar erzielen die höchste Reichweite.", base: 70 },
  { kind: "social_trend", keyword: "foodasmr", title: "Food-ASMR & Close-ups", category: "format", description: "Nahaufnahmen mit Ton: Brutzeln, Einschenken, Anschneiden.", base: 60 },
  { kind: "social_trend", keyword: "staffpicks", title: "Team-Empfehlungen (\"Was isst unser Team?\")", category: "format", description: "Gesichter aus dem Team schaffen Vertrauen und Kommentare.", base: 55 },
  { kind: "social_trend", keyword: "weihnachtsfeier", title: "#Weihnachtsfeier & Gruppenmenüs", category: "hashtag", description: "Gruppen suchen jetzt kurzfristig Tische.", season: [11, 12], base: 66 },
  { kind: "social_trend", keyword: "dryjanuary", title: "#DryJanuary", category: "hashtag", description: "Alkoholfreie Drinks zeigen und bewerben.", season: [1], base: 62 },
];

interface EventTemplate {
  title: string;
  category: string;
  attendance: [number, number];
  /** allowed weekdays (0 = Sunday) */
  weekdays: number[];
  /** months (1–12); empty = all year */
  months?: number[];
  days?: number;
}

const EVENTS: EventTemplate[] = [
  { title: "Heimspiel Fußball", category: "sports", attendance: [22000, 74000], weekdays: [0, 6] },
  { title: "Basketball: Heimspiel", category: "sports", attendance: [6000, 14000], weekdays: [3, 5, 0] },
  { title: "Konzert in der Arena", category: "concert", attendance: [8000, 17000], weekdays: [4, 5, 6] },
  { title: "Club-Konzert", category: "concert", attendance: [600, 1800], weekdays: [3, 4, 5, 6] },
  { title: "Theaterpremiere", category: "performing_arts", attendance: [400, 1200], weekdays: [4, 5, 6] },
  { title: "Fachmesse", category: "fair", attendance: [9000, 30000], weekdays: [2, 3, 4], days: 3 },
  { title: "Kongress", category: "conference", attendance: [1500, 5000], weekdays: [1, 2, 3, 4], days: 2 },
  { title: "Flohmarkt", category: "community", attendance: [1500, 5000], weekdays: [0] },
  { title: "Stadtfest", category: "festival", attendance: [20000, 60000], weekdays: [5, 6, 0], months: [5, 6, 7, 8, 9], days: 3 },
  { title: "Open-Air-Kino", category: "festival", attendance: [500, 1500], weekdays: [3, 4, 5, 6], months: [6, 7, 8] },
  { title: "Stadtlauf", category: "sports", attendance: [5000, 15000], weekdays: [0], months: [4, 5, 9, 10] },
  { title: "Weihnachtsmarkt (Abendöffnung)", category: "christmas_market", attendance: [5000, 20000], weekdays: [5, 6], months: [11, 12] },
];

export interface SimulatorOptions {
  /** location id or any stable text, so every location gets its own data */
  seed: string;
  city?: string | null;
  /** first and last day (YYYY-MM-DD) for events */
  from: string;
  to: string;
  /** "today" for trend values */
  today: string;
  /** products to make sure some trends match the menu */
  products?: { name: string }[];
}

/**
 * Demo data for every signal type, deterministic for seed and dates, so the forecast, the
 * recommendations and the social planner can be tried before API keys are set.
 */
export function simulateSignals(o: SimulatorOptions): MarketSignal[] {
  const out: MarketSignal[] = [];
  const city = o.city || "Stadt";
  // local events: walk the days, each template may happen with a small chance
  for (let d = o.from; d <= o.to; d = addDays(d, 1)) {
    const rnd = seededRandom(`${o.seed}:${d}`);
    for (const [i, t] of EVENTS.entries()) {
      if (!t.weekdays.includes(weekday(d))) continue;
      if (t.months && !t.months.includes(monthOf(d))) continue;
      const chance = t.category === "christmas_market" ? 0.9 : t.category === "sports" ? 0.28 : 0.12;
      if (rnd() > chance) continue;
      const attendance = Math.round((t.attendance[0] + rnd() * (t.attendance[1] - t.attendance[0])) / 100) * 100;
      const distance = Math.round((0.3 + rnd() * 6) * 10) / 10;
      const ends = addDays(d, (t.days ?? 1) - 1);
      out.push({
        kind: "local_event", source: "simulator", external_id: `sim-ev-${i}-${d}`, title: `${t.title} ${city}`, category: t.category,
        starts_on: d, ends_on: ends, attendance, distance_km: distance, simulated: true,
        description: `${attendance.toLocaleString("de-DE")} erwartete Besucher, ${distance.toLocaleString("de-DE")} km entfernt`,
      });
    }
  }
  // school holidays: typical periods (real dates come from the OpenHolidays API)
  for (let y = Number(o.from.slice(0, 4)) - 1; y <= Number(o.to.slice(0, 4)); y++) {
    const easter = easterSunday(y).toISOString().slice(0, 10);
    const periods: [string, string, string][] = [
      ["Winterferien", `${y}-02-02`, `${y}-02-07`],
      ["Osterferien", addDays(easter, -6), addDays(easter, 8)],
      ["Sommerferien", `${y}-07-09`, `${y}-08-22`],
      ["Herbstferien", `${y}-10-19`, `${y}-10-31`],
      ["Weihnachtsferien", `${y}-12-22`, `${y + 1}-01-02`],
    ];
    for (const [name, start, end] of periods) {
      if (end < addDays(o.from, -366) || start > o.to) continue;
      out.push({ kind: "school_holiday", source: "simulator", external_id: `sim-sh-${start}`, title: name, category: "school_holiday", starts_on: start, ends_on: end, simulated: true });
    }
  }
  // trends: value depends on the month (season) and a stable random part per location
  const month = monthOf(o.today);
  const names = (o.products ?? []).map((p) => p.name);
  for (const t of TRENDS) {
    const rnd = seededRandom(`${o.seed}:${t.keyword}:${o.today.slice(0, 7)}`);
    const inSeason = !t.season || t.season.includes(month);
    const nextSeason = !!t.season && t.season.includes(((month % 12) + 1));
    if (t.season && !inSeason && !nextSeason) continue;
    const change = Math.round(inSeason ? 15 + rnd() * 70 : nextSeason ? 25 + rnd() * 40 : -10 + rnd() * 50);
    const score = Math.round(clamp(t.base * (inSeason ? 1.15 : 0.9) + (rnd() - 0.5) * 20, 5, 100));
    out.push({ kind: t.kind, source: "simulator", external_id: `sim-tr-${normaliseTerm(t.keyword).replace(/ /g, "-")}`, title: t.title, category: t.category, keyword: t.keyword, score, change_percent: change, description: t.description, starts_on: o.today, simulated: true });
  }
  // search trends for some menu items (shows that trends link to the own products)
  for (const n of names.slice(0, 40)) {
    const rnd = seededRandom(`${o.seed}:p:${n}:${o.today.slice(0, 7)}`);
    if (rnd() > 0.2) continue;
    const word = tokens(n)[0];
    if (!word) continue;
    const keyword = n.replace(/\s*\d+([,.]\d+)?\s*(l|ml|cl|g|kg)\b.*$/i, "").trim();
    out.push({ kind: "search_trend", source: "simulator", external_id: `sim-st-${normaliseTerm(keyword).replace(/ /g, "-")}`, title: keyword, category: "search", keyword, score: Math.round(20 + rnd() * 70), change_percent: Math.round(-35 + rnd() * 90), description: `Google-Suchinteresse in ${city}, letzte 4 Wochen gegenüber den 8 Wochen davor`, starts_on: o.today, simulated: true });
  }
  return out;
}
