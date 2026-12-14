import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import type { FastifyInstance } from "fastify";
import { createHmac } from "node:crypto";
import { buildApp } from "../src/app.js";
import { createContext, Ctx, loadConfig } from "../src/context.js";
import { Db } from "../src/db/index.js";
import { seed } from "../src/seed.js";
import { saveIntegration } from "../src/integrations/config.js";
import { runDueJobs } from "../src/jobs.js";
import { deliverWebhooks } from "../src/services/webhooks.js";

let app: FastifyInstance;
let ctx: Ctx;
const tokens: Record<string, string> = {};
let bistroId: string;
let storeId: string;

async function call<T = any>(method: string, url: string, token?: string, payload?: unknown, headers: Record<string, string> = {}) {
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
const product = (name: string) => ctx.db.get<{ id: string; price: number }>("SELECT id, price FROM products WHERE name = ?", name)!;
const table = (name: string) => ctx.db.get<{ id: string; qr_token: string }>("SELECT id, qr_token FROM tables WHERE name = ?", name)!;
const onHand = (productId: string, locationId: string) => ctx.db.get<{ on_hand: number }>("SELECT on_hand FROM inventory_levels WHERE product_id = ? AND location_id = ?", productId, locationId)?.on_hand ?? 0;

const mocks: { mockRestore(): void }[] = [];

/** Polls an assertion until it passes (for fire-and-forget integration calls). */
async function waitFor(assertion: () => void, timeoutMs = 2000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      return assertion();
    } catch (e) {
      if (Date.now() > end) throw e;
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}

/** Replaces fetch for outgoing integration calls; returns the recorded requests. */
function mockFetch(handler: (url: string, init: RequestInit) => { status?: number; body: unknown; type?: string }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const spy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({ url, init: init ?? {} });
    const r = handler(url, init ?? {});
    const text = typeof r.body === "string" ? r.body : JSON.stringify(r.body);
    return new Response(text, { status: r.status ?? 200, headers: { "content-type": r.type ?? (typeof r.body === "string" ? "text/xml" : "application/json") } });
  }) as typeof fetch);
  mocks.push(spy);
  return calls;
}

beforeAll(async () => {
  ctx = createContext({ ...loadConfig({}), dbFile: ":memory:", publicBaseUrl: "https://pos.example" }, new Db(":memory:"));
  seed(ctx);
  app = await buildApp(ctx);
  bistroId = ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE name = 'Payrio Bistro'")!.id;
  storeId = ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE name = 'Payrio Store'")!.id;
  tokens.server = ok(await call("POST", "/api/auth/pin", undefined, { pin: "1111", registerId: "reg_bistro_1" })).token;
  tokens.cashier = ok(await call("POST", "/api/auth/pin", undefined, { pin: "4444", registerId: "reg_store_1" })).token;
  tokens.admin = ok(await call("POST", "/api/auth/login", undefined, { email: "admin@payrio.local", password: "payrio-admin" })).token;
});
afterAll(async () => {
  await app.close();
});
afterEach(() => {
  while (mocks.length) mocks.pop()!.mockRestore();
});

describe("public config", () => {
  it("exposes locale and payment methods without login", async () => {
    const cfg = ok(await call("GET", "/api/public/config"));
    expect(cfg.locale.country).toBeDefined();
    expect(cfg.payments).toHaveProperty("online");
  });
});

describe("split pay at the table", () => {
  it("lets two guests pay their own items and closes the bill", async () => {
    const t = table("3");
    ok(await call("POST", `/api/public/table/${t.qr_token}/order`, undefined, { lines: [{ productId: product("Wiener Schnitzel").id, quantity: 2 }, { productId: product("Cola 0,33l").id, quantity: 1 }] }));
    const bill = ok(await call("GET", `/api/public/table/${t.qr_token}/bill`)).order;
    const burger = bill.lines.find((l: { name: string }) => l.name === "Wiener Schnitzel");
    expect(bill.due).toBe(bill.total);

    const first = ok(await call("POST", `/api/public/table/${t.qr_token}/pay`, undefined, { split: { mode: "items", items: [{ lineId: burger.id, quantity: 1 }] }, tip: 150, payerName: "Anna" }));
    expect(first.amount).toBe(burger.total / 2);
    expect(first.checkoutUrl).toContain("/pay/simulate/");
    // the pending share is reserved: the same item cannot be paid twice
    expect((await call("POST", `/api/public/table/${t.qr_token}/pay`, undefined, { split: { mode: "items", items: [{ lineId: burger.id, quantity: 2 }] } })).status).toBe(409);
    ok(await call("POST", `/api/public/payments/${first.id}/simulate`, undefined, { result: "success" }));

    const rest = ok(await call("POST", `/api/public/table/${t.qr_token}/pay`, undefined, { split: { mode: "full" }, method: "crypto" }));
    ok(await call("POST", `/api/public/payments/${rest.id}/simulate`, undefined, { result: "success" }));
    const order = ctx.db.get<{ id: string; status: string; tip: number }>("SELECT * FROM orders WHERE table_id = ? ORDER BY opened_at DESC", t.id)!;
    expect(order.status).toBe("paid");
    expect(order.tip).toBe(150);
    const methods = ctx.db.all<{ method: string }>("SELECT method FROM payments WHERE order_id = ?", order.id).map((p) => p.method).sort();
    expect(methods).toEqual(["crypto", "online"]);
  });
});

describe("online payment providers", () => {
  it("confirms a Stripe checkout by signed webhook and rejects bad signatures", async () => {
    saveIntegration(ctx.db, "stripe", { secretKey: "sk_test_x", webhookSecret: "whsec_test" });
    const calls = mockFetch((url) => (url.includes("/v1/checkout/sessions") ? { body: { id: "cs_test_1", url: "https://checkout.stripe.com/c/cs_test_1" } } : { status: 404, body: {} }));
    const order = ok(await call("POST", "/api/orders", tokens.cashier, { locationId: storeId, registerId: "reg_store_1" }));
    ok(await call("POST", `/api/orders/${order.id}/lines`, tokens.cashier, [{ productId: product("USB-C Ladekabel 1m").id }]));
    const p = ok(await call("POST", `/api/orders/${order.id}/online-payments`, tokens.cashier, { method: "online" }));
    expect(p.checkout_url).toBe("https://checkout.stripe.com/c/cs_test_1");
    expect(String(calls[0].init.body)).toContain(`client_reference_id=${p.id}`);

    const payload = JSON.stringify({ type: "checkout.session.completed", data: { object: { id: "cs_test_1", payment_status: "paid", client_reference_id: p.id } } });
    const t = Math.floor(Date.now() / 1000);
    const sig = createHmac("sha256", "whsec_test").update(`${t}.${payload}`).digest("hex");
    expect((await call("POST", "/api/webhooks/payments/stripe", undefined, payload, { "content-type": "application/json", "stripe-signature": `t=${t},v1=deadbeef` })).status).toBe(400);
    ok(await call("POST", "/api/webhooks/payments/stripe", undefined, payload, { "content-type": "application/json", "stripe-signature": `t=${t},v1=${sig}` }));
    expect(ctx.db.byId<{ status: string }>("orders", order.id)!.status).toBe("paid");
    // replays are idempotent
    ok(await call("POST", "/api/webhooks/payments/stripe", undefined, payload, { "content-type": "application/json", "stripe-signature": `t=${t},v1=${sig}` }));
    expect(ctx.db.all("SELECT * FROM payments WHERE order_id = ?", order.id)).toHaveLength(1);
    saveIntegration(ctx.db, "stripe", {});
  });

  it("creates BTCPay invoices for crypto payments", async () => {
    saveIntegration(ctx.db, "btcpay", { url: "https://btcpay.example", storeId: "store1", apiKey: "key", webhookSecret: "btcsecret" });
    mockFetch(() => ({ body: { id: "inv_1", checkoutLink: "https://btcpay.example/i/inv_1" } }));
    const order = ok(await call("POST", "/api/orders", tokens.cashier, { locationId: storeId, registerId: "reg_store_1" }));
    ok(await call("POST", `/api/orders/${order.id}/lines`, tokens.cashier, [{ productId: product("Olivenöl 0,5l").id }]));
    const p = ok(await call("POST", `/api/orders/${order.id}/online-payments`, tokens.cashier, { method: "crypto" }));
    expect(p.provider).toBe("btcpay");
    const payload = JSON.stringify({ type: "InvoiceSettled", invoiceId: "inv_1" });
    const sig = `sha256=${createHmac("sha256", "btcsecret").update(payload).digest("hex")}`;
    ok(await call("POST", "/api/webhooks/payments/btcpay", undefined, payload, { "content-type": "application/json", "btcpay-sig": sig }));
    expect(ctx.db.get<{ method: string; provider: string }>("SELECT method, provider FROM payments WHERE order_id = ?", order.id)).toMatchObject({ method: "crypto", provider: "btcpay" });
    saveIntegration(ctx.db, "btcpay", {});
  });
});

describe("delivery platforms", () => {
  it("imports a Wolt order, accepts it, books the payment and reports ready from the kitchen", async () => {
    const conn = ok(await call("POST", "/api/delivery/connections", tokens.admin, { location_id: bistroId, platform: "wolt", external_store_id: "venue-1", credentials: { apiToken: "tok", webhookSecret: "wsec" } }));
    expect(conn.credentials.webhookSecret).toBe("••••wsec");
    const burger = product("Payrio Burger");
    const woltOrder = {
      id: "wolt-o-1", order_number: "ABC1", consumer_name: "Max", consumer_phone_number: "+4930123", basket_price: { total: { amount: 1490, currency: "EUR" } },
      delivery: { type: "homedelivery", location: { formatted_address: "Torstraße 5, Berlin" } },
      items: [{ id: "i1", count: 1, pos_id: burger.id, name: "Payrio Burger", item_price: { unit_price: { amount: 1490, currency: "EUR" } }, options: [] }],
    };
    const calls = mockFetch((url) => (url.endsWith("/v2/orders/wolt-o-1") ? { body: woltOrder } : { body: {} }));
    const payload = JSON.stringify({ id: "n1", type: "order.notification", order: { id: "wolt-o-1", venue_id: "venue-1", status: "CREATED" }, created_at: new Date().toISOString() });
    const url = `/api/webhooks/delivery/wolt/${conn.id}`;
    expect((await call("POST", url, undefined, payload, { "content-type": "application/json", "wolt-signature": "bad" })).status).toBe(401);
    ok(await call("POST", url, undefined, payload, { "content-type": "application/json", "wolt-signature": createHmac("sha256", "wsec").update(payload).digest("hex") }));

    const d = ctx.db.get<{ order_id: string; status: string }>("SELECT * FROM delivery_orders WHERE external_id = 'wolt-o-1'")!;
    expect(d.status).toBe("accepted");
    expect(calls.some((c) => c.url.endsWith("/orders/wolt-o-1/accept") && c.init.method === "PUT")).toBe(true);
    const o = ctx.db.byId<{ source: string; status: string; total: number }>("orders", d.order_id)!;
    expect(o).toMatchObject({ source: "wolt", status: "paid", total: 1490 });

    // kitchen bumps the ticket -> platform is told the order is ready
    const ticket = ctx.db.get<{ id: string }>("SELECT id FROM kitchen_tickets WHERE order_id = ?", d.order_id)!;
    ok(await call("POST", `/api/kitchen/tickets/${ticket.id}/status`, tokens.admin, { status: "ready" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/orders/wolt-o-1/ready"))).toBe(true));

    // duplicate webhook does not create a second order
    ok(await call("POST", url, undefined, payload, { "content-type": "application/json", "wolt-signature": createHmac("sha256", "wsec").update(payload).digest("hex") }));
    expect(ctx.db.all("SELECT * FROM orders WHERE source = 'wolt'")).toHaveLength(1);
  });

  it("pushes sold-out products to connected platforms", async () => {
    const calls = mockFetch(() => ({ body: {} }));
    const curry = product("Gemüse-Curry");
    ok(await call("POST", `/api/products/${curry.id}/sold-out`, tokens.admin, { soldOut: true }));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/venues/venue-1/items") && String(c.init.body).includes(curry.id))).toBe(true));
  });
});

describe("RS.ge waybills", () => {
  it("imports incoming waybills and books them as goods receipt", async () => {
    saveIntegration(ctx.db, "rsge", { su: "123456789:user", sp: "pw", locationId: storeId, pollDays: 3 });
    const oil = ctx.db.get<{ id: string; barcode: string }>("SELECT id, barcode FROM products WHERE sku = 'OIL-05'")!;
    const before = onHand(oil.id, storeId);
    const env = (method: string, inner: string) => `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${method}Response xmlns="http://tempuri.org/"><${method}Result>${inner}</${method}Result></${method}Response></soap:Body></soap:Envelope>`;
    const calls = mockFetch((_url, init) => {
      const b = String(init.body);
      if (b.includes("<get_buyer_waybills")) return { body: env("get_buyer_waybills", `<WAYBILL_LIST><WAYBILL><ID>9001</ID><TYPE>2</TYPE><SELLER_TIN>400000000</SELLER_TIN><SELLER_NAME>Supplier LLC</SELLER_NAME><FULL_AMOUNT>120.00</FULL_AMOUNT><STATUS>1</STATUS></WAYBILL></WAYBILL_LIST>`) };
      if (b.includes("<get_waybill")) return { body: env("get_waybill", `<WAYBILL><ID>9001</ID><TYPE>2</TYPE><STATUS>1</STATUS><SELLER_NAME>Supplier LLC</SELLER_NAME><FULL_AMOUNT>120.00</FULL_AMOUNT><GOODS_LIST><GOODS><W_NAME>Olive oil</W_NAME><BAR_CODE>${oil.barcode}</BAR_CODE><QUANTITY>12</QUANTITY><PRICE>10.00</PRICE></GOODS></GOODS_LIST></WAYBILL>`) };
      if (b.includes("<confirm_waybill")) return { body: env("confirm_waybill", "1") };
      return { status: 500, body: "" };
    });
    const sync = ok(await call("POST", "/api/waybills/sync", tokens.admin, {}));
    expect(sync.fetched).toBeGreaterThan(0);
    expect(calls[0].init.headers).toMatchObject({ soapaction: '"http://tempuri.org/get_buyer_waybills"' });
    const wb = ok(await call("GET", "/api/waybills?direction=in", tokens.admin))[0];
    expect(wb.lines[0]).toMatchObject({ productId: oil.id, quantity: 12, price: 1000 });
    ok(await call("POST", `/api/waybills/${wb.id}/confirm`, tokens.admin, {}));
    expect(onHand(oil.id, storeId)).toBe(before + 12);
    expect((await call("POST", `/api/waybills/${wb.id}/confirm`, tokens.admin, {})).status).toBe(409);
    saveIntegration(ctx.db, "rsge", {});
  });

  it("skips the TSE and uses GEL when the country is Georgia", async () => {
    ok(await call("PUT", "/api/integrations/locale", tokens.admin, { country: "GE", currency: "GEL", language: "en" }));
    const order = ok(await call("POST", "/api/orders", tokens.cashier, { locationId: storeId, registerId: "reg_store_1" }));
    ok(await call("POST", `/api/orders/${order.id}/lines`, tokens.cashier, [{ productId: product("USB-C Ladekabel 1m").id }]));
    const paid = ok(await call("POST", `/api/orders/${order.id}/payments`, tokens.cashier, { method: "cash", tendered: 2000 }));
    expect(paid.status).toBe("paid");
    expect(paid.fiscal).toHaveLength(0);
    expect(paid.taxes[0].tax).toBe(Math.round(1490 - 1490 / 1.18));
    expect(ok(await call("GET", "/api/config", tokens.cashier)).locale.currency).toBe("GEL");
    ok(await call("PUT", "/api/integrations/locale", tokens.admin, { country: "DE", currency: "EUR", language: "de" }));
  });
});

describe("storefront (own web shop)", () => {
  it("sells online: catalogue, cart, checkout, payment, shipment", async () => {
    const list = ok(await call("GET", "/api/storefront/products?q=Oliven"));
    expect(list.products[0]).toMatchObject({ name: "Olivenöl 0,5l", available: true });
    const headphones = list.products[0];
    expect(ok(await call("GET", `/api/storefront/products/${headphones.slug}`)).id).toBe(headphones.id);

    const reg = ok(await call("POST", "/api/storefront/customers/register", undefined, { email: "shopper@example.com", password: "secret-pass", firstName: "Sam" }));
    expect((await call("GET", "/api/orders", reg.token)).status).toBe(401); // customer tokens are not staff tokens
    const cart = ok(await call("POST", "/api/storefront/carts", undefined, { items: [{ productId: headphones.id, quantity: 5 }], email: "shopper@example.com" }));
    expect(cart.subtotal).toBe(5950);
    const rates = ok(await call("GET", `/api/storefront/carts/${cart.id}/shipping-rates`));
    expect(rates[0].price).toBe(0); // free shipping above 50 EUR
    const before = onHand(headphones.id, storeId);
    const co = ok(await call("POST", "/api/storefront/checkout", reg.token, { cartId: cart.id, fulfillment: "shipping", email: "shopper@example.com", name: "Sam Shopper", address: { street: "Weg 1", zip: "10115", city: "Berlin" }, returnUrl: "https://shop.example/done" }));
    ok(await call("POST", `/api/public/payments/${co.paymentId}/simulate`, undefined, { result: "success" }));
    const status = ok(await call("GET", `/api/storefront/orders/${co.orderId}?email=shopper@example.com`));
    expect(status.status).toBe("paid");
    expect(onHand(headphones.id, storeId)).toBe(before - 5);
    const shipment = ok(await call("GET", "/api/shipments", tokens.admin)).find((s: { order_id: string }) => s.order_id === co.orderId);
    ok(await call("POST", `/api/shipments/${shipment.id}/ship`, tokens.admin, { carrier: "DHL", trackingNumber: "00340434" }));
    const me = ok(await call("GET", "/api/storefront/customers/me", undefined, undefined, { authorization: `Bearer ${reg.token}` }));
    expect(me.orders[0].id).toBe(co.orderId);
    expect(ok(await call("GET", "/api/storefront/sitemap.xml")).toString()).toContain(headphones.slug);
  });
});

describe("retail workflows", () => {
  it("converts a quote into an order with the quoted price", async () => {
    const cable = product("USB-C Ladekabel 1m");
    const q = ok(await call("POST", "/api/quotes", tokens.cashier, { locationId: storeId, lines: [{ productId: cable.id, quantity: 10, unitPrice: 1200 }] }));
    expect(q.total).toBe(12000);
    const order = ok(await call("POST", `/api/quotes/${q.id}/convert`, tokens.cashier, {}));
    expect(order.total).toBe(12000);
  });

  it("runs a repair order from intake to checkout", async () => {
    const s = ok(await call("POST", "/api/service-orders", tokens.cashier, { locationId: storeId, itemDescription: "Kopfhörer X1", problem: "Akku lädt nicht" }));
    ok(await call("PUT", `/api/service-orders/${s.id}`, tokens.cashier, { status: "ready", lines: [{ description: "Akkutausch", quantity: 1, unitPrice: 3900 }] }));
    const order = ok(await call("POST", `/api/service-orders/${s.id}/checkout`, tokens.cashier, {}));
    expect(order.total).toBe(3900);
  });

  it("prints barcode labels and returns goods to the supplier", async () => {
    const hp = ctx.db.get<{ id: string }>("SELECT id FROM products WHERE sku = 'BT-X1'")!;
    const html = await call("GET", `/api/labels?ids=${hp.id}&copies=2`, tokens.admin);
    expect(html.raw.match(/<svg/g)).toHaveLength(2);
    const cable = product("USB-C Ladekabel 1m");
    const supplier = ctx.db.get<{ id: string }>("SELECT id FROM suppliers LIMIT 1")!;
    const before = onHand(cable.id, storeId);
    const r = ok(await call("POST", "/api/supplier-returns", tokens.admin, { supplierId: supplier.id, locationId: storeId, reason: "defekt", lines: [{ productId: cable.id, quantity: 2 }] }));
    ok(await call("POST", `/api/supplier-returns/${r.id}/send`, tokens.admin, {}));
    expect(onHand(cable.id, storeId)).toBe(before - 2);
  });
});

describe("hospitality extras", () => {
  it("answers Reserve with Google booking calls", async () => {
    saveIntegration(ctx.db, "google_reserve", { partnerId: "p1", username: "google", password: "pw" });
    const auth = { authorization: `Basic ${Buffer.from("google:pw").toString("base64")}`, "content-type": "application/json" };
    expect((await call("GET", "/api/google-reserve/v3/HealthCheck")).status).toBe(401);
    const start = Math.floor(new Date(Date.now() + 3 * 86_400_000).setUTCHours(17, 0, 0, 0) / 1000);
    const slot = { merchant_id: bistroId, service_id: "table", start_sec: start, duration_sec: 7200, resources: { party_size: 2 } };
    const avail = ok(await call("POST", "/api/google-reserve/v3/BatchAvailabilityLookup", undefined, { merchant_id: bistroId, slot_time: [{ service_id: "table", start_sec: start, duration_sec: 7200, resource_ids: { party_size: 2 } }] }, auth));
    expect(avail.slot_time_availability[0].available).toBe(true);
    const created = ok(await call("POST", "/api/google-reserve/v3/CreateBooking", undefined, { slot, user_information: { user_id: "g-1", given_name: "Eva", family_name: "Klein", telephone: "+49301" }, idempotency_token: "tok-1" }, auth));
    expect(created.booking.status).toBe("CONFIRMED");
    const again = ok(await call("POST", "/api/google-reserve/v3/CreateBooking", undefined, { slot, user_information: { user_id: "g-1" }, idempotency_token: "tok-1" }, auth));
    expect(again.booking.booking_id).toBe(created.booking.booking_id);
    const cancelled = ok(await call("POST", "/api/google-reserve/v3/UpdateBooking", undefined, { booking: { booking_id: created.booking.booking_id, status: "CANCELED" } }, auth));
    expect(cancelled.booking.status).toBe("CANCELED");
  });

  it("enforces table pacing for online bookings", async () => {
    ctx.db.run("UPDATE locations SET pacing_covers = 4 WHERE id = ?", bistroId);
    const date = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    ok(await call("POST", `/api/public/locations/${bistroId}/reservations`, undefined, { name: "A", phone: "0301234567", partySize: 4, date, time: "19:00" }));
    expect((await call("POST", `/api/public/locations/${bistroId}/reservations`, undefined, { name: "B", phone: "0301234568", partySize: 2, date, time: "19:00" })).status).toBe(409);
    ctx.db.run("UPDATE locations SET pacing_covers = 0 WHERE id = ?", bistroId);
  });

  it("completes a checklist only with the required proof", async () => {
    const list = ok(await call("POST", "/api/task-lists", tokens.admin, { location_id: bistroId, name: "Öffnung", items: [{ id: "a", text: "Kühlschrank Temperatur", proof: "number" }, { id: "b", text: "Licht an", proof: "none" }] }));
    const run = ok(await call("POST", `/api/task-lists/${list.id}/start`, tokens.server, {}));
    expect((await call("POST", `/api/task-runs/${run.id}/items/a`, tokens.server, {})).status).toBe(400);
    ok(await call("POST", `/api/task-runs/${run.id}/items/a`, tokens.server, { proof: 4.5 }));
    const done = ok(await call("POST", `/api/task-runs/${run.id}/items/b`, tokens.server, {}));
    expect(done.status).toBe("done");
  });
});

describe("messaging, marketing, reports, accounting, API", () => {
  it("queues e-mail receipts and logs them without SMTP", async () => {
    const paid = ctx.db.get<{ id: string }>("SELECT id FROM orders WHERE status = 'paid' AND refund_of IS NULL LIMIT 1")!;
    ok(await call("POST", `/api/orders/${paid.id}/send-receipt`, tokens.cashier, { email: "guest@example.com", gift: true }));
    await runDueJobs(ctx);
    const m = ctx.db.get<{ status: string; body: string }>("SELECT * FROM messages_outbox WHERE purpose = 'gift_receipt'")!;
    expect(m.status).toBe("logged");
    expect(m.body).toContain("GESCHENKBELEG");
    expect(m.body).not.toContain("SUMME"); // no prices on gift receipts
    expect(m.body).not.toContain("€");
  });

  it("sends a campaign only to opted-in customers in the segment", async () => {
    const seg = ok(await call("POST", "/api/segments", tokens.admin, { name: "Stammgäste", rules: { minVisits: 5 } }));
    const camp = ok(await call("POST", "/api/campaigns", tokens.admin, { name: "Herbst", channel: "email", segment_id: seg.id, subject: "Hallo {{first_name}}", body: "Neue Karte!" }));
    const res = ok(await call("POST", `/api/campaigns/${camp.id}/send`, tokens.admin, {}));
    expect(res.sent).toBe(1);
    expect(ctx.db.get<{ subject: string }>("SELECT subject FROM messages_outbox WHERE purpose = 'campaign'")!.subject).toBe("Hallo Julia");
  });

  it("exports XLSX, drilldown and DATEV", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const xlsx = await app.inject({ method: "GET", url: `/api/reports/products/export?from=${today}&format=xlsx`, headers: { authorization: `Bearer ${tokens.admin}` } });
    expect(xlsx.statusCode).toBe(200);
    expect(xlsx.rawPayload.subarray(0, 2).toString()).toBe("PK");
    const preset = await call("GET", `/api/reports/products/export?range=this_month&format=csv`, tokens.admin);
    expect(preset.status).toBe(200);
    expect(preset.headers["content-type"]).toContain("text/csv");
    const drill = ok(await call("GET", `/api/reports/drilldown?from=${today}&dimension=channel&value=wolt`, tokens.admin));
    expect(drill.length).toBe(1);
    const datev = await call("GET", `/api/accounting/datev?from=${today}`, tokens.admin);
    expect(datev.raw.startsWith('"EXTF";700;21;"Buchungsstapel"')).toBe(true);
    expect(datev.raw).toContain("8400");
  });

  it("serves the public API with keys and queues outgoing webhooks", async () => {
    const key = ok(await call("POST", "/api/api-keys", tokens.admin, { name: "Shop backend", permissions: ["products.read", "orders.write"], locationId: storeId }));
    expect((await call("GET", "/api/v1/products")).status).toBe(401);
    expect(ok(await call("GET", "/api/v1/products", key.key)).length).toBeGreaterThan(5);
    expect((await call("GET", "/api/v1/customers", key.key)).status).toBe(403);
    ok(await call("POST", "/api/webhook-endpoints", tokens.admin, { url: "https://hooks.example/payrio", events: ["order.paid"] }));
    const order = ok(await call("POST", "/api/v1/orders", key.key, { externalId: "ext-1", lines: [{ sku: "USBC-1M", quantity: 1 }], paid: true }));
    expect(order).toMatchObject({ status: "paid", source: "api" });
    const delivery = ctx.db.get<{ event: string; payload: { data: { id: string } } }>("SELECT * FROM webhook_deliveries ORDER BY created_at DESC LIMIT 1")!;
    expect(delivery.event).toBe("order.paid");
    expect(delivery.payload.data.id).toBe(order.id);
    const calls = mockFetch(() => ({ body: {} }));
    await deliverWebhooks(ctx);
    const sent = calls.find((c) => c.url === "https://hooks.example/payrio")!;
    expect((sent.init.headers as Record<string, string>)["payrio-signature"]).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
  });
});
