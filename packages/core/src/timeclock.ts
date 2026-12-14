/**
 * Time tracking: clock in/out, breaks, worked hours and German break rules
 * (ArbZG section 4: >6h requires 30 min break, >9h requires 45 min).
 */
export interface TimeEntry {
  clockIn: string;
  clockOut?: string | null;
  breaks?: { start: string; end?: string | null }[];
}

const MIN = 60_000;

export function breakMinutes(entry: TimeEntry, now = new Date()): number {
  return (entry.breaks ?? []).reduce((acc, b) => {
    const end = b.end ? new Date(b.end) : now;
    return acc + Math.max(0, (end.getTime() - new Date(b.start).getTime()) / MIN);
  }, 0);
}

export function workedMinutes(entry: TimeEntry, now = new Date()): number {
  const end = entry.clockOut ? new Date(entry.clockOut) : now;
  const gross = (end.getTime() - new Date(entry.clockIn).getTime()) / MIN;
  return Math.max(0, Math.round(gross - breakMinutes(entry, now)));
}

export function requiredBreakMinutes(workMinutesBeforeBreaks: number): number {
  if (workMinutesBeforeBreaks > 9 * 60) return 45;
  if (workMinutesBeforeBreaks > 6 * 60) return 30;
  return 0;
}

export interface ComplianceWarning {
  code: "break_too_short" | "max_daily_hours" | "open_shift";
  message: string;
}

export function complianceWarnings(entry: TimeEntry, now = new Date()): ComplianceWarning[] {
  const w: ComplianceWarning[] = [];
  const end = entry.clockOut ? new Date(entry.clockOut) : now;
  const gross = (end.getTime() - new Date(entry.clockIn).getTime()) / MIN;
  const brk = breakMinutes(entry, now);
  const required = requiredBreakMinutes(gross - brk);
  if (entry.clockOut && brk < required) {
    w.push({ code: "break_too_short", message: `Break of ${Math.round(brk)} min is shorter than the required ${required} min` });
  }
  if (gross - brk > 10 * 60) w.push({ code: "max_daily_hours", message: "More than 10 hours worked in one shift" });
  if (!entry.clockOut && gross > 14 * 60) w.push({ code: "open_shift", message: "Shift has been open for more than 14 hours" });
  return w;
}

/** Labour cost in cents for a list of entries and an hourly wage. */
export function labourCost(entries: TimeEntry[], hourlyWage: number, now = new Date()): number {
  const minutes = entries.reduce((a, e) => a + workedMinutes(e, now), 0);
  return Math.round((minutes / 60) * hourlyWage);
}
