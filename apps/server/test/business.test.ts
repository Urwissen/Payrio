import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import type { FastifyInstance } from "fastify";
import { deflateSync } from "node:zlib";
import { buildApp } from "../src/app.js";
import { createContext, Ctx, loadConfig } from "../src/context.js";
import { Db } from "../src/db/index.js";
import { seed } from "../src/seed.js";
import { saveIntegration } from "../src/integrations/config.js";
import { extractXmlFromPdf, parseEInvoiceXml } from "../src/integrations/einvoice-import.js";
import { moveStock } from "../src/services/inventory.js";
import { StripeTerminal, SumUpTerminal } from "../src/services/terminal.js";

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
  return { status: res.statusCode, body: body as T, raw: res.body, headers: res.headers };
}
const ok = <T>(r: { status: number; body: T }) => {
  if (r.status >= 300) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
};
const product = (name: string) => ctx.db.get<{ id: string; price: number }>("SELECT id, price FROM products WHERE name = ?", name)!;
const onHand = (productId: string) => ctx.db.get<{ on_hand: number }>("SELECT on_hand FROM inventory_levels WHERE product_id = ? AND location_id = ?", productId, bistroId)?.on_hand ?? 0;

const mocks: { mockRestore(): void }[] = [];
afterEach(() => {
  while (mocks.length) mocks.pop()!.mockRestore();
});
function mockFetch(handler: (url: string, init: RequestInit) => { status?: number; body: unknown }) {
  const calls: { url: string; init: RequestInit }[] = [];
  mocks.push(
    spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ url, init: init ?? {} });
      const r = handler(url, init ?? {});
      return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch),
  );
  return calls;
}

beforeAll(async () => {
  ctx = createContext({ ...loadConfig({}), dbFile: ":memory:", publicBaseUrl: "https://pos.example" }, new Db(":memory:"));
  seed(ctx);
  app = await buildApp(ctx);
  bistroId = ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE name = 'Payrio Bistro'")!.id;
  tokens.server = ok(await call("POST", "/api/auth/pin", undefined, { pin: "1111", registerId: "reg_bistro_1" })).token;
  tokens.manager = ok(await call("POST", "/api/auth/pin", undefined, { pin: "2222", registerId: "reg_bistro_1" })).token;
  tokens.admin = ok(await call("POST", "/api/auth/login", undefined, { email: "admin@payrio.local", password: "payrio-admin" })).token;
});
afterAll(async () => {
  await app.close();
});

describe("bar tabs with card pre-authorisation", () => {
  it("opens a tab, warns over the limit and captures total plus tip", async () => {
    const tab = ok(await call("POST", "/api/tabs", tokens.server, { locationId: bistroId, name: "Anna (Theke)", limit: 5000 }));
    expect(tab.preauth.status).toBe("authorized");
    expect(tab.preauth.card_last4).toBe("4242");
    const orderId = tab.order.id;
    ok(await call("POST", `/api/orders/${orderId}/lines`, tokens.server, [{ productId: product("Gin Tonic").id, quantity: 6, ageVerified: true }]));
    const detail = ok(await call("GET", `/api/tabs/${orderId}`, tokens.server));
    expect(detail.overLimit).toBe(true);
    expect(ok(await call("GET", `/api/tabs?locationId=${bistroId}`, tokens.server)).some((t: any) => t.order_id === orderId)).toBe(true);
    const paid = ok(await call("POST", `/api/tabs/${orderId}/close`, tokens.server, { tip: 300 }));
    expect(paid.status).toBe("paid");
    expect(paid.payments[0]).toMatchObject({ method: "card", amount: 5700, tip: 300, card_last4: "4242" });
    const pre = ctx.db.get<{ status: string; captured_amount: number }>("SELECT * FROM card_preauths WHERE order_id = ?", orderId)!;
    expect(pre).toMatchObject({ status: "captured", captured_amount: 6000 });
  });

  it("releases the card when the guest pays another way", async () => {
    const tab = ok(await call("POST", "/api/tabs", tokens.server, { locationId: bistroId, name: "Ben", limit: 3000 }));
    const released = ok(await call("POST", `/api/tabs/${tab.order.id}/release`, tokens.server));
    expect(released.preauth.status).toBe("released");
    expect((await call("POST", `/api/tabs/${tab.order.id}/close`, tokens.server, {})).status).toBe(404);
  });
});

describe("deposits and youth protection", () => {
  it("adds the deposit automatically, keeps it out of discounts and books Leergut", async () => {
    const o = ok(await call("POST", "/api/orders", tokens.server, { type: "takeaway", lines: [{ productId: product("Limonade 0,33l Flasche").id, quantity: 3 }] }));
    const dep = o.lines.find((l: any) => l.line_kind === "deposit");
    expect(dep).toMatchObject({ quantity: 3, unit_price: 8, total: 24 });
    const changed = ok(await call("PATCH", `/api/orders/${o.id}/lines/${o.lines[0].id}`, tokens.server, { quantity: 2 }));
    expect(changed.lines.find((l: any) => l.line_kind === "deposit").quantity).toBe(2);
    const withReturn = ok(await call("POST", `/api/orders/${o.id}/deposit-returns`, tokens.server, { productId: dep.product_id, quantity: 5 }));
    expect(withReturn.total).toBe(2 * 380 + 2 * 8 - 5 * 8);
    expect(withReturn.lines.at(-1)).toMatchObject({ line_kind: "deposit_return", total: -40 });
  });

  it("pays out empties when an order only holds returns", async () => {
    const o = ok(await call("POST", "/api/orders", tokens.server, { type: "takeaway" }));
    const items = ok(await call("GET", "/api/deposit-items", tokens.server));
    const crate = items.find((i: any) => i.name === "Pfand Bierkasten");
    const r = ok(await call("POST", `/api/orders/${o.id}/deposit-returns`, tokens.server, { productId: crate.id, quantity: 2 }));
    expect(r.total).toBe(-300);
    const paid = ok(await call("POST", `/api/orders/${o.id}/payments`, tokens.server, { method: "cash", amount: -300 }));
    expect(paid.status).toBe("paid");
  });

  it("requires an age check for age-restricted products", async () => {
    const o = ok(await call("POST", "/api/orders", tokens.server, { type: "takeaway" }));
    const denied = await call("POST", `/api/orders/${o.id}/lines`, tokens.server, [{ productId: product("Helles 0,5l Flasche").id }]);
    expect(denied.status).toBe(409);
    expect(denied.body.details).toMatchObject({ code: "age_check_required", minAge: 16 });
    const okLine = ok(await call("POST", `/api/orders/${o.id}/lines`, tokens.server, [{ productId: product("Helles 0,5l Flasche").id, ageVerified: true }]));
    expect(okLine.lines[0].age_verified).toBe(true);
    expect(okLine.lines.some((l: any) => l.line_kind === "deposit")).toBe(true);
  });
});

describe("invoices and e-invoices", () => {
  let invoiceId: string;
  it("invoices a paid company dinner with XRechnung XML that matches the receipt", async () => {
    const agency = ctx.db.get<{ id: string }>("SELECT id FROM customers WHERE company = 'Eventagentur Nord GmbH'")!;
    const o = ok(await call("POST", "/api/orders", tokens.server, { customerId: agency.id, lines: [{ productId: product("Wiener Schnitzel").id, quantity: 3 }, { productId: product("Hauswein rot 0,2l").id, quantity: 3 }, { productId: product("Espresso").id, quantity: 3 }] }));
    // group price for espresso
    expect(o.lines.find((l: any) => l.name === "Espresso").unit_price).toBe(220);
    ok(await call("POST", `/api/orders/${o.id}/payments`, tokens.server, { method: "card" }));
    const paidOrder = ok(await call("GET", `/api/orders/${o.id}`, tokens.server));
    const inv = ok(await call("POST", `/api/orders/${o.id}/invoice`, tokens.server, {}));
    invoiceId = inv.id;
    expect(inv.number).toMatch(/^RE-\d{4}-00001$/);
    expect(inv.gross).toBe(paidOrder.total);
    expect(inv.status).toBe("paid");
    expect(inv.buyer_reference).toBe("PO-2026-118");
    expect((await call("POST", `/api/orders/${o.id}/invoice`, tokens.server, {})).status).toBe(409);
    const full = ok(await call("GET", `/api/invoices/${inv.id}`, tokens.server));
    expect(full.warnings).toEqual([]);
    const xml = await call("GET", `/api/invoices/${inv.id}/xml`, tokens.server);
    expect(xml.headers["content-type"]).toContain("application/xml");
    const parsed = parseEInvoiceXml(xml.raw);
    expect(parsed.documentNumber).toBe(inv.number);
    expect(parsed.supplierVatId).toBe("DE123456789");
    expect(Math.round(parsed.totalGross! * 100)).toBe(paidOrder.total);
    expect(parsed.lines).toHaveLength(3);
    const html = await call("GET", `/api/invoices/${inv.id}/html`, tokens.server);
    expect(html.raw).toContain("Rechnung " + inv.number);
  });

  it("issues manual invoices, sends them with XML and credits them", async () => {
    const agency = ctx.db.get<{ id: string }>("SELECT id FROM customers WHERE company = 'Eventagentur Nord GmbH'")!;
    const inv = ok(await call("POST", "/api/invoices", tokens.server, { locationId: bistroId, customerId: agency.id, lines: [{ name: "Fingerfood-Buffet", quantity: 40, unitPrice: 2490, vatId: 2 }, { name: "Getränkepauschale", quantity: 40, unitPrice: 1500, vatId: 1 }] }));
    expect(inv.status).toBe("issued");
    expect(inv.gross).toBe(40 * 2490 + 40 * 1500);
    expect(inv.due_date).not.toBeNull();
    ok(await call("POST", `/api/invoices/${inv.id}/send`, tokens.server, {}));
    const mail = ctx.db.get<{ recipient: string; attachments: { filename: string }[] }>("SELECT * FROM messages_outbox WHERE purpose = 'invoice' AND reference_id = ?", inv.id)!;
    expect(mail.recipient).toBe("buchhaltung@eventagentur-nord.example");
    expect(mail.attachments[0].filename).toBe(`${inv.number}.xml`);
    const credit = ok(await call("POST", `/api/invoices/${inv.id}/credit`, tokens.server, { reason: "Event abgesagt" }));
    expect(credit).toMatchObject({ kind: "credit_note", gross: -inv.gross });
    const xml = (await call("GET", `/api/invoices/${credit.id}/xml`, tokens.server)).raw;
    expect(xml).toContain("<ram:TypeCode>381</ram:TypeCode>");
    expect(ok(await call("GET", `/api/invoices/${inv.id}`, tokens.server)).status).toBe("cancelled");
    const list = ok(await call("GET", "/api/invoices", tokens.server));
    expect(list.length).toBeGreaterThanOrEqual(3);
    expect(invoiceId).toBeTruthy();
  });

  it("imports supplier e-invoices (CII, UBL, ZUGFeRD PDF) without AI", async () => {
    const cii = (await call("GET", `/api/invoices/${invoiceId}/xml`, tokens.server)).raw;
    const imp = ok(await call("POST", "/api/document-imports", tokens.admin, { fileName: "rechnung.xml", mediaType: "application/xml", base64: Buffer.from(cii).toString("base64") }));
    expect(imp.status).toBe("extracted");
    expect(imp.extracted.documentNumber).toMatch(/^RE-/);
    const ubl = `<?xml version="1.0"?><Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
      <cbc:ID>INV-9</cbc:ID><cbc:IssueDate>2026-12-01</cbc:IssueDate><cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
      <cac:AccountingSupplierParty><cac:Party><cac:PartyName><cbc:Name>Metro</cbc:Name></cac:PartyName><cac:PartyTaxScheme><cbc:CompanyID>DE999</cbc:CompanyID></cac:PartyTaxScheme></cac:Party></cac:AccountingSupplierParty>
      <cac:LegalMonetaryTotal><cbc:TaxExclusiveAmount currencyID="EUR">20.00</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="EUR">21.40</cbc:TaxInclusiveAmount></cac:LegalMonetaryTotal>
      <cac:InvoiceLine><cbc:ID>1</cbc:ID><cbc:InvoicedQuantity unitCode="LTR">10</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="EUR">20.00</cbc:LineExtensionAmount>
      <cac:Item><cbc:Name>Frischmilch 1l</cbc:Name><cac:SellersItemIdentification><cbc:ID>M-1</cbc:ID></cac:SellersItemIdentification><cac:ClassifiedTaxCategory><cbc:Percent>7</cbc:Percent></cac:ClassifiedTaxCategory></cac:Item>
      <cac:Price><cbc:PriceAmount currencyID="EUR">2.00</cbc:PriceAmount></cac:Price></cac:InvoiceLine></Invoice>`;
    const u = parseEInvoiceXml(ubl);
    expect(u).toMatchObject({ supplierName: "Metro", supplierVatId: "DE999", documentNumber: "INV-9", totalGross: 21.4 });
    expect(u.lines[0]).toMatchObject({ description: "Frischmilch 1l", quantity: 10, unit: "LTR", unitPriceNet: 2, vatPercent: 7, supplierSku: "M-1" });
    const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /EmbeddedFile /Filter /FlateDecode >>\nstream\n"), deflateSync(Buffer.from(cii)), Buffer.from("\nendstream\nendobj\n%%EOF")]);
    expect(extractXmlFromPdf(pdf)).toContain("CrossIndustryInvoice");
    const fromPdf = ok(await call("POST", "/api/document-imports", tokens.admin, { fileName: "zugferd.pdf", mediaType: "application/pdf", base64: pdf.toString("base64") }));
    expect(fromPdf.status).toBe("extracted");
  });

  it("prints the Bewirtungsbeleg after payment", async () => {
    const o = ok(await call("POST", "/api/orders", tokens.server, { lines: [{ productId: product("Wiener Schnitzel").id, quantity: 2 }] }));
    expect((await call("POST", `/api/orders/${o.id}/entertainment-receipt`, tokens.server, { occasion: "Kundentermin", attendees: ["Herr Muster"], host: "Frau Wirt" })).status).toBe(400);
    ok(await call("POST", `/api/orders/${o.id}/payments`, tokens.server, { method: "cash", tip: 200 }));
    const r = ok(await call("POST", `/api/orders/${o.id}/entertainment-receipt`, tokens.server, { occasion: "Kundentermin", attendees: ["Herr Muster (Muster AG)"], host: "Frau Wirt" }));
    expect(r.text).toContain("BEWIRTUNGSBELEG");
    expect(r.text).toContain("Herr Muster (Muster AG)");
    expect(r.text).toContain("davon Trinkgeld: 2,00 EUR");
  });
});

describe("lots and best-before dates", () => {
  it("consumes the lot that expires first and traces it for recalls", async () => {
    const milk = product("Frischmilch 1l");
    const expiring = ok(await call("GET", `/api/lots?locationId=${bistroId}&expiringDays=3`, tokens.admin));
    expect(expiring.map((l: any) => l.lot_number)).toEqual(["L-4711"]);
    moveStock(ctx, { productId: milk.id, locationId: bistroId, type: "sale", quantity: 7, referenceType: "order", referenceId: "order-1" });
    const lots = ok(await call("GET", `/api/lots?productId=${milk.id}`, tokens.admin));
    expect(lots.map((l: any) => [l.lot_number, l.quantity])).toEqual([["L-4790", 11]]);
    const trace = ok(await call("GET", "/api/lots/trace?lot=L-4711", tokens.admin));
    expect(trace[0]).toMatchObject({ received_quantity: 6, quantity: 0, sold: 6 });
    const before = onHand(milk.id);
    ok(await call("POST", `/api/lots/${lots[0].id}/write-off`, tokens.admin, { reason: "expired" }));
    expect(onHand(milk.id)).toBe(before - 11);
    expect(ok(await call("GET", `/api/lots?productId=${milk.id}`, tokens.admin))).toHaveLength(0);
  });

  it("books lot numbers on goods receipt", async () => {
    const milk = product("Frischmilch 1l");
    const supplier = ctx.db.get<{ id: string }>("SELECT id FROM suppliers LIMIT 1")!;
    const po = ok(await call("POST", "/api/purchase-orders", tokens.admin, { supplierId: supplier.id, locationId: bistroId, lines: [{ productId: milk.id, quantity: 24, unitCost: 115 }] }));
    ok(await call("POST", `/api/purchase-orders/${po.id}/send`, tokens.admin));
    ok(await call("POST", `/api/purchase-orders/${po.id}/receive`, tokens.admin, [{ lineId: po.lines[0].id, quantity: 24, lotNumber: "L-5000", bestBefore: "2030-01-31" }]));
    const lots = ok(await call("GET", `/api/lots?productId=${milk.id}`, tokens.admin));
    expect(lots[0]).toMatchObject({ lot_number: "L-5000", best_before: "2030-01-31", quantity: 24, supplier_id: supplier.id });
  });
});

describe("bar count by weight", () => {
  it("converts closed and weighed open bottles into stock", async () => {
    const gin = product("London Dry Gin 0,7l");
    const count = ok(await call("POST", "/api/stock-counts", tokens.admin, { locationId: bistroId }));
    const r = ok(await call("POST", `/api/stock-counts/${count.id}/weights`, tokens.admin, [{ productId: gin.id, fullBottles: 4, weightsGrams: [800, 1080] }]));
    expect(r.lines.find((l: any) => l.product_id === gin.id).counted).toBe(5.4);
  });
});

describe("payroll, commission and customer groups", () => {
  it("computes Sunday and night surcharges for the month and exports LODAS", async () => {
    const lea = ctx.db.get<{ id: string; personnel_number: string }>("SELECT id, personnel_number FROM employees WHERE first_name = 'Lea'")!;
    ctx.db.insert("time_entries", { employee_id: lea.id, location_id: bistroId, clock_in: "2026-11-28T17:00:00.000Z", clock_out: "2026-11-29T01:00:00.000Z", breaks: [] }); // Sat 18:00 - Sun 02:00
    const p = ok(await call("GET", "/api/payroll?month=2026-11", tokens.admin));
    const row = p.rows.find((r: any) => r.employeeId === lea.id);
    expect(row.hours).toBe(8);
    expect(row.sfn).toMatchObject({ night25: 240, night40: 120, sunday50: 120 });
    expect(row.surcharge.total).toBeGreaterThan(0);
    const file = await call("GET", "/api/payroll/export?month=2026-11&format=lodas", tokens.admin);
    expect(file.raw).toContain(`10;01.11.2026;${lea.personnel_number};100;8,00;`);
    const csv = await call("GET", "/api/payroll/export?month=2026-11&format=csv", tokens.admin);
    expect(csv.headers["content-disposition"]).toContain("lohn-2026-11.csv");
  });

  it("calculates sales commission per employee", async () => {
    const server = { id: ctx.db.get<{ employee_id: string }>("SELECT employee_id FROM orders WHERE status = 'paid' AND training = 0 AND employee_id IS NOT NULL AND refund_of IS NULL LIMIT 1")!.employee_id };
    ctx.db.run("UPDATE employees SET commission_percent = 5 WHERE id = ?", server.id);
    const today = new Date().toISOString().slice(0, 10);
    const rows = ok(await call("GET", `/api/reports/commissions?from=${today}&to=${today}`, tokens.admin));
    const mine = rows.find((r: any) => r.employee_id === server.id);
    expect(Math.abs(mine.commission - Math.round(mine.net_sales * 0.05))).toBeLessThanOrEqual(5);
    expect(mine.net_sales).toBeGreaterThan(0);
  });

  it("applies group discounts and manages group prices", async () => {
    const staff = ctx.db.get<{ id: string }>("SELECT id FROM customer_groups WHERE name = 'Personal'")!;
    const c = ok(await call("POST", "/api/customers", tokens.admin, { first_name: "Mia", last_name: "Team", group_id: staff.id }));
    const o = ok(await call("POST", "/api/orders", tokens.server, { customerId: c.id, type: "takeaway", lines: [{ productId: product("Limonade 0,33l Flasche").id, quantity: 2 }] }));
    expect(o.discount_total).toBe(380); // 50 % of 2 × 3,80, the deposit is not discounted
    expect(o.total).toBe(380 + 16);
    const g = ok(await call("GET", "/api/customer-groups", tokens.admin));
    expect(g.length).toBe(2);
    ok(await call("PUT", `/api/customer-groups/${staff.id}/prices`, tokens.admin, [{ productId: product("Cappuccino").id, price: 100 }]));
    expect(ok(await call("GET", `/api/customer-groups/${staff.id}/prices`, tokens.admin))[0]).toMatchObject({ price: 100, name: "Cappuccino" });
  });
});

describe("boards and cloud terminals", () => {
  it("shows a pickup board and a menu board without login", async () => {
    const o = ok(await call("POST", "/api/orders", tokens.server, { type: "takeaway", lines: [{ productId: product("Wiener Schnitzel").id }] }));
    ok(await call("POST", `/api/orders/${o.id}/send`, tokens.server, {}));
    const board = ok(await call("GET", `/api/public/locations/${bistroId}/pickup-board`));
    expect(board.preparing).toContain(o.number);
    const menu = ok(await call("GET", `/api/public/locations/${bistroId}/menu-board`));
    expect(menu.categories.length).toBeGreaterThan(0);
    expect(menu.categories.flatMap((c: any) => c.products).some((p: any) => p.name.startsWith("Pfand"))).toBe(false);
  });

  it("runs a SumUp Solo checkout and waits for the webhook", async () => {
    saveIntegration(ctx.db, "sumup", { apiKey: "sup_sk_test", merchantCode: "M123" });
    const calls = mockFetch(() => ({ body: { data: { client_transaction_id: "ctx-1" } } }));
    const t = new SumUpTerminal(ctx, "reg_bistro_1", "rdr_1", 2000, 10);
    const pending = t.pay(1990);
    await new Promise((r) => setTimeout(r, 30));
    const hook = await call("POST", "/api/webhooks/terminals/sumup", undefined, { event_type: "solo.transaction.updated", payload: { client_transaction_id: "ctx-1", status: "successful" } });
    expect(hook.body.ok).toBe(true);
    const r = await pending;
    expect(r.approved).toBe(true);
    expect(calls[0].url).toBe("https://api.sumup.com/v0.1/merchants/M123/readers/rdr_1/checkout");
    const sent = JSON.parse(String(calls[0].init.body));
    expect(sent.total_amount).toMatchObject({ value: 1990, currency: "EUR" });
    expect(sent.return_url).toBe("https://pos.example/api/webhooks/terminals/sumup");
  });

  it("runs Stripe Terminal payments and pre-authorisations", async () => {
    saveIntegration(ctx.db, "stripe", { secretKey: "sk_test_1" });
    let status = "requires_capture";
    const calls = mockFetch((url) => {
      if (url.endsWith("/v1/payment_intents")) return { body: { id: "pi_1", status: "requires_payment_method" } };
      if (url.includes("/process_payment_intent")) return { body: { action: { status: "in_progress" } } };
      if (url.includes("/terminal/readers/tmr_1")) return { body: { action: { status: "succeeded" } } };
      if (url.includes("/capture")) return { body: { id: "pi_1", status: "succeeded" } };
      return { body: { id: "pi_1", status, latest_charge: { payment_method_details: { card_present: { brand: "visa", last4: "4242" } } } } };
    });
    const t = new StripeTerminal(ctx.db, "tmr_1", 2000, 5);
    const pre = await t.preauthorize(5000);
    expect(pre).toMatchObject({ approved: true, reference: "pi_1", cardLast4: "4242" });
    expect(String(calls[0].init.body)).toContain("capture_method=manual");
    const cap = await t.capture("pi_1", 4200);
    expect(cap.approved).toBe(true);
    expect(String(calls.at(-1)!.init.body)).toContain("amount_to_capture=4200");
    status = "succeeded";
  });
});
