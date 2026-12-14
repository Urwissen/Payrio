import { formatMoneyIn, Lang, LOCALE_TAGS } from "@payrio/core";
import type { Ctx } from "../context.js";
import { defaultLang } from "../i18n.js";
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

/** Insight texts per language; {placeholders} are filled in. */
const TEXTS: Record<Lang, Record<string, string>> = {
  de: {
    perfAbove: "Gestern über Prognose ({pct} %)", perfBelow: "Gestern unter Prognose ({pct} %)",
    perfDetail: "Umsatz {actual} statt erwartet {expected}. Ursache prüfen (Wetter, Personal, Event in der Nähe?).",
    noShifts: "{day}: keine Schichten geplant", noShiftsDetail: "Bedarf laut Prognose ca. {hours} Personalstunden, Spitze {peak} Personen um {hour} Uhr.",
    under: "{day}: unterbesetzt {from}–{to} Uhr", underDetail: "Es fehlen bis zu {missing} Personen (Prognose {guests} Gäste).",
    over: "{day}: mehr Personal als nötig", overDetail: "In {hours} Stunden sind 2+ Personen mehr eingeplant als der Bedarf. Schichten kürzen spart ca. {saving}.",
    short: "{n} Artikel reichen nicht für die nächsten 3 Tage", shortItem: "{name}: Bedarf {qty} {unit}, Bestand {stock}",
    busy: "{day}: starker Tag erwartet (+{pct} %)", busyDetail: "{revenue} erwartet{because}. Personal und Ware früh planen, Reservierungen bestätigen.",
    quiet: "{day}: ruhiger Tag erwartet ({pct} %)", quietDetail: "{revenue} erwartet{because}. Personal schlank planen oder mit einer Aktion gegensteuern.",
    because: " wegen {reasons}", holidays: "Feier- und Anlasstage in den nächsten 14 Tagen",
    hot: "heiß ({temp} °C)", hotDetail: "Terrasse vorbereiten, mehr kalte Getränke und Eis bereitstellen.", rainDetail: "Weniger Laufkundschaft und Terrasse; Lieferung/Takeaway pushen.",
    overdue: "{name}: {n} überfällige Aufgaben",
  },
  en: {
    perfAbove: "Yesterday above forecast ({pct} %)", perfBelow: "Yesterday below forecast ({pct} %)",
    perfDetail: "Revenue {actual} instead of the expected {expected}. Check why (weather, staff, an event nearby?).",
    noShifts: "{day}: no shifts planned", noShiftsDetail: "The forecast needs about {hours} staff hours, peak {peak} people at {hour}:00.",
    under: "{day}: understaffed {from}:00–{to}:00", underDetail: "Up to {missing} people missing (forecast {guests} guests).",
    over: "{day}: more staff than needed", overDetail: "In {hours} hours 2+ more people are planned than needed. Shorter shifts save about {saving}.",
    short: "{n} items will not last for the next 3 days", shortItem: "{name}: need {qty} {unit}, in stock {stock}",
    busy: "{day}: busy day expected (+{pct} %)", busyDetail: "{revenue} expected{because}. Plan staff and goods early, confirm reservations.",
    quiet: "{day}: quiet day expected ({pct} %)", quietDetail: "{revenue} expected{because}. Plan lean or run a promotion.",
    because: " because of {reasons}", holidays: "Holidays and occasions in the next 14 days",
    hot: "hot ({temp} °C)", hotDetail: "Prepare the terrace, stock more cold drinks and ice.", rainDetail: "Fewer walk-ins and terrace guests; push delivery and takeaway.",
    overdue: "{name}: {n} overdue tasks",
  },
  ka: {
    perfAbove: "გუშინ პროგნოზზე მეტი ({pct} %)", perfBelow: "გუშინ პროგნოზზე ნაკლები ({pct} %)",
    perfDetail: "შემოსავალი {actual}, მოსალოდნელი იყო {expected}. შეამოწმეთ მიზეზი (ამინდი, პერსონალი, ახლომდებარე ღონისძიება?).",
    noShifts: "{day}: ცვლები არ არის დაგეგმილი", noShiftsDetail: "პროგნოზით საჭიროა დაახლ. {hours} სამუშაო საათი, პიკი {peak} ადამიანი {hour}:00-ზე.",
    under: "{day}: პერსონალი არ კმარა {from}:00–{to}:00", underDetail: "აკლია {missing} ადამიანამდე (პროგნოზი {guests} სტუმარი).",
    over: "{day}: საჭიროზე მეტი პერსონალი", overDetail: "{hours} საათში დაგეგმილია საჭიროზე 2+ ადამიანით მეტი. ცვლების შემოკლება დაზოგავს დაახლ. {saving}.",
    short: "{n} პროდუქტი არ ეყოფა მომდევნო 3 დღეს", shortItem: "{name}: საჭიროა {qty} {unit}, მარაგშია {stock}",
    busy: "{day}: მოსალოდნელია დატვირთული დღე (+{pct} %)", busyDetail: "მოსალოდნელია {revenue}{because}. დროულად დაგეგმეთ პერსონალი და საქონელი, დაადასტურეთ ჯავშნები.",
    quiet: "{day}: მოსალოდნელია მშვიდი დღე ({pct} %)", quietDetail: "მოსალოდნელია {revenue}{because}. დაგეგმეთ მცირე შემადგენლობა ან ჩაატარეთ აქცია.",
    because: ", მიზეზი: {reasons}", holidays: "დღესასწაულები და განსაკუთრებული დღეები მომდევნო 14 დღეში",
    hot: "ცხელა ({temp} °C)", hotDetail: "მოამზადეთ ტერასა, მეტი ცივი სასმელი და ყინული.", rainDetail: "ნაკლები შემთხვევითი სტუმარი და ტერასა; გააქტიურეთ მიტანა და წასაღები.",
    overdue: "{name}: {n} ვადაგადაცილებული დავალება",
  },
};

export async function briefing(ctx: Ctx, locationId: string, opts: { refreshWeather?: boolean; lang?: Lang } = {}) {
  const lang = opts.lang ?? defaultLang(ctx);
  const tr = (key: string, vars: Record<string, string | number> = {}) => TEXTS[lang][key].replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] == null ? m : String(vars[k])));
  const formatMoney = (c: number) => formatMoneyIn(lang, c);
  const weekday = (date: string) => new Intl.DateTimeFormat(LOCALE_TAGS[lang], { weekday: "long", day: "numeric", month: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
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
      insights.push({ severity: diff < 0 ? "warning" : "info", topic: "performance", title: tr(diff > 0 ? "perfAbove" : "perfBelow", { pct: Math.round(diff * 100) }), detail: tr("perfDetail", { actual: formatMoney(actualY.revenue), expected: formatMoney(snap.revenue) }), link: "/admin/reports" });
  }

  // staffing for today and tomorrow
  for (const d of [d0, d1].filter(Boolean)) {
    if (d.closed) continue;
    const s = staffingForDay(ctx, locationId, d, f.hourly);
    const under = s.hours.filter((h) => h.gap < 0);
    const over = s.hours.filter((h) => h.gap >= 2);
    const hasShifts = s.staff_hours_scheduled > 0;
    if (!hasShifts && s.staff_hours_needed > 0) {
      insights.push({ severity: "warning", topic: "staffing", title: tr("noShifts", { day: weekday(d.date) }), detail: tr("noShiftsDetail", { hours: s.staff_hours_needed, peak: s.peak?.total ?? 0, hour: s.peak?.hour ?? "?" }), link: "/admin/shifts" });
    } else if (under.length) {
      insights.push({ severity: "warning", topic: "staffing", title: tr("under", { day: weekday(d.date), from: under[0].hour, to: under.at(-1)!.hour + 1 }), detail: tr("underDetail", { missing: Math.max(...under.map((h) => -h.gap)), guests: Math.round(d.guests) }), link: "/admin/shifts" });
    } else if (over.length >= 2) {
      insights.push({ severity: "opportunity", topic: "staffing", title: tr("over", { day: weekday(d.date) }), detail: tr("overDetail", { hours: over.length, saving: formatMoney(over.reduce((a, h) => a + h.gap, 0) * 1400) }), link: "/admin/shifts" });
    }
  }

  // ingredient shortfalls for the next 3 days
  const next3 = f.days.slice(0, 3);
  const demand = productDemandFor(ctx, locationId, next3);
  const short = demand.ingredients.filter((i) => i.shortfall > 0);
  if (short.length)
    insights.push({ severity: "warning", topic: "purchasing", title: tr("short", { n: short.length }), detail: short.slice(0, 5).map((i) => tr("shortItem", { name: i.name, qty: i.quantity, unit: i.unit, stock: i.on_hand })).join(" · "), link: "/admin/purchase-orders" });

  // busy and quiet days ahead
  const open = f.days.filter((d) => !d.closed && d.baseline.revenue > 0);
  for (const d of open.slice(1)) {
    const ratio = d.revenue / d.baseline.revenue;
    const reasons = [...d.calendar, ...d.events.map((e) => e.name), ...d.factors.filter((x) => x.tag.startsWith("weather:")).map((x) => x.label)];
    if (ratio >= 1.2) insights.push({ severity: "opportunity", topic: "forecast", title: tr("busy", { day: weekday(d.date), pct: Math.round((ratio - 1) * 100) }), detail: tr("busyDetail", { revenue: formatMoney(d.revenue), because: reasons.length ? tr("because", { reasons: reasons.join(", ") }) : "" }), link: "/admin/forecast" });
    else if (ratio <= 0.8) insights.push({ severity: "info", topic: "forecast", title: tr("quiet", { day: weekday(d.date), pct: Math.round((ratio - 1) * 100) }), detail: tr("quietDetail", { revenue: formatMoney(d.revenue), because: reasons.length ? tr("because", { reasons: reasons.join(", ") }) : "" }), link: "/admin/forecast" });
  }

  // holidays in the next 14 days
  const hol = f.days.filter((d) => d.calendar.length);
  if (hol.length) insights.push({ severity: "info", topic: "calendar", title: tr("holidays"), detail: hol.map((d) => `${weekday(d.date)}: ${d.calendar.join(", ")}`).join(" · "), link: "/admin/forecast" });

  // weather next 3 days
  const wx = next3.filter((d) => d.weather && ((d.weather.precipitation_mm ?? 0) >= 5 || (d.weather.temp_max ?? 0) >= 27));
  for (const d of wx) insights.push({ severity: "info", topic: "weather", title: `${weekday(d.date)}: ${(d.weather!.temp_max ?? 0) >= 27 ? tr("hot", { temp: Math.round(d.weather!.temp_max!) }) : `${d.weather!.text}, ${d.weather!.precipitation_mm} mm`}`, detail: (d.weather!.temp_max ?? 0) >= 27 ? tr("hotDetail") : tr("rainDetail") });

  // events with overdue tasks
  for (const e of upcomingEvents(ctx, 30, locationId).filter((x) => x.overdue_tasks.length))
    insights.push({ severity: "warning", topic: "events", title: tr("overdue", { name: e.name, n: e.overdue_tasks.length }), detail: e.overdue_tasks.slice(0, 4).join(" · "), link: `/admin/events/${e.id}` });

  // events nearby in the next 7 days
  const nearby = f.days.slice(0, 7).flatMap((d) => d.signals.events.map((e) => ({ d, e }))).filter(({ e }) => e.impact_percent >= 8);
  const seenEv = new Set<string>();
  for (const { d, e } of nearby) {
    if (seenEv.has(e.id)) continue;
    seenEv.add(e.id);
    insights.push({ severity: "opportunity", topic: "events", title: `${weekday(d.date)}: ${e.title}`, detail: `+${e.impact_percent} %${e.attendance ? `, ca. ${e.attendance.toLocaleString(LOCALE_TAGS[lang])}` : ""}${e.distance_km != null ? `, ${e.distance_km} km` : ""}`, link: "/admin/market" });
  }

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
