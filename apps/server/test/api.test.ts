import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { createContext, Ctx, loadConfig } from "../src/context.js";
import { Db } from "../src/db/index.js";
import { seed } from "../src/seed.js";
import { SoftwareTse } from "../src/fiscal/software-tse.js";
import { authorizationApdu, parseFrames, parseStatusInfo, registrationApdu } from "../src/services/terminal.js";

let app: FastifyInstance;
let ctx: Ctx;
const tokens: Record<string, string> = {};

async function call<T = any>(method: string, url: string, token?: string, payload?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T; raw: string; headers: Record<string, unknown> }> {
  const res = await app.inject({ method: method as never, url, payload: payload as never, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
  let body: unknown = res.body;
  try {
    body = JSON.parse(res.body);
  } catch {
    /* not json */
  }
  return { status: res.statusCode, body: body as T, raw: res.body, headers: res.headers };
}

const ok = <T>(r: { status: number; body: T }) => {
  if (r.status >= 300) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
};

let bistroId: string;
let storeId: string;

beforeAll(async () => {
  ctx = createContext({ ...loadConfig({}), dbFile: ":memory:" }, new Db(":memory:"));
  seed(ctx);
  app = await buildApp(ctx);
  bistroId = ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE name = 'Payrio Bistro'")!.id;
  storeId = ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE name = 'Payrio Store'")!.id;
  tokens.server = ok(await call("POST", "/api/auth/pin", undefined, { pin: "1111", registerId: "reg_bistro_1" })).token;
  tokens.manager = ok(await call("POST", "/api/auth/pin", undefined, { pin: "2222", registerId: "reg_bistro_1" })).token;
  tokens.kitchen = ok(await call("POST", "/api/auth/pin", undefined, { pin: "3333", locationId: bistroId })).token;
  tokens.cashier = ok(await call("POST", "/api/auth/pin", undefined, { pin: "4444", registerId: "reg_store_1" })).token;
  tokens.admin = ok(await call("POST", "/api/auth/login", undefined, { email: "admin@payrio.local", password: "payrio-admin" })).token;
});

afterAll(async () => {
  await app.close();
});

const product = (name: string) => ctx.db.get<{ id: string; price: number }>("SELECT id, price FROM products WHERE name = ?", name)!;
const modifier = (name: string) => ctx.db.get<{ id: string }>("SELECT id FROM modifiers WHERE name = ?", name)!.id;
const table = (name: string) => ctx.db.get<{ id: string; qr_token: string }>("SELECT id, qr_token FROM tables WHERE name = ?", name)!;
const onHand = (productId: string, locationId: string) => ctx.db.get<{ on_hand: number }>("SELECT on_hand FROM inventory_levels WHERE product_id = ? AND location_id = ?", productId, locationId)?.on_hand ?? 0;

describe("auth & permissions", () => {
  it("rejects wrong PINs and unauthenticated calls", async () => {
    expect((await call("POST", "/api/auth/pin", undefined, { pin: "9999" })).status).toBe(401);
    expect((await call("GET", "/api/orders")).status).toBe(401);
  });
  it("enforces role permissions", async () => {
    expect((await call("GET", "/api/reports/summary", tokens.server)).status).toBe(403);
    expect((await call("GET", "/api/reports/summary", tokens.manager)).status).toBe(200);
    expect((await call("POST", "/api/products", tokens.server, { name: "X" })).status).toBe(403);
  });
  it("cashier is not allowed into the bistro", async () => {
    expect((await call("POST", "/api/auth/pin", undefined, { pin: "4444", registerId: "reg_bistro_1" })).status).toBe(403);
  });
});

describe("hospitality flow", () => {
  let orderId: string;

  it("opens a table, books items with modifiers and courses", async () => {
    const floor = ok(await call<any[]>("GET", `/api/floor?location_id=${bistroId}`, tokens.server));
    expect(floor[0].tables.every((t: any) => t.status === "free")).toBe(true);

    const burger = product("Payrio Burger");
    const order = ok(
      await call("POST", "/api/orders", tokens.server, {
        tableId: table("5").id,
        guests: 2,
        lines: [
          { productId: burger.id, modifierIds: [modifier("medium"), modifier("Bacon")], seat: 1 },
          { productId: product("Tomatensuppe").id, seat: 2 },
          { productId: product("Cola 0,33l").id, quantity: 2 },
          { productId: product("Apfelstrudel").id, hold: true },
        ],
      }),
    );
    orderId = order.id;
    expect(order.type).toBe("dine_in");
    expect(order.lines).toHaveLength(4);
    // burger 14.90 + bacon 1.50 + soup 6.90 + 2 x cola 3.90 + strudel 6.90
    expect(order.total).toBe(1490 + 150 + 690 + 780 + 690);
    expect(order.taxes.map((t: any) => t.vatId).sort()).toEqual([1, 2]);
    expect(order.lines.find((l: any) => l.name === "Tomatensuppe").course).toBe(1);

    const busy = await call("POST", "/api/orders", tokens.server, { tableId: table("5").id });
    expect(busy.status).toBe(409);
  });

  it("validates modifier groups", async () => {
    const r = await call("POST", `/api/orders/${orderId}/lines`, tokens.server, [{ productId: product("Payrio Burger").id }]);
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("Garstufe");
  });

  it("sends to kitchen and bar, signs the order with the TSE", async () => {
    const sent = ok(await call("POST", `/api/orders/${orderId}/send`, tokens.server, {}));
    expect(sent.lines.filter((l: any) => l.status === "sent")).toHaveLength(3);
    expect(sent.lines.find((l: any) => l.name === "Apfelstrudel").status).toBe("held");
    expect(sent.fiscal.some((f: any) => f.process_type === "Bestellung-V1" && f.signature)).toBe(true);
    const jobs = ctx.db.all<{ kind: string }>("SELECT kind FROM print_jobs");
    expect(jobs.filter((j) => j.kind === "kitchen").length).toBeGreaterThanOrEqual(2);
  });

  it("kitchen display shows and bumps tickets", async () => {
    const tickets = ok(await call<any[]>("GET", "/api/kitchen/tickets", tokens.kitchen));
    expect(tickets.length).toBeGreaterThanOrEqual(2);
    for (const t of tickets) ok(await call("POST", `/api/kitchen/tickets/${t.id}/status`, tokens.kitchen, { status: "ready" }));
    const floor = ok(await call<any[]>("GET", `/api/floor?location_id=${bistroId}`, tokens.server));
    expect(floor[0].tables.find((t: any) => t.name === "5").status).toBe("ready");
    expect((await call("GET", "/api/kitchen/tickets", tokens.server)).status).toBe(403);
  });

  it("fires the held dessert course", async () => {
    const r = ok(await call("POST", `/api/orders/${orderId}/fire/3`, tokens.server));
    expect(r.lines.find((l: any) => l.name === "Apfelstrudel").status).toBe("sent");
  });

  it("requires a manager PIN to void sent items", async () => {
    const line = (ok(await call("GET", `/api/orders/${orderId}`, tokens.server)) as any).lines.find((l: any) => l.name === "Tomatensuppe");
    expect((await call("POST", `/api/orders/${orderId}/lines/${line.id}/void`, tokens.server, { reason: "Gast hat storniert" })).status).toBe(403);
    const r = ok(await call("POST", `/api/orders/${orderId}/lines/${line.id}/void`, tokens.server, { reason: "Gast hat storniert", managerPin: "2222" }));
    expect(r.total).toBe(1490 + 150 + 780 + 690);
  });

  it("splits a check by items and pays both parts", async () => {
    const order = ok(await call("GET", `/api/orders/${orderId}`, tokens.server)) as any;
    const cola = order.lines.find((l: any) => l.name === "Cola 0,33l");
    const split = ok(await call("POST", `/api/orders/${orderId}/split`, tokens.server, { items: [{ lineId: cola.id, quantity: 1 }] }));
    expect(split.created.total).toBe(390);
    expect(split.source.total).toBe(1490 + 150 + 390 + 690);

    const beefBefore = onHand(product("Rinderhack (kg)").id, bistroId);
    const paid = ok(await call("POST", `/api/orders/${orderId}/payments`, tokens.server, { method: "cash", tendered: 5000, tip: 280 }));
    expect(paid.status).toBe("paid");
    expect(paid.change).toBe(5000 - 2720 - 280);
    expect(paid.receipt_number).toBeTruthy();
    expect(onHand(product("Rinderhack (kg)").id, bistroId)).toBeCloseTo(beefBefore - 0.189, 4);

    const card = ok(await call("POST", `/api/orders/${split.created.id}/payments`, tokens.server, { method: "card", useTerminal: true }));
    expect(card.status).toBe("paid");
    expect(card.payments[0].card_last4).toBe("4242");
  });

  it("produces a receipt with a valid TSE signature", async () => {
    const receipt = ok(await call("GET", `/api/orders/${orderId}/receipt?format=text`, tokens.server)) as unknown as string;
    expect(receipt).toContain("TSE-Signatur");
    expect(receipt).toContain("Trinkgeld");
    const fiscal = ctx.db.get<any>("SELECT * FROM fiscal_transactions WHERE order_id = ? AND process_type = 'Kassenbeleg-V1'", orderId);
    expect(fiscal.process_data).toMatch(/^Beleg\^/);
    const tse = new SoftwareTse(ctx.db, ctx.tseDeviceId());
    expect(
      tse.verify("PAYRIO-BISTRO-01", {
        transactionNumber: fiscal.transaction_number, signatureCounter: fiscal.signature_counter, signature: fiscal.signature, startTime: fiscal.start_time,
        endTime: fiscal.end_time, processType: "Kassenbeleg-V1", processData: fiscal.process_data, serialNumber: "", signatureAlgorithm: "", timeFormat: "", publicKey: "", qrCodeData: "",
      }),
    ).toBe(true);
  });

  it("refunds part of a paid order", async () => {
    const order = ok(await call("GET", `/api/orders/${orderId}`, tokens.server)) as any;
    const burger = order.lines.find((l: any) => l.name === "Payrio Burger");
    expect((await call("POST", `/api/orders/${orderId}/refund`, tokens.server, { method: "cash", reason: "Reklamation", lines: [{ lineId: burger.id, quantity: 1 }] })).status).toBe(403);
    const refund = ok(await call("POST", `/api/orders/${orderId}/refund`, tokens.manager, { method: "cash", reason: "Reklamation", lines: [{ lineId: burger.id, quantity: 1 }], restock: false }));
    expect(refund.total).toBe(-burger.total);
    expect(refund.refund_of).toBe(orderId);
    expect((ok(await call("GET", `/api/orders/${orderId}`, tokens.server)) as any).status).toBe("partially_refunded");
    const again = await call("POST", `/api/orders/${orderId}/refund`, tokens.manager, { method: "cash", reason: "x", lines: [{ lineId: burger.id, quantity: 1 }] });
    expect(again.status).toBe(400);
  });

  it("transfers and merges tables", async () => {
    const a = ok(await call("POST", "/api/orders", tokens.server, { tableId: table("1").id, lines: [{ productId: product("Espresso").id }] }));
    const b = ok(await call("POST", "/api/orders", tokens.server, { tableId: table("2").id, lines: [{ productId: product("Cappuccino").id }] }));
    const merged = ok(await call("POST", `/api/orders/${a.id}/transfer`, tokens.server, { tableId: table("2").id }));
    expect(merged.id).toBe(b.id);
    expect(merged.total).toBe(250 + 390);
    expect((ok(await call("GET", `/api/orders/${a.id}`, tokens.server)) as any).status).toBe("cancelled");
  });

  it("switches VAT when changing to takeaway", async () => {
    const o = ok(await call("POST", "/api/orders", tokens.server, { type: "dine_in", lines: [{ productId: product("Cola 0,33l").id }] }));
    expect(o.total).toBe(390);
    const t = ok(await call("PATCH", `/api/orders/${o.id}`, tokens.server, { type: "takeaway" }));
    expect(t.total).toBe(350);
  });
});

describe("retail flow", () => {
  it("scans barcodes, weighted labels and serial numbers", async () => {
    const tee = ctx.db.get<{ barcode: string; id: string }>("SELECT barcode, id FROM products WHERE sku = 'TS-M-SCHWARZ'")!;
    const scan = ok(await call("GET", `/api/pos/scan/${tee.barcode}`, tokens.cashier));
    expect(scan.product.id).toBe(tee.id);
    const body = "2812345" + "0" + "0750";
    let t = 0;
    body.split("").reverse().forEach((d, i) => (t += Number(d) * (i % 2 === 0 ? 3 : 1)));
    const weightScan = ok(await call("GET", `/api/pos/scan/${body}${(10 - (t % 10)) % 10}`, tokens.cashier));
    expect(weightScan.quantity).toBe(0.75);
    const serialScan = ok(await call("GET", "/api/pos/scan/SN-X1-0002", tokens.cashier));
    expect(serialScan.serialNumber).toBe("SN-X1-0002");
  });

  it("sells variants, a serial numbered item and a gift card", async () => {
    const tee = ctx.db.get<{ id: string }>("SELECT id FROM products WHERE sku = 'TS-M-SCHWARZ'")!;
    const hp = product("Bluetooth Kopfhörer X1");
    const gift = product("Geschenkgutschein");
    const before = onHand(tee.id, storeId);
    const bad = await call("POST", "/api/orders", tokens.cashier, { lines: [{ productId: hp.id }] });
    expect(bad.status).toBe(400);
    const order = ok(
      await call("POST", "/api/orders", tokens.cashier, {
        lines: [
          { productId: tee.id, quantity: 2 },
          { productId: hp.id, serialNumber: "SN-X1-0001" },
          { productId: gift.id, price: 5000 },
        ],
      }),
    );
    expect(order.type).toBe("retail");
    expect(order.total).toBe(2 * 2490 + 12900 + 5000);
    const paid = ok(await call("POST", `/api/orders/${order.id}/payments`, tokens.cashier, { method: "card" }));
    expect(paid.status).toBe("paid");
    expect(onHand(tee.id, storeId)).toBe(before - 2);
    expect(ctx.db.get<any>("SELECT status FROM serial_numbers WHERE serial = 'SN-X1-0001'").status).toBe("sold");
    const code = paid.lines.find((l: any) => l.name === "Geschenkgutschein").gift_card_code;
    expect(code).toMatch(/^PAYR-/);

    // redeem the gift card partly
    const o2 = ok(await call("POST", "/api/orders", tokens.cashier, { lines: [{ productId: product("USB-C Ladekabel 1m").id }] }));
    const r = ok(await call("POST", `/api/orders/${o2.id}/payments`, tokens.cashier, { method: "gift_card", giftCardCode: code }));
    expect(r.status).toBe("paid");
    const card = ok(await call("GET", `/api/gift-cards/${code}`, tokens.cashier));
    expect(card.balance).toBe(5000 - 1490);
  });

  it("applies loyalty tier discounts and earns points", async () => {
    const lena = ctx.db.get<{ id: string; loyalty_points: number }>("SELECT id, loyalty_points FROM customers WHERE first_name = 'Lena'")!;
    const o = ok(await call("POST", "/api/orders", tokens.cashier, { customerId: lena.id, lines: [{ productId: product("Olivenöl 0,5l").id, quantity: 2 }] }));
    expect(o.total).toBe(Math.round(2380 * 0.95)); // gold tier 5 %
    const withPoints = ok(await call("POST", `/api/orders/${o.id}/loyalty`, tokens.cashier, { points: 100 }));
    expect(withPoints.total).toBe(Math.round(2380 * 0.95) - 500);
    ok(await call("POST", `/api/orders/${o.id}/payments`, tokens.cashier, { method: "cash" }));
    const after = ctx.db.get<{ loyalty_points: number }>("SELECT loyalty_points FROM customers WHERE id = ?", lena.id)!;
    expect(after.loyalty_points).toBe(lena.loyalty_points - 100 + Math.floor(Math.floor(withPoints.total / 100) * 1.5));
  });

  it("supports house accounts with credit limit", async () => {
    const agency = ctx.db.get<{ id: string }>("SELECT id FROM customers WHERE company = 'Agentur Blau GmbH'")!;
    const o = ok(await call("POST", "/api/orders", tokens.cashier, { customerId: agency.id, lines: [{ productId: product("USB-C Ladekabel 1m").id }] }));
    ok(await call("POST", `/api/orders/${o.id}/payments`, tokens.cashier, { method: "house_account" }));
    expect(ctx.db.get<{ account_balance: number }>("SELECT account_balance FROM customers WHERE id = ?", agency.id)!.account_balance).toBe(1490);
  });
});

describe("purchasing & inventory", () => {
  it("creates, sends and receives a purchase order with serials", async () => {
    const hp = product("Bluetooth Kopfhörer X1");
    const supplier = ctx.db.get<{ id: string }>("SELECT id FROM suppliers WHERE name = 'TechDistri GmbH'")!;
    const before = onHand(hp.id, storeId);
    const po = ok(await call("POST", "/api/purchase-orders", tokens.admin, { supplierId: supplier.id, locationId: storeId, lines: [{ productId: hp.id, quantity: 2, unitCost: 6000 }] }));
    expect(po.number).toMatch(/^PO-/);
    ok(await call("POST", `/api/purchase-orders/${po.id}/send`, tokens.admin));
    const missing = await call("POST", `/api/purchase-orders/${po.id}/receive`, tokens.admin, [{ lineId: po.lines[0].id, quantity: 2 }]);
    expect(missing.status).toBe(400);
    const received = ok(await call("POST", `/api/purchase-orders/${po.id}/receive`, tokens.admin, [{ lineId: po.lines[0].id, quantity: 2, serials: ["SN-X1-0100", "SN-X1-0101"] }]));
    expect(received.status).toBe("received");
    expect(onHand(hp.id, storeId)).toBe(before + 2);
  });

  it("suggests automatic reorders below the reorder point", async () => {
    const oil = product("Olivenöl 0,5l");
    ok(await call("POST", "/api/inventory/adjust", tokens.admin, { productId: oil.id, locationId: storeId, quantity: -onHand(oil.id, storeId) + 2 }));
    const low = ok(await call<any[]>("GET", `/api/inventory?location_id=${storeId}&low=true`, tokens.admin));
    expect(low.some((r) => r.product_id === oil.id)).toBe(true);
  });

  it("transfers stock between locations", async () => {
    const cable = product("USB-C Ladekabel 1m");
    const t = ok(await call("POST", "/api/transfers", tokens.admin, { fromLocationId: storeId, toLocationId: bistroId, lines: [{ productId: cable.id, quantity: 3 }] }));
    const before = onHand(cable.id, storeId);
    ok(await call("POST", `/api/transfers/${t.id}/send`, tokens.admin));
    ok(await call("POST", `/api/transfers/${t.id}/receive`, tokens.admin, []));
    expect(onHand(cable.id, storeId)).toBe(before - 3);
    expect(onHand(cable.id, bistroId)).toBe(3);
  });

  it("runs a stock count and books the variance", async () => {
    const cable = product("USB-C Ladekabel 1m");
    const count = ok(await call("POST", "/api/stock-counts", tokens.admin, { locationId: bistroId }));
    const withEntry = ok(await call("POST", `/api/stock-counts/${count.id}/entries`, tokens.admin, [{ productId: cable.id, counted: 2 }]));
    expect(withEntry.variance.totalValue).toBeLessThan(0);
    ok(await call("POST", `/api/stock-counts/${count.id}/complete`, tokens.admin));
    expect(onHand(cable.id, bistroId)).toBe(2);
  });

  it("generates a variant matrix", async () => {
    const parent = ok(await call("POST", "/api/products", tokens.admin, { name: "Hoodie", price: 4990, sku: "HD", vat_in_house: 1, vat_takeaway: 1, track_stock: true }));
    const variants = ok(await call<any[]>("POST", `/api/products/${parent.id}/variants`, tokens.admin, { attributes: { Größe: ["S", "M"], Farbe: ["Grau", "Blau"] }, priceDelta: { M: 200 }, generateBarcodes: true }));
    expect(variants).toHaveLength(4);
    expect(variants.find((v) => v.sku === "HD-M-BLAU").price).toBe(5190);
  });
});

describe("reservations, QR and online ordering", () => {
  it("books tables and blocks double bookings", async () => {
    const start = new Date(Date.now() + 2 * 86_400_000);
    start.setUTCHours(17, 0, 0, 0);
    const r = ok(await call("POST", "/api/reservations", tokens.server, { locationId: bistroId, name: "Familie Weber", partySize: 7, startsAt: start.toISOString() }));
    expect(r.table_ids).toHaveLength(1);
    expect(ctx.db.byId<{ seats: number }>("tables", r.table_ids[0])!.seats).toBe(8);
    const clash = await call("POST", "/api/reservations", tokens.server, { locationId: bistroId, name: "X", partySize: 2, startsAt: start.toISOString(), tableIds: r.table_ids });
    expect(clash.status).toBe(409);
    const day = start.toISOString().slice(0, 10);
    const slots = ok(await call<any[]>("GET", `/api/public/locations/${bistroId}/availability?date=${day}&party_size=2`));
    expect(slots.some((s) => s.available)).toBe(true);
    const online = ok(await call("POST", `/api/public/locations/${bistroId}/reservations`, undefined, { name: "Online Gast", phone: "0170 999999", partySize: 2, date: day, time: "19:00" }));
    expect(online.status).toBe("booked");
  });

  it("lets guests order via table QR code", async () => {
    const t = table("T10");
    const menu = ok(await call("GET", `/api/public/table/${t.qr_token}`));
    expect(menu.menu.products.some((p: any) => p.name === "Payrio Burger")).toBe(true);
    expect(menu.menu.products.some((p: any) => p.kind === "ingredient")).toBe(false);
    const order = ok(await call("POST", `/api/public/table/${t.qr_token}/order`, undefined, { lines: [{ productId: product("Apfelschorle 0,4l").id, quantity: 2 }] }));
    expect(order.total).toBe(840);
    expect(order.lines[0].status).toBe("sent");
    const again = ok(await call("POST", `/api/public/table/${t.qr_token}/order`, undefined, { lines: [{ productId: product("Espresso").id, quantity: 1 }] }));
    expect(again.id).toBe(order.id);
    expect((await call("GET", "/api/public/table/invalid")).status).toBe(404);
  });

  it("accepts online pickup orders", async () => {
    const o = ok(await call("POST", `/api/public/locations/${bistroId}/orders`, undefined, { type: "takeaway", name: "Max", phone: "0170 555555", lines: [{ productId: product("Gemüse-Curry").id, quantity: 1 }] }));
    expect(o.total).toBe(1390);
    expect(ctx.db.byId<{ source: string }>("orders", o.id)!.source).toBe("online");
  });
  it("books guest orders on a register and signs them with the TSE when paid", async () => {
    const o = ok(await call("POST", `/api/public/locations/${bistroId}/orders`, undefined, { type: "takeaway", name: "Erika", phone: "0170 444444", lines: [{ productId: product("Espresso").id, quantity: 1 }] }));
    const row = ctx.db.byId<{ register_id: string | null }>("orders", o.id)!;
    expect(row.register_id).toBeTruthy();
    const paid = ok(await call("POST", `/api/orders/${o.id}/payments`, tokens.server, { method: "card" }));
    expect(paid.status).toBe("paid");
    expect(paid.employee_id).toBeTruthy();
    const receipt = ok(await call("GET", `/api/orders/${o.id}/receipt`, tokens.server));
    expect(receipt.tse?.signature).toBeTruthy();
  });
});

describe("time clock", () => {
  it("clocks in, takes a break and clocks out", async () => {
    const clockIn = ok(await call("POST", "/api/timeclock", tokens.server, { action: "in" }));
    expect(clockIn.checklists.length).toBe(1); // check-in checklist started
    expect((await call("POST", "/api/timeclock", tokens.server, { action: "in" })).status).toBe(409);
    ok(await call("POST", "/api/timeclock", tokens.server, { action: "break_start" }));
    ok(await call("POST", "/api/timeclock", tokens.server, { action: "break_end" }));
    // check-out is blocked until the check-out checklist is done
    const blocked = await call("POST", "/api/timeclock", tokens.server, { action: "out" });
    expect(blocked.status).toBe(409);
    const runId = blocked.body.details.checklists[0].runId;
    const run = ok(await call("GET", `/api/task-runs/${runId}`, tokens.server));
    for (const it of run.items) ok(await call("POST", `/api/task-runs/${runId}/items/${it.id}`, tokens.server, { proof: it.proof === "none" ? null : "SS" }));
    const out = ok(await call("POST", "/api/timeclock", tokens.server, { action: "out", declaredTips: 1200 }));
    expect(out.clock_out).toBeTruthy();
    const sheet = ok(await call("GET", "/api/timeclock/sheet", tokens.manager));
    expect(sheet.entries.length).toBe(1);
  });
});

describe("closing & fiscal export", () => {
  it("records cash movements, closes the register and exports DSFinV-K", async () => {
    ok(await call("POST", "/api/registers/reg_bistro_1/cash", tokens.manager, { type: "deposit", amount: 10000, reason: "Wechselgeld" }));
    const x = ok(await call("GET", "/api/registers/reg_bistro_1/x-report", tokens.manager));
    expect(x.orderCount).toBeGreaterThan(0);
    const z = ok(await call("POST", "/api/registers/reg_bistro_1/close", tokens.manager, { countedCash: x.expectedCash }));
    expect(z.z_number).toBe(1);
    expect(z.difference).toBe(0);
    const x2 = ok(await call("GET", "/api/registers/reg_bistro_1/x-report", tokens.manager));
    expect(x2.orderCount).toBe(0);

    const today = new Date().toISOString().slice(0, 10);
    const files = ok(await call<Record<string, string>>("GET", `/api/fiscal/dsfinvk?from=${today}&to=${today}&format=json`, tokens.admin));
    expect(Object.keys(files)).toEqual(expect.arrayContaining(["transactions.csv", "lines.csv", "transactions_tse.csv", "cashpointclosing.csv", "businesscases.csv", "index.xml"]));
    expect(files["transactions_tse.csv"]).toContain("Bestellung-V1");
    expect(files["businesscases.csv"]).toContain('"TrinkgeldAN"');
    expect(files["businesscases.csv"]).toContain('"Einzahlung"');
    const zip = await app.inject({ method: "GET", url: `/api/fiscal/dsfinvk?from=${today}&to=${today}`, headers: { authorization: `Bearer ${tokens.admin}` } });
    expect(zip.headers["content-type"]).toBe("application/zip");
    expect(zip.rawPayload.subarray(0, 2).toString()).toBe("PK");
  });

  it("serves reports", async () => {
    const s = ok(await call("GET", "/api/reports/summary", tokens.admin));
    expect(s.orders).toBeGreaterThan(0);
    expect(s.gross).toBeGreaterThan(0);
    const csv = await call("GET", "/api/reports/products?format=csv", tokens.admin);
    expect(csv.raw.split("\n")[0]).toContain("name");
    for (const name of ["period", "categories", "employees", "payments", "types", "exceptions", "kitchen", "labour", "abc", "customers", "reservations", "inventory"]) {
      expect((await call("GET", `/api/reports/${name}`, tokens.admin)).status).toBe(200);
    }
  });
});

describe("offline replay", () => {
  it("returns the stored response for a repeated idempotency key", async () => {
    const payload = { lines: [{ productId: product("Espresso").id }] };
    const a = await call("POST", "/api/orders", tokens.server, payload, { "idempotency-key": "op-123" });
    const b = await call("POST", "/api/orders", tokens.server, payload, { "idempotency-key": "op-123" });
    expect(a.status).toBe(201);
    expect(b.body.id).toBe(a.body.id);
    expect(b.headers["idempotent-replay"]).toBe("true");
  });
});

describe("ZVT encoding", () => {
  it("encodes registration and authorisation APDUs", () => {
    expect(registrationApdu("000000").toString("hex")).toBe("060006000000860978");
    expect(authorizationApdu(1234).toString("hex")).toBe("06010a04000000001234490978");
  });
  it("parses frames and status information", () => {
    const status = Buffer.from("040f" + "0f" + "2700" + "04000000001234" + "0b000042" + "8a0a", "hex");
    const { frames, rest } = parseFrames(Buffer.concat([status, Buffer.from("060f00", "hex")]));
    expect(frames).toHaveLength(2);
    expect(rest.length).toBe(0);
    expect(parseStatusInfo(frames[0].data)).toMatchObject({ result: 0, amount: 1234, trace: "000042", cardType: 10 });
  });
});
