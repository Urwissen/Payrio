import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { createContext, Ctx, loadConfig } from "../src/context.js";
import { Db } from "../src/db/index.js";
import { seed } from "../src/seed.js";
import { moveStock } from "../src/services/inventory.js";
import { scanLossPatterns } from "../src/services/losscontrol.js";
import { generateControlChecks } from "../src/services/controls.js";

let app: FastifyInstance;
let ctx: Ctx;
const tokens: Record<string, string> = {};
let bistroId: string;
const SIG = "data:image/png;base64,iVBORw0KGgo=";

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
const product = (name: string) => ctx.db.get<{ id: string; cost: number }>("SELECT id, cost FROM products WHERE name = ?", name)!;
const onHand = (productId: string) => ctx.db.get<{ on_hand: number }>("SELECT on_hand FROM inventory_levels WHERE product_id = ? AND location_id = ?", productId, bistroId)?.on_hand ?? 0;
const empId = (first: string) => ctx.db.get<{ id: string }>("SELECT id FROM employees WHERE first_name = ?", first)!.id;

beforeAll(async () => {
  ctx = createContext({ ...loadConfig({}), dbFile: ":memory:" }, new Db(":memory:"));
  seed(ctx);
  app = await buildApp(ctx);
  bistroId = ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE name = 'Payrio Bistro'")!.id;
  const pin = async (p: string, extra: Record<string, string>) => ok(await call<any>("POST", "/api/auth/pin", undefined, { pin: p, ...extra })).token as string;
  tokens.server = await pin("1111", { registerId: "reg_bistro_1" });
  tokens.bar = await pin("1337", { registerId: "reg_bistro_1" });
  tokens.manager = await pin("2222", { registerId: "reg_bistro_1" });
  tokens.stock = await pin("6060", { locationId: bistroId });
  tokens.kitchen = await pin("3333", { locationId: bistroId });
  tokens.admin = ok(await call<any>("POST", "/api/auth/login", undefined, { email: "admin@payrio.local", password: "payrio-admin" })).token;
});
afterAll(async () => {
  await app.close();
});

describe("drawer, cash counts and audit trail", () => {
  it("opens the drawer without a sale only with permission or a manager PIN, and logs it", async () => {
    const denied = await call("POST", "/api/registers/reg_bistro_1/no-sale", tokens.server, { reason: "Change for a guest" });
    expect(denied.status).toBe(403);
    ok(await call("POST", "/api/registers/reg_bistro_1/no-sale", tokens.server, { reason: "Change for a guest", managerPin: "2222" }));
    const row = ctx.db.get<{ employee_id: string; approver_id: string; reason: string }>("SELECT * FROM drawer_openings ORDER BY created_at DESC LIMIT 1")!;
    expect(row.employee_id).toBe(empId("Sam"));
    expect(row.approver_id).toBe(empId("Maria"));
    expect(ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM print_jobs WHERE kind = 'drawer'")!.n).toBe(1);
  });

  it("raises an alert when the drawer is opened too often", async () => {
    for (let i = 0; i < 6; i++) ok(await call("POST", "/api/registers/reg_bistro_1/no-sale", tokens.bar, { reason: "Wechselgeld" }));
    const alerts = ok(await call<any[]>("GET", "/api/loss/alerts?status=open", tokens.manager));
    expect(alerts.some((a) => a.rule === "no_sales" && a.employee_id === empId("Nino"))).toBe(true);
  });

  it("hides the expected cash from staff in blind counts and flags a shortage", async () => {
    const x = ok(await call<any>("GET", "/api/registers/reg_bistro_1/x-report", tokens.bar));
    expect(x.expectedCash).toBeNull();
    expect(ok(await call<any>("GET", "/api/registers/reg_bistro_1/x-report", tokens.manager)).expectedCash).toBeNumber();
    const count = ok(await call<any>("POST", "/api/registers/reg_bistro_1/cash-counts", tokens.bar, { counted: 0, kind: "shift_end" }));
    expect(count.blind).toBe(true);
    expect(count.difference).toBeUndefined();
    const managerView = ok(await call<any[]>("GET", "/api/loss/cash-counts", tokens.manager));
    expect(managerView[0].counted).toBe(0);
  });

  it("keeps a hash chain over the audit log that cannot be changed", async () => {
    const v = ok(await call<any>("GET", "/api/loss/audit-trail/verify", tokens.manager));
    expect(v.ok).toBe(true);
    expect(v.checked).toBeGreaterThan(3);
    expect(() => ctx.db.run("DELETE FROM audit_log")).toThrow();
    expect(() => ctx.db.run("UPDATE audit_log SET action = 'x'")).toThrow();
    const trail = ok(await call<any[]>("GET", "/api/loss/audit-trail?action=no_sale", tokens.manager));
    expect(trail.length).toBe(7);
  });

  it("scores employees and keeps the analysis away from staff", async () => {
    expect((await call("GET", "/api/loss/overview", tokens.bar)).status).toBe(403);
    const o = ok(await call<any>("GET", "/api/loss/overview", tokens.manager));
    const nino = o.employees.find((e: any) => e.employeeId === empId("Nino"));
    expect(nino.stats.noSales).toBe(6);
    expect(nino.factors.some((f: any) => f.key === "no_sales" || f.key === "cash")).toBe(true);
    expect(o.totals.noSales).toBe(7);
    scanLossPatterns(ctx);
    const csv = await app.inject({ method: "GET", url: "/api/loss/export/employees", headers: { authorization: `Bearer ${tokens.manager}` } });
    expect(csv.body).toContain("score");
  });
});

describe("control checks (four-eyes principle)", () => {
  it("counts a stock sample blind and only by someone else", async () => {
    const cheddar = product("Cheddar (Scheibe)");
    const check = ok(await call<any>("POST", "/api/control-checks", tokens.manager, { locationId: bistroId, kind: "stock_sample", productIds: [cheddar.id], assignedTo: empId("Lena"), excludedEmployeeId: empId("Maria") }));
    expect(check.assigned_to).toBe(empId("Lena"));
    // the counter does not see the expected quantity
    const blind = ok(await call<any>("GET", `/api/control-checks/${check.id}`, tokens.stock));
    expect(blind.items[0].expected).toBeUndefined();
    const mine = ok(await call<any[]>("GET", "/api/control-checks?status=open", tokens.stock));
    expect(mine.some((c) => c.id === check.id)).toBe(true);
    // the excluded person may not do it
    const self = await call("POST", `/api/control-checks/${check.id}/complete`, tokens.manager, { counts: [{ productId: cheddar.id, counted: 1 }] });
    expect(self.status).toBe(403);
    const before = onHand(cheddar.id);
    const done = ok(await call<any>("POST", `/api/control-checks/${check.id}/complete`, tokens.stock, { counts: [{ productId: cheddar.id, counted: before - 10 }] }));
    expect(done.result).toBe("deviation");
    expect(done.items[0].difference).toBe(-10);
    expect(done.deviation_value).toBe(-10 * cheddar.cost);
    const alerts = ok(await call<any[]>("GET", "/api/loss/alerts?status=open", tokens.manager));
    expect(alerts.some((a) => a.rule === "control_deviation")).toBe(true);
    ok(await call("POST", `/api/control-checks/${check.id}/book`, tokens.admin));
    expect(onHand(cheddar.id)).toBe(before - 10);
    expect((await call("POST", `/api/control-checks/${check.id}/book`, tokens.admin)).status).toBe(409);
  });

  it("runs an unannounced cash audit and a management audit", async () => {
    const cash = ok(await call<any>("POST", "/api/control-checks", tokens.admin, { locationId: bistroId, kind: "cash_audit", referenceId: "reg_bistro_1", assignedTo: empId("Maria") }));
    const expected = ok(await call<any>("GET", "/api/registers/reg_bistro_1/x-report", tokens.manager)).expectedCash;
    const r = ok(await call<any>("POST", `/api/control-checks/${cash.id}/complete`, tokens.manager, { cashCounted: expected }));
    expect(r.result).toBe("ok");
    const audit = ok(await call<any>("POST", "/api/control-checks", tokens.admin, { locationId: bistroId, kind: "management_audit" }));
    expect(audit.checklist.length).toBeGreaterThan(3);
    const missingNote = await call("POST", `/api/control-checks/${audit.id}/complete`, tokens.manager, { checklist: audit.checklist.map((i: any) => ({ id: i.id, ok: i.id !== "a1" })) });
    expect(missingNote.status).toBe(400);
    const done = ok(await call<any>("POST", `/api/control-checks/${audit.id}/complete`, tokens.manager, { checklist: audit.checklist.map((i: any) => ({ id: i.id, ok: i.id !== "a1", note: i.id === "a1" ? "Schlüssel lag offen" : null })) }));
    expect(done.result).toBe("deviation");
  });

  it("creates the random checks of the day once", () => {
    const first = generateControlChecks(ctx, new Date(), () => 0.01);
    expect(first.created).toBeGreaterThan(0);
    expect(generateControlChecks(ctx, new Date(), () => 0.01).created).toBe(0);
    const sample = ctx.db.get<{ items: unknown[]; assigned_to: string | null; excluded_employee_id: string | null }>("SELECT * FROM control_checks WHERE origin = 'random' AND kind = 'stock_sample' AND location_id = ?", bistroId)!;
    expect(sample.items.length).toBe(5);
    if (sample.excluded_employee_id) expect(sample.assigned_to).not.toBe(sample.excluded_employee_id);
  });
});

describe("goods receiving", () => {
  it("checks a delivery against the order, books accepted goods and claims the rest", async () => {
    const expected = ok(await call<any>("GET", `/api/receiving/expected?location_id=${bistroId}`, tokens.kitchen));
    const po = expected.orders.find((o: any) => o.supplier_name === "Getränke Kontor");
    expect(po.open_lines).toBe(2);
    const g = ok(await call<any>("POST", "/api/goods-receipts", tokens.kitchen, { purchaseOrderId: po.id }));
    expect(g.lines.length).toBe(2);
    // starting again opens the same receipt
    expect(ok(await call<any>("POST", "/api/goods-receipts", tokens.kitchen, { purchaseOrderId: po.id })).id).toBe(g.id);
    const gin = product("London Dry Gin 0,7l");
    const cream = product("Sahne 30 % 1l");
    const ginLine = g.lines.find((l: any) => l.product_id === gin.id);
    const creamLine = g.lines.find((l: any) => l.product_id === cream.id);
    const ginBefore = onHand(gin.id);

    // scanning: gin bottle +1 (prefilled 6 → 7 = over-delivery), unknown code 404
    const scanned = ok(await call<any>("POST", `/api/goods-receipts/${g.id}/scan`, tokens.kitchen, { code: "5000289020701" }));
    expect(scanned.receipt.lines.find((l: any) => l.id === ginLine.id).delivered).toBe(7);
    expect((await call("POST", `/api/goods-receipts/${g.id}/scan`, tokens.kitchen, { code: "0000" })).status).toBe(404);
    ok(await call("PATCH", `/api/goods-receipts/${g.id}/lines/${ginLine.id}`, tokens.kitchen, { delivered: 5, invoicedUnitCost: 1990 }));

    // cream: temperature needed, too warm needs a note or rejection, best-before needed
    ok(await call("PATCH", `/api/goods-receipts/${g.id}`, tokens.kitchen, { deliveryNoteNumber: "LS-778", vehicleTemperature: 5, checks: { vehicleClean: true, packagingIntact: false } }));
    expect((await call<any>("POST", `/api/goods-receipts/${g.id}/complete`, tokens.kitchen, { receiverSignature: SIG })).body.error).toBe("Temperature missing");
    ok(await call("PATCH", `/api/goods-receipts/${g.id}/lines/${creamLine.id}`, tokens.kitchen, { temperature: 11 }));
    expect((await call<any>("POST", `/api/goods-receipts/${g.id}/complete`, tokens.kitchen, { receiverSignature: SIG })).body.error).toContain("Temperature out of range");
    ok(await call("PATCH", `/api/goods-receipts/${g.id}/lines/${creamLine.id}`, tokens.kitchen, { rejected: 4, issue: "temperature", note: "4 l zu warm, zurückgegeben" }));
    expect((await call<any>("POST", `/api/goods-receipts/${g.id}/complete`, tokens.kitchen, { receiverSignature: SIG })).body.error).toBe("Best-before date missing");
    ok(await call("PATCH", `/api/goods-receipts/${g.id}/lines/${creamLine.id}`, tokens.kitchen, { lotNumber: "S-1", bestBefore: "2030-01-10" }));
    expect((await call<any>("POST", `/api/goods-receipts/${g.id}/complete`, tokens.kitchen, { receiverSignature: "" })).status).toBe(400);

    const done = ok(await call<any>("POST", `/api/goods-receipts/${g.id}/complete`, tokens.kitchen, { receiverSignature: SIG, driverName: "Herr Weber", driverSignature: SIG, closePurchaseOrder: true }));
    expect(done.status).toBe("completed");
    expect(onHand(gin.id)).toBe(ginBefore + 5);
    expect(onHand(cream.id)).toBe(8);
    const kinds = done.discrepancies.map((d: any) => d.kind).sort();
    expect(kinds).toEqual(["price", "rejected", "short"]);
    // claim: 1 gin missing + 4 l cream rejected + 5 × 1,00 € price difference
    expect(done.claim.amount).toBe(1890 + 4 * 349 + 5 * 100);
    expect(ctx.db.get<{ status: string }>("SELECT status FROM purchase_orders WHERE id = ?", po.id)!.status).toBe("received");
    // gin is valued at the agreed price, the difference is claimed
    expect(ctx.db.get<{ cost: number }>("SELECT cost FROM products WHERE id = ?", gin.id)!.cost).toBe(1890);

    // HACCP log contains the temperature of the delivery
    const haccp = ok(await call<any>("GET", `/api/haccp?location_id=${bistroId}`, tokens.admin));
    expect(haccp.rows.some((r: any) => r.category === "receiving" && r.value === 11 && r.status === "high")).toBe(true);

    // the claim goes to the supplier and is followed up until credited
    expect((await call("POST", `/api/supplier-claims/${done.claim.id}/send`, tokens.kitchen, {})).status).toBe(403);
    ok(await call("POST", `/api/supplier-claims/${done.claim.id}/send`, tokens.stock, {}));
    const mail = ctx.db.get<{ recipient: string; subject: string; body: string }>("SELECT * FROM messages_outbox WHERE purpose = 'supplier_claim'")!;
    expect(mail.recipient).toBe("auftrag@getraenke-kontor.example");
    expect(mail.subject).toContain("LS-778");
    expect(mail.body).toContain("Fehlmenge");
    const resolved = ok(await call<any>("POST", `/api/supplier-claims/${done.claim.id}/resolve`, tokens.stock, { status: "credited", creditNoteNumber: "GS-1", creditedAmount: done.claim.amount }));
    expect(resolved.status).toBe("credited");
    const score = ok(await call<any[]>("GET", "/api/receiving/scorecard", tokens.stock));
    expect(score.find((s) => s.name === "Getränke Kontor").with_differences).toBe(1);
  });

  it("receives without an order, adds scanned items and can be re-checked by a second person", async () => {
    const supplier = ctx.db.get<{ id: string }>("SELECT id FROM suppliers WHERE name = 'Getränke Kontor'")!;
    const g = ok(await call<any>("POST", "/api/goods-receipts", tokens.stock, { supplierId: supplier.id, locationId: bistroId }));
    const scanned = ok(await call<any>("POST", `/api/goods-receipts/${g.id}/scan`, tokens.stock, { code: "GK-1001" }));
    expect(scanned.added).toBe(true);
    const line = scanned.receipt.lines[0];
    expect(line.ordered).toBeNull();
    ok(await call("PATCH", `/api/goods-receipts/${g.id}/lines/${line.id}`, tokens.stock, { delivered: 3 }));
    const done = ok(await call<any>("POST", `/api/goods-receipts/${g.id}/complete`, tokens.stock, { receiverSignature: SIG }));
    expect(done.discrepancies[0].kind).toBe("unordered");
    expect(done.claim).toBeNull();
    // re-check by somebody else
    const check = ok(await call<any>("POST", "/api/control-checks", tokens.manager, { locationId: bistroId, kind: "receipt_recheck", referenceId: g.id, assignedTo: empId("Maria") }));
    expect(check.excluded_employee_id).toBe(empId("Lena"));
    expect((await call("POST", `/api/control-checks/${check.id}/complete`, tokens.stock, { counts: [{ productId: line.product_id, lineId: line.id, counted: 3 }] })).status).toBe(403);
    const r = ok(await call<any>("POST", `/api/control-checks/${check.id}/complete`, tokens.manager, { counts: [{ productId: line.product_id, lineId: line.id, counted: 3 }] }));
    expect(r.result).toBe("ok");
  });
});

describe("bar reconciliation", () => {
  it("shows what was poured but not sold between two counts", async () => {
    const gin = product("London Dry Gin 0,7l");
    const count = async (qty: number) => {
      const c = ok(await call<any>("POST", "/api/stock-counts", tokens.admin, { locationId: bistroId, name: "Bar" }));
      ok(await call("POST", `/api/stock-counts/${c.id}/entries`, tokens.admin, [{ productId: gin.id, counted: qty }]));
      ok(await call("POST", `/api/stock-counts/${c.id}/complete`, tokens.admin));
      return c.id as string;
    };
    const first = await count(onHand(gin.id));
    await Bun.sleep(5);
    moveStock(ctx, { productId: gin.id, locationId: bistroId, type: "sale", quantity: 1, referenceType: "order", referenceId: "x" });
    await Bun.sleep(5);
    const second = await count(onHand(gin.id) - 1.5);
    const r = ok(await call<any>("GET", `/api/loss/bar-reconciliation?location_id=${bistroId}&count_id=${second}&bar_only=1`, tokens.manager));
    expect(r.counts.length).toBeGreaterThan(1);
    const line = r.result.lines.find((l: any) => l.productId === gin.id);
    expect(line.sold).toBe(1);
    expect(line.used).toBe(2.5);
    expect(line.variance).toBe(1.5);
    expect(line.missingPours).toBe(26);
    expect(line.status).toBe("critical");
    expect(first).not.toBe(second);
  });
});
