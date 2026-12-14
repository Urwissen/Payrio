import type { Db } from "../db/index.js";
import { getIntegration, logIntegration } from "./config.js";
import { http } from "./http.js";

/**
 * Weather from Open-Meteo (https://open-meteo.com): daily forecast up to 16 days ahead and
 * observed history for learning how weather changes demand. Results are cached in weather_daily.
 * Without an API key the free endpoints are used (non-commercial terms); with a key the
 * customer endpoints.
 */

export interface WeatherDay {
  date: string;
  temp_max: number | null;
  temp_min: number | null;
  precipitation_mm: number | null;
  precipitation_probability: number | null;
  weather_code: number | null;
  kind: "forecast" | "observed";
}

const DAILY = "temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code";

function hosts(db: Db) {
  const key = getIntegration(db, "weather").apiKey;
  return key
    ? { forecast: "https://customer-api.open-meteo.com", archive: "https://customer-archive-api.open-meteo.com", geo: "https://customer-geocoding-api.open-meteo.com", key }
    : { forecast: "https://api.open-meteo.com", archive: "https://archive-api.open-meteo.com", geo: "https://geocoding-api.open-meteo.com", key: undefined };
}

/** On unless switched off. In tests only when configured explicitly, so test runs stay offline. */
export function weatherEnabled(db: Db) {
  if (getIntegration(db, "weather").enabled === false) return false;
  return process.env.NODE_ENV !== "test" || db.getSetting("integration.weather", null) !== null;
}

interface DailyResponse {
  daily?: { time: string[]; temperature_2m_max?: (number | null)[]; temperature_2m_min?: (number | null)[]; precipitation_sum?: (number | null)[]; precipitation_probability_max?: (number | null)[]; weather_code?: (number | null)[] };
}

function toDays(r: DailyResponse, kind: WeatherDay["kind"]): WeatherDay[] {
  const d = r.daily;
  if (!d?.time) return [];
  return d.time.map((date, i) => ({
    date,
    temp_max: d.temperature_2m_max?.[i] ?? null,
    temp_min: d.temperature_2m_min?.[i] ?? null,
    precipitation_mm: d.precipitation_sum?.[i] ?? null,
    precipitation_probability: d.precipitation_probability_max?.[i] ?? null,
    weather_code: d.weather_code?.[i] ?? null,
    kind,
  }));
}

/** Looks up coordinates for a city (used when a location profile has none). */
export async function geocode(db: Db, city: string, countryCode?: string): Promise<{ latitude: number; longitude: number; name: string } | null> {
  const h = hosts(db);
  const url = new URL("/v1/search", h.geo);
  url.searchParams.set("name", city);
  url.searchParams.set("count", "1");
  url.searchParams.set("language", "de");
  if (countryCode) url.searchParams.set("countryCode", countryCode.slice(0, 2));
  if (h.key) url.searchParams.set("apikey", h.key);
  const r = await http<{ results?: { latitude: number; longitude: number; name: string }[] }>(url.toString(), { timeoutMs: 10_000 });
  return r.data.results?.[0] ?? null;
}

function save(db: Db, locationId: string, days: WeatherDay[]) {
  for (const w of days) {
    // never overwrite an observation with a forecast
    db.run(
      `INSERT INTO weather_daily (location_id, date, temp_max, temp_min, precipitation_mm, precipitation_probability, weather_code, kind, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(location_id, date) DO UPDATE SET temp_max = excluded.temp_max, temp_min = excluded.temp_min, precipitation_mm = excluded.precipitation_mm,
         precipitation_probability = excluded.precipitation_probability, weather_code = excluded.weather_code, kind = excluded.kind, fetched_at = excluded.fetched_at
       WHERE weather_daily.kind = 'forecast' OR excluded.kind = 'observed'`,
      locationId, w.date, w.temp_max, w.temp_min, w.precipitation_mm, w.precipitation_probability, w.weather_code, w.kind, new Date().toISOString(),
    );
  }
}

/** Fetches the 16 day forecast and stores it. */
export async function refreshForecastWeather(db: Db, locationId: string, lat: number, lon: number): Promise<WeatherDay[]> {
  const h = hosts(db);
  const url = new URL("/v1/forecast", h.forecast);
  url.searchParams.set("latitude", String(lat));
  url.searchParams.set("longitude", String(lon));
  url.searchParams.set("daily", `${DAILY},precipitation_probability_max`);
  url.searchParams.set("timezone", "auto");
  url.searchParams.set("forecast_days", "16");
  if (h.key) url.searchParams.set("apikey", h.key);
  const r = await http<DailyResponse>(url.toString(), { timeoutMs: 15_000 });
  const days = toDays(r.data, "forecast");
  const today = new Date().toISOString().slice(0, 10);
  // days before today in the response are as good as observed
  save(db, locationId, days.map((d) => (d.date < today ? { ...d, kind: "observed" } : d)));
  return days;
}

/** Fetches observed weather for past days (archive lags a few days behind) and stores it. */
export async function refreshObservedWeather(db: Db, locationId: string, lat: number, lon: number, from: string, to: string): Promise<WeatherDay[]> {
  const h = hosts(db);
  const url = new URL("/v1/archive", h.archive);
  url.searchParams.set("latitude", String(lat));
  url.searchParams.set("longitude", String(lon));
  url.searchParams.set("start_date", from);
  url.searchParams.set("end_date", to);
  url.searchParams.set("daily", DAILY);
  url.searchParams.set("timezone", "auto");
  if (h.key) url.searchParams.set("apikey", h.key);
  const r = await http<DailyResponse>(url.toString(), { timeoutMs: 20_000 });
  const days = toDays(r.data, "observed").filter((d) => d.temp_max != null);
  save(db, locationId, days);
  return days;
}

/** Cached weather between two dates. */
export function storedWeather(db: Db, locationId: string, from: string, to: string): WeatherDay[] {
  return db.all<WeatherDay>("SELECT date, temp_max, temp_min, precipitation_mm, precipitation_probability, weather_code, kind FROM weather_daily WHERE location_id = ? AND date >= ? AND date <= ? ORDER BY date", locationId, from, to);
}

/** WMO weather code as German text. */
export function weatherText(code: number | null | undefined): string {
  if (code == null) return "unbekannt";
  if (code === 0) return "sonnig";
  if (code <= 2) return "heiter";
  if (code === 3) return "bewölkt";
  if (code <= 48) return "Nebel";
  if (code <= 57) return "Niesel";
  if (code <= 67) return "Regen";
  if (code <= 77) return "Schnee";
  if (code <= 82) return "Schauer";
  if (code <= 86) return "Schneeschauer";
  return "Gewitter";
}

/** Logs a failed weather call without breaking the forecast. */
export function logWeatherError(db: Db, action: string, e: unknown) {
  logIntegration(db, "weather", "out", action, "error", (e as Error).message);
}
