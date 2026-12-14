import { checkMeasurement, localParts, minutesLate, qualityScore, reminderDue } from "@payrio/core";
import { receivingHaccpRows } from "./receiving.js";
import type { Ctx } from "../context.js";
import { badRequest, conflict, HttpError, notFound } from "../errors.js";

/**
 * Quality and hygiene in daily operation:
 *  - checklists that start with check-in (clock in) and must be done before check-out
 *  - interval reminders per employee on shift (hand washing, glove change, …)
 *  - HACCP measurements with limits, deviations and corrective actions
 *  - a team quality score (checklists, hygiene, punctuality, sales per hour)
 */

export interface TaskItem {
  id: string;
  text: string;
  proof: "none" | "photo" | "signature" | "number";
  /** Limits for measured values (HACCP), e.g. fridge 0 … 7 °C */
  min?: number | null;
  max?: number | null;
  unit?: string | null;
  /** Short instruction shown with the task */
  hint?: string | null;
}

export interface TaskListRow {
  id: string;
  location_id: string | null;
  name: string;
  role_id: string | null;
  items: TaskItem[];
  schedule: { days: number[]; time: string } | null;
  run_on: "schedule" | "manual" | "clock_in" | "clock_out" | "interval";
  interval_minutes: number | null;
  blocking: boolean;
  category: string;
  active: boolean;
}

export interface TaskResult {
  itemId: string;
  doneBy: string;
  doneAt: string;
  proof?: string | number | null;
  status?: "ok" | "low" | "high";
  correctiveAction?: string | null;
}

interface RunRow {
  id: string;
  list_id: string;
  location_id: string | null;
  due_at: string;
  assigned_to: string | null;
  status: string;
  results: TaskResult[];
  time_entry_id: string | null;
  created_at: string;
  completed_at: string | null;
}

function listsFor(ctx: Ctx, runOn: TaskListRow["run_on"], employeeId: string, locationId?: string | null) {
  const roleId = ctx.db.byId<{ role_id: string }>("employees", employeeId)?.role_id;
  return ctx.db
    .all<TaskListRow>("SELECT * FROM task_lists WHERE active = 1 AND run_on = ?", runOn)
    .filter((l) => (!l.location_id || !locationId || l.location_id === locationId) && (!l.role_id || l.role_id === roleId));
}

/** Creates the check-in checklists for an employee who just clocked in. */
export function onClockIn(ctx: Ctx, employeeId: string, locationId: string | null | undefined, entryId: string) {
  const runs = [];
  for (const l of listsFor(ctx, "clock_in", employeeId, locationId)) {
    const run = ctx.db.insert<{ id: string }>("task_runs", { list_id: l.id, location_id: locationId ?? l.location_id, due_at: new Date().toISOString(), assigned_to: employeeId, time_entry_id: entryId });
    runs.push(run.id);
    if (locationId) ctx.events.publish({ type: "task.due", locationId, runId: run.id, name: l.name, employeeId, category: l.category });
  }
  return runs;
}

/**
 * Check-out checklists of the current shift. Creates missing runs; when a blocking list is
 * not done, clocking out is refused with the run ids so the app can open them.
 */
export function checkOutGate(ctx: Ctx, employeeId: string, entry: { id: string; location_id: string | null; clock_in: string }, enforce = true) {
  const pending: { runId: string; name: string; blocking: boolean }[] = [];
  for (const l of listsFor(ctx, "clock_out", employeeId, entry.location_id)) {
    let run = ctx.db.get<RunRow>("SELECT * FROM task_runs WHERE list_id = ? AND assigned_to = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1", l.id, employeeId, entry.clock_in);
    if (!run) run = ctx.db.insert<RunRow>("task_runs", { list_id: l.id, location_id: entry.location_id ?? l.location_id, due_at: new Date().toISOString(), assigned_to: employeeId, time_entry_id: entry.id });
    if (run.status !== "done") pending.push({ runId: run.id, name: l.name, blocking: l.blocking });
  }
  const blocking = pending.filter((p) => p.blocking);
  if (enforce && blocking.length) throw new HttpError(409, `Please complete the check-out checklist first: ${blocking.map((b) => b.name).join(", ")}`, { checklists: blocking });
  return pending;
}

/**
 * Background job: interval reminders (e.g. hand washing every 60 minutes) for everyone on
 * shift who is not on a break. A reminder that was not confirmed before the next one is due
 * counts as missed.
 */
export function hygieneReminders(ctx: Ctx, now = new Date()) {
  const lists = ctx.db.all<TaskListRow>("SELECT * FROM task_lists WHERE active = 1 AND run_on = 'interval' AND interval_minutes > 0");
  if (!lists.length) return 0;
  const onShift = ctx.db.all<{ id: string; employee_id: string; location_id: string | null; clock_in: string; breaks: { start: string; end?: string | null }[]; role_id: string }>(
    "SELECT te.*, e.role_id FROM time_entries te JOIN employees e ON e.id = te.employee_id WHERE te.clock_out IS NULL",
  );
  let created = 0;
  for (const e of onShift) {
    const lastBreakEnd = e.breaks.filter((b) => b.end).map((b) => b.end!).sort().pop();
    if (e.breaks.some((b) => !b.end)) continue;
    for (const l of lists) {
      if (l.location_id && e.location_id && l.location_id !== e.location_id) continue;
      if (l.role_id && l.role_id !== e.role_id) continue;
      const last = ctx.db.get<{ id: string; created_at: string; status: string }>("SELECT id, created_at, status FROM task_runs WHERE list_id = ? AND assigned_to = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1", l.id, e.employee_id, e.clock_in);
      // after a break the interval starts again (hands are washed when returning to work)
      const since = [last?.created_at, lastBreakEnd, e.clock_in].filter(Boolean).sort().pop()!;
      if (!reminderDue(since, l.interval_minutes!, now)) continue;
      if (last && last.status === "open") ctx.db.run("UPDATE task_runs SET status = 'overdue' WHERE id = ?", last.id);
      const run = ctx.db.insert<{ id: string }>("task_runs", { list_id: l.id, location_id: e.location_id ?? l.location_id, due_at: now.toISOString(), assigned_to: e.employee_id, time_entry_id: e.id });
      if (e.location_id) ctx.events.publish({ type: "task.due", locationId: e.location_id, runId: run.id, name: l.name, employeeId: e.employee_id, category: l.category });
      created++;
    }
  }
  return created;
}

/** Open checklist runs for an employee: assigned to them, or unassigned at their location for their role. */
export function myTasks(ctx: Ctx, employeeId: string, locationId?: string | null) {
  const roleId = ctx.db.byId<{ role_id: string }>("employees", employeeId)?.role_id;
  const since = new Date(Date.now() - 18 * 3_600_000).toISOString();
  return ctx.db
    .all<RunRow & { name: string; items: TaskItem[]; run_on: string; category: string; blocking: boolean; role_id: string | null }>(
      `SELECT r.*, l.name, l.items_json, l.run_on, l.category, l.blocking, l.role_id FROM task_runs r JOIN task_lists l ON l.id = r.list_id
        WHERE r.status IN ('open', 'overdue') AND r.due_at <= ? AND r.created_at >= ?
          AND (r.assigned_to = ? OR (r.assigned_to IS NULL AND (? IS NULL OR r.location_id IS NULL OR r.location_id = ?)))
        ORDER BY CASE l.category WHEN 'hygiene' THEN 0 WHEN 'haccp' THEN 1 ELSE 2 END, r.due_at`,
      new Date(Date.now() + 15 * 60_000).toISOString(), since, employeeId, locationId ?? null, locationId ?? null,
    )
    .filter((r) => r.assigned_to === employeeId || !r.role_id || r.role_id === roleId)
    // an interval reminder that is already overdue is shown only if no newer one replaced it
    .filter((r, _, all) => !(r.run_on === "interval" && r.status === "overdue" && all.some((o) => o.list_id === r.list_id && o.created_at > r.created_at)));
}

export function getRun(ctx: Ctx, id: string) {
  const r = ctx.db.get<RunRow & { name: string; items: TaskItem[]; category: string; run_on: string }>(
    "SELECT r.*, l.name, l.items_json, l.category, l.run_on FROM task_runs r JOIN task_lists l ON l.id = r.list_id WHERE r.id = ?",
    id,
  );
  if (!r) throw notFound("task run");
  return r;
}

/**
 * Ticks off an item. Measured values are checked against the limits; a deviation needs a
 * corrective action (e.g. "goods moved to the cold room, technician called").
 */
export function completeItem(ctx: Ctx, runId: string, itemId: string, employeeId: string, proof?: string | number | null, correctiveAction?: string | null) {
  const run = ctx.db.byId<RunRow>("task_runs", runId);
  if (!run) throw notFound("task run");
  if (run.status === "done") throw conflict("Checklist is already completed");
  const list = ctx.db.byId<TaskListRow>("task_lists", run.list_id)!;
  const item = list.items.find((i) => i.id === itemId);
  if (!item) throw notFound("task item");
  if (item.proof !== "none" && (proof === undefined || proof === null || proof === "")) throw badRequest(`"${item.text}" needs a ${item.proof} as proof`);
  if (item.proof === "photo" && typeof proof === "string" && proof.length > 2_000_000) throw badRequest("Photo is too large");
  let status: TaskResult["status"] = "ok";
  if (item.proof === "number") {
    const value = Number(proof);
    if (!Number.isFinite(value)) throw badRequest("Please enter a number");
    status = checkMeasurement(value, item.min, item.max);
    if (status !== "ok" && !correctiveAction?.trim()) throw new HttpError(422, "Value is outside the limits: describe the corrective action", { status, min: item.min, max: item.max });
  }
  const results: TaskResult[] = [...run.results.filter((r) => r.itemId !== itemId), { itemId, doneBy: employeeId, doneAt: new Date().toISOString(), proof: proof ?? null, status, correctiveAction: correctiveAction?.trim() || null }];
  const done = list.items.every((i) => results.some((r) => r.itemId === i.id));
  const deviations = results.filter((r) => r.status && r.status !== "ok").length;
  return ctx.db.update("task_runs", runId, { results, deviations, status: done ? "done" : run.status, completed_at: done ? new Date().toISOString() : null });
}

// ---------------------------------------------------------------------------
// HACCP log and team quality
// ---------------------------------------------------------------------------

/** All checklist entries of a period as a HACCP log, including missed checks. */
export function haccpLog(ctx: Ctx, from: string, to: string, locationId?: string, category?: string) {
  const runs = ctx.db.all<RunRow & { name: string; items: TaskItem[]; category: string; run_on: string; assignee: string | null }>(
    `SELECT r.*, l.name, l.items_json, l.category, l.run_on, e.first_name AS assignee FROM task_runs r JOIN task_lists l ON l.id = r.list_id LEFT JOIN employees e ON e.id = r.assigned_to
      WHERE r.due_at >= ? AND r.due_at < ? AND (? IS NULL OR r.location_id = ?) AND (? IS NULL OR l.category = ?) ORDER BY r.due_at`,
    from, to, locationId ?? null, locationId ?? null, category ?? null, category ?? null,
  );
  const names = new Map(ctx.db.all<{ id: string; first_name: string; last_name: string | null }>("SELECT id, first_name, last_name FROM employees").map((e) => [e.id, `${e.first_name} ${e.last_name ?? ""}`.trim()]));
  const rows = [];
  for (const r of runs) {
    for (const item of r.items) {
      const res = r.results.find((x) => x.itemId === item.id);
      rows.push({
        runId: r.id, checklist: r.name, category: r.category, dueAt: r.due_at, item: item.text,
        value: res?.proof != null && item.proof !== "photo" ? res.proof : null, hasPhoto: item.proof === "photo" && !!res?.proof,
        unit: item.unit ?? null, min: item.min ?? null, max: item.max ?? null,
        status: res ? (res.status ?? "ok") : r.status === "overdue" ? "missed" : "open",
        correctiveAction: res?.correctiveAction ?? null, doneBy: res ? names.get(res.doneBy) ?? res.doneBy : null, doneAt: res?.doneAt ?? null,
        assignee: r.assignee,
      });
    }
  }
  // temperatures and best-before dates checked on goods receipt
  if (!category || category === "receiving") rows.push(...receivingHaccpRows(ctx, from, to, locationId));
  rows.sort((a, b) => String(a.dueAt).localeCompare(String(b.dueAt)));
  return {
    rows,
    summary: {
      checks: rows.length,
      done: rows.filter((r) => r.doneAt).length,
      deviations: rows.filter((r) => r.status === "low" || r.status === "high").length,
      missed: rows.filter((r) => r.status === "missed").length,
    },
  };
}

/** Quality score per employee: checklists, hygiene confirmations, punctuality and sales per hour. */
export function teamQuality(ctx: Ctx, from: string, to: string, locationId?: string) {
  const employees = ctx.db.all<{ id: string; first_name: string; last_name: string | null; location_ids: string[] }>("SELECT id, first_name, last_name, location_ids_json FROM employees WHERE active = 1");
  const tz = (locationId && ctx.db.byId<{ timezone: string }>("locations", locationId)?.timezone) || "Europe/Berlin";
  const out = [];
  for (const e of employees) {
    if (locationId && e.location_ids.length && !e.location_ids.includes(locationId)) continue;
    const runs = ctx.db.all<{ status: string; category: string; run_on: string; deviations: number; results: TaskResult[] }>(
      "SELECT r.status, r.deviations, r.results_json, l.category, l.run_on FROM task_runs r JOIN task_lists l ON l.id = r.list_id WHERE r.assigned_to = ? AND r.due_at >= ? AND r.due_at < ?",
      e.id, from, to,
    );
    const hygiene = runs.filter((r) => r.run_on === "interval");
    const lists = runs.filter((r) => r.run_on !== "interval");
    // checklist items completed by this employee on unassigned runs (opening, HACCP rounds)
    const sharedItems = ctx.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM task_runs r, json_each(r.results_json) j WHERE r.assigned_to IS NULL AND r.due_at >= ? AND r.due_at < ? AND json_extract(j.value, '$.doneBy') = ?",
      from, to, e.id,
    )!.n;
    const entries = ctx.db.all<{ clock_in: string; clock_out: string | null; breaks: { start: string; end?: string | null }[] }>("SELECT clock_in, clock_out, breaks_json FROM time_entries WHERE employee_id = ? AND clock_in >= ? AND clock_in < ?", e.id, from, to);
    const shifts = ctx.db.all<{ starts_at: string }>("SELECT starts_at FROM shifts WHERE employee_id = ? AND starts_at >= ? AND starts_at < ? AND published = 1", e.id, from, to);
    let late = 0;
    let lateMinutes = 0;
    for (const s of shifts) {
      const day = localParts(s.starts_at, tz).date;
      const entry = entries.find((x) => localParts(x.clock_in, tz).date === day);
      if (!entry) continue;
      const m = minutesLate(s.starts_at, entry.clock_in);
      if (m > 0) (late++, (lateMinutes += m));
    }
    const minutes = entries.reduce((a, x) => a + Math.max(0, (Date.parse(x.clock_out ?? new Date().toISOString()) - Date.parse(x.clock_in)) / 60_000 - x.breaks.reduce((b, br) => b + (br.end ? (Date.parse(br.end) - Date.parse(br.start)) / 60_000 : 0), 0)), 0);
    const sales = ctx.db.get<{ s: number; n: number }>("SELECT COALESCE(SUM(total - tip), 0) AS s, COUNT(*) AS n FROM orders WHERE employee_id = ? AND status IN ('paid', 'partially_refunded') AND training = 0 AND closed_at >= ? AND closed_at < ?", e.id, from, to)!;
    if (!entries.length && !runs.length && !shifts.length) continue;
    const deviationsWithoutAction = runs.reduce((a, r) => a + r.results.filter((x) => x.status && x.status !== "ok" && !x.correctiveAction).length, 0);
    const input = {
      checklistsAssigned: lists.length, checklistsDone: lists.filter((r) => r.status === "done").length,
      hygieneDue: hygiene.length, hygieneConfirmed: hygiene.filter((r) => r.status === "done").length,
      shifts: shifts.length, lateShifts: late, deviationsWithoutAction,
    };
    out.push({
      employeeId: e.id,
      name: `${e.first_name} ${e.last_name ?? ""}`.trim(),
      hours: Math.round((minutes / 60) * 10) / 10,
      ...input,
      sharedItems,
      lateMinutes,
      sales: sales.s,
      orders: sales.n,
      salesPerHour: minutes > 0 ? Math.round(sales.s / (minutes / 60)) : 0,
      score: qualityScore(input),
    });
  }
  out.sort((a, b) => b.score - a.score);
  return { employees: out, averageScore: out.length ? Math.round(out.reduce((a, x) => a + x.score, 0) / out.length) : null };
}
