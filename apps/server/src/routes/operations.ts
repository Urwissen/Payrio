import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { addDays, weekStart } from "@payrio/core";
import type { Ctx } from "../context.js";
import { requirePermission } from "../auth.js";
import { badRequest, notFound } from "../errors.js";
import { audit } from "../services/audit.js";
import * as food from "../services/foodcost.js";
import * as reorder from "../services/reorder.js";
import * as staff from "../services/staff.js";
import * as quality from "../services/quality.js";
import { myTraining } from "../services/training.js";
import { requestLang } from "../i18n.js";
import { menuEngineering } from "../services/reports.js";
import { body, param, query, range, user } from "./util.js";

/**
 * Cost control and team operations: food cost and price alerts, waste, count variance,
 * forecast-based reordering, menu engineering, the staff planner with self-service for
 * employees, live labour cost, checklists with check-in/check-out, hygiene and HACCP.
 */
export function registerOperationsRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const perm = (p: Parameters<typeof requirePermission>[0]) => ({ preHandler: requirePermission(p) });
  const loc = (req: Parameters<typeof query>[0]) => query(req).location_id ?? user(req).loc ?? undefined;
  const needLoc = (req: Parameters<typeof query>[0]) => {
    const l = loc(req);
    if (!l) throw badRequest("location_id required");
    return l;
  };

  // ---------------------------------------------------------------- food cost
  app.get("/api/food-cost", perm("reports.view"), async (req) => food.foodCostOverview(ctx, loc(req)));
  app.get("/api/food-cost/settings", async () => food.foodCostSettings(ctx));
  app.put("/api/food-cost/settings", perm("catalog.manage"), async (req) => {
    const b = body(z.object({ targetPercent: z.number().min(5).max(80), alertThresholdPercent: z.number().min(0).max(100) }), req.body);
    db.setSetting("food_cost", b);
    return food.foodCostSettings(ctx);
  });
  app.get("/api/cost-alerts", perm("reports.view"), async (req) => food.listCostAlerts(ctx, query(req).status));
  app.post("/api/cost-alerts/:id/acknowledge", perm("catalog.manage"), async (req) => {
    const r = db.update("cost_alerts", param(req, "id"), { status: "acknowledged", acknowledged_by: user(req).sub, acknowledged_at: new Date().toISOString() });
    if (!r) throw notFound("alert");
    return r;
  });
  /** Applies suggested prices from an alert (or any list of prices). */
  app.post("/api/food-cost/prices", perm("catalog.manage"), async (req) => {
    const b = body(z.array(z.object({ productId: z.string(), price: z.number().int().positive() })).min(1).max(500), req.body);
    db.tx(() => {
      for (const p of b) {
        const before = db.byId<{ price: number }>("products", p.productId);
        if (!before) throw notFound(`product ${p.productId}`);
        db.run("UPDATE products SET price = ? WHERE id = ?", p.price, p.productId);
        audit(ctx, user(req).sub, "price_change", "product", p.productId, { from: before.price, to: p.price, reason: "food cost" });
      }
    });
    ctx.events.publish({ type: "catalog.updated" });
    return { updated: b.length };
  });
  /** Purchase price of an ingredient changed by hand: store it and raise an alert if needed. */
  app.post("/api/products/:id/cost", perm("purchasing.manage"), async (req) => {
    const b = body(z.object({ cost: z.number().int().min(0) }), req.body);
    const p = db.byId<{ cost: number }>("products", param(req, "id"));
    if (!p) throw notFound("product");
    db.run("UPDATE products SET cost = ? WHERE id = ?", b.cost, param(req, "id"));
    const alert = p.cost !== b.cost ? food.checkCostChange(ctx, param(req, "id"), p.cost, b.cost, "manual") : null;
    return { cost: b.cost, alert };
  });

  // ---------------------------------------------------------------- waste and variance
  app.post("/api/waste", async (req, reply) => {
    const b = body(z.object({ locationId: z.string().optional(), productId: z.string(), quantity: z.number().positive(), reason: z.enum(food.WASTE_REASONS), note: z.string().max(300).nullish(), photo: z.string().nullish() }), req.body);
    const locationId = b.locationId ?? user(req).loc;
    if (!locationId) throw badRequest("locationId required");
    reply.code(201);
    return food.recordWaste(ctx, { ...b, locationId }, user(req).sub);
  });
  app.get("/api/waste", perm("inventory.manage"), async (req) => {
    const { from, to } = range(req);
    return food.wasteReport(ctx, from, to, loc(req));
  });
  /** Products that can be written off: stock items and dishes with a recipe. */
  app.get("/api/waste/products", async () =>
    db.all(
      `SELECT p.id, p.name, p.unit, p.kind, p.category_id FROM products p
        WHERE p.active = 1 AND p.kind != 'gift_card' AND (p.track_stock = 1 OR EXISTS (SELECT 1 FROM product_components pc WHERE pc.product_id = p.id))
        ORDER BY p.kind = 'ingredient' DESC, p.name`,
    ),
  );
  app.get("/api/prep-list", async (req) => food.prepList(ctx, needLoc(req), query(req).date ?? new Date().toISOString().slice(0, 10)));
  app.get("/api/stock-counts/:id/analysis", perm("inventory.manage"), async (req) => food.countVarianceAnalysis(ctx, param(req, "id")));

  // ---------------------------------------------------------------- reordering
  app.get("/api/reorder/suggestions", perm("purchasing.manage"), async (req) => reorder.reorderSuggestions(ctx, needLoc(req)));
  app.post("/api/reorder/run", perm("purchasing.manage"), async (req) => {
    const b = body(z.object({ locationId: z.string(), send: z.boolean().default(false), supplierIds: z.array(z.string()).optional() }), req.body);
    return reorder.runReorder(ctx, b.locationId, { send: b.send, supplierIds: b.supplierIds, employeeId: user(req).sub });
  });
  app.post("/api/purchase-orders/:id/email", perm("purchasing.manage"), async (req) => reorder.sendPurchaseOrder(ctx, param(req, "id")));
  app.get("/api/reorder/settings", perm("purchasing.manage"), async () => reorder.reorderSettings(ctx));
  app.put("/api/reorder/settings", perm("purchasing.manage"), async (req) => {
    const b = body(z.object({ lookbackWeeks: z.number().int().min(1).max(12), coverageDays: z.number().int().min(0).max(30), safetyPercent: z.number().min(0).max(200), autoRun: z.boolean(), autoSend: z.boolean(), runAt: z.string().regex(/^\d{2}:\d{2}$/), preferCheapest: z.boolean().default(false) }), req.body);
    db.setSetting("reordering", b);
    return reorder.reorderSettings(ctx);
  });

  // ---------------------------------------------------------------- menu engineering
  app.get("/api/menu-engineering", perm("reports.view"), async (req) => menuEngineering(ctx, range(req)));

  // ---------------------------------------------------------------- staff planner (managers)
  const plan = perm("timeclock.manage");
  const weekOf = (req: Parameters<typeof query>[0]) => weekStart(query(req).week ?? new Date().toISOString().slice(0, 10));
  app.get("/api/staff/week", plan, async (req) => staff.weekPlan(ctx, needLoc(req), weekOf(req)));
  app.get("/api/staff/day", plan, async (req) => staff.dayPlan(ctx, needLoc(req), query(req).date ?? new Date().toISOString().slice(0, 10)));
  app.post("/api/staff/week/generate", plan, async (req) => {
    const b = body(z.object({ locationId: z.string(), weekStart: z.string() }), req.body);
    audit(ctx, user(req).sub, "schedule_generate", "location", b.locationId, b);
    return staff.generateWeek(ctx, b.locationId, weekStart(b.weekStart));
  });
  app.post("/api/staff/week/publish", plan, async (req) => {
    const b = body(z.object({ locationId: z.string(), weekStart: z.string() }), req.body);
    audit(ctx, user(req).sub, "schedule_publish", "location", b.locationId, b);
    return staff.publishWeek(ctx, b.locationId, weekStart(b.weekStart));
  });
  app.post("/api/staff/week/copy", plan, async (req) => {
    const b = body(z.object({ locationId: z.string(), fromWeek: z.string(), toWeek: z.string() }), req.body);
    const from = weekStart(b.fromWeek);
    const to = weekStart(b.toWeek);
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
    const shifts = staff.weekPlan(ctx, b.locationId, from).shifts;
    const shift = (iso: string) => new Date(Date.parse(iso) + days * 86_400_000).toISOString();
    db.tx(() => {
      for (const s of shifts) db.insert("shifts", { employee_id: s.employee_id, location_id: s.location_id, starts_at: shift(s.starts_at), ends_at: shift(s.ends_at), position: s.position, note: s.note, break_minutes: s.break_minutes, source: "manual", published: false });
    });
    return staff.weekPlan(ctx, b.locationId, to);
  });
  app.post("/api/staff/shifts/check", plan, async (req) => {
    const b = body(z.object({ id: z.string().optional(), employee_id: z.string().nullable(), location_id: z.string(), starts_at: z.string(), ends_at: z.string(), position: z.string().nullish(), break_minutes: z.number().optional() }), req.body);
    return staff.checkShiftRow(ctx, b);
  });
  app.get("/api/staff/settings", plan, async (req) => staff.staffingSettings(ctx, needLoc(req)));
  app.put("/api/staff/settings", plan, async (req) => {
    const b = body(
      z.object({
        rules: z.array(z.object({ position: z.string().min(1), revenuePerStaffHour: z.number().int().min(0), min: z.number().int().min(0), max: z.number().int().min(0).optional() })),
        openFrom: z.number().int().min(0).max(23), openTo: z.number().int().min(1).max(30),
        baselineDailyRevenue: z.array(z.number().int().min(0)).length(7),
        minShiftHours: z.number().min(1).max(10), maxShiftHours: z.number().min(2).max(10),
        targetLabourPercent: z.number().min(5).max(80), swapsNeedApproval: z.boolean(), lateGraceMinutes: z.number().int().min(0).max(60),
      }).partial(),
      req.body,
    );
    return staff.saveStaffingSettings(ctx, needLoc(req), b);
  });
  app.get("/api/staff/live", perm("reports.view"), async (req) => staff.liveLabour(ctx, needLoc(req)));

  app.get("/api/leave-requests", plan, async (req) => {
    const q = query(req);
    return db.all(
      `SELECT r.*, e.first_name, e.last_name FROM leave_requests r JOIN employees e ON e.id = r.employee_id
        WHERE (? IS NULL OR r.status = ?) AND (? IS NULL OR r.ends_on >= ?) ORDER BY r.status = 'requested' DESC, r.starts_on LIMIT 300`,
      q.status ?? null, q.status ?? null, q.from ?? null, q.from ?? null,
    );
  });
  app.post("/api/leave-requests", plan, async (req, reply) => {
    const b = body(z.object({ employeeId: z.string(), kind: z.enum(["vacation", "sick", "unpaid", "training", "other"]), startsOn: z.string(), endsOn: z.string(), note: z.string().nullish(), approve: z.boolean().optional() }), req.body);
    const r = staff.requestLeave(ctx, b.employeeId, b) as { id: string; status: string };
    reply.code(201);
    return b.approve && r.status === "requested" ? staff.decideLeave(ctx, r.id, true, user(req).sub) : r;
  });
  app.post("/api/leave-requests/:id/decide", plan, async (req) => staff.decideLeave(ctx, param(req, "id"), body(z.object({ approve: z.boolean() }), req.body).approve, user(req).sub));
  app.get("/api/shift-swaps", plan, async (req) =>
    db.all(
      `SELECT w.*, s.starts_at, s.ends_at, s.position, ef.first_name AS from_name, et.first_name AS to_name FROM shift_swaps w JOIN shifts s ON s.id = w.shift_id
         JOIN employees ef ON ef.id = w.from_employee_id LEFT JOIN employees et ON et.id = w.to_employee_id
        WHERE (? IS NULL OR w.status = ?) ORDER BY w.created_at DESC LIMIT 200`,
      query(req).status ?? null, query(req).status ?? null,
    ),
  );
  app.post("/api/shift-swaps/:id/decide", plan, async (req) => staff.decideSwap(ctx, param(req, "id"), body(z.object({ approve: z.boolean() }), req.body).approve, user(req).sub));
  app.get("/api/availability", plan, async (req) => db.all("SELECT a.*, e.first_name FROM employee_availability a JOIN employees e ON e.id = a.employee_id WHERE (? IS NULL OR a.employee_id = ?) ORDER BY e.first_name, a.weekday, a.date", query(req).employee_id ?? null, query(req).employee_id ?? null));

  // ---------------------------------------------------------------- team app (every employee)
  const availabilityInput = z.object({
    employeeId: z.string().optional(),
    weekday: z.number().int().min(0).max(6).nullish(), date: z.string().nullish(),
    start_time: z.string().regex(/^\d{2}:\d{2}$/).nullish(), end_time: z.string().regex(/^\d{2}:\d{2}$/).nullish(),
    kind: z.enum(["available", "unavailable"]), note: z.string().max(200).nullish(),
  });
  const self = (req: Parameters<typeof user>[0], employeeId?: string) => {
    const u = user(req);
    if (employeeId && employeeId !== u.sub && !u.perms.includes("timeclock.manage")) throw badRequest("You can only change your own entries");
    return employeeId ?? u.sub;
  };
  app.get("/api/me/overview", async (req) => ({
    ...staff.myOverview(ctx, user(req).sub, user(req).loc),
    tasks: quality.myTasks(ctx, user(req).sub, user(req).loc),
    training: myTraining(ctx, user(req).sub, requestLang(ctx, req)).summary,
  }));
  app.get("/api/me/tasks", async (req) => quality.myTasks(ctx, user(req).sub, user(req).loc));
  app.get("/api/me/team", async (req) => {
    const u = user(req);
    return db.all<{ id: string; first_name: string; last_name: string | null; location_ids: string[]; positions: string[] }>("SELECT id, first_name, last_name, location_ids_json, positions_json FROM employees WHERE active = 1 AND id != ? ORDER BY first_name", u.sub)
      .filter((e) => !u.loc || !e.location_ids.length || e.location_ids.includes(u.loc))
      .map((e) => ({ id: e.id, name: `${e.first_name} ${e.last_name ?? ""}`.trim(), positions: e.positions }));
  });
  app.post("/api/me/availability", async (req, reply) => {
    const b = body(availabilityInput, req.body);
    if (b.weekday == null && !b.date) throw badRequest("Weekday or date required");
    if (b.start_time && b.end_time && b.end_time <= b.start_time) throw badRequest("End must be after start");
    const { employeeId, ...data } = b;
    reply.code(201);
    return db.insert("employee_availability", { ...data, employee_id: self(req, employeeId), weekday: b.date ? null : b.weekday });
  });
  app.delete("/api/me/availability/:id", async (req, reply) => {
    const a = db.byId<{ employee_id: string }>("employee_availability", param(req, "id"));
    if (!a) throw notFound("availability");
    self(req, a.employee_id);
    db.run("DELETE FROM employee_availability WHERE id = ?", param(req, "id"));
    reply.code(204);
  });
  app.post("/api/me/leave", async (req, reply) => {
    const b = body(z.object({ kind: z.enum(["vacation", "sick", "unpaid", "training", "other"]), startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().max(300).nullish() }), req.body);
    reply.code(201);
    return staff.requestLeave(ctx, user(req).sub, b);
  });
  app.post("/api/me/leave/:id/cancel", async (req) => {
    const r = db.byId<{ employee_id: string; status: string }>("leave_requests", param(req, "id"));
    if (!r || r.employee_id !== user(req).sub) throw notFound("leave request");
    if (r.status !== "requested") throw badRequest("Only open requests can be withdrawn");
    return db.update("leave_requests", param(req, "id"), { status: "cancelled" });
  });
  app.post("/api/shifts/:id/offer", async (req, reply) => {
    const b = body(z.object({ toEmployeeId: z.string().nullish(), note: z.string().max(200).nullish() }), req.body);
    reply.code(201);
    return staff.offerShift(ctx, param(req, "id"), user(req).sub, b.toEmployeeId, b.note);
  });
  app.post("/api/shifts/:id/claim", async (req) => staff.claimShift(ctx, param(req, "id"), user(req).sub));
  app.post("/api/shift-swaps/:id/accept", async (req) => staff.acceptSwap(ctx, param(req, "id"), user(req).sub));
  app.post("/api/shift-swaps/:id/cancel", async (req) => staff.cancelSwap(ctx, param(req, "id"), user(req).sub));
  app.get("/api/me/shifts", async (req) => {
    const from = query(req).from ?? addDays(new Date().toISOString().slice(0, 10), -1);
    return db.all("SELECT s.*, l.name AS location_name FROM shifts s JOIN locations l ON l.id = s.location_id WHERE s.employee_id = ? AND s.published = 1 AND s.starts_at >= ? ORDER BY s.starts_at LIMIT 100", user(req).sub, from);
  });

  // ---------------------------------------------------------------- quality and HACCP
  app.get("/api/task-runs/:id", async (req) => quality.getRun(ctx, param(req, "id")));
  app.get("/api/haccp", perm("reports.view"), async (req) => {
    const { from, to } = range(req);
    return quality.haccpLog(ctx, from, to, loc(req), query(req).category);
  });
  app.get("/api/team-quality", perm("reports.view"), async (req) => {
    const { from, to } = range(req);
    return quality.teamQuality(ctx, from, to, loc(req));
  });
}
