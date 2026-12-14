/**
 * Public holidays and demand-relevant occasions (Valentine's Day, Mother's Day, New Year's Eve ...)
 * for Germany (incl. state holidays), Austria and Switzerland. Used by the demand forecast.
 */

export interface CalendarDay {
  /** YYYY-MM-DD */
  date: string;
  /** stable key, e.g. "easter_monday"; used to learn the effect of the day from history */
  key: string;
  name: string;
  kind: "public_holiday" | "occasion" | "bridge_day";
}

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

/** Easter Sunday (Gregorian calendar, Meeus/Jones/Butcher algorithm). */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(year, month, day);
}

/** n-th weekday (0 = Sunday) of a month. */
function nthWeekday(year: number, month: number, weekday: number, n: number): Date {
  const first = utc(year, month, 1);
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return utc(year, month, 1 + offset + (n - 1) * 7);
}

interface Rule {
  key: string;
  name: string;
  date: (y: number) => Date;
  /** subdivisions (e.g. DE-BY) where it applies; undefined = whole country */
  regions?: string[];
  kind?: CalendarDay["kind"];
}

const fixed = (m: number, d: number) => (y: number) => utc(y, m, d);
const easter = (offset: number) => (y: number) => addDays(easterSunday(y), offset);

const DE: Rule[] = [
  { key: "new_year", name: "Neujahr", date: fixed(1, 1) },
  { key: "epiphany", name: "Heilige Drei Könige", date: fixed(1, 6), regions: ["DE-BW", "DE-BY", "DE-ST"] },
  { key: "womens_day", name: "Internationaler Frauentag", date: fixed(3, 8), regions: ["DE-BE", "DE-MV"] },
  { key: "good_friday", name: "Karfreitag", date: easter(-2) },
  { key: "easter_sunday", name: "Ostersonntag", date: easter(0), kind: "occasion" },
  { key: "easter_monday", name: "Ostermontag", date: easter(1) },
  { key: "labour_day", name: "Tag der Arbeit", date: fixed(5, 1) },
  { key: "ascension", name: "Christi Himmelfahrt / Vatertag", date: easter(39) },
  { key: "whit_sunday", name: "Pfingstsonntag", date: easter(49), kind: "occasion" },
  { key: "whit_monday", name: "Pfingstmontag", date: easter(50) },
  { key: "corpus_christi", name: "Fronleichnam", date: easter(60), regions: ["DE-BW", "DE-BY", "DE-HE", "DE-NW", "DE-RP", "DE-SL"] },
  { key: "assumption", name: "Mariä Himmelfahrt", date: fixed(8, 15), regions: ["DE-SL"] },
  { key: "childrens_day", name: "Weltkindertag", date: fixed(9, 20), regions: ["DE-TH"] },
  { key: "german_unity", name: "Tag der Deutschen Einheit", date: fixed(10, 3) },
  { key: "reformation_day", name: "Reformationstag", date: fixed(10, 31), regions: ["DE-BB", "DE-HB", "DE-HH", "DE-MV", "DE-NI", "DE-SN", "DE-ST", "DE-SH", "DE-TH"] },
  { key: "all_saints", name: "Allerheiligen", date: fixed(11, 1), regions: ["DE-BW", "DE-BY", "DE-NW", "DE-RP", "DE-SL"] },
  // Wednesday before 23 November
  { key: "repentance_day", name: "Buß- und Bettag", date: (y) => addDays(utc(y, 11, 23), -(((utc(y, 11, 23).getUTCDay() + 7 - 3) % 7) || 7)), regions: ["DE-SN"] },
  { key: "christmas_day", name: "1. Weihnachtstag", date: fixed(12, 25) },
  { key: "boxing_day", name: "2. Weihnachtstag", date: fixed(12, 26) },
];

const AT: Rule[] = [
  { key: "new_year", name: "Neujahr", date: fixed(1, 1) },
  { key: "epiphany", name: "Heilige Drei Könige", date: fixed(1, 6) },
  { key: "easter_monday", name: "Ostermontag", date: easter(1) },
  { key: "labour_day", name: "Staatsfeiertag", date: fixed(5, 1) },
  { key: "ascension", name: "Christi Himmelfahrt", date: easter(39) },
  { key: "whit_monday", name: "Pfingstmontag", date: easter(50) },
  { key: "corpus_christi", name: "Fronleichnam", date: easter(60) },
  { key: "assumption", name: "Mariä Himmelfahrt", date: fixed(8, 15) },
  { key: "national_day", name: "Nationalfeiertag", date: fixed(10, 26) },
  { key: "all_saints", name: "Allerheiligen", date: fixed(11, 1) },
  { key: "immaculate_conception", name: "Mariä Empfängnis", date: fixed(12, 8) },
  { key: "christmas_day", name: "Christtag", date: fixed(12, 25) },
  { key: "boxing_day", name: "Stefanitag", date: fixed(12, 26) },
];

const CH: Rule[] = [
  { key: "new_year", name: "Neujahr", date: fixed(1, 1) },
  { key: "good_friday", name: "Karfreitag", date: easter(-2) },
  { key: "easter_monday", name: "Ostermontag", date: easter(1) },
  { key: "ascension", name: "Auffahrt", date: easter(39) },
  { key: "whit_monday", name: "Pfingstmontag", date: easter(50) },
  { key: "national_day", name: "Bundesfeiertag", date: fixed(8, 1) },
  { key: "christmas_day", name: "Weihnachten", date: fixed(12, 25) },
  { key: "boxing_day", name: "Stephanstag", date: fixed(12, 26) },
];

/** Days that are not public holidays but change restaurant and bar demand. */
const OCCASIONS: Rule[] = [
  { key: "valentines_day", name: "Valentinstag", date: fixed(2, 14), kind: "occasion" },
  { key: "weiberfastnacht", name: "Weiberfastnacht", date: easter(-52), kind: "occasion" },
  { key: "rose_monday", name: "Rosenmontag", date: easter(-48), kind: "occasion" },
  { key: "mothers_day", name: "Muttertag", date: (y) => nthWeekday(y, 5, 0, 2), kind: "occasion" },
  { key: "halloween", name: "Halloween", date: fixed(10, 31), kind: "occasion" },
  { key: "christmas_eve", name: "Heiligabend", date: fixed(12, 24), kind: "occasion" },
  { key: "new_years_eve", name: "Silvester", date: fixed(12, 31), kind: "occasion" },
];

const COUNTRY_RULES: Record<string, Rule[]> = { DE, AT, CH };

/** Holidays and occasions for one year. `region` is an ISO 3166-2 code such as DE-BY. */
export function calendarForYear(year: number, country = "DE", region?: string | null): CalendarDay[] {
  const rules = COUNTRY_RULES[country.toUpperCase()] ?? [];
  const days: CalendarDay[] = [];
  for (const r of [...rules, ...(rules.length ? OCCASIONS : [])]) {
    if (r.regions && (!region || !r.regions.includes(region.toUpperCase()))) continue;
    days.push({ date: ymd(r.date(year)), key: r.key, name: r.name, kind: r.kind ?? "public_holiday" });
  }
  // Bridge days: a working day between a public holiday on Tuesday/Thursday and the weekend
  for (const d of days.filter((x) => x.kind === "public_holiday")) {
    const wd = new Date(`${d.date}T00:00:00Z`).getUTCDay();
    const bridge = wd === 4 ? addDays(new Date(`${d.date}T00:00:00Z`), 1) : wd === 2 ? addDays(new Date(`${d.date}T00:00:00Z`), -1) : null;
    if (bridge && !days.some((x) => x.date === ymd(bridge) && x.kind === "public_holiday")) days.push({ date: ymd(bridge), key: "bridge_day", name: `Brückentag (${d.name})`, kind: "bridge_day" });
  }
  return days.sort((a, b) => a.date.localeCompare(b.date));
}

/** Holidays and occasions between two dates (inclusive, YYYY-MM-DD). */
export function calendarBetween(from: string, to: string, country = "DE", region?: string | null): CalendarDay[] {
  const out: CalendarDay[] = [];
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) out.push(...calendarForYear(y, country, region));
  return out.filter((d) => d.date >= from && d.date <= to);
}
