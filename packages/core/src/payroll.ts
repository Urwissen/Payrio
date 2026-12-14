/**
 * Payroll preparation for German hospitality: tax-free surcharges for Sunday, holiday and
 * night work (SFN-Zuschläge, § 3b EStG) and an export of hours per wage type.
 *
 * § 3b EStG rates (of the base hourly wage, tax free up to a base of 50 € per hour):
 *  - night work 20:00–06:00: 25 %
 *  - 00:00–04:00 if the work started before midnight: 40 % instead of 25 %
 *  - Sunday: 50 %
 *  - public holidays and 31 December from 14:00: 125 %
 *  - 24 December from 14:00, 25 and 26 December and 1 May: 150 %
 * Sunday and holiday rates do not add up (the higher one applies); the night rate adds
 * to either. Work on the following day from 00:00 to 04:00 counts as Sunday or holiday
 * work if the shift started on the Sunday or holiday.
 */

export interface SfnMinutes {
  worked: number;
  night25: number;
  night40: number;
  sunday50: number;
  holiday125: number;
  holiday150: number;
}

export const SFN_RATES: Record<Exclude<keyof SfnMinutes, "worked">, number> = {
  night25: 25,
  night40: 40,
  sunday50: 50,
  holiday125: 125,
  holiday150: 150,
};

/** Maximum base wage per hour for the tax-free surcharge (cents). */
export const SFN_MAX_BASE_WAGE = 5000;

const emptySfn = (): SfnMinutes => ({ worked: 0, night25: 0, night40: 0, sunday50: 0, holiday125: 0, holiday150: 0 });

interface LocalParts {
  date: string;
  minuteOfDay: number;
  weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function localParts(ms: number, timeZone: string): LocalParts {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" });
    formatters.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  return { date: `${p.year}-${p.month}-${p.day}`, minuteOfDay: Number(p.hour) * 60 + Number(p.minute), weekday };
}

const prevDate = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Holiday class of a local date and minute: 150, 125 or 0. */
function holidayClass(date: string, minute: number, holidays: Set<string>): 0 | 125 | 150 {
  const md = date.slice(5);
  if (md === "12-25" || md === "12-26" || md === "05-01") return 150;
  if (md === "12-24" && minute >= 14 * 60) return 150;
  if (holidays.has(date)) return 125;
  if (md === "12-31" && minute >= 14 * 60) return 125;
  return 0;
}

/**
 * Splits worked time into surcharge classes, minute by minute in local time.
 * `breaks` are excluded. `holidays` holds the public holiday dates (YYYY-MM-DD) of the
 * employee's state.
 */
export function sfnMinutes(start: string, end: string, holidays: Set<string>, opts: { timeZone?: string; breaks?: { start: string; end?: string | null }[] } = {}): SfnMinutes {
  const tz = opts.timeZone ?? "Europe/Berlin";
  const out = emptySfn();
  const from = Date.parse(start);
  const to = Date.parse(end);
  if (!(to > from)) return out;
  const breaks = (opts.breaks ?? []).filter((b) => b.end).map((b) => [Date.parse(b.start), Date.parse(b.end!)] as const);
  const startLocal = localParts(from, tz);
  let cacheHour = -1;
  let cache: LocalParts = startLocal;
  for (let t = from; t < to; t += 60_000) {
    if (breaks.some(([a, b]) => t >= a && t < b)) continue;
    const hourKey = Math.floor(t / 3_600_000);
    let lp: LocalParts;
    if (hourKey === cacheHour) {
      const m = cache.minuteOfDay - (cache.minuteOfDay % 60) + new Date(t).getUTCMinutes();
      lp = { ...cache, minuteOfDay: m };
    } else {
      lp = localParts(t, tz);
      cache = lp;
      cacheHour = hourKey;
    }
    out.worked++;
    const m = lp.minuteOfDay;
    // the shift started before midnight of this local day
    const startedBefore = startLocal.date < lp.date;
    // night
    if (m < 4 * 60 && startedBefore) out.night40++;
    else if (m < 6 * 60 || m >= 20 * 60) out.night25++;
    // Sunday / holiday: 00:00–04:00 belongs to the previous day if the shift started then
    let day = lp.date;
    let weekday = lp.weekday;
    let minute = m;
    if (m < 4 * 60 && startedBefore) {
      const prev = prevDate(lp.date);
      if (prev >= startLocal.date) {
        const h = holidayClass(prev, 24 * 60 - 1, holidays);
        const ws = (lp.weekday + 6) % 7;
        if (h || ws === 0) {
          day = prev;
          weekday = ws;
          minute = 24 * 60 - 1;
        }
      }
    }
    const h = holidayClass(day, minute, holidays);
    if (h === 150) out.holiday150++;
    else if (h === 125) out.holiday125++;
    else if (weekday === 0) out.sunday50++;
  }
  return out;
}

export function addSfn(a: SfnMinutes, b: SfnMinutes): SfnMinutes {
  return {
    worked: a.worked + b.worked,
    night25: a.night25 + b.night25,
    night40: a.night40 + b.night40,
    sunday50: a.sunday50 + b.sunday50,
    holiday125: a.holiday125 + b.holiday125,
    holiday150: a.holiday150 + b.holiday150,
  };
}

/** Surcharge amounts in cents for an hourly wage; the tax-free part uses at most 50 €/h. */
export function sfnAmounts(m: SfnMinutes, hourlyWage: number): { total: number; taxFree: number; byClass: Record<string, number> } {
  const byClass: Record<string, number> = {};
  let total = 0;
  let taxFree = 0;
  for (const [k, pct] of Object.entries(SFN_RATES)) {
    const minutes = m[k as keyof SfnMinutes];
    const amount = Math.round((minutes / 60) * hourlyWage * (pct / 100));
    const free = Math.round((minutes / 60) * Math.min(hourlyWage, SFN_MAX_BASE_WAGE) * (pct / 100));
    byClass[k] = amount;
    total += amount;
    taxFree += free;
  }
  return { total, taxFree, byClass };
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export interface PayrollRow {
  personnelNumber: string;
  name: string;
  hours: number;
  sfn: SfnMinutes;
  hourlyWage: number;
  tips: number;
  vacationDays: number;
  sickDays: number;
  commission: number;
}

/** Wage type numbers (Lohnarten) in the payroll system; set by the tax advisor. */
export interface WageTypes {
  hours: string;
  night25: string;
  night40: string;
  sunday50: string;
  holiday125: string;
  holiday150: string;
  vacationDays: string;
  sickDays: string;
  commission: string;
}

export const DEFAULT_WAGE_TYPES: WageTypes = {
  hours: "100",
  night25: "200",
  night40: "201",
  sunday50: "202",
  holiday125: "203",
  holiday150: "204",
  vacationDays: "300",
  sickDays: "301",
  commission: "400",
};

const num = (v: number) => v.toFixed(2).replace(".", ",");
const hours = (minutes: number) => minutes / 60;

/** Movement values per wage type (hours, days or euros). */
export function payrollMovements(row: PayrollRow, types: WageTypes): { wageType: string; value: number; kind: "hours" | "days" | "amount" }[] {
  const out: { wageType: string; value: number; kind: "hours" | "days" | "amount" }[] = [];
  const add = (wageType: string, value: number, kind: "hours" | "days" | "amount") => value && out.push({ wageType, value: Number(value.toFixed(2)), kind });
  add(types.hours, row.hours, "hours");
  add(types.night25, hours(row.sfn.night25), "hours");
  add(types.night40, hours(row.sfn.night40), "hours");
  add(types.sunday50, hours(row.sfn.sunday50), "hours");
  add(types.holiday125, hours(row.sfn.holiday125), "hours");
  add(types.holiday150, hours(row.sfn.holiday150), "hours");
  add(types.vacationDays, row.vacationDays, "days");
  add(types.sickDays, row.sickDays, "days");
  add(types.commission, row.commission / 100, "amount");
  return out;
}

/**
 * DATEV LODAS import file (ASCII, "Bewegungsdaten"): one record per employee and wage
 * type with the value for the payroll month. Import in LODAS via Mandantendaten →
 * Daten übernehmen → ASCII-Import. Wage type numbers must exist in the client's LODAS.
 */
export function lodasExport(rows: PayrollRow[], opts: { consultantNumber: string; clientNumber: string; month: string; types: WageTypes }): string {
  const [y, m] = opts.month.split("-");
  const period = `01.${m}.${y}`;
  const lines = [
    "[Allgemein]",
    "Ziel=LODAS",
    "Version_SST=1.0",
    "Version_DB=1.0",
    `BeraterNr=${opts.consultantNumber}`,
    `MandantenNr=${opts.clientNumber}`,
    "Datumsformat=TT.MM.JJJJ",
    "Feldtrennzeichen=;",
    "Zahlenkomma=,",
    "Kommazahlen=Ja",
    "StringInAnf=Nein",
    "",
    "[Satzbeschreibung]",
    "10;u_lod_bwd_buchung_standard;abrechnung_zeitraum#bwd;pnr#bwd;la_eigene#bwd;bs_wert_butab#bwd;",
    "",
    "[Bewegungsdaten]",
  ];
  for (const r of rows) {
    for (const mv of payrollMovements(r, opts.types)) lines.push(`10;${period};${r.personnelNumber};${mv.wageType};${num(mv.value)};`);
  }
  return lines.join("\r\n") + "\r\n";
}

/** Generic CSV for other payroll software (Lexware, Personio, Agenda, ...). */
export function payrollCsv(rows: PayrollRow[]): string {
  const head = ["Personalnummer", "Name", "Stunden", "Nacht 25 % (h)", "Nacht 40 % (h)", "Sonntag 50 % (h)", "Feiertag 125 % (h)", "Feiertag 150 % (h)", "Stundenlohn", "Trinkgeld", "Urlaubstage", "Krankheitstage", "Provision"];
  const out = [head.join(";")];
  for (const r of rows) {
    out.push(
      [r.personnelNumber, r.name, num(r.hours), num(hours(r.sfn.night25)), num(hours(r.sfn.night40)), num(hours(r.sfn.sunday50)), num(hours(r.sfn.holiday125)), num(hours(r.sfn.holiday150)), num(r.hourlyWage / 100), num(r.tips / 100), num(r.vacationDays), num(r.sickDays), num(r.commission / 100)]
        .map((v) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v))
        .join(";"),
    );
  }
  return out.join("\r\n") + "\r\n";
}
