import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { calendarBetween } from "@payrio/core";
import { requirePermission } from "../auth.js";
import type { Ctx } from "../context.js";
import { HttpError, notFound } from "../errors.js";
import { assistantAvailable, chat, conversationTranscript, suggestions } from "../services/assistant.js";
import { briefing } from "../services/briefing.js";
import { requestLang } from "../i18n.js";
import { defaultTasks, eventPlan, EventKind, EventTask, getEvent } from "../services/event-planning.js";
import { forecastAccuracy, forecastProductDemand, forecastRange, locationProfile, saveLocationProfile, staffingRange, todayLocal } from "../services/forecast.js";
import { registerCrud } from "./crud.js";
import { body, param, query, user } from "./util.js";

/** Forecast, staffing and purchasing needs, event planning and the AI business assistant. */
export function registerPlanningRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const view = { preHandler: requirePermission("reports.view") };

  /** ?location_id, else the location of the session, else the first restaurant. */
  const locationOf = (req: FastifyRequest) => {
    const id = query(req).location_id || req.user?.loc || db.get<{ id: string }>("SELECT id FROM locations WHERE active = 1 ORDER BY kind = 'retail', name LIMIT 1")?.id;
    if (!id) throw notFound("location");
    return id;
  };
  const days = (req: FastifyRequest, def: number, max: number) => Math.min(max, Math.max(1, Number(query(req).days ?? def) || def));

  // ---------------------------------------------------------------- forecast
  app.get("/api/planning/forecast", view, async (req) => forecastRange(ctx, { locationId: locationOf(req), from: query(req).from, days: days(req, 14, 31) }));
  app.get("/api/planning/staffing", view, async (req) => staffingRange(ctx, { locationId: locationOf(req), from: query(req).from, days: days(req, 7, 14) }));
  app.get("/api/planning/demand", view, async (req) => forecastProductDemand(ctx, { locationId: locationOf(req), from: query(req).from, days: days(req, 3, 14) }));
  app.get("/api/planning/accuracy", view, async (req) => forecastAccuracy(ctx, locationOf(req), days(req, 28, 90)));
  app.get("/api/planning/briefing", view, async (req) => briefing(ctx, locationOf(req), { lang: requestLang(ctx, req) }));
  app.get("/api/planning/calendar", view, async (req) => {
    const p = locationProfile(ctx, locationOf(req));
    const from = query(req).from ?? todayLocal();
    return calendarBetween(from, query(req).to ?? `${Number(from.slice(0, 4)) + 1}${from.slice(4)}`, p.country, p.region);
  });

  app.get("/api/planning/profile", view, async (req) => locationProfile(ctx, locationOf(req)));
  app.put("/api/planning/profile", { preHandler: requirePermission("locations.manage") }, async (req) => {
    const b = body(
      z.object({
        latitude: z.number().min(-90).max(90).nullish(),
        longitude: z.number().min(-180).max(180).nullish(),
        region: z.string().regex(/^[A-Z]{2}-[A-Z0-9]{1,3}$/).nullish(),
        seats: z.number().int().min(0).nullish(),
        staffing: z.object({ guestsPerServer: z.number().positive(), ordersPerBartender: z.number().positive(), ordersPerCook: z.number().positive(), minService: z.number().int().min(0), minBar: z.number().int().min(0), minKitchen: z.number().int().min(0) }).partial().optional(),
      }),
      req.body,
    );
    return saveLocationProfile(ctx, locationOf(req), b);
  });

  // ---------------------------------------------------------------- events
  const kinds = ["own_event", "private_party", "catering", "local_event", "sports", "festival", "fair", "promotion", "closure"] as const;
  registerCrud(app, ctx, {
    path: "events",
    table: "business_events",
    permission: "reports.view",
    readPermission: "reports.view",
    filters: ["location_id", "status", "kind"],
    search: ["name", "notes"],
    orderBy: "starts_at",
    schema: z.object({
      location_id: z.string().nullish(),
      name: z.string().min(1),
      kind: z.enum(kinds).default("own_event"),
      status: z.enum(["idea", "planned", "confirmed", "done", "cancelled"]).default("idea"),
      starts_at: z.string().min(10),
      ends_at: z.string().min(10),
      expected_guests: z.number().int().min(0).nullish(),
      impact_percent: z.number().min(-100).max(300).nullish(),
      ticket_price: z.number().int().min(0).default(0),
      budget: z.number().int().min(0).default(0),
      menu: z.array(z.object({ productId: z.string(), perGuest: z.number().min(0) })).default([]),
      tasks: z.array(z.object({ id: z.string(), text: z.string(), dueDays: z.number().int(), done: z.boolean().optional() })).optional(),
      notes: z.string().nullish(),
    }) as never,
    beforeWrite: (_ctx, data, existing) => {
      const out = { ...data, updated_at: new Date().toISOString() } as Record<string, unknown>;
      if (!existing && !out.tasks) out.tasks = defaultTasks((out.kind as EventKind) ?? "own_event");
      const start = String(out.starts_at ?? existing?.starts_at);
      const end = String(out.ends_at ?? existing?.ends_at);
      if (end < start) throw new HttpError(400, "The event ends before it starts");
      return out;
    },
  });
  app.get("/api/events/:id/plan", view, async (req) => eventPlan(ctx, param(req, "id")));
  app.post("/api/events/:id/tasks/:taskId", view, async (req) => {
    const e = getEvent(ctx, param(req, "id"));
    const b = body(z.object({ done: z.boolean() }), req.body);
    const tasks: EventTask[] = e.tasks.map((t) => (t.id === param(req, "taskId") ? { ...t, done: b.done } : t));
    return db.update("business_events", e.id, { tasks, updated_at: new Date().toISOString() });
  });

  // ---------------------------------------------------------------- assistant
  app.get("/api/assistant/status", view, async (req) => ({ available: assistantAvailable(ctx), suggestions: suggestions(ctx, locationOf(req)) }));
  app.get("/api/assistant/conversations", view, async (req) =>
    db.all("SELECT id, title, location_id, created_at, updated_at FROM assistant_conversations WHERE employee_id = ? ORDER BY updated_at DESC LIMIT 50", user(req).sub),
  );
  app.get("/api/assistant/conversations/:id", view, async (req) => conversationTranscript(ctx, param(req, "id"), user(req).sub));
  app.delete("/api/assistant/conversations/:id", view, async (req, reply) => {
    db.run("DELETE FROM assistant_conversations WHERE id = ? AND employee_id = ?", param(req, "id"), user(req).sub);
    reply.code(204);
  });

  /**
   * Asks the assistant. With `Accept: text/event-stream` the progress (tools being used) is
   * streamed as server-sent events (`tool`, `text`, `answer`, `error`); otherwise JSON.
   */
  app.post("/api/assistant/chat", view, async (req, reply) => {
    const b = body(z.object({ message: z.string().min(1).max(4000), conversationId: z.string().optional(), locationId: z.string().optional() }), req.body);
    const u = user(req);
    const a = { ctx, employeeId: u.sub, perms: u.perms, locationId: b.locationId ?? locationOf(req) };
    if (!(req.headers.accept ?? "").includes("text/event-stream")) {
      try {
        return await chat(a, b);
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(502, `AI request failed: ${(e as Error).message}`);
      }
    }

    reply.hijack();
    reply.raw.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    const send = (event: string, data: unknown) => reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const ping = setInterval(() => reply.raw.write(": ping\n\n"), 15_000);
    try {
      const r = await chat(a, b, (e) => send(e.type, e));
      send("answer", r);
    } catch (e) {
      const status = e instanceof HttpError ? e.statusCode : 502;
      send("error", { status, error: status >= 500 ? `AI request failed: ${(e as Error).message}` : (e as Error).message });
    } finally {
      clearInterval(ping);
      reply.raw.end();
    }
  });
}
