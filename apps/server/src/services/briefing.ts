import { formatMoney } from "@payrio/core";
import type { Ctx } from "../context.js";
import { upcomingEvents } from "./event-planning.js";
import { dailyActuals, forecastRange, productDemandFor, staffingForDay, todayLocal } from "./forecast.js";

/**
 * Daily briefing: rule-based insights that work without the AI (and feed it). Each insight
 * says what is going on and what to do, with a link into the back office.
 */

export interface Insight {
  severity: "warning" | "opportunity" | "info";
  topic: "forecast" | "staffing" | "purchasing" | "events" | "weather" | "calendar" | "performance";
  title: string;
  detail: string;
  link?: string;
}

const weekday = (date: string) => new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

export async function briefing(ctx: Ctx, locationId: string, opts: { refreshWeather?: boolean } = {}) {
  const today = todayLocal();
  const f = await forecastRange(ctx, { locationId, from: today, days: 14, refreshWeather: opts.refreshWeather });
  const insights: Insight[] = [];
  const [d0, d1] = f.days;

  // yesterday vs. what was forecast
  const yesterday = new Date(new Date(`${today}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
  const snap = ctx.db.get<{ revenue: number }>("SELECT revenue FROM forecast_snapshots WHERE location_id = ? AND date = ?", locationId, yesterday);
  const actualY = dailyActuals(ctx, locationId, yesterday, yesterday)[0];
  if (snap && actualY && snap.revenue > 0) {
    const diff = (actualY.revenue - snap.revenue) / snap.revenue;
    if (Math.abs(diff) >= 0.15)
      insights.push({ severity: diff < 0 ? "warning" : "info", topic: "performance", title: `Gestern ${diff > 0 ? "über" : "unter"} Prognose (${Math.round(diff * 100)} %)`, detail: `Umsatz ${formatMoney(actualY.revenue)} statt erwartet ${formatMoney(snap.revenue)}. Ursache prüfen (Wetter, Personal, Event in der Nähe?).`, link: "/admin/reports" });
  }

  // staffing for today and tomorrow
  for (const d of [d0, d1].filter(Boolean)) {
    if (d.closed) continue;
    const s = staffingForDay(ctx, locationId, d, f.hourly);
    const under = s.hours.filter((h) => h.gap < 0);
    const over = s.hours.filter((h) => h.gap >= 2);
    const hasShifts = s.staff_hours_scheduled > 0;
    if (!hasShifts && s.staff_hours_needed > 0) {
      insights.push({ severity: "warning", topic: "staffing", title: `${weekday(d.date)}: keine Schichten geplant`, detail: `Bedarf laut Prognose ca. ${s.staff_hours_needed} Personalstunden, Spitze ${s.peak?.total ?? 0} Personen um ${s.peak?.hour ?? "?"} Uhr.`, link: "/admin/shifts" });
    } else if (under.length) {
      insights.push({ severity: "warning", topic: "staffing", title: `${weekday(d.date)}: unterbesetzt ${under[0].hour}–${under.at(-1)!.hour + 1} Uhr`, detail: `Es fehlen bis zu ${Math.max(...under.map((h) => -h.gap))} Personen (Prognose ${Math.round(d.guests)} Gäste).`, link: "/admin/shifts" });
    } else if (over.length >= 2) {
      insights.push({ severity: "opportunity", topic: "staffing", title: `${weekday(d.date)}: mehr Personal als nötig`, detail: `In ${over.length} Stunden sind 2+ Personen mehr eingeplant als der Bedarf. Schichten kürzen spart ca. ${formatMoney(over.reduce((a, h) => a + h.gap, 0) * 1400)}.`, link: "/admin/shifts" });
    }
  }

  // ingredient shortfalls for the next 3 days
  const next3 = f.days.slice(0, 3);
  const demand = productDemandFor(ctx, locationId, next3);
  const short = demand.ingredients.filter((i) => i.shortfall > 0);
  if (short.length)
    insights.push({ severity: "warning", topic: "purchasing", title: `${short.length} Artikel reichen nicht für die nächsten 3 Tage`, detail: short.slice(0, 5).map((i) => `${i.name}: Bedarf ${i.quantity} ${i.unit}, Bestand ${i.on_hand}`).join(" · "), link: "/admin/purchase-orders" });

  // busy and quiet days ahead
  const open = f.days.filter((d) => !d.closed && d.baseline.revenue > 0);
  for (const d of open.slice(1)) {
    const ratio = d.revenue / d.baseline.revenue;
    const reasons = [...d.calendar, ...d.events.map((e) => e.name), ...d.factors.filter((x) => x.tag.startsWith("weather:")).map((x) => x.label)];
    if (ratio >= 1.2) insights.push({ severity: "opportunity", topic: "forecast", title: `${weekday(d.date)}: starker Tag erwartet (+${Math.round((ratio - 1) * 100)} %)`, detail: `${formatMoney(d.revenue)} erwartet${reasons.length ? ` wegen ${reasons.join(", ")}` : ""}. Personal und Ware früh planen, Reservierungen bestätigen.`, link: "/admin/forecast" });
    else if (ratio <= 0.8) insights.push({ severity: "info", topic: "forecast", title: `${weekday(d.date)}: ruhiger Tag erwartet (${Math.round((ratio - 1) * 100)} %)`, detail: `${formatMoney(d.revenue)} erwartet${reasons.length ? ` wegen ${reasons.join(", ")}` : ""}. Personal schlank planen oder mit einer Aktion gegensteuern.`, link: "/admin/forecast" });
  }

  // holidays in the next 14 days
  const hol = f.days.filter((d) => d.calendar.length);
  if (hol.length) insights.push({ severity: "info", topic: "calendar", title: "Feier- und Anlasstage in den nächsten 14 Tagen", detail: hol.map((d) => `${weekday(d.date)}: ${d.calendar.join(", ")}`).join(" · "), link: "/admin/forecast" });

  // weather next 3 days
  const wx = next3.filter((d) => d.weather && ((d.weather.precipitation_mm ?? 0) >= 5 || (d.weather.temp_max ?? 0) >= 27));
  for (const d of wx) insights.push({ severity: "info", topic: "weather", title: `${weekday(d.date)}: ${(d.weather!.temp_max ?? 0) >= 27 ? `heiß (${Math.round(d.weather!.temp_max!)} °C)` : `${d.weather!.text}, ${d.weather!.precipitation_mm} mm`}`, detail: (d.weather!.temp_max ?? 0) >= 27 ? "Terrasse vorbereiten, mehr kalte Getränke und Eis bereitstellen." : "Weniger Laufkundschaft und Terrasse; Lieferung/Takeaway pushen." });

  // events with overdue tasks
  for (const e of upcomingEvents(ctx, 30, locationId).filter((x) => x.overdue_tasks.length))
    insights.push({ severity: "warning", topic: "events", title: `${e.name}: ${e.overdue_tasks.length} überfällige Aufgaben`, detail: e.overdue_tasks.slice(0, 4).join(" · "), link: `/admin/events/${e.id}` });

  const order = { warning: 0, opportunity: 1, info: 2 };
  insights.sort((a, b) => order[a.severity] - order[b.severity]);
  return {
    location: f.location,
    today: d0 ? { date: d0.date, revenue: d0.revenue, low: d0.low, high: d0.high, guests: d0.guests, closed: d0.closed, weather: d0.weather } : null,
    week: { revenue: f.days.slice(0, 7).reduce((a, d) => a + d.revenue, 0), guests: Math.round(f.days.slice(0, 7).reduce((a, d) => a + d.guests, 0)) },
    insights,
    notes: f.notes,
  };
}
