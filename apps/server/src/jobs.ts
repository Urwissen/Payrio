import { xlsxFiles } from "@payrio/core";
import type { Ctx } from "./context.js";
import { isConfigured, logIntegration } from "./integrations/config.js";
import { zipFiles } from "./services/closing.js";
import { runAutomatedCampaigns, requestReviews } from "./services/marketing.js";
import { deliverOutbox, queueMessage } from "./services/messaging.js";
import { expireOnlinePayments } from "./services/online-payments.js";
import { presetRange, REPORTS, reportRows, toCsv } from "./services/reports.js";
import { remindAbandonedCarts, runSubscriptions } from "./services/storefront.js";
import { scheduleTaskRuns, sendReservationReminders } from "./services/gastro.js";
import { scanLossPatterns } from "./services/losscontrol.js";
import { generateControlChecks } from "./services/controls.js";
import { pollIncomingWaybills } from "./services/waybills.js";
import { snapshotForecasts } from "./services/forecast.js";
import { refreshAllSignals } from "./services/market.js";
import { publishDuePosts } from "./services/social.js";
import { hygieneReminders } from "./services/quality.js";
import { autoReorderJob } from "./services/reorder.js";
import { trainingReminders } from "./services/training.js";
import { deliverWebhooks } from "./services/webhooks.js";
import { deliverChannelMessages } from "./services/channels.js";
import "./services/supplier-orders.js";
import "./services/reservation-agent.js";

/**
 * Background jobs. One interval timer runs due jobs one after another; the last run of
 * each job is stored in job_runs so restarts don't repeat daily jobs.
 */

interface Job {
  name: string;
  everyMinutes: number;
  run: (ctx: Ctx) => unknown | Promise<unknown>;
  enabled?: (ctx: Ctx) => boolean;
}

export const JOBS: Job[] = [
  { name: "outbox", everyMinutes: 1, run: (ctx) => deliverOutbox(ctx) },
  { name: "channel_messages", everyMinutes: 1, run: (ctx) => deliverChannelMessages(ctx) },
  { name: "webhooks", everyMinutes: 1, run: (ctx) => deliverWebhooks(ctx) },
  { name: "online_payments_expiry", everyMinutes: 10, run: (ctx) => expireOnlinePayments(ctx) },
  { name: "reservation_reminders", everyMinutes: 15, run: (ctx) => sendReservationReminders(ctx) },
  { name: "task_runs", everyMinutes: 15, run: (ctx) => scheduleTaskRuns(ctx) },
  { name: "hygiene_reminders", everyMinutes: 1, run: (ctx) => hygieneReminders(ctx) },
  { name: "auto_reorder", everyMinutes: 15, run: (ctx) => autoReorderJob(ctx) },
  { name: "abandoned_carts", everyMinutes: 30, run: (ctx) => remindAbandonedCarts(ctx) },
  { name: "review_requests", everyMinutes: 60, run: (ctx) => requestReviews(ctx) },
  // forecast of the coming days (refreshes weather) kept for accuracy tracking
  { name: "forecast_snapshots", everyMinutes: 60 * 6, run: (ctx) => snapshotForecasts(ctx) },
  // external signals (events nearby, school holidays, trends) and scheduled social media posts
  { name: "market_signals", everyMinutes: 60 * 12, run: (ctx) => refreshAllSignals(ctx) },
  { name: "social_posts", everyMinutes: 5, run: (ctx) => publishDuePosts(ctx) },
  { name: "campaigns", everyMinutes: 60 * 24, run: (ctx) => runAutomatedCampaigns(ctx) },
  { name: "subscriptions", everyMinutes: 60 * 6, run: (ctx) => runSubscriptions(ctx) },
  { name: "scheduled_reports", everyMinutes: 60, run: (ctx) => sendScheduledReports(ctx) },
  { name: "loss_patterns", everyMinutes: 60, run: (ctx) => scanLossPatterns(ctx) },
  { name: "control_checks", everyMinutes: 60, run: (ctx) => generateControlChecks(ctx) },
  // training: onboarding assignments, reminders before due date and expiry, daily digest to managers
  { name: "training_reminders", everyMinutes: 60, run: (ctx) => trainingReminders(ctx) },
  { name: "rsge_waybills", everyMinutes: 30, run: (ctx) => pollIncomingWaybills(ctx), enabled: (ctx) => isConfigured(ctx.db, "rsge") },
];

export async function runDueJobs(ctx: Ctx, now = new Date()) {
  for (const job of JOBS) {
    if (job.enabled && !job.enabled(ctx)) continue;
    const last = ctx.db.get<{ last_run_at: string | null }>("SELECT last_run_at FROM job_runs WHERE name = ?", job.name)?.last_run_at;
    if (last && now.getTime() - new Date(last).getTime() < job.everyMinutes * 60_000 - 5_000) continue;
    ctx.db.run("INSERT INTO job_runs (name, last_run_at) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET last_run_at = excluded.last_run_at", job.name, now.toISOString());
    try {
      await job.run(ctx);
      ctx.db.run("UPDATE job_runs SET last_error = NULL WHERE name = ?", job.name);
    } catch (e) {
      ctx.db.run("UPDATE job_runs SET last_error = ? WHERE name = ?", String((e as Error).message), job.name);
      logIntegration(ctx.db, "jobs", "out", job.name, "error", (e as Error).message);
    }
  }
}

/** Starts the scheduler (only in the server process, not in tests). */
export function startJobs(ctx: Ctx, intervalMs = 30_000) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runDueJobs(ctx);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  void tick();
  return () => clearInterval(timer);
}

/** E-mails saved reports with a schedule (daily, weekly on Monday, monthly on the 1st). */
export function sendScheduledReports(ctx: Ctx, now = new Date()) {
  const due = ctx.db.all<{ id: string; name: string; report: string; params: Record<string, string>; schedule: string; format: "csv" | "xlsx"; recipients: string[]; last_sent_at: string | null }>(
    "SELECT * FROM saved_reports WHERE schedule != 'none'",
  );
  let sent = 0;
  for (const r of due) {
    const today = now.toISOString().slice(0, 10);
    if (r.last_sent_at?.slice(0, 10) === today) continue;
    if (now.getUTCHours() < 5) continue; // after the night, when yesterday is complete
    if (r.schedule === "weekly" && now.getUTCDay() !== 1) continue;
    if (r.schedule === "monthly" && now.getUTCDate() !== 1) continue;
    if (!r.recipients.length) continue;
    const attachment = renderReport(ctx, r.report, r.params, r.format, r.name);
    for (const to of r.recipients) {
      queueMessage(ctx, { channel: "email", recipient: to, subject: `Bericht: ${r.name}`, body: `Im Anhang: ${r.name} (${r.params.range ?? "today"}).`, attachments: [attachment], purpose: "report", referenceId: r.id });
    }
    ctx.db.update("saved_reports", r.id, { last_sent_at: now.toISOString() });
    sent++;
  }
  return sent;
}

export function renderReport(ctx: Ctx, report: string, params: Record<string, string | undefined>, format: "csv" | "xlsx", name = report) {
  const handler = REPORTS[report];
  if (!handler) throw new Error(`Unknown report ${report}`);
  const range = presetRange(params.range ?? "yesterday");
  const rows = reportRows(handler(ctx, { ...range, locationId: params.locationId }, params));
  const safe = name.replace(/[^\w-]+/g, "_");
  if (format === "csv") return { filename: `${safe}.csv`, content: toCsv(rows), contentType: "text/csv", encoding: "utf8" as const };
  return { filename: `${safe}.xlsx`, content: zipFiles(xlsxFiles([{ name: name.slice(0, 31), rows }])).toString("base64"), contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", encoding: "base64" as const };
}
