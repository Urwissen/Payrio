import { beforeAll, describe, expect, it } from "bun:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { createContext, Ctx, loadConfig } from "../src/context.js";
import { Db } from "../src/db/index.js";
import { seed } from "../src/seed.js";

let app: FastifyInstance;
let ctx: Ctx;
let bistroId: string;
const tokens: Record<string, string> = {};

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
const product = (name: string) => ctx.db.get<{ id: string }>("SELECT id FROM products WHERE name = ?", name)!;

beforeAll(async () => {
  ctx = createContext({ ...loadConfig({}), dbFile: ":memory:", publicBaseUrl: "https://pos.example" }, new Db(":memory:"));
  seed(ctx);
  app = await buildApp(ctx);
  bistroId = ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE name = 'Payrio Bistro'")!.id;
  tokens.admin = ok(await call<any>("POST", "/api/auth/login", undefined, { email: "admin@payrio.local", password: "payrio-admin" })).token;
  tokens.server = ok(await call<any>("POST", "/api/auth/pin", undefined, { pin: "1111", registerId: "reg_bistro_1" })).token;
  tokens.accountant = ok(await call<any>("POST", "/api/auth/login", undefined, { email: "accountant@payrio.local", password: "payrio-accountant" })).token;
});

describe("role workspaces", () => {
  it("returns the workspace and language with the login", async () => {
    const bar = ok(await call<any>("POST", "/api/auth/pin", undefined, { pin: "1337", registerId: "reg_bistro_1" }));
    expect(bar.employee.profile).toBe("bartender");
    expect(bar.employee.language).toBe("ka");
    const kitchen = ok(await call<any>("POST", "/api/auth/pin", undefined, { pin: "3333" }));
    expect(kitchen.employee.profile).toBe("kitchen");
    const stock = ok(await call<any>("POST", "/api/auth/login", undefined, { email: "stock@payrio.local", password: "payrio-stock" }));
    expect(stock.employee.profile).toBe("stock");
    expect(stock.employee.language).toBeNull();
  });

  it("uses the workspace set on a custom role", async () => {
    const role = ok(await call<any>("POST", "/api/roles", tokens.admin, { name: "Barista", permissions: ["pos.sell"], profile: "bartender" }));
    ok(await call("POST", "/api/employees", tokens.admin, { first_name: "Gio", role_id: role.id, pin: "8181" }));
    const r = ok(await call<any>("POST", "/api/auth/pin", undefined, { pin: "8181" }));
    expect(r.employee.profile).toBe("bartender");
    expect((await call("POST", "/api/roles", tokens.admin, { name: "X", permissions: [], profile: "astronaut" })).status).toBe(400);
  });

  it("lets the accountant read invoices, closings and exports but not change invoices", async () => {
    expect((await call("GET", "/api/invoices", tokens.accountant)).status).toBe(200);
    expect((await call("GET", "/api/closings", tokens.accountant)).status).toBe(200);
    expect((await call("GET", "/api/payroll?month=2026-11", tokens.accountant)).status).toBe(200);
    expect((await call("GET", "/api/accounting/daily-revenue?from=2026-11-01&to=2026-11-30", tokens.accountant)).status).toBe(200);
    expect((await call("GET", "/api/fiscal/dsfinvk?from=2026-11-01&to=2026-11-30&format=json", tokens.accountant)).status).toBe(200);
    expect((await call("POST", "/api/invoices", tokens.accountant, { lines: [] })).status).toBe(403);
    expect((await call("GET", "/api/fiscal/status", tokens.accountant)).status).toBe(403);
    // the kitchen has none of it
    const kitchen = ok(await call<any>("POST", "/api/auth/pin", undefined, { pin: "3333" })).token;
    expect((await call("GET", "/api/invoices", kitchen)).status).toBe(403);
  });
});

describe("languages", () => {
  it("saves the own UI language", async () => {
    expect(ok(await call<any>("PATCH", "/api/auth/me", tokens.server, { language: "ka" })).language).toBe("ka");
    expect(ok(await call<any>("GET", "/api/auth/me", tokens.server)).language).toBe("ka");
    ok(await call("PATCH", "/api/auth/me", tokens.server, { language: null }));
    expect(ok(await call<any>("GET", "/api/auth/me", tokens.server)).language).toBeNull();
    expect((await call("PATCH", "/api/auth/me", tokens.server, { language: "fr" })).status).toBe(400);
  });

  it("prints receipts in the location's language", async () => {
    const o = ok(await call<any>("POST", "/api/orders", tokens.server, { lines: [{ productId: product("Espresso").id }] }));
    ok(await call("POST", `/api/orders/${o.id}/payments`, tokens.server, { method: "cash", tendered: 500 }));
    const de = await call("GET", `/api/orders/${o.id}/receipt?format=text`, tokens.server);
    expect(de.raw).toContain("Bedient von");
    expect(de.raw).toContain("Bar");
    ok(await call("PATCH", `/api/locations/${bistroId}`, tokens.admin, { language: "ka" }));
    const ka = await call("GET", `/api/orders/${o.id}/receipt?format=text`, tokens.server);
    expect(ka.raw).toContain("მოგემსახურათ");
    expect(ka.raw).toContain("ნაღდი");
    ok(await call("PATCH", `/api/locations/${bistroId}`, tokens.admin, { language: "en" }));
    expect((await call("GET", `/api/orders/${o.id}/receipt?format=text`, tokens.server)).raw).toContain("Served by");
    ok(await call("PATCH", `/api/locations/${bistroId}`, tokens.admin, { language: null }));
  });

  it("writes the briefing in the requested language", async () => {
    const en = ok(await call<any>("GET", `/api/planning/briefing?location_id=${bistroId}`, tokens.admin, undefined, { "accept-language": "en" }));
    const de = ok(await call<any>("GET", `/api/planning/briefing?location_id=${bistroId}`, tokens.admin, undefined, { "accept-language": "de" }));
    expect(en.insights.length).toBe(de.insights.length);
    expect(en.insights.length).toBeGreaterThan(0);
    const titles = (b: any) => b.insights.map((i: any) => i.title).join(" | ");
    expect(titles(en)).not.toBe(titles(de));
    expect(titles(en)).not.toMatch(/Schichten|erwartet|Uhr/);
  });
});
