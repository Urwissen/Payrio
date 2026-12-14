import { complianceWarnings, distributeTipPool, labourCost, workedMinutes } from "@payrio/core";
import type { Ctx } from "../context.js";
import { conflict, notFound } from "../errors.js";
import { checkOutGate, onClockIn } from "./quality.js";
import { clockInGate } from "./training.js";

interface Entry {
  id: string;
  employee_id: string;
  clock_in: string;
  clock_out: string | null;
  breaks: { start: string; end?: string | null }[];
  declared_tips: number;
}

export function currentEntry(ctx: Ctx, employeeId: string) {
  return ctx.db.get<Entry>("SELECT * FROM time_entries WHERE employee_id = ? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1", employeeId);
}

/**
 * Clock in, out and breaks. Clocking in starts the check-in checklists of the employee;
 * clocking out needs the blocking check-out checklists to be done (unless `skipChecklists`).
 * Clocking in is refused while a mandatory training with enforcement "block" is overdue or expired.
 */
export function clock(ctx: Ctx, employeeId: string, action: "in" | "out" | "break_start" | "break_end", locationId?: string, declaredTips?: number, opts: { skipChecklists?: boolean } = {}) {
  const { db } = ctx;
  if (!db.byId("employees", employeeId)) throw notFound("employee");
  const now = new Date().toISOString();
  const open = currentEntry(ctx, employeeId);
  switch (action) {
    case "in":
      if (open) throw conflict("Already clocked in");
      // overdue or expired mandatory training (HACCP, IfSG) stops the check-in, other courses are a hint
      const training = clockInGate(ctx, employeeId);
      const entry = db.insert<{ id: string }>("time_entries", { employee_id: employeeId, location_id: locationId, clock_in: now });
      return { ...entry, checklists: onClockIn(ctx, employeeId, locationId, entry.id), training };
    case "out": {
      if (!open) throw conflict("Not clocked in");
      checkOutGate(ctx, employeeId, open as Entry & { location_id: string | null }, !opts.skipChecklists);
      const breaks = open.breaks.map((b) => (b.end ? b : { ...b, end: now }));
      return db.update("time_entries", open.id, { clock_out: now, breaks, declared_tips: declaredTips ?? open.declared_tips });
    }
    case "break_start":
      if (!open) throw conflict("Not clocked in");
      if (open.breaks.some((b) => !b.end)) throw conflict("Break already started");
      return db.update("time_entries", open.id, { breaks: [...open.breaks, { start: now, end: null }] });
    case "break_end":
      if (!open) throw conflict("Not clocked in");
      if (!open.breaks.some((b) => !b.end)) throw conflict("No break in progress");
      return db.update("time_entries", open.id, { breaks: open.breaks.map((b) => (b.end ? b : { ...b, end: now })) });
  }
}

/** Timesheet with worked minutes, labour cost and ArbZG warnings. */
export function timesheet(ctx: Ctx, from: string, to: string, employeeId?: string) {
  const rows = ctx.db.all<Entry & { first_name: string; last_name: string; hourly_wage: number }>(
    `SELECT te.*, e.first_name, e.last_name, e.hourly_wage FROM time_entries te JOIN employees e ON e.id = te.employee_id
      WHERE te.clock_in >= ? AND te.clock_in < ? ${employeeId ? "AND te.employee_id = ?" : ""} ORDER BY te.clock_in`,
    ...(employeeId ? [from, to, employeeId] : [from, to]),
  );
  const entries = rows.map((r) => {
    const e = { clockIn: r.clock_in, clockOut: r.clock_out, breaks: r.breaks };
    return { ...r, worked_minutes: workedMinutes(e), cost: labourCost([e], r.hourly_wage), warnings: complianceWarnings(e) };
  });
  const byEmployee = new Map<string, { employee_id: string; name: string; minutes: number; cost: number; tips: number }>();
  for (const e of entries) {
    const s = byEmployee.get(e.employee_id) ?? { employee_id: e.employee_id, name: `${e.first_name} ${e.last_name ?? ""}`.trim(), minutes: 0, cost: 0, tips: 0 };
    s.minutes += e.worked_minutes;
    s.cost += e.cost;
    s.tips += e.declared_tips ?? 0;
    byEmployee.set(e.employee_id, s);
  }
  return { entries, summary: [...byEmployee.values()] };
}

/** Tip pool for a period: card/cash tips of all orders, split by hours worked x tip weight. */
export function tipPool(ctx: Ctx, locationId: string, from: string, to: string) {
  const pool = ctx.db.get<{ s: number }>("SELECT COALESCE(SUM(tip), 0) AS s FROM orders WHERE location_id = ? AND status = 'paid' AND closed_at >= ? AND closed_at < ?", locationId, from, to)!.s;
  const sheet = timesheet(ctx, from, to);
  const weights = ctx.db.all<{ id: string; tip_weight: number }>("SELECT id, tip_weight FROM employees");
  const employees = sheet.summary.map((s) => ({ employeeId: s.employee_id, hours: s.minutes / 60, weight: weights.find((w) => w.id === s.employee_id)?.tip_weight ?? 1 }));
  const shares = distributeTipPool(pool, employees);
  return { pool, shares: shares.map((s) => ({ ...s, name: sheet.summary.find((x) => x.employee_id === s.employeeId)?.name })) };
}
