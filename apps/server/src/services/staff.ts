import {
  addDays,
  docTexts,
  fillText,
  LOCALE_TAGS,
  AvailabilityRule,
  checkShift,
  EmployeePlanInfo,
  forecastHours,
  HourValue,
  labourPercent,
  localParts,
  minutesLate,
  pickEmployee,
  PlannedShift,
  requiredStaff,
  shiftBlocks,
  shiftCost,
  shiftHours,
  StaffingRule,
  statutoryBreakMinutes,
  weekdayOf,
  workedMinutes,
} from "@payrio/core";
import type { Ctx } from "../context.js";
import { employeeLang } from "../i18n.js";
import { badRequest, conflict, notFound } from "../errors.js";
import { queueMessage } from "./messaging.js";
import { localToIso } from "./reservations.js";

/**
 * Staff planner: revenue forecast per hour, staff needed per position, automatic shift
 * plans, availability, leave, shift swaps, open shifts and the live labour cost ratio.
 */

export interface StaffingSettings {
  rules: StaffingRule[];
  /** Opening hours in whole hours; `openTo` may exceed 24 for late closing */
  openFrom: number;
  openTo: number;
  /** Expected net revenue per weekday (0 = Sunday) while there is little history */
  baselineDailyRevenue: number[];
  minShiftHours: number;
  maxShiftHours: number;
  /** Target labour cost in percent of net revenue */
  targetLabourPercent: number;
  /** Swaps between colleagues need a manager's approval */
  swapsNeedApproval: boolean;
  lateGraceMinutes: number;
}

export const DEFAULT_STAFFING: StaffingSettings = {
  rules: [
    { position: "Service", revenuePerStaffHour: 15000, min: 1, max: 6 },
    { position: "Küche", revenuePerStaffHour: 20000, min: 1, max: 4 },
    { position: "Bar", revenuePerStaffHour: 40000, min: 0, max: 2 },
  ],
  openFrom: 11,
  openTo: 23,
  baselineDailyRevenue: [220_000, 110_000, 120_000, 130_000, 160_000, 240_000, 280_000],
  minShiftHours: 4,
  maxShiftHours: 8,
  targetLabourPercent: 30,
  swapsNeedApproval: true,
  lateGraceMinutes: 5,
};

export function staffingSettings(ctx: Ctx, locationId: string): StaffingSettings {
  const all = ctx.db.getSetting<Record<string, Partial<StaffingSettings>>>("staffing", {});
  return { ...DEFAULT_STAFFING, ...(all[locationId] ?? {}) };
}

export function saveStaffingSettings(ctx: Ctx, locationId: string, s: Partial<StaffingSettings>) {
  const all = ctx.db.getSetting<Record<string, Partial<StaffingSettings>>>("staffing", {});
  all[locationId] = { ...(all[locationId] ?? {}), ...s };
  ctx.db.setSetting("staffing", all);
  return staffingSettings(ctx, locationId);
}

const tzOf = (ctx: Ctx, locationId: string) => ctx.db.byId<{ timezone: string }>("locations", locationId)?.timezone || "Europe/Berlin";

/** ISO time for a local date and hour (hour may be >= 24 for the next day). */
export function localHourIso(date: string, hour: number, tz: string) {
  const day = hour >= 24 ? addDays(date, Math.floor(hour / 24)) : date;
  const h = hour % 24;
  const whole = Math.floor(h);
  const min = Math.round((h - whole) * 60);
  return localToIso(day, `${String(whole).padStart(2, "0")}:${String(min).padStart(2, "0")}`, tz);
}

export const localToday = (tz: string, now = new Date()) => now.toLocaleDateString("sv-SE", { timeZone: tz });

// ---------------------------------------------------------------------------
// Forecast
// ---------------------------------------------------------------------------

/** Net revenue per local date and hour from paid orders. */
export function hourlyRevenue(ctx: Ctx, locationId: string, since: string, until: string): { history: HourValue[]; firstDate: string | null } {
  const tz = tzOf(ctx, locationId);
  const rows = ctx.db.all<{ closed_at: string; taxes: { net: number }[] }>(
    "SELECT closed_at, taxes_json FROM orders WHERE location_id = ? AND status IN ('paid', 'partially_refunded') AND training = 0 AND refund_of IS NULL AND closed_at >= ? AND closed_at < ?",
    locationId, since, until,
  );
  const buckets = new Map<string, HourValue>();
  for (const r of rows) {
    const p = localParts(r.closed_at, tz);
    const hour = Math.floor(p.minutes / 60);
    const key = `${p.date}|${hour}`;
    const b = buckets.get(key) ?? { date: p.date, hour, value: 0 };
    b.value += (r.taxes ?? []).reduce((a, t) => a + (t.net ?? 0), 0);
    buckets.set(key, b);
  }
  const first = ctx.db.get<{ d: string | null }>("SELECT MIN(closed_at) AS d FROM orders WHERE location_id = ? AND status = 'paid' AND training = 0", locationId)?.d;
  return { history: [...buckets.values()], firstDate: first ? localParts(first, tz).date : null };
}

function forecaster(ctx: Ctx, locationId: string, fromDate: string) {
  const s = staffingSettings(ctx, locationId);
  const tz = tzOf(ctx, locationId);
  const since = localHourIso(addDays(fromDate, -7 * 6), 0, tz);
  const until = localHourIso(fromDate, 0, tz);
  const { history, firstDate } = hourlyRevenue(ctx, locationId, since, until);
  return (date: string) =>
    forecastHours(history, date, {
      weeks: 6,
      baseline: s.baselineDailyRevenue[weekdayOf(date)] ?? 0,
      openHours: [s.openFrom, s.openTo],
      observedSince: firstDate && firstDate < date ? (firstDate > addDays(date, -42) ? firstDate : addDays(date, -42)) : date,
    });
}

// ---------------------------------------------------------------------------
// Plan data
// ---------------------------------------------------------------------------

interface ShiftRow {
  id: string;
  employee_id: string | null;
  location_id: string;
  starts_at: string;
  ends_at: string;
  position: string | null;
  note: string | null;
  published: boolean;
  break_minutes: number;
  source: string;
}

const toPlanned = (s: ShiftRow): PlannedShift => ({ id: s.id, employeeId: s.employee_id, startsAt: s.starts_at, endsAt: s.ends_at, position: s.position, breakMinutes: s.break_minutes });

/** Employees with skills, availability and approved leave around a period. */
export function planEmployees(ctx: Ctx, locationId: string | null, from: string, to: string): (EmployeePlanInfo & { color: string | null; role: string; vacationDaysYear: number })[] {
  const rows = ctx.db.all<{ id: string; first_name: string; last_name: string | null; positions: string[]; hourly_wage: number; contract_hours_week: number | null; max_hours_week: number | null; location_ids: string[]; color: string | null; role_name: string; vacation_days_year: number; permissions: string[] }>(
    "SELECT e.*, r.name AS role_name, r.permissions_json FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.active = 1 ORDER BY e.first_name",
  );
  return rows
    .filter((e) => !locationId || !e.location_ids.length || e.location_ids.includes(locationId))
    .filter((e) => e.positions.length || !e.permissions.includes("settings.manage"))
    .map((e) => ({
      id: e.id,
      name: `${e.first_name} ${e.last_name ?? ""}`.trim(),
      positions: e.positions ?? [],
      hourlyWage: e.hourly_wage ?? 0,
      contractHoursWeek: e.contract_hours_week,
      maxHoursWeek: e.max_hours_week,
      color: e.color,
      role: e.role_name,
      vacationDaysYear: e.vacation_days_year ?? 0,
      availability: ctx.db
        .all<{ weekday: number | null; date: string | null; start_time: string | null; end_time: string | null; kind: "available" | "unavailable" }>(
          "SELECT * FROM employee_availability WHERE employee_id = ? AND (date IS NULL OR (date >= ? AND date <= ?))", e.id, from, to,
        )
        .map((a): AvailabilityRule => ({ weekday: a.weekday, date: a.date, start: a.start_time, end: a.end_time, kind: a.kind })),
      leave: ctx.db
        .all<{ starts_on: string; ends_on: string }>("SELECT starts_on, ends_on FROM leave_requests WHERE employee_id = ? AND status = 'approved' AND ends_on >= ? AND starts_on <= ?", e.id, from, to)
        .map((l) => ({ from: l.starts_on, to: l.ends_on })),
    }));
}

function shiftsBetween(ctx: Ctx, fromIso: string, toIso: string, locationId?: string) {
  return ctx.db.all<ShiftRow>(
    `SELECT * FROM shifts WHERE starts_at < ? AND ends_at > ? ${locationId ? "AND location_id = ?" : ""} ORDER BY starts_at`,
    ...(locationId ? [toIso, fromIso, locationId] : [toIso, fromIso]),
  );
}

/** Hourly forecast, staff need and planned coverage for one day. */
export function dayPlan(ctx: Ctx, locationId: string, date: string, forecast = forecaster(ctx, locationId, date)) {
  const s = staffingSettings(ctx, locationId);
  const tz = tzOf(ctx, locationId);
  const hours = forecast(date);
  const need = requiredStaff(hours, s.rules, [s.openFrom, s.openTo]);
  const shifts = shiftsBetween(ctx, localHourIso(date, 0, tz), localHourIso(date, 30, tz), locationId).filter((x) => localParts(x.starts_at, tz).date === date);
  const coverage = need.map((n) => {
    const t0 = Date.parse(localHourIso(date, n.hour < s.openFrom ? n.hour + 24 : n.hour, tz));
    const planned = shifts.filter((x) => x.position === n.position && Date.parse(x.starts_at) <= t0 && Date.parse(x.ends_at) >= t0 + 3_600_000).length;
    const assigned = shifts.filter((x) => x.employee_id && x.position === n.position && Date.parse(x.starts_at) <= t0 && Date.parse(x.ends_at) >= t0 + 3_600_000).length;
    return { ...n, planned, assigned, gap: planned - n.required };
  });
  return { date, forecast: hours, forecastRevenue: hours.reduce((a, b) => a + b, 0), need: coverage, shifts };
}

/** Week view for the planner: shifts with issues, daily forecast and labour cost ratio, employee hours. */
export function weekPlan(ctx: Ctx, locationId: string, weekStart: string) {
  const s = staffingSettings(ctx, locationId);
  const tz = tzOf(ctx, locationId);
  const weekEnd = addDays(weekStart, 6);
  const employees = planEmployees(ctx, locationId, addDays(weekStart, -7), addDays(weekEnd, 7));
  const fromIso = localHourIso(weekStart, 0, tz);
  const toIso = localHourIso(addDays(weekStart, 7), 0, tz);
  const shifts = shiftsBetween(ctx, fromIso, toIso, locationId);
  const around = shiftsBetween(ctx, localHourIso(addDays(weekStart, -2), 0, tz), localHourIso(addDays(weekStart, 9), 0, tz)).map(toPlanned);
  // open shifts are valued at the average wage of the position so the labour ratio is honest
  const avgWage = (position: string | null) => {
    const paid = employees.filter((e) => e.hourlyWage > 0 && (!position || e.positions.includes(position)));
    const pool = paid.length ? paid : employees.filter((e) => e.hourlyWage > 0);
    return pool.length ? Math.round(pool.reduce((a, e) => a + e.hourlyWage, 0) / pool.length) : 0;
  };
  const wage = (id: string | null, position: string | null = null) => (id ? employees.find((e) => e.id === id)?.hourlyWage ?? 0 : avgWage(position));
  const forecast = forecaster(ctx, locationId, weekStart);
  const days = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(weekStart, i);
    const d = dayPlan(ctx, locationId, date, forecast);
    const cost = d.shifts.reduce((a, x) => a + shiftCost(toPlanned(x), wage(x.employee_id, x.position)), 0);
    days.push({
      date,
      forecastRevenue: d.forecastRevenue,
      plannedCost: cost,
      labourPercent: labourPercent(cost, d.forecastRevenue),
      understaffedHours: d.need.filter((n) => n.gap < 0).length,
      overstaffedHours: d.need.filter((n) => n.gap > 0).length,
      need: d.need,
    });
  }
  const shiftOut = shifts.map((x) => {
    const e = employees.find((emp) => emp.id === x.employee_id);
    return {
      ...x,
      employee_name: e?.name ?? null,
      hours: Math.round(shiftHours(toPlanned(x)) * 100) / 100,
      cost: shiftCost(toPlanned(x), wage(x.employee_id, x.position)),
      issues: e ? checkShift(toPlanned(x), e, around, tz) : [],
      swap: ctx.db.get("SELECT id, status, to_employee_id FROM shift_swaps WHERE shift_id = ? AND status IN ('offered', 'accepted')", x.id) ?? null,
    };
  });
  const totalCost = days.reduce((a, d) => a + d.plannedCost, 0);
  const totalRevenue = days.reduce((a, d) => a + d.forecastRevenue, 0);
  return {
    weekStart,
    settings: s,
    days,
    shifts: shiftOut,
    employees: employees.map((e) => ({
      id: e.id, name: e.name, positions: e.positions, color: e.color, role: e.role, hourlyWage: e.hourlyWage,
      contractHoursWeek: e.contractHoursWeek, maxHoursWeek: e.maxHoursWeek,
      plannedHours: Math.round(shiftOut.filter((x) => x.employee_id === e.id).reduce((a, x) => a + x.hours, 0) * 100) / 100,
      leave: e.leave, availability: e.availability,
    })),
    totals: { forecastRevenue: totalRevenue, plannedCost: totalCost, labourPercent: labourPercent(totalCost, totalRevenue), openShifts: shiftOut.filter((x) => !x.employee_id).length, unpublished: shiftOut.filter((x) => !x.published).length },
  };
}

/**
 * Creates a draft plan for a week from the forecast: shift blocks per position for the
 * staff still missing, assigned to the best fitting employees. Unpublished generated
 * shifts of that week are replaced; manual and published shifts are kept and counted.
 */
export function generateWeek(ctx: Ctx, locationId: string, weekStart: string) {
  const s = staffingSettings(ctx, locationId);
  const tz = tzOf(ctx, locationId);
  return ctx.db.tx(() => {
    ctx.db.run("DELETE FROM shifts WHERE location_id = ? AND source = 'generated' AND published = 0 AND starts_at >= ? AND starts_at < ?", locationId, localHourIso(weekStart, 0, tz), localHourIso(addDays(weekStart, 7), 0, tz));
    const employees = planEmployees(ctx, locationId, addDays(weekStart, -7), addDays(weekStart, 14));
    const planned = shiftsBetween(ctx, localHourIso(addDays(weekStart, -7), 0, tz), localHourIso(addDays(weekStart, 14), 0, tz)).map(toPlanned);
    const forecast = forecaster(ctx, locationId, weekStart);
    let created = 0;
    let open = 0;
    for (let i = 0; i < 7; i++) {
      const date = addDays(weekStart, i);
      const d = dayPlan(ctx, locationId, date, forecast);
      const missing = d.need.map((n) => ({ hour: n.hour, position: n.position, required: Math.max(0, n.required - n.planned) }));
      for (const b of shiftBlocks(missing, { minHours: s.minShiftHours, maxHours: s.maxShiftHours, openHours: [s.openFrom, s.openTo] })) {
        const hours = b.end - b.start;
        const shift: PlannedShift = { employeeId: null, startsAt: localHourIso(date, b.start, tz), endsAt: localHourIso(date, b.end, tz), position: b.position, breakMinutes: statutoryBreakMinutes(hours) };
        const employeeId = pickEmployee(shift, employees, planned, tz);
        const row = ctx.db.insert<ShiftRow>("shifts", { employee_id: employeeId, location_id: locationId, starts_at: shift.startsAt, ends_at: shift.endsAt, position: b.position, break_minutes: shift.breakMinutes, source: "generated", published: false });
        planned.push(toPlanned(row));
        created++;
        if (!employeeId) open++;
      }
    }
    return { created, open, plan: weekPlan(ctx, locationId, weekStart) };
  });
}

/** Publishes all shifts of a week and sends every employee their shifts. */
export function publishWeek(ctx: Ctx, locationId: string, weekStart: string) {
  const tz = tzOf(ctx, locationId);
  const from = localHourIso(weekStart, 0, tz);
  const to = localHourIso(addDays(weekStart, 7), 0, tz);
  const r = ctx.db.run("UPDATE shifts SET published = 1 WHERE location_id = ? AND published = 0 AND starts_at >= ? AND starts_at < ?", locationId, from, to);
  const loc = ctx.db.byId<{ name: string }>("locations", locationId);
  for (const e of ctx.db.all<{ id: string; first_name: string; email: string | null }>("SELECT DISTINCT e.id, e.first_name, e.email FROM shifts s JOIN employees e ON e.id = s.employee_id WHERE s.location_id = ? AND s.starts_at >= ? AND s.starts_at < ?", locationId, from, to)) {
    if (!e.email) continue;
    // each employee gets the schedule in their own language
    const lang = employeeLang(ctx, e.id);
    const T = docTexts(lang);
    const fmt = (iso: string) => new Date(iso).toLocaleString(LOCALE_TAGS[lang], { timeZone: tz, weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const mine = ctx.db.all<ShiftRow>("SELECT * FROM shifts WHERE employee_id = ? AND location_id = ? AND starts_at >= ? AND starts_at < ? ORDER BY starts_at", e.id, locationId, from, to);
    queueMessage(ctx, {
      channel: "email", recipient: e.email, subject: fillText(T.scheduleSubject, { location: loc?.name ?? "", date: weekStart }),
      body: [fillText(T.scheduleGreeting, { name: e.first_name }), "", T.scheduleIntro, ...mine.map((x) => `• ${fmt(x.starts_at)} – ${new Date(x.ends_at).toLocaleTimeString(LOCALE_TAGS[lang], { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} ${x.position ?? ""}`), "", T.scheduleOutro].join("\n"),
      purpose: "schedule", referenceId: weekStart,
    });
  }
  ctx.events.publish({ type: "schedule.updated", locationId });
  return { published: r.changes };
}

/** Issues of a single shift (used before saving in the planner). */
export function checkShiftRow(ctx: Ctx, shift: { id?: string; employee_id: string | null; location_id: string; starts_at: string; ends_at: string; position?: string | null; break_minutes?: number }) {
  if (!shift.employee_id) return [];
  const tz = tzOf(ctx, shift.location_id);
  const date = localParts(shift.starts_at, tz).date;
  const emp = planEmployees(ctx, null, addDays(date, -7), addDays(date, 7)).find((e) => e.id === shift.employee_id);
  if (!emp) throw notFound("employee");
  const others = shiftsBetween(ctx, localHourIso(addDays(date, -8), 0, tz), localHourIso(addDays(date, 8), 0, tz)).map(toPlanned);
  return checkShift({ id: shift.id, employeeId: shift.employee_id, startsAt: shift.starts_at, endsAt: shift.ends_at, position: shift.position, breakMinutes: shift.break_minutes }, emp, others, tz);
}

// ---------------------------------------------------------------------------
// Leave, swaps, open shifts
// ---------------------------------------------------------------------------

export function requestLeave(ctx: Ctx, employeeId: string, b: { kind: string; startsOn: string; endsOn: string; note?: string | null }) {
  if (b.endsOn < b.startsOn) throw badRequest("End date is before start date");
  const days = Math.round((Date.parse(b.endsOn) - Date.parse(b.startsOn)) / 86_400_000) + 1;
  const row = ctx.db.insert("leave_requests", { employee_id: employeeId, kind: b.kind, starts_on: b.startsOn, ends_on: b.endsOn, days, note: b.note ?? null, status: b.kind === "sick" ? "approved" : "requested" });
  if (b.kind === "sick") reopenShiftsForLeave(ctx, employeeId, b.startsOn, b.endsOn);
  return row;
}

/** Shifts of an employee on leave become open shifts. */
function reopenShiftsForLeave(ctx: Ctx, employeeId: string, from: string, to: string) {
  const shifts = ctx.db.all<ShiftRow>("SELECT * FROM shifts WHERE employee_id = ? AND starts_at >= ? AND starts_at < ?", employeeId, localToIso(addDays(from, -1), "12:00"), localToIso(addDays(to, 1), "12:00"));
  let reopened = 0;
  for (const s of shifts) {
    const d = localParts(s.starts_at, tzOf(ctx, s.location_id)).date;
    if (d < from || d > to) continue;
    ctx.db.update("shifts", s.id, { employee_id: null, note: [s.note, "Offen (Abwesenheit)"].filter(Boolean).join(" · ") });
    ctx.events.publish({ type: "schedule.updated", locationId: s.location_id });
    reopened++;
  }
  return reopened;
}

export function decideLeave(ctx: Ctx, id: string, approve: boolean, managerId: string) {
  const r = ctx.db.byId<{ status: string; employee_id: string; starts_on: string; ends_on: string }>("leave_requests", id);
  if (!r) throw notFound("leave request");
  if (r.status !== "requested") throw conflict("Request was already decided");
  ctx.db.update("leave_requests", id, { status: approve ? "approved" : "rejected", decided_by: managerId, decided_at: new Date().toISOString() });
  const reopened = approve ? reopenShiftsForLeave(ctx, r.employee_id, r.starts_on, r.ends_on) : 0;
  return { ...ctx.db.byId("leave_requests", id), reopenedShifts: reopened };
}

export function offerShift(ctx: Ctx, shiftId: string, employeeId: string, toEmployeeId?: string | null, note?: string | null) {
  const s = ctx.db.byId<ShiftRow>("shifts", shiftId);
  if (!s) throw notFound("shift");
  if (s.employee_id !== employeeId) throw badRequest("You can only offer your own shifts");
  if (Date.parse(s.starts_at) < Date.now()) throw badRequest("Shift has already started");
  if (ctx.db.get("SELECT 1 FROM shift_swaps WHERE shift_id = ? AND status IN ('offered', 'accepted')", shiftId)) throw conflict("Shift is already offered");
  const row = ctx.db.insert("shift_swaps", { shift_id: shiftId, from_employee_id: employeeId, to_employee_id: toEmployeeId ?? null, note: note ?? null });
  ctx.events.publish({ type: "schedule.updated", locationId: s.location_id });
  return row;
}

/** A colleague takes over an offered shift; without required approval it is reassigned at once. */
export function acceptSwap(ctx: Ctx, swapId: string, employeeId: string) {
  const w = ctx.db.byId<{ id: string; shift_id: string; from_employee_id: string; to_employee_id: string | null; status: string }>("shift_swaps", swapId);
  if (!w) throw notFound("swap");
  if (w.status !== "offered") throw conflict("Swap is no longer open");
  if (w.to_employee_id && w.to_employee_id !== employeeId) throw badRequest("This shift was offered to someone else");
  if (w.from_employee_id === employeeId) throw badRequest("You cannot take your own shift");
  const shift = ctx.db.byId<ShiftRow>("shifts", w.shift_id)!;
  const issues = checkShiftRow(ctx, { ...shift, employee_id: employeeId }).filter((i) => i.severity === "error");
  if (issues.length) throw badRequest(issues[0].message);
  const s = staffingSettings(ctx, shift.location_id);
  if (s.swapsNeedApproval) ctx.db.update("shift_swaps", swapId, { to_employee_id: employeeId, status: "accepted" });
  else {
    ctx.db.update("shift_swaps", swapId, { to_employee_id: employeeId, status: "approved", decided_at: new Date().toISOString() });
    ctx.db.update("shifts", w.shift_id, { employee_id: employeeId });
  }
  ctx.events.publish({ type: "schedule.updated", locationId: shift.location_id });
  return ctx.db.byId("shift_swaps", swapId);
}

export function decideSwap(ctx: Ctx, swapId: string, approve: boolean, managerId: string) {
  const w = ctx.db.byId<{ shift_id: string; to_employee_id: string | null; status: string }>("shift_swaps", swapId);
  if (!w) throw notFound("swap");
  if (w.status !== "accepted" && w.status !== "offered") throw conflict("Swap was already decided");
  if (approve && !w.to_employee_id) throw badRequest("Nobody has accepted the shift yet");
  return ctx.db.tx(() => {
    ctx.db.update("shift_swaps", swapId, { status: approve ? "approved" : "rejected", decided_by: managerId, decided_at: new Date().toISOString() });
    if (approve) ctx.db.update("shifts", w.shift_id, { employee_id: w.to_employee_id });
    const shift = ctx.db.byId<ShiftRow>("shifts", w.shift_id)!;
    ctx.events.publish({ type: "schedule.updated", locationId: shift.location_id });
    return ctx.db.byId("shift_swaps", swapId);
  });
}

export function cancelSwap(ctx: Ctx, swapId: string, employeeId: string) {
  const w = ctx.db.byId<{ from_employee_id: string; status: string }>("shift_swaps", swapId);
  if (!w) throw notFound("swap");
  if (w.from_employee_id !== employeeId) throw badRequest("Only the person who offered the shift can withdraw it");
  if (!["offered", "accepted"].includes(w.status)) throw conflict("Swap is already closed");
  return ctx.db.update("shift_swaps", swapId, { status: "cancelled" });
}

/** An employee takes an open (unassigned) published shift. */
export function claimShift(ctx: Ctx, shiftId: string, employeeId: string) {
  const s = ctx.db.byId<ShiftRow>("shifts", shiftId);
  if (!s) throw notFound("shift");
  if (s.employee_id) throw conflict("Shift is already taken");
  const issues = checkShiftRow(ctx, { ...s, employee_id: employeeId });
  const blocking = issues.filter((i) => i.severity === "error" || i.code === "skill");
  if (blocking.length) throw badRequest(blocking[0].message);
  const r = ctx.db.run("UPDATE shifts SET employee_id = ? WHERE id = ? AND employee_id IS NULL", employeeId, shiftId);
  if (!r.changes) throw conflict("Shift is already taken");
  ctx.events.publish({ type: "schedule.updated", locationId: s.location_id });
  return ctx.db.byId("shifts", shiftId);
}

// ---------------------------------------------------------------------------
// Live labour cost and the employee's own view
// ---------------------------------------------------------------------------

/** Today's labour cost ratio: revenue and labour cost so far, plan and forecast for the whole day. */
export function liveLabour(ctx: Ctx, locationId: string, now = new Date()) {
  const tz = tzOf(ctx, locationId);
  const s = staffingSettings(ctx, locationId);
  const today = localToday(tz, now);
  const dayStart = localHourIso(today, 0, tz);
  const dayEnd = localHourIso(addDays(today, 1), 0, tz);
  const orders = ctx.db.all<{ taxes: { net: number }[] }>("SELECT taxes_json FROM orders WHERE location_id = ? AND status IN ('paid', 'partially_refunded') AND training = 0 AND closed_at >= ? AND closed_at < ?", locationId, dayStart, dayEnd);
  const revenue = orders.reduce((a, o) => a + o.taxes.reduce((x, t) => x + (t.net ?? 0), 0), 0);
  const entries = ctx.db.all<{ id: string; employee_id: string; clock_in: string; clock_out: string | null; breaks: { start: string; end?: string | null }[]; first_name: string; last_name: string | null; hourly_wage: number }>(
    `SELECT te.*, e.first_name, e.last_name, e.hourly_wage FROM time_entries te JOIN employees e ON e.id = te.employee_id
      WHERE (te.location_id = ? OR te.location_id IS NULL) AND te.clock_in < ? AND (te.clock_out IS NULL OR te.clock_out > ?)`,
    locationId, dayEnd, dayStart,
  );
  let labour = 0;
  for (const e of entries) {
    const start = e.clock_in < dayStart ? dayStart : e.clock_in;
    labour += Math.round((workedMinutes({ clockIn: start, clockOut: e.clock_out, breaks: e.breaks }, now) / 60) * e.hourly_wage);
  }
  const plan = dayPlan(ctx, locationId, today);
  const wage = (id: string | null) => (id ? (ctx.db.byId<{ hourly_wage: number }>("employees", id)?.hourly_wage ?? 0) : 0);
  const plannedCost = plan.shifts.reduce((a, x) => a + shiftCost(toPlanned(x), wage(x.employee_id)), 0);
  const nowIso = now.toISOString();
  const open = entries.filter((e) => !e.clock_out);
  const onShift = open.map((e) => {
    const shift = plan.shifts.find((x) => x.employee_id === e.employee_id);
    return {
      employeeId: e.employee_id, name: `${e.first_name} ${e.last_name ?? ""}`.trim(), clockIn: e.clock_in, onBreak: e.breaks.some((b) => !b.end),
      position: shift?.position ?? null, shiftEnd: shift?.ends_at ?? null, minutesLate: shift ? minutesLate(shift.starts_at, e.clock_in, s.lateGraceMinutes) : 0,
      overtime: shift ? Math.max(0, Math.round((now.getTime() - Date.parse(shift.ends_at)) / 60_000)) : 0,
    };
  });
  const missing = plan.shifts
    .filter((x) => x.employee_id && x.starts_at <= nowIso && x.ends_at > nowIso && !open.some((e) => e.employee_id === x.employee_id))
    .map((x) => ({ shiftId: x.id, employeeId: x.employee_id, name: ctx.db.byId<{ first_name: string }>("employees", x.employee_id!)?.first_name, startsAt: x.starts_at, position: x.position, minutesLate: minutesLate(x.starts_at, nowIso, 0) }));
  const hourNow = Number(new Date(now).toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }));
  const forecastSoFar = plan.forecast.slice(0, hourNow).reduce((a, b) => a + b, 0);
  return {
    date: today,
    revenue,
    labourCost: labour,
    labourPercent: labourPercent(labour, revenue),
    targetPercent: s.targetLabourPercent,
    forecastRevenue: plan.forecastRevenue,
    forecastSoFar,
    plannedCost,
    projectedPercent: labourPercent(plannedCost, Math.max(plan.forecastRevenue, revenue)),
    onShift,
    missing,
    needNow: plan.need.filter((n) => n.hour === hourNow),
    staffNow: onShift.filter((x) => !x.onBreak).length,
  };
}

/** Everything the team app shows to one employee. */
export function myOverview(ctx: Ctx, employeeId: string, locationId?: string) {
  const emp = ctx.db.byId<{ id: string; first_name: string; positions: string[]; location_ids: string[]; vacation_days_year: number; contract_hours_week: number | null }>("employees", employeeId);
  if (!emp) throw notFound("employee");
  const nowIso = new Date().toISOString();
  const horizon = new Date(Date.now() + 21 * 86_400_000).toISOString();
  const myShifts = ctx.db.all<ShiftRow & { location_name: string }>(
    "SELECT s.*, l.name AS location_name FROM shifts s JOIN locations l ON l.id = s.location_id WHERE s.employee_id = ? AND s.published = 1 AND s.ends_at > ? AND s.starts_at < ? ORDER BY s.starts_at",
    employeeId, nowIso, horizon,
  );
  const openShifts = ctx.db
    .all<ShiftRow & { location_name: string }>(
      "SELECT s.*, l.name AS location_name FROM shifts s JOIN locations l ON l.id = s.location_id WHERE s.employee_id IS NULL AND s.published = 1 AND s.starts_at > ? AND s.starts_at < ? ORDER BY s.starts_at",
      nowIso, horizon,
    )
    .filter((s) => (!emp.location_ids.length || emp.location_ids.includes(s.location_id)) && (!s.position || !emp.positions.length || emp.positions.includes(s.position)));
  const swaps = ctx.db.all(
    `SELECT w.*, s.starts_at, s.ends_at, s.position, l.name AS location_name, ef.first_name AS from_name, et.first_name AS to_name
       FROM shift_swaps w JOIN shifts s ON s.id = w.shift_id JOIN locations l ON l.id = s.location_id
       JOIN employees ef ON ef.id = w.from_employee_id LEFT JOIN employees et ON et.id = w.to_employee_id
      WHERE w.status IN ('offered', 'accepted') AND s.starts_at > ? AND (w.from_employee_id = ? OR w.to_employee_id = ? OR (w.to_employee_id IS NULL AND w.status = 'offered'))
      ORDER BY s.starts_at`,
    nowIso, employeeId, employeeId,
  ).filter((w) => {
    const x = w as { from_employee_id: string; to_employee_id: string | null; position: string | null };
    return x.from_employee_id === employeeId || x.to_employee_id === employeeId || !x.position || !emp.positions.length || emp.positions.includes(x.position);
  });
  const year = nowIso.slice(0, 4);
  const usedVacation = ctx.db.get<{ d: number }>("SELECT COALESCE(SUM(days), 0) AS d FROM leave_requests WHERE employee_id = ? AND kind = 'vacation' AND status IN ('approved', 'requested') AND substr(starts_on, 1, 4) = ?", employeeId, year)!.d;
  const weekFrom = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const worked = ctx.db
    .all<{ clock_in: string; clock_out: string | null; breaks: { start: string; end?: string | null }[] }>("SELECT clock_in, clock_out, breaks_json FROM time_entries WHERE employee_id = ? AND clock_in >= ?", employeeId, weekFrom)
    .reduce((a, e) => a + workedMinutes({ clockIn: e.clock_in, clockOut: e.clock_out, breaks: e.breaks }), 0);
  return {
    employee: { id: emp.id, firstName: emp.first_name, positions: emp.positions, contractHoursWeek: emp.contract_hours_week },
    locationId: locationId ?? null,
    entry: ctx.db.get("SELECT * FROM time_entries WHERE employee_id = ? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1", employeeId) ?? null,
    shifts: myShifts,
    nextShift: myShifts[0] ?? null,
    openShifts,
    swaps,
    leave: ctx.db.all("SELECT * FROM leave_requests WHERE employee_id = ? AND ends_on >= ? ORDER BY starts_on", employeeId, addDays(nowIso.slice(0, 10), -60)),
    availability: ctx.db.all("SELECT * FROM employee_availability WHERE employee_id = ? AND (date IS NULL OR date >= ?) ORDER BY weekday, date, start_time", employeeId, nowIso.slice(0, 10)),
    vacation: { perYear: emp.vacation_days_year ?? 0, used: usedVacation, left: (emp.vacation_days_year ?? 0) - usedVacation },
    workedMinutesLast7Days: worked,
  };
}
