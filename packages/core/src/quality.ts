/**
 * Quality and hygiene: measured values against limits (HACCP), punctuality, reminder
 * intervals and a simple team quality score.
 */

export type MeasureStatus = "ok" | "low" | "high";

/** Checks a measured value (e.g. fridge temperature) against optional limits. */
export function checkMeasurement(value: number, min?: number | null, max?: number | null): MeasureStatus {
  if (min != null && value < min) return "low";
  if (max != null && value > max) return "high";
  return "ok";
}

/** Minutes late for a shift (0 when on time or within the grace period). */
export function minutesLate(shiftStart: string, clockIn: string, graceMinutes = 5): number {
  const late = Math.round((Date.parse(clockIn) - Date.parse(shiftStart)) / 60_000);
  return late > graceMinutes ? late : 0;
}

/** Whether an interval reminder (e.g. hand washing) is due. */
export function reminderDue(since: string, intervalMinutes: number, now: Date = new Date()): boolean {
  return now.getTime() - Date.parse(since) >= intervalMinutes * 60_000;
}

export interface QualityInput {
  checklistsAssigned: number;
  checklistsDone: number;
  hygieneDue: number;
  hygieneConfirmed: number;
  shifts: number;
  lateShifts: number;
  deviationsWithoutAction?: number;
}

/**
 * Quality score 0–100: 40 % checklists done, 30 % hygiene confirmations,
 * 30 % punctuality. Parts without data count as fulfilled.
 */
export function qualityScore(q: QualityInput): number {
  const rate = (done: number, total: number) => (total > 0 ? Math.min(1, done / total) : 1);
  const score = 40 * rate(q.checklistsDone, q.checklistsAssigned) + 30 * rate(q.hygieneConfirmed, q.hygieneDue) + 30 * rate(q.shifts - q.lateShifts, q.shifts);
  return Math.max(0, Math.round(score - (q.deviationsWithoutAction ?? 0) * 5));
}
