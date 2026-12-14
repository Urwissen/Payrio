/**
 * Demand-based staff planning: staff needed per hour from the revenue forecast,
 * shift blocks from that need, automatic assignment that respects availability,
 * leave, skills, contract hours and German working time rules (ArbZG), and
 * shift checks for manually planned shifts.
 */
import { isOpen } from "./forecast.js";

export interface StaffingRule {
  /** Position, e.g. "Service", "Küche", "Bar" */
  position: string;
  /** Revenue (cents) one person of this position can handle per hour */
  revenuePerStaffHour: number;
  /** Minimum staff during opening hours */
  min: number;
  max?: number;
}

export interface HourNeed {
  hour: number;
  position: string;
  required: number;
}

/** Staff required per hour and position for an hourly revenue forecast. */
export function requiredStaff(forecast: number[], rules: StaffingRule[], openHours: [number, number]): HourNeed[] {
  const out: HourNeed[] = [];
  for (let hour = 0; hour < 24; hour++) {
    if (!isOpen(hour, openHours)) continue;
    for (const r of rules) {
      // an extra person is planned once at least half of their capacity is needed
      let required = r.revenuePerStaffHour > 0 ? Math.round((forecast[hour] ?? 0) / r.revenuePerStaffHour) : 0;
      required = Math.max(required, r.min);
      if (r.max != null) required = Math.min(required, r.max);
      out.push({ hour, position: r.position, required });
    }
  }
  return out;
}

export interface ShiftBlock {
  position: string;
  /** Start and end in hours of the day; end may exceed 24 for shifts past midnight */
  start: number;
  end: number;
}

/**
 * Cuts the hourly need into shift blocks: one "layer" per concurrent person, contiguous
 * hours become a block, short blocks are stretched to the minimum shift length and long
 * blocks are split.
 */
export function shiftBlocks(needs: HourNeed[], opts: { minHours?: number; maxHours?: number; openHours: [number, number] }): ShiftBlock[] {
  const min = opts.minHours ?? 4;
  const max = opts.maxHours ?? 8;
  const [openFrom, openTo] = opts.openHours;
  const positions = [...new Set(needs.map((n) => n.position))];
  const blocks: ShiftBlock[] = [];
  for (const position of positions) {
    // hours in timeline order (opening hour first, also across midnight)
    const hours: { h: number; req: number }[] = [];
    for (let h = openFrom; h < openTo; h++) hours.push({ h, req: needs.find((n) => n.position === position && n.hour === h % 24)?.required ?? 0 });
    const layers = Math.max(0, ...hours.map((x) => x.req));
    for (let layer = 1; layer <= layers; layer++) {
      let start: number | null = null;
      const flush = (end: number) => {
        if (start == null) return;
        let s = start;
        let e = end;
        if (e - s < min) {
          // stretch: first later, then earlier, inside the opening hours
          e = Math.min(openTo, s + min);
          s = Math.max(openFrom, e - min);
        }
        const parts = Math.ceil((e - s) / max);
        const len = (e - s) / parts;
        for (let i = 0; i < parts; i++) blocks.push({ position, start: s + Math.round(i * len), end: i === parts - 1 ? e : s + Math.round((i + 1) * len) });
        start = null;
      };
      for (const { h, req } of hours) {
        if (req >= layer && start == null) start = h;
        if (req < layer) flush(h);
      }
      flush(openTo);
    }
  }
  return mergeOverlaps(blocks, max);
}

/** Two blocks of the same position that overlap after stretching can be one shift when that stays within max hours. */
function mergeOverlaps(blocks: ShiftBlock[], max: number): ShiftBlock[] {
  const out: ShiftBlock[] = [];
  for (const b of [...blocks].sort((a, c) => a.position.localeCompare(c.position) || a.start - c.start)) {
    const prev = out.find((o) => o.position === b.position && o.end === b.start && b.end - o.start <= max);
    if (prev) prev.end = b.end;
    else out.push({ ...b });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Checks and assignment
// ---------------------------------------------------------------------------

export interface PlannedShift {
  id?: string;
  employeeId: string | null;
  startsAt: string;
  endsAt: string;
  position?: string | null;
  breakMinutes?: number;
}

export interface AvailabilityRule {
  /** 0 = Sunday … 6 = Saturday; null when the rule is for a single date */
  weekday: number | null;
  date: string | null;
  /** "HH:MM", null = whole day */
  start: string | null;
  end: string | null;
  kind: "available" | "unavailable";
}

export interface EmployeePlanInfo {
  id: string;
  name: string;
  positions: string[];
  hourlyWage: number;
  contractHoursWeek?: number | null;
  maxHoursWeek?: number | null;
  availability: AvailabilityRule[];
  /** Approved leave as inclusive date ranges */
  leave: { from: string; to: string }[];
}

export type ShiftIssueCode = "overlap" | "leave" | "unavailable" | "rest_period" | "daily_hours" | "weekly_hours" | "skill";

export interface ShiftIssue {
  code: ShiftIssueCode;
  severity: "error" | "warning";
  message: string;
}

const H = 3_600_000;
const hoursOf = (s: PlannedShift) => Math.max(0, (Date.parse(s.endsAt) - Date.parse(s.startsAt)) / H - (s.breakMinutes ?? 0) / 60);

/** Statutory break for a shift length (ArbZG §4). */
export function statutoryBreakMinutes(hours: number): number {
  return hours > 9 ? 45 : hours > 6 ? 30 : 0;
}

/** Local date and minutes of day of an ISO time in a time zone. */
export function localParts(iso: string, timeZone = "Europe/Berlin") {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), weekday: new Date(`${p.year}-${p.month}-${p.day}T00:00:00Z`).getUTCDay() };
}

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Checks a shift against the employee's other shifts, leave, availability and working time rules. */
export function checkShift(shift: PlannedShift, employee: EmployeePlanInfo, others: PlannedShift[], timeZone = "Europe/Berlin"): ShiftIssue[] {
  const issues: ShiftIssue[] = [];
  const start = Date.parse(shift.startsAt);
  const end = Date.parse(shift.endsAt);
  const mine = others.filter((o) => o.employeeId === employee.id && o !== shift && (!shift.id || o.id !== shift.id));
  for (const o of mine) {
    const os = Date.parse(o.startsAt);
    const oe = Date.parse(o.endsAt);
    if (os < end && oe > start) issues.push({ code: "overlap", severity: "error", message: "Overlaps with another shift" });
    else {
      const gap = os >= end ? (os - end) / H : (start - oe) / H;
      if (gap < 11) issues.push({ code: "rest_period", severity: "warning", message: "Less than 11 hours rest between shifts" });
    }
  }
  const s = localParts(shift.startsAt, timeZone);
  const e = localParts(shift.endsAt, timeZone);
  if (employee.leave.some((l) => s.date <= l.to && e.date >= l.from)) issues.push({ code: "leave", severity: "error", message: "Employee is on leave" });
  const rules = employee.availability.filter((a) => (a.date ? a.date === s.date : a.weekday === s.weekday));
  const endMin = e.date === s.date ? e.minutes : 24 * 60;
  const covers = (a: AvailabilityRule) => !a.start || !a.end || (toMin(a.start) <= s.minutes && toMin(a.end) >= endMin);
  const overlaps = (a: AvailabilityRule) => !a.start || !a.end || (toMin(a.start) < endMin && toMin(a.end) > s.minutes);
  // single-date rules win over weekly rules
  const dated = rules.filter((r) => r.date);
  const effective = dated.length ? dated : rules;
  if (effective.some((r) => r.kind === "unavailable" && overlaps(r))) issues.push({ code: "unavailable", severity: "error", message: "Employee is not available" });
  else {
    const avail = effective.filter((r) => r.kind === "available");
    if (avail.length && !avail.some(covers)) issues.push({ code: "unavailable", severity: "warning", message: "Outside the employee's availability" });
  }
  const hours = hoursOf(shift);
  if (hours > 10) issues.push({ code: "daily_hours", severity: "error", message: "More than 10 working hours" });
  if (shift.position && employee.positions.length && !employee.positions.includes(shift.position)) issues.push({ code: "skill", severity: "warning", message: "Employee is not trained for this position" });
  if (employee.maxHoursWeek) {
    const weekHours = mine.filter((o) => sameWeek(o.startsAt, shift.startsAt)).reduce((a, o) => a + hoursOf(o), 0) + hours;
    if (weekHours > employee.maxHoursWeek + 0.01) issues.push({ code: "weekly_hours", severity: "warning", message: "Weekly hours limit exceeded" });
  }
  return dedupe(issues);
}

function dedupe(issues: ShiftIssue[]) {
  const seen = new Set<string>();
  return issues.filter((i) => (seen.has(i.code) ? false : (seen.add(i.code), true)));
}

function sameWeek(a: string, b: string) {
  const monday = (iso: string) => {
    const d = new Date(iso);
    const wd = (d.getUTCDay() + 6) % 7;
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - wd)).toISOString().slice(0, 10);
  };
  return monday(a) === monday(b);
}

/**
 * Picks the best employee for an open shift: no blocking issues, trained for the position,
 * most hours left to their contract, then lowest wage. Returns null if nobody fits.
 */
export function pickEmployee(shift: PlannedShift, employees: EmployeePlanInfo[], planned: PlannedShift[], timeZone = "Europe/Berlin"): string | null {
  let best: { id: string; score: number } | null = null;
  for (const e of employees) {
    if (shift.position && e.positions.length && !e.positions.includes(shift.position)) continue;
    const issues = checkShift({ ...shift, employeeId: e.id }, e, planned, timeZone);
    if (issues.some((i) => i.severity === "error" || i.code === "weekly_hours" || i.code === "rest_period" || i.code === "unavailable")) continue;
    const weekHours = planned.filter((p) => p.employeeId === e.id && sameWeek(p.startsAt, shift.startsAt)).reduce((a, p) => a + hoursOf(p), 0);
    const target = e.contractHoursWeek ?? e.maxHoursWeek ?? 40;
    const left = target - weekHours;
    const score = left * 100 - e.hourlyWage / 100 + (e.positions.includes(shift.position ?? "") ? 50 : 0);
    if (!best || score > best.score) best = { id: e.id, score };
  }
  return best?.id ?? null;
}

/** Labour cost of shifts in cents (paid hours x hourly wage). */
export function shiftCost(shift: PlannedShift, hourlyWage: number): number {
  return Math.round(hoursOf(shift) * hourlyWage);
}

export const shiftHours = hoursOf;

/** Labour cost in percent of net revenue (Personalkostenquote). */
export function labourPercent(labourCost: number, netRevenue: number): number {
  if (netRevenue <= 0) return labourCost > 0 ? 100 : 0;
  return Math.round((labourCost / netRevenue) * 1000) / 10;
}
