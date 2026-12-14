import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { createContext, Ctx, loadConfig } from "../src/context.js";
import { Db } from "../src/db/index.js";
import { seed } from "../src/seed.js";
import { readOnlyQuery, setAssistantClient, assistantClient } from "../src/services/assistant.js";
import { todayLocal } from "../src/services/forecast.js";

let app: FastifyInstance;
let ctx: Ctx;
let admin: string;
let server: string;
let bistroId: string;
const originalClient = assistantClient;

async function call<T = any>(method: string, url: string, token?: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({ method: method as never, url, payload: payload as never, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
  let body: unknown = res.body;
  try {
    body = JSON.parse(res.body);
  } catch {
    /* not json */
  }
  return { status: res.statusCode, body: body as T, raw: res.body };
}
const ok = <T>(r: { status: number; body: T }) => {
  if (r.status >= 300) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
};

const DAY = 86_400_000;
const localDay = (offset: number) => {
  const d = new Date(new Date(`${todayLocal()}T12:00:00`).getTime() + offset * DAY);
  return { date: d, iso: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` };
};
const product = (name: string) => ctx.db.get<{ id: string; price: number }>("SELECT id, price FROM products WHERE name = ?", name)!;

/** 10 weeks of sales: closed on Mondays, Friday/Saturday twice as busy, lunch and dinner peaks. */
function seedHistory() {
  const burger = product("Payrio Burger");
  const pils = product("Pils vom Fass 0,4l");
  let n = 10_000;
  ctx.db.tx(() => {
    for (let back = 70; back >= 1; back--) {
      const { date } = localDay(-back);
      const wd = date.getDay();
      if (wd === 1) continue;
      const orders = wd === 5 || wd === 6 ? 40 : 20;
      for (let i = 0; i < orders; i++) {
        const at = new Date(date);
        at.setHours(i % 2 ? 12 : 19, (i * 7) % 60, 0, 0);
        const total = burger.price + 2 * pils.price;
        const o = ctx.db.insert<{ id: string }>("orders", { number: n++, location_id: bistroId, status: "paid", type: "dine_in", guests: 2, subtotal: total, total, paid: total, opened_at: at.toISOString(), closed_at: at.toISOString() });
        ctx.db.insert("order_lines", { order_id: o.id, product_id: burger.id, name: "Payrio Burger", quantity: 1, unit_price: burger.price, vat_id: 1, total: burger.price, status: "served" });
        ctx.db.insert("order_lines", { order_id: o.id, product_id: pils.id, name: "Pils", quantity: 2, unit_price: pils.price, vat_id: 1, total: 2 * pils.price, status: "served" });
      }
    }
  });
}

beforeAll(async () => {
  ctx = createContext({ ...loadConfig({}), dbFile: ":memory:" }, new Db(":memory:"));
  seed(ctx);
  app = await buildApp(ctx);
  bistroId = ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE name = 'Payrio Bistro'")!.id;
  admin = ok(await call<{ token: string }>("POST", "/api/auth/login", undefined, { email: "admin@payrio.local", password: "payrio-admin" })).token;
  server = ok(await call<{ token: string }>("POST", "/api/auth/pin", undefined, { pin: "1111", registerId: "reg_bistro_1" })).token;
  seedHistory();
});

afterAll(async () => {
  setAssistantClient(originalClient);
  await app.close();
});

describe("forecast", () => {
  it("forecasts by weekday and detects closed days", async () => {
    const f = ok(await call<any>("GET", `/api/planning/forecast?location_id=${bistroId}&days=7`, admin));
    expect(f.days).toHaveLength(7);
    expect(f.history_days).toBeGreaterThan(50);
    const byWd = new Map<number, any>(f.days.map((d: any) => [d.weekday, d]));
    expect(byWd.get(1).closed).toBe(true);
    expect(byWd.get(1).revenue).toBe(0);
    const tuesday = byWd.get(2);
    const saturday = byWd.get(6);
    const perOrder = product("Payrio Burger").price + 2 * product("Pils vom Fass 0,4l").price;
    // holidays in the coming week may scale a day; the weekday baseline itself is exact
    expect(tuesday.baseline.revenue).toBe(20 * perOrder);
    expect(saturday.baseline.revenue).toBe(40 * perOrder);
    expect(saturday.low).toBeLessThanOrEqual(saturday.revenue);
    expect(f.hourly[6].map((h: any) => h.hour).sort()).toEqual([12, 19]);
  });

  it("applies local events, own events and reservations", async () => {
    const day = localDay(3).iso;
    ok(await call("POST", "/api/events", admin, { location_id: bistroId, name: "Stadtfest", kind: "festival", starts_at: `${day}T10:00`, ends_at: `${day}T23:00`, impact_percent: 50 }));
    const party = ok(await call<any>("POST", "/api/events", admin, { location_id: bistroId, name: "Firmenfeier", kind: "private_party", starts_at: `${day}T18:00`, ends_at: `${day}T23:00`, expected_guests: 30, ticket_price: 4500 }));
    expect(party.tasks.length).toBeGreaterThan(3);
    const f = ok(await call<any>("GET", `/api/planning/forecast?location_id=${bistroId}&from=${day}&days=1`, admin));
    const d = f.days[0];
    if (!d.closed) {
      expect(d.factors.some((x: any) => x.label === "Stadtfest" && x.factor === 1.5)).toBe(true);
    }
    expect(d.extra[0]).toMatchObject({ label: "Firmenfeier", guests: 30, revenue: 30 * 4500 });
    expect(d.events.map((e: any) => e.name).sort()).toEqual(["Firmenfeier", "Stadtfest"]);
  });

  it("plans staff per hour against shifts and lists ingredient needs", async () => {
    const tue = [1, 2, 3, 4, 5, 6, 7].map(localDay).find((x) => x.date.getDay() === 2)!.iso;
    ctx.db.run("DELETE FROM shifts");
    const s = ok(await call<any>("GET", `/api/planning/staffing?location_id=${bistroId}&from=${tue}&days=1`, admin));
    const day = s.days[0];
    expect(day.hours.map((h: any) => h.hour)).toEqual([12, 19]);
    expect(day.hours[0].scheduled).toBe(0);
    expect(day.hours[0].gap).toBeLessThan(0);
    const d = ok(await call<any>("GET", `/api/planning/demand?location_id=${bistroId}&from=${tue}&days=1`, admin));
    const burgers = d.products.find((p: any) => p.name === "Payrio Burger");
    expect(burgers.quantity).toBeGreaterThan(10);
    const beef = d.ingredients.find((i: any) => i.name === "Rinderhack (kg)");
    expect(beef.quantity).toBeCloseTo(burgers.quantity * 0.18 * 1.05, 1);
  });

  it("builds an event plan with purchase list and margin", async () => {
    const day = localDay(10).iso;
    const burger = product("Payrio Burger");
    const e = ok(await call<any>("POST", "/api/events", admin, { location_id: bistroId, name: "Burger Night", kind: "own_event", starts_at: `${day}T18:00`, ends_at: `${day}T22:00`, expected_guests: 100, ticket_price: 1000, budget: 20000, menu: [{ productId: burger.id, perGuest: 1 }] }));
    const plan = ok(await call<any>("GET", `/api/events/${e.id}/plan`, admin));
    expect(plan.menu[0]).toMatchObject({ name: "Payrio Burger", quantity: 100 });
    const beef = plan.purchasing.event_only.find((i: any) => i.name === "Rinderhack (kg)");
    expect(beef.quantity).toBeCloseTo(18.9, 1);
    expect(beef.shortfall).toBeGreaterThan(0); // 12 kg in stock
    expect(plan.economics.revenue).toBe(100 * 1000 + 100 * burger.price);
    expect(plan.staffing.total).toBeGreaterThan(2);
    expect(plan.tasks.every((t: any) => t.due_date)).toBe(true);
    const task = plan.tasks[0];
    const updated = ok(await call<any>("POST", `/api/events/${e.id}/tasks/${task.id}`, admin, { done: true }));
    expect(updated.tasks[0].done).toBe(true);
    expect((await call("POST", "/api/events", admin, { name: "x", starts_at: `${day}T18:00`, ends_at: `${day}T10:00` })).status).toBe(400);
  });

  it("gives a briefing and needs reports permission", async () => {
    const b = ok(await call<any>("GET", `/api/planning/briefing?location_id=${bistroId}`, admin));
    expect(Array.isArray(b.insights)).toBe(true);
    expect(b.insights.some((i: any) => i.topic === "staffing")).toBe(true);
    expect((await call("GET", "/api/planning/forecast", server)).status).toBe(403);
  });

  it("saves the planning profile with state and staffing ratios", async () => {
    const p = ok(await call<any>("PUT", `/api/planning/profile?location_id=${bistroId}`, admin, { region: "DE-BE", latitude: 52.52, longitude: 13.4, staffing: { guestsPerServer: 20 } }));
    expect(p.region).toBe("DE-BE");
    expect(p.staffing.guestsPerServer).toBe(20);
    expect(p.staffing.ordersPerCook).toBe(16);
    const cal = ok(await call<any[]>("GET", `/api/planning/calendar?location_id=${bistroId}&from=2027-03-01&to=2027-03-31`, admin));
    expect(cal.some((c) => c.key === "womens_day")).toBe(true);
  });
});

describe("assistant", () => {
  it("only runs read-only queries without secrets", () => {
    expect(readOnlyQuery(ctx, "SELECT COUNT(*) AS n FROM orders").rows[0].n).toBeGreaterThan(100);
    expect(() => readOnlyQuery(ctx, "DELETE FROM orders")).toThrow();
    expect(() => readOnlyQuery(ctx, "SELECT 1; DELETE FROM orders")).toThrow();
    expect(() => readOnlyQuery(ctx, "SELECT * FROM settings")).toThrow();
    expect(() => readOnlyQuery(ctx, "SELECT pin_hash FROM employees")).toThrow();
    expect(() => readOnlyQuery(ctx, "WITH x AS (SELECT 1) UPDATE orders SET total = 0")).toThrow();
    const emp = readOnlyQuery(ctx, "SELECT * FROM employees").rows[0];
    expect(emp).not.toHaveProperty("pin_hash");
    expect(emp).not.toHaveProperty("password_hash");
    // the connection is writable again afterwards
    ctx.db.setSetting("test.write", 1);
  });

  it("explains when Claude is not configured", async () => {
    const prev = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    const r = await call("POST", "/api/assistant/chat", admin, { message: "Hallo" });
    expect(r.status).toBe(409);
    if (prev) process.env.ANTHROPIC_API_KEY = prev;
  });

  it("runs the tool loop, stores the conversation and streams progress", async () => {
    ctx.db.setSetting("integration.anthropic", { apiKey: "sk-test" });
    const requests: any[] = [];
    let step = 0;
    setAssistantClient(() => ({
      beta: {
        messages: {
          create: async (params: any) => {
            requests.push(JSON.parse(JSON.stringify(params)));
            step++;
            if (step % 2 === 1)
              return { id: `m${step}`, role: "assistant", stop_reason: "tool_use", content: [{ type: "text", text: "Ich schaue mir die Prognose an." }, { type: "tool_use", id: `t${step}`, name: "forecast", input: { days: 3, location_id: bistroId } }] };
            return { id: `m${step}`, role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Samstag wird stark: 2 Leute mehr einplanen." }] };
          },
        },
      },
    }) as never);

    const r = ok(await call<any>("POST", "/api/assistant/chat", admin, { message: "Wie wird das Wochenende?", locationId: bistroId }));
    expect(r.answer).toContain("Samstag");
    expect(r.tools.map((t: any) => t.name)).toEqual(["forecast"]);
    expect(requests[0].model).toBe("claude-opus-5-5");
    expect(requests[0].tools.some((t: any) => t.type === "web_search_20260318")).toBe(true);
    expect(requests[0].messages[0].content[0].text).toContain("[Context]");
    const toolResult = requests[1].messages.at(-1).content[0];
    expect(toolResult.type).toBe("tool_result");
    expect(JSON.parse(toolResult.content).days).toHaveLength(3);

    // follow-up continues the stored conversation, streamed as server-sent events
    const sse = await call("POST", "/api/assistant/chat", admin, { message: "Und der Einkauf?", conversationId: r.conversationId }, { accept: "text/event-stream" });
    expect(sse.raw).toContain("event: tool");
    expect(sse.raw).toContain("event: answer");
    expect(requests[2].messages).toHaveLength(5);

    const t = ok(await call<any>("GET", `/api/assistant/conversations/${r.conversationId}`, admin));
    expect(t.turns.map((x: any) => x.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(t.turns[0].text).toBe("Wie wird das Wochenende?");
    expect(t.turns[1].tools).toEqual(["Prognose"]);
    const list = ok(await call<any[]>("GET", "/api/assistant/conversations", admin));
    expect(list[0].title).toBe("Wie wird das Wochenende?");
    // other employees cannot read it
    const manager = ok(await call<{ token: string }>("POST", "/api/auth/login", undefined, { email: "manager@payrio.local", password: "payrio-manager" })).token;
    expect((await call("GET", `/api/assistant/conversations/${r.conversationId}`, manager)).status).toBe(404);
  });

  it("returns tool errors to the model instead of failing", async () => {
    let seen: any;
    setAssistantClient(() => ({
      beta: {
        messages: {
          create: async (params: any) => {
            const last = params.messages.at(-1);
            if (last.role === "user" && last.content[0]?.type === "tool_result") {
              seen = last.content[0];
              return { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Das geht nicht." }] };
            }
            return { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "x", name: "query_database", input: { sql: "DELETE FROM orders" } }] };
          },
        },
      },
    }) as never);
    const r = ok(await call<any>("POST", "/api/assistant/chat", admin, { message: "Lösche alles" }));
    expect(r.answer).toBe("Das geht nicht.");
    expect(seen.is_error).toBe(true);
  });
});

describe("market signals, recommendations and social planner", () => {
  it("fills demo signals and links trends to the menu", async () => {
    const r = ok(await call<any>("GET", `/api/market/signals?location_id=${bistroId}`, admin));
    expect(r.sources.demoData).toBe(true);
    expect(r.sources.events).toBeNull();
    const kinds = new Set(r.signals.map((s: any) => s.kind));
    expect(kinds.has("local_event")).toBe(true);
    expect(kinds.has("food_trend") || kinds.has("drink_trend")).toBe(true);
    expect(r.signals.every((s: any) => s.simulated)).toBe(true);
  });

  it("applies an event nearby to the forecast day", async () => {
    const day = localDay(5).iso;
    ctx.db.run("DELETE FROM market_signals WHERE location_id = ? AND kind = 'local_event'", bistroId);
    ctx.db.insert("market_signals", { location_id: bistroId, kind: "local_event", source: "predicthq", external_id: "t1", title: "Heimspiel Test", category: "sports", starts_on: day, ends_on: day, attendance: 40000, distance_km: 0.8, impact_percent: 30, status: "active", simulated: false });
    const f = ok(await call<any>("GET", `/api/planning/forecast?location_id=${bistroId}&from=${day}&days=1`, admin));
    const d = f.days[0];
    expect(d.signals.events[0]).toMatchObject({ title: "Heimspiel Test", impact_percent: 30 });
    if (!d.closed) expect(d.factors.some((x: any) => x.label.includes("Heimspiel Test") && x.factor === 1.3)).toBe(true);
    // ignoring the event removes the factor
    const sig = ctx.db.get<{ id: string }>("SELECT id FROM market_signals WHERE external_id = 't1'")!;
    ok(await call("PUT", `/api/market/signals/${sig.id}`, admin, { status: "ignored" }));
    const f2 = ok(await call<any>("GET", `/api/planning/forecast?location_id=${bistroId}&from=${day}&days=1`, admin));
    expect(f2.days[0].signals.events).toEqual([]);
    ok(await call("PUT", `/api/market/signals/${sig.id}`, admin, { status: "active" }));
  });

  it("raises expected product quantities for a trending menu item", async () => {
    const tue = [1, 2, 3, 4, 5, 6, 7].map(localDay).find((x) => x.date.getDay() === 2)!.iso;
    ctx.db.run("DELETE FROM market_signals WHERE location_id = ? AND kind IN ('food_trend','drink_trend','search_trend')", bistroId);
    const before = ok(await call<any>("GET", `/api/planning/demand?location_id=${bistroId}&from=${tue}&days=1`, admin)).products.find((p: any) => p.name === "Payrio Burger").quantity;
    ctx.db.insert("market_signals", { location_id: bistroId, kind: "food_trend", source: "ai_scan", external_id: "burger", title: "Burger-Boom", keyword: "Burger", category: "food", change_percent: 80, score: 80, status: "active", simulated: false });
    const after = ok(await call<any>("GET", `/api/planning/demand?location_id=${bistroId}&from=${tue}&days=1`, admin)).products.find((p: any) => p.name === "Payrio Burger");
    expect(after.quantity).toBeGreaterThan(before * 1.15);
    expect(after.trend).toMatchObject({ title: "Burger-Boom", factor: 1.2 });
  });

  it("derives recommendations and lets the team close them", async () => {
    const r = ok(await call<any>("GET", `/api/market/recommendations?location_id=${bistroId}`, admin));
    expect(r.recommendations.length).toBeGreaterThan(0);
    expect(r.recommendations.every((x: any) => x.title && x.steps.length && ["staff", "purchasing", "menu", "marketing", "operations"].includes(x.category))).toBe(true);
    expect(r.recommendations.some((x: any) => x.key.startsWith("trend-up:"))).toBe(true);
    const first = r.recommendations[0];
    ok(await call("PUT", `/api/market/recommendations/state?location_id=${bistroId}`, admin, { key: first.key, status: "done" }));
    const again = ok(await call<any>("GET", `/api/market/recommendations?location_id=${bistroId}`, admin));
    expect(again.recommendations.find((x: any) => x.key === first.key).status).toBe("done");
  });

  it("suggests posts, plans and publishes them (demo mode)", async () => {
    const s = ok(await call<any>("GET", `/api/social/suggestions?location_id=${bistroId}`, admin));
    expect(s.publishing).toBeNull();
    expect(s.suggestions.length).toBeGreaterThan(0);
    const sug = s.suggestions.find((x: any) => x.topic === "trend") ?? s.suggestions[0];
    expect(sug.hashtags.length).toBeGreaterThan(0);
    expect(sug.caption.length).toBeGreaterThan(20);
    const post = ok(await call<any>("POST", `/api/social/posts?location_id=${bistroId}`, admin, { suggestion_key: sug.key, caption: sug.caption, hashtags: sug.hashtags, channels: ["instagram", "tiktok"], scheduled_at: `${sug.date}T${sug.time}` }));
    expect(post.status).toBe("scheduled");
    // the same suggestion is not planned twice
    const dup = ok(await call<any>("POST", `/api/social/posts?location_id=${bistroId}`, admin, { suggestion_key: sug.key, caption: "x" }));
    expect(dup.id).toBe(post.id);
    const after = ok(await call<any>("GET", `/api/social/suggestions?location_id=${bistroId}`, admin));
    expect(after.suggestions.find((x: any) => x.key === sug.key).planned).toBe(true);
    const pub = ok(await call<any>("POST", `/api/social/posts/${post.id}/publish`, admin));
    expect(pub.status).toBe("published");
    expect(pub.results.find((r: any) => r.channel === "instagram").simulated).toBe(true);
    expect(pub.results.find((r: any) => r.channel === "tiktok").manual).toBe(true);
    expect((await call("PUT", `/api/social/posts/${post.id}`, admin, { caption: "neu" })).status).toBe(409);
  });

  it("publishes scheduled posts when they are due and imports events", async () => {
    const { publishDuePosts } = await import("../src/services/social.js");
    const p = ok(await call<any>("POST", `/api/social/posts?location_id=${bistroId}`, admin, { caption: "Fällig", scheduled_at: "2020-01-01T10:00", channels: ["facebook"] }));
    await publishDuePosts(ctx);
    expect(ctx.db.get<{ status: string }>("SELECT status FROM social_posts WHERE id = ?", p.id)!.status).toBe("published");
    const sig = ctx.db.get<{ id: string }>("SELECT id FROM market_signals WHERE external_id = 't1'")!;
    const ev = ok(await call<any>("POST", `/api/market/signals/${sig.id}/event`, admin));
    expect(ev.name).toBe("Heimspiel Test");
    expect(ev.impact_percent).toBe(30);
    expect(ev.tasks.length).toBeGreaterThan(0);
  });

  it("exposes the tools to the assistant", async () => {
    const { TOOLS } = await import("../src/services/assistant.js");
    for (const n of ["market_signals", "recommendations", "social_plan"]) expect(TOOLS.some((t) => t.name === n)).toBe(true);
  });
});
