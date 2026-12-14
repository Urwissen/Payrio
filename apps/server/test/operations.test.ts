import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { FastifyInstance } from "fastify";
import { weekStart } from "@payrio/core";
import { buildApp } from "../src/app.js";
import { createContext, Ctx, loadConfig } from "../src/context.js";
import { Db } from "../src/db/index.js";
import { seed } from "../src/seed.js";
import { hygieneReminders } from "../src/services/quality.js";

let app: FastifyInstance;
let ctx: Ctx;
const tokens: Record<string, string> = {};
let bistroId: string;

async function call<T = any>(method: string, url: string, token?: string, payload?: unknown) {
  const res = await app.inject({ method: method as never, url, payload: payload as never, headers: token ? { authorization: `Bearer ${token}` } : {} });
  let body: unknown = res.body;
  try {
    body = JSON.parse(res.body);
  } catch {
    /* not json */
  }
  return { status: res.statusCode, body: body as T };
}
const ok = <T>(r: { status: number; body: T }) => {
  if (r.status >= 300) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
};
const product = (name: string) => ctx.db.get<{ id: string; price: number; cost: number }>("SELECT id, price, cost FROM products WHERE name = ?", name)!;
const onHand = (productId: string) => ctx.db.get<{ on_hand: number }>("SELECT on_hand FROM inventory_levels WHERE product_id = ? AND location_id = ?", productId, bistroId)?.on_hand ?? 0;

beforeAll(async () => {
  ctx = createContext({ ...loadConfig({}), dbFile: ":memory:" }, new Db(":memory:"));
  seed(ctx);
  app = await buildApp(ctx);
  bistroId = ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE name = 'Payrio Bistro'")!.id;
  tokens.server = ok(await call<any>("POST", "/api/auth/pin", undefined, { pin: "1111", registerId: "reg_bistro_1" })).token;
  tokens.lea = ok(await call<any>("POST", "/api/auth/pin", undefined, { pin: "5555", locationId: bistroId })).token;
  tokens.kitchen = ok(await call<any>("POST", "/api/auth/pin", undefined, { pin: "3333", locationId: bistroId })).token;
  tokens.manager = ok(await call<any>("POST", "/api/auth/pin", undefined, { pin: "2222", registerId: "reg_bistro_1" })).token;
  tokens.admin = ok(await call<any>("POST", "/api/auth/login", undefined, { email: "admin@payrio.local", password: "payrio-admin" })).token;
});
afterAll(async () => {
  await app.close();
});

describe("food cost", () => {
  it("costs dishes through sub-recipes and rates them against the target", async () => {
    const fc = ok(await call<any>("GET", `/api/food-cost?location_id=${bistroId}`, tokens.admin));
    const burger = fc.dishes.find((d: any) => d.name === "Payrio Burger");
    expect(burger.hasRecipe).toBe(true);
    // the house sauce is a sub-recipe of mayonnaise and ketchup
    const sauce = burger.components.find((c: any) => c.name.startsWith("Burgersauce"));
    expect(sauce.unitCost).toBe(Math.round(0.6 * 480 + 0.4 * 360));
    expect(burger.cost).toBeGreaterThan(300);
    expect(["ok", "warning", "critical"]).toContain(burger.status);
  });

  it("raises a price alert with the affected dishes when an ingredient gets more expensive", async () => {
    const beef = product("Rinderhack (kg)");
    const r = ok(await call<any>("POST", `/api/products/${beef.id}/cost`, tokens.admin, { cost: Math.round(beef.cost * 1.2) }));
    expect(r.alert.change_percent).toBeCloseTo(20, 0);
    expect(r.alert.affected.map((a: any) => a.name)).toContain("Payrio Burger");
    const alerts = ok(await call<any[]>("GET", "/api/cost-alerts?status=open", tokens.admin));
    expect(alerts.length).toBe(1);
    ok(await call("POST", `/api/cost-alerts/${alerts[0].id}/acknowledge`, tokens.admin));
    // small changes below the threshold do not alert
    const small = ok(await call<any>("POST", `/api/products/${beef.id}/cost`, tokens.admin, { cost: Math.round(beef.cost * 1.22) }));
    expect(small.alert).toBeNull();
  });

  it("stores the food cost on each sold line for menu engineering", async () => {
    const order = ok(await call<any>("POST", "/api/orders", tokens.server, { type: "takeaway", lines: [{ productId: product("Payrio Burger").id, quantity: 2, modifierIds: [ctx.db.get<{ id: string }>("SELECT id FROM modifiers WHERE name = 'medium'")!.id] }, { productId: product("Tomatensuppe").id }] }));
    expect(order.lines[0].unit_cost).toBeGreaterThan(0);
    const mayoBefore = onHand(product("Mayonnaise (kg)").id);
    ok(await call("POST", `/api/orders/${order.id}/payments`, tokens.server, { method: "cash", tendered: 10000 }));
    // selling the burger deducts the sauce's ingredients
    expect(onHand(product("Mayonnaise (kg)").id)).toBeCloseTo(mayoBefore - 2 * 0.03 * 0.6, 4);
    const today = new Date().toISOString().slice(0, 10);
    const me = ok(await call<any>("GET", `/api/menu-engineering?from=${today}&location_id=${bistroId}`, tokens.admin));
    expect(me.items.length).toBe(2);
    expect(me.items[0]).toHaveProperty("class");
  });
});

describe("waste and stock count variance", () => {
  it("books waste of a dish through its recipe with a reason and value", async () => {
    const bunBefore = onHand(product("Brioche Bun").id);
    const w = ok(await call<any>("POST", "/api/waste", tokens.kitchen, { productId: product("Payrio Burger").id, quantity: 1, reason: "returned", note: "zu durch" }));
    expect(w.value).toBeGreaterThan(0);
    expect(onHand(product("Brioche Bun").id)).toBe(bunBefore - 1);
    const mv = ctx.db.get<{ type: string; reason: string }>("SELECT type, reason FROM stock_movements WHERE reference_id = ? AND product_id = ?", w.id, product("Brioche Bun").id)!;
    expect(mv).toEqual({ type: "waste", reason: "returned" });
    ok(await call("POST", "/api/waste", tokens.kitchen, { productId: product("Tomaten (kg)").id, quantity: 0.5, reason: "spoiled" }));
    const report = ok(await call<any>("GET", `/api/waste?location_id=${bistroId}`, tokens.admin));
    expect(report.byReason.map((r: any) => r.key).sort()).toEqual(["returned", "spoiled"]);
    expect(report.insights.length).toBeGreaterThan(0);
    expect((await call("GET", "/api/waste", tokens.kitchen)).status).toBe(403);
  });

  it("explains the count difference with purchases, usage and waste", async () => {
    const tomatoes = product("Tomaten (kg)").id;
    const count = ok(await call<any>("POST", "/api/stock-counts", tokens.admin, { locationId: bistroId }));
    const expected = count.lines.find((l: any) => l.product_id === tomatoes).expected;
    ok(await call("POST", `/api/stock-counts/${count.id}/entries`, tokens.admin, [{ productId: tomatoes, counted: expected - 1 }]));
    const a = ok(await call<any>("GET", `/api/stock-counts/${count.id}/analysis`, tokens.admin));
    const line = a.lines.find((l: any) => l.productId === tomatoes);
    expect(line.difference).toBe(-1);
    // 0.5 kg spoiled tomatoes + the tomatoes of the returned burger (0.04 kg + 10 % trim)
    expect(line.waste).toBeCloseTo(0.544, 4);
    expect(line.usage).toBeGreaterThan(0);
    expect(a.lossValue).toBeLessThan(0);
  });
});

describe("reordering and prep list", () => {
  it("suggests orders per supplier from forecast and minimum stock, capped by shelf life", async () => {
    const beef = product("Rinderhack (kg)").id;
    // push beef below its reorder point
    ok(await call("POST", "/api/inventory/adjust", tokens.admin, { productId: beef, locationId: bistroId, quantity: -onHand(beef) + 1 }));
    const s = ok(await call<any>(`GET`, `/api/reorder/suggestions?location_id=${bistroId}`, tokens.admin));
    const fresh = s.suppliers.find((g: any) => g.supplierName === "Frischemarkt Berlin");
    const line = fresh.lines.find((l: any) => l.productId === beef);
    expect(line.quantity % 2.5).toBe(0);
    expect(line.quantity).toBeGreaterThan(0);
    const pos = ok(await call<any[]>("POST", "/api/reorder/run", tokens.admin, { locationId: bistroId, send: true, supplierIds: [fresh.supplierId] }));
    expect(pos[0].status).toBe("ordered");
    const mail = ctx.db.get<{ subject: string; body: string }>("SELECT subject, body FROM messages_outbox WHERE purpose = 'purchase_order'")!;
    expect(mail.subject).toContain(pos[0].number);
    expect(mail.body).toContain("Rinderhack");
  });

  it("builds a prep list from forecast portions", async () => {
    const r = ok(await call<any>("GET", `/api/prep-list?location_id=${bistroId}`, tokens.kitchen));
    expect(r).toHaveProperty("dishes");
    expect(r).toHaveProperty("ingredients");
  });
});

describe("staff planner", () => {
  const monday = weekStart(new Date().toISOString().slice(0, 10));
  it("has a published plan from the forecast with labour cost ratio", async () => {
    const w = ok(await call<any>("GET", `/api/staff/week?location_id=${bistroId}&week=${monday}`, tokens.manager));
    expect(w.days.length).toBe(7);
    expect(w.shifts.length).toBeGreaterThan(7);
    expect(w.totals.forecastRevenue).toBeGreaterThan(0);
    expect(w.totals.labourPercent).toBeGreaterThan(0);
    // Lea is never planned on Mondays (unavailable)
    const lea = w.employees.find((e: any) => e.name.startsWith("Lea"));
    expect(w.shifts.some((s: any) => s.employee_id === lea.id && new Date(s.starts_at).getUTCDay() === 1 && new Date(s.starts_at).getUTCHours() > 3)).toBe(false);
  });

  it("generates next week as drafts and publishes it", async () => {
    const next = new Date(Date.parse(monday) + 7 * 86_400_000).toISOString().slice(0, 10);
    const g = ok(await call<any>("POST", "/api/staff/week/generate", tokens.manager, { locationId: bistroId, weekStart: next }));
    expect(g.created).toBeGreaterThan(0);
    expect(g.plan.totals.unpublished).toBe(g.created);
    const p = ok(await call<any>("POST", "/api/staff/week/publish", tokens.manager, { locationId: bistroId, weekStart: next }));
    expect(p.published).toBe(g.created);
  });

  it("lets employees request leave, offer and swap shifts", async () => {
    const me = ok(await call<any>("GET", "/api/me/overview", tokens.lea));
    expect(me.employee.firstName).toBe("Lea");
    const leave = ok(await call<any>("POST", "/api/me/leave", tokens.lea, { kind: "vacation", startsOn: "2027-03-01", endsOn: "2027-03-05" }));
    expect(leave.status).toBe("requested");
    const decided = ok(await call<any>("POST", `/api/leave-requests/${leave.id}/decide`, tokens.manager, { approve: true }));
    expect(decided.status).toBe("approved");

    // a future shift for Lea, offered to anyone, taken by Mia, approved by the manager
    // three weeks ahead (outside the generated plans) and never on Lea's free Monday
    const start = new Date(Date.now() + 22 * 86_400_000);
    if (start.getUTCDay() === 1) start.setUTCDate(start.getUTCDate() + 1);
    start.setUTCHours(17, 0, 0, 0);
    const shift = ok(await call<any>("POST", "/api/shifts", tokens.manager, { employee_id: me.employee.id, location_id: bistroId, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 4 * 3_600_000).toISOString(), position: "Service", published: true }));
    const offer = ok(await call<any>("POST", `/api/shifts/${shift.id}/offer`, tokens.lea, {}));
    tokens.mia = ok(await call<any>("POST", "/api/auth/pin", undefined, { pin: "5678", locationId: bistroId })).token;
    const accepted = ok(await call<any>("POST", `/api/shift-swaps/${offer.id}/accept`, tokens.mia));
    expect(accepted.status).toBe("accepted");
    ok(await call("POST", `/api/shift-swaps/${offer.id}/decide`, tokens.manager, { approve: true }));
    const miaId = ctx.db.get<{ id: string }>("SELECT id FROM employees WHERE first_name = 'Mia'")!.id;
    expect(ctx.db.byId<{ employee_id: string }>("shifts", shift.id)!.employee_id).toBe(miaId);
    // employees cannot plan
    expect((await call("GET", `/api/staff/week?location_id=${bistroId}`, tokens.lea)).status).toBe(403);
  });

  it("shows the live labour cost ratio", async () => {
    const live = ok(await call<any>("GET", `/api/staff/live?location_id=${bistroId}`, tokens.manager));
    expect(live).toHaveProperty("labourPercent");
    expect(live.revenue).toBeGreaterThan(0);
  });
});

describe("quality, hygiene and HACCP", () => {
  it("starts check-in checklists, reminds to wash hands and gates check-out", async () => {
    const entry = ok(await call<any>("POST", "/api/timeclock", tokens.lea, { action: "in" }));
    expect(entry.checklists.length).toBe(1);
    // an hour later the hand washing reminder is due
    ctx.db.run("UPDATE time_entries SET clock_in = ? WHERE id = ?", new Date(Date.now() - 61 * 60_000).toISOString(), entry.id);
    ctx.db.run("UPDATE task_runs SET created_at = ? WHERE time_entry_id = ?", new Date(Date.now() - 61 * 60_000).toISOString(), entry.id);
    expect(hygieneReminders(ctx)).toBe(1);
    const tasks = ok(await call<any[]>("GET", "/api/me/tasks", tokens.lea));
    const hygiene = tasks.find((t) => t.category === "hygiene");
    expect(hygiene).toBeTruthy();
    ok(await call("POST", `/api/task-runs/${hygiene.id}/items/${hygiene.items[0].id}`, tokens.lea, {}));
    expect((await call("POST", "/api/timeclock", tokens.lea, { action: "out" })).status).toBe(409);
  });

  it("requires a corrective action for out-of-range HACCP values and logs them", async () => {
    const list = ctx.db.get<{ id: string }>("SELECT id FROM task_lists WHERE name = 'HACCP Temperaturen'")!;
    const run = ok(await call<any>("POST", `/api/task-lists/${list.id}/start`, tokens.kitchen));
    const full = ok(await call<any>("GET", `/api/task-runs/${run.id}`, tokens.kitchen));
    const fridge = full.items[0];
    const bad = await call<any>("POST", `/api/task-runs/${run.id}/items/${fridge.id}`, tokens.kitchen, { proof: 9.5 });
    expect(bad.status).toBe(422);
    ok(await call("POST", `/api/task-runs/${run.id}/items/${fridge.id}`, tokens.kitchen, { proof: 9.5, correctiveAction: "Ware umgelagert, Techniker gerufen" }));
    const log = ok(await call<any>("GET", `/api/haccp?location_id=${bistroId}&category=haccp`, tokens.admin));
    const row = log.rows.find((r: any) => r.item === "Kühlraum" && r.doneAt);
    expect(row.status).toBe("high");
    expect(row.correctiveAction).toContain("Techniker");
    expect(log.summary.deviations).toBe(1);
  });

  it("scores team quality", async () => {
    const q = ok(await call<any>("GET", `/api/team-quality?location_id=${bistroId}`, tokens.admin));
    const lea = q.employees.find((e: any) => e.name.startsWith("Lea"));
    expect(lea.hygieneConfirmed).toBe(1);
    expect(lea.score).toBeGreaterThan(0);
  });
});
