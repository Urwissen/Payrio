import { docTexts, fillText, LOCALE_TAGS } from "@payrio/core";
import type { Ctx } from "../context.js";
import { documentLang } from "../i18n.js";
import { badRequest, conflict, notFound } from "../errors.js";
import { queueMessage } from "./messaging.js";

/**
 * Hospitality automations: reservation reminders, online order pacing,
 * and tasks/checklists with proof (photo, signature, number such as fridge temperature).
 */

/** Sends e-mail/SMS reminders for reservations starting in the next `hoursAhead` hours. */
export function sendReservationReminders(ctx: Ctx, hoursAhead = 24) {
  const s = ctx.db.getSetting<{ reminderHours?: number; reminderText?: string }>("reservations", {});
  const now = new Date();
  const until = new Date(now.getTime() + (s.reminderHours ?? hoursAhead) * 3600_000).toISOString();
  const due = ctx.db.all<{ id: string; name: string; email: string | null; phone: string | null; party_size: number; starts_at: string; location_id: string; location_name: string; timezone: string }>(
    `SELECT r.*, l.name AS location_name, l.timezone FROM reservations r JOIN locations l ON l.id = r.location_id
      WHERE r.status IN ('booked', 'confirmed') AND r.reminder_sent_at IS NULL AND r.starts_at > ? AND r.starts_at <= ?`,
    now.toISOString(), until,
  );
  for (const r of due) {
    const lang = documentLang(ctx, r.location_id);
    const T = docTexts(lang);
    const when = new Date(r.starts_at).toLocaleString(LOCALE_TAGS[lang], { timeZone: r.timezone, weekday: "long", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const template = s.reminderText ?? T.reservationReminder.replace(/\{(\w+)\}/g, "{{$1}}");
    const text = template.replace("{{name}}", r.name).replace("{{when}}", when).replace("{{party}}", String(r.party_size)).replace("{{location}}", r.location_name);
    if (r.phone) queueMessage(ctx, { channel: "sms", recipient: r.phone, body: text, purpose: "reservation_reminder", referenceId: r.id });
    if (r.email) queueMessage(ctx, { channel: "email", recipient: r.email, subject: fillText(T.reservationSubject, { location: r.location_name }), body: text, purpose: "reservation_reminder", referenceId: r.id });
    ctx.db.update("reservations", r.id, { reminder_sent_at: now.toISOString() });
  }
  return due.length;
}

/** Online order pacing: at most `pacing_online_orders` online orders per 15 minute slot. */
export function onlineOrderSlotFree(ctx: Ctx, locationId: string, at = new Date().toISOString()) {
  const loc = ctx.db.byId<{ pacing_online_orders: number }>("locations", locationId);
  if (!loc?.pacing_online_orders) return true;
  const t = new Date(at).getTime();
  const start = new Date(t - (t % (15 * 60_000))).toISOString();
  const end = new Date(t - (t % (15 * 60_000)) + 15 * 60_000).toISOString();
  const n = ctx.db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM orders WHERE location_id = ? AND source NOT IN ('pos', 'qr') AND status != 'cancelled' AND COALESCE(pickup_at, opened_at) >= ? AND COALESCE(pickup_at, opened_at) < ?",
    locationId, start, end,
  )!.n;
  return n < loc.pacing_online_orders;
}

// ---- tasks and checklists ----

type TaskItem = { id: string; text: string; proof: "none" | "photo" | "signature" | "number" };
type TaskList = { id: string; location_id: string | null; name: string; items: TaskItem[]; schedule: { days: number[]; time: string } | null; active: boolean };
type TaskRun = { id: string; list_id: string; status: string; results: { itemId: string; doneBy: string; doneAt: string; proof?: string | number | null }[]; due_at: string };

/** Creates today's runs for scheduled checklists (job, idempotent per day). */
export function scheduleTaskRuns(ctx: Ctx, now = new Date()) {
  const lists = ctx.db.all<TaskList>("SELECT * FROM task_lists WHERE active = 1 AND schedule_json IS NOT NULL AND run_on = 'schedule'");
  let created = 0;
  for (const l of lists) {
    if (!l.schedule?.days.includes(now.getDay())) continue;
    const tz = (l.location_id && ctx.db.byId<{ timezone: string }>("locations", l.location_id)?.timezone) || "Europe/Berlin";
    const day = now.toLocaleDateString("sv-SE", { timeZone: tz });
    const dueLocal = new Date(`${day}T${l.schedule.time}:00`);
    const offset = new Date(dueLocal.toLocaleString("en-US", { timeZone: tz })).getTime() - new Date(dueLocal.toLocaleString("en-US", { timeZone: "UTC" })).getTime();
    const dueAt = new Date(dueLocal.getTime() - offset).toISOString();
    if (ctx.db.get("SELECT 1 FROM task_runs WHERE list_id = ? AND substr(due_at, 1, 10) = substr(?, 1, 10)", l.id, dueAt)) continue;
    const run = ctx.db.insert<{ id: string }>("task_runs", { list_id: l.id, location_id: l.location_id, due_at: dueAt });
    if (l.location_id) ctx.events.publish({ type: "task.due", locationId: l.location_id, runId: run.id, name: l.name, category: (l as { category?: string }).category });
    created++;
  }
  ctx.db.run("UPDATE task_runs SET status = 'overdue' WHERE status = 'open' AND due_at < ? AND list_id IN (SELECT id FROM task_lists WHERE run_on = 'schedule')", new Date(now.getTime() - 3600_000).toISOString());
  return created;
}

export function startTaskRun(ctx: Ctx, listId: string, employeeId?: string) {
  const l = ctx.db.byId<TaskList>("task_lists", listId);
  if (!l) throw notFound("task list");
  return ctx.db.insert("task_runs", { list_id: l.id, location_id: l.location_id, due_at: new Date().toISOString(), assigned_to: employeeId ?? null });
}

/** Ticks off an item with its proof; completes the run when all items are done. */
export function completeTaskItem(ctx: Ctx, runId: string, itemId: string, employeeId: string, proof?: string | number | null) {
  const run = ctx.db.byId<TaskRun>("task_runs", runId);
  if (!run) throw notFound("task run");
  if (run.status === "done") throw conflict("Checklist is already completed");
  const list = ctx.db.byId<TaskList>("task_lists", run.list_id)!;
  const item = list.items.find((i) => i.id === itemId);
  if (!item) throw notFound("task item");
  if (item.proof !== "none" && (proof === undefined || proof === null || proof === "")) throw badRequest(`"${item.text}" needs a ${item.proof} as proof`);
  if (item.proof === "photo" && typeof proof === "string" && proof.length > 2_000_000) throw badRequest("Photo is too large");
  const results = [...run.results.filter((r) => r.itemId !== itemId), { itemId, doneBy: employeeId, doneAt: new Date().toISOString(), proof: proof ?? null }];
  const done = list.items.every((i) => results.some((r) => r.itemId === i.id));
  return ctx.db.update("task_runs", runId, { results, status: done ? "done" : run.status, completed_at: done ? new Date().toISOString() : null });
}
