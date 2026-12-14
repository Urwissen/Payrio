import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { createContext, Ctx, loadConfig } from "../src/context.js";
import { Db } from "../src/db/index.js";
import { seed } from "../src/seed.js";
import { setChannelAi } from "../src/services/channel-ai.js";
import { agentSlots, detectLang } from "../src/services/reservation-agent.js";

let app: FastifyInstance;
let ctx: Ctx;
let admin: string;
let bistroId: string;
let adminId: string;
const mocks: { mockRestore(): void }[] = [];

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

/** Records outgoing provider calls (WhatsApp, Telegram, Twilio) and answers them. */
function mockFetch() {
  const calls: { url: string; body: any }[] = [];
  const spy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    let body: any = init?.body;
    try {
      body = JSON.parse(String(init?.body));
    } catch {
      /* form or empty */
    }
    calls.push({ url, body });
    const reply = url.includes("graph.facebook.com") ? { messages: [{ id: `wamid.${calls.length}` }] } : url.includes("api.telegram.org") ? { ok: true, result: { message_id: calls.length, username: "payrio_bot" } } : { sid: `SM${calls.length}` };
    return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
  mocks.push(spy);
  return calls;
}

/** A scripted Claude: each call returns the next response; `seen` keeps the requests. */
function fakeClaude(script: ((req: any) => any)[], parse?: (req: any) => any) {
  const seen: any[] = [];
  let i = 0;
  setChannelAi(() => ({
    beta: {
      messages: {
        create: async (req: any) => {
          seen.push(structuredClone(req));
          const step = script[Math.min(i++, script.length - 1)];
          return step(req);
        },
        parse: async (req: any) => {
          seen.push(req);
          return parse!(req);
        },
      },
    } as any,
  }));
  return seen;
}
const text = (t: string) => () => ({ stop_reason: "end_turn", content: [{ type: "text", text: t }] });
const toolUse = (name: string, input: unknown) => () => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `tu_${name}_${Math.random().toString(36).slice(2, 7)}`, name, input }] });
const lastToolResult = (req: any) => JSON.parse(req.messages.at(-1).content[0].content);

const berlinDay = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });

const waSignature = (body: string) => `sha256=${createHmac("sha256", "app-secret").update(body).digest("hex")}`;
async function whatsappInbound(from: string, body: string, name = "Gast") {
  const payload = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name } }], messages: [{ from, id: `wamid.in.${Math.random()}`, type: "text", text: { body } }] } }] }] });
  return call("POST", "/api/webhooks/whatsapp", undefined, payload, { "content-type": "application/json", "x-hub-signature-256": waSignature(payload) });
}

beforeAll(async () => {
  ctx = createContext({ ...loadConfig({}), dbFile: ":memory:", publicBaseUrl: "https://pos.example" }, new Db(":memory:"));
  seed(ctx);
  app = await buildApp(ctx);
  bistroId = ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE name = 'Payrio Bistro'")!.id;
  adminId = ctx.db.get<{ id: string }>("SELECT id FROM employees WHERE email = 'admin@payrio.local'")!.id;
  admin = ok(await call<any>("POST", "/api/auth/login", undefined, { email: "admin@payrio.local", password: "payrio-admin" })).token;
  ctx.db.setSetting("integration.whatsapp", { phoneNumberId: "123", accessToken: "wa-token", appSecret: "app-secret", verifyToken: "verify-me", orderTemplate: "purchase_order" });
  ctx.db.setSetting("integration.telegram", { botToken: "tg-token", botUsername: "payrio_bot", webhookSecret: "tg-secret" });
  ctx.db.setSetting("integration.channels", { locationId: bistroId });
  // the owner gets team notifications on Telegram
  ctx.db.update("employees", adminId, { telegram_chat_id: "9001", notify_channel: "telegram" });
});
afterEach(() => {
  while (mocks.length) mocks.pop()!.mockRestore();
  setChannelAi(null);
});
afterAll(async () => {
  await app.close();
});

describe("WhatsApp webhook", () => {
  it("answers the verification handshake and rejects bad signatures", async () => {
    const v = await call("GET", "/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42", undefined);
    expect(v.status).toBe(200);
    expect(v.raw).toBe("42");
    expect((await call("GET", "/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=42")).status).toBe(403);
    const bad = await call("POST", "/api/webhooks/whatsapp", undefined, JSON.stringify({ entry: [] }), { "content-type": "application/json", "x-hub-signature-256": "sha256=00" });
    expect(bad.status).toBe(401);
  });
});

describe("purchase orders over WhatsApp", () => {
  let poId: string;
  let supplierId: string;

  it("sends the order to the supplier's WhatsApp with a template and a confirmation link", async () => {
    const calls = mockFetch();
    supplierId = ctx.db.get<{ id: string }>("SELECT id FROM suppliers WHERE name = 'Frischemarkt Berlin'")!.id;
    ctx.db.update("suppliers", supplierId, { whatsapp: "+49 170 1112233", language: "de" });
    const beef = ctx.db.get<{ id: string }>("SELECT id FROM products WHERE track_stock = 1 LIMIT 1")!.id;
    const po = ok(await call<any>("POST", "/api/purchase-orders", admin, { supplierId, locationId: bistroId, lines: [{ productId: beef, quantity: 5 }] }));
    poId = po.id;
    const r = ok(await call<any>("POST", `/api/purchase-orders/${poId}/dispatch`, admin, {}));
    expect(r.channel).toBe("whatsapp");
    expect(r.link).toMatch(/^https:\/\/pos\.example\/po\/[0-9a-f]{32}$/);
    const wa = calls.find((c) => c.url.includes("graph.facebook.com/v23.0/123/messages"))!;
    // no message from the supplier in the last 24 hours: approved template
    expect(wa.body.type).toBe("template");
    expect(wa.body.to).toBe("491701112233");
    expect(wa.body.template.components[0].parameters[0].text).toBe(po.number);
    expect(ctx.db.byId<any>("purchase_orders", poId).status).toBe("ordered");
  });

  it("confirms the order when the supplier answers OK", async () => {
    const calls = mockFetch();
    // "nur" / "nicht": not a plain confirmation (without AI the team is asked)
    ok(await whatsappInbound("491701112233", "Ok, aber nur die Hälfte"));
    expect(ctx.db.byId<any>("purchase_orders", poId).confirmation).toBe("pending");
    ok(await whatsappInbound("491701112233", "OK passt, danke!"));
    const po = ctx.db.byId<any>("purchase_orders", poId);
    expect(po.confirmation).toBe("confirmed");
    // window is open now: the acknowledgement is free text
    const ack = calls.filter((c) => c.url.includes("graph.facebook.com")).at(-1)!;
    expect(ack.body.type).toBe("text");
    expect(ack.body.text.body).toContain("bestätigt");
  });

  it("reads a changed answer with Claude and tells the team about missing items", async () => {
    const calls = mockFetch();
    const line = ctx.db.get<{ id: string }>("SELECT id FROM purchase_order_lines WHERE purchase_order_id = ?", poId)!;
    ctx.db.update("purchase_orders", poId, { confirmation: "pending" });
    fakeClaude([], () => ({
      stop_reason: "end_turn",
      parsed_output: { purchase_order: null, status: "changed", delivery_date: "2030-01-10", lines: [{ line_id: line.id, confirmed_quantity: 0, availability: "out_of_stock", note: null }], note: "Ware erst nächste Woche" },
    }));
    ok(await whatsappInbound("491701112233", "Sorry, das ist diese Woche aus, Lieferung erst am 10."));
    const po = ctx.db.byId<any>("purchase_orders", poId);
    expect(po.confirmation).toBe("changed");
    expect(po.expected_at).toBe("2030-01-10");
    expect(ctx.db.byId<any>("purchase_order_lines", line.id).availability).toBe("out_of_stock");
    const team = calls.find((c) => c.url.includes("api.telegram.org/bottg-token/sendMessage"))!;
    expect(team.body.chat_id).toBe("9001");
    expect(team.body.text).toContain("nicht lieferbar");
  });

  it("lets the supplier confirm on the order page without login", async () => {
    mockFetch();
    const token = ctx.db.byId<any>("purchase_orders", poId).supplier_token;
    const view = ok(await call<any>("GET", `/api/public/supplier-orders/${token}`));
    expect(view.lines.length).toBe(1);
    expect(view.deliverTo.name).toBe("Payrio Bistro");
    const after = ok(await call<any>("POST", `/api/public/supplier-orders/${token}/respond`, undefined, { status: "changed", lines: [{ lineId: view.lines[0].id, confirmedQuantity: 3, availability: "partial" }] }));
    expect(after.lines[0].confirmedQuantity).toBe(3);
    expect((await call("GET", "/api/public/supplier-orders/not-a-token")).status).toBe(404);
  });

  it("shows the supplier conversation in the inbox", async () => {
    mockFetch();
    const list = ok(await call<any[]>("GET", "/api/conversations?purpose=supplier", admin));
    expect(list[0].contact_kind).toBe("supplier");
    const conv = ok(await call<any>("GET", `/api/conversations/${list[0].id}`, admin));
    expect(conv.messages.some((m: any) => m.direction === "in" && m.body.includes("Ok"))).toBe(true);
    // a server (no purchasing permission) cannot read it
    const server = ok(await call<any>("POST", "/api/auth/pin", undefined, { pin: "1111", registerId: "reg_bistro_1" })).token;
    expect((await call("GET", `/api/conversations/${list[0].id}`, server)).status).toBe(404);
  });
});

describe("Telegram and team notifications", () => {
  it("links a staff member's chat with a code and sends notifications there", async () => {
    const calls = mockFetch();
    const lea = ctx.db.get<{ id: string }>("SELECT id FROM employees WHERE first_name = 'Lea'")!.id;
    const code = ok(await call<any>("POST", "/api/channels/link-code", admin, { employeeId: lea }));
    expect(code.telegramUrl).toBe(`https://t.me/payrio_bot?start=${code.code}`);
    const update = { message: { message_id: 1, chat: { id: 777, type: "private" }, from: { first_name: "Lea", language_code: "de" }, text: `/start ${code.code}` } };
    expect((await call("POST", "/api/webhooks/telegram", undefined, update, { "x-telegram-bot-api-secret-token": "wrong" })).status).toBe(401);
    ok(await call("POST", "/api/webhooks/telegram", undefined, update, { "x-telegram-bot-api-secret-token": "tg-secret" }));
    const e = ctx.db.byId<any>("employees", lea);
    expect(e.telegram_chat_id).toBe("777");
    expect(e.notify_channel).toBe("telegram");
    expect(calls.some((c) => c.body?.chat_id === "777" && c.body.text.startsWith("Verbunden"))).toBe(true);
    // the code works once
    ok(await call("POST", "/api/webhooks/telegram", undefined, { ...update, message: { ...update.message, chat: { id: 778, type: "private" } } }, { "x-telegram-bot-api-secret-token": "tg-secret" }));
    expect(calls.some((c) => c.body?.chat_id === "778" && c.body.text.includes("ungültig"))).toBe(true);
    const sent = ok(await call<any>("POST", "/api/team/notify", admin, { text: "Heute 17 Uhr Teammeeting" }));
    expect(sent.sent).toBeGreaterThanOrEqual(2);
    expect(calls.filter((c) => c.body?.text === "Heute 17 Uhr Teammeeting").map((c) => c.body.chat_id).sort()).toEqual(["777", "9001"]);
  });
});

describe("reservation agent", () => {
  it("books a table from a WhatsApp chat with the guest's number", async () => {
    const calls = mockFetch();
    const day = berlinDay(2);
    const seen = fakeClaude([
      toolUse("check_availability", { date: day, party_size: 4, time: "19:00" }),
      (req) => {
        const r = lastToolResult(req);
        expect(r.requested_available).toBe(true);
        return toolUse("create_reservation", { date: day, time: "19:00", party_size: 4, name: "Familie Berger", notes: "Kinderstuhl" })();
      },
      (req) => {
        const r = lastToolResult(req);
        expect(r.booked).toBe(true);
        return text(`Perfekt, Ihr Tisch für 4 am ${day} um 19:00 ist reserviert.`)();
      },
    ]);
    ok(await whatsappInbound("4915112345678", "Hallo, Tisch für 4 übermorgen um 19 Uhr bitte, Name Berger, mit Kinderstuhl", "Anna Berger"));
    const r = ctx.db.get<any>("SELECT * FROM reservations WHERE name = 'Familie Berger'")!;
    expect(r.party_size).toBe(4);
    expect(r.phone).toBe("+4915112345678");
    expect(r.channel).toBe("whatsapp");
    expect(r.status).toBe("confirmed");
    expect(r.table_ids.length).toBeGreaterThan(0);
    // context and tools went to Claude; the answer went back on WhatsApp; the team was told
    expect(seen[0].messages[0].content[0].text).toContain("Channel: WhatsApp");
    expect(seen[0].tools.map((t: any) => t.name)).not.toContain("end_call");
    expect(calls.some((c) => c.url.includes("graph.facebook.com") && c.body.text?.body.includes("reserviert"))).toBe(true);
    expect(calls.some((c) => c.url.includes("api.telegram.org") && c.body.text.includes("Neue Reservierung (WhatsApp): Familie Berger"))).toBe(true);
  });

  it("only shows and changes the guest's own reservations", async () => {
    mockFetch();
    const other = ctx.db.get<any>("SELECT id FROM reservations WHERE name = 'Familie Berger'")!;
    fakeClaude([
      toolUse("list_my_reservations", {}),
      (req) => {
        expect(lastToolResult(req)).toEqual([]);
        return toolUse("cancel_reservation", { reservation_id: other.id })();
      },
      (req) => {
        expect(lastToolResult(req).error).toContain("not found");
        return text("Ich finde keine Reservierung unter Ihrer Nummer.")();
      },
    ]);
    ok(await whatsappInbound("4917699999999", "Bitte storniere die Reservierung von Berger"));
    expect(ctx.db.byId<any>("reservations", other.id).status).toBe("confirmed");
  });

  it("holds seats for walk-ins and skips times without free tables", async () => {
    mockFetch();
    const day = berlinDay(3);
    const s1 = await agentSlots(ctx, bistroId, day, 2);
    expect(s1.slots.length).toBeGreaterThan(0);
    expect(s1.seats).toBeGreaterThan(0);
    // fill the whole restaurant at 19:00
    const big = ctx.db.all<{ id: string }>("SELECT t.id FROM tables t JOIN floors f ON f.id = t.floor_id WHERE f.location_id = ? AND t.reservable = 1", bistroId).map((t) => t.id);
    const { localToIso } = await import("../src/services/reservations.js");
    ctx.db.insert("reservations", { location_id: bistroId, name: "Firmenfeier", party_size: s1.seats, starts_at: localToIso(day, "19:00"), duration_minutes: 180, table_ids: big, status: "confirmed", source: "pos" });
    const s2 = await agentSlots(ctx, bistroId, day, 2);
    expect(s2.slots.find((s) => s.time === "19:00")!.available).toBe(false);
    expect(s2.slots.find((s) => s.time === "19:00")!.load).toBe("full");
    expect(s2.slots.find((s) => s.time === "12:00")!.available).toBe(true);
  });

  it("answers the website chat and hands over without an API key", async () => {
    mockFetch();
    const r = ok(await call<any>("POST", `/api/public/locations/${bistroId}/chat`, undefined, { message: "Hello, do you have a table tonight?", lang: "en" }));
    expect(r.session).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.reply).toContain(`/book/${bistroId}`);
    expect(r.reply).toStartWith("Thanks");
    const conv = ctx.db.get<any>("SELECT c.status FROM conversations c JOIN channel_contacts k ON k.id = c.contact_id WHERE k.address = ?", r.session)!;
    expect(conv.status).toBe("needs_attention");
    // staff answers in the inbox; the guest sees it in the widget
    const list = ok(await call<any[]>("GET", "/api/conversations?purpose=reservation&status=needs_attention", admin));
    const id = list.find((c) => c.address === r.session).id;
    ok(await call("POST", `/api/conversations/${id}/messages`, admin, { text: "Yes, 8 pm works!" }));
    const hist = ok(await call<any>("GET", `/api/public/locations/${bistroId}/chat/${r.session}`));
    expect(hist.messages.at(-1)).toMatchObject({ from: "staff", text: "Yes, 8 pm works!" });
  });

  it("detects the guest language", () => {
    expect(detectLang("გამარჯობა, მაგიდა ორზე", "de")).toBe("ka");
    expect(detectLang("I would like a table for two please", "de")).toBe("en");
    expect(detectLang("Ich hätte gerne einen Tisch", "en")).toBe("de");
  });
});

describe("phone agent (Twilio)", () => {
  it("greets, listens and answers until the caller is done", async () => {
    mockFetch();
    ctx.db.setSetting("integration.voice", { enabled: true, voice: "Google.de-DE-Neural2-B" });
    const form = (p: Record<string, string>) => new URLSearchParams(p).toString();
    const headers = { "content-type": "application/x-www-form-urlencoded" };
    const start = await call("POST", "/api/webhooks/twilio/voice", undefined, form({ From: "+4930123456", CallSid: "CA1" }), headers);
    expect(start.status).toBe(200);
    expect(start.raw).toContain('<Gather input="speech" language="de-DE"');
    expect(start.raw).toContain("digitale Assistent von Payrio Bistro");
    const action = /action="([^"]+)"/.exec(start.raw)![1].replace(/&amp;/g, "&").replace("https://pos.example", "");
    const seen = fakeClaude([text("Gern! Für wie viele Personen und wann?")]);
    const turn = await call("POST", action, undefined, form({ SpeechResult: "Ich möchte einen Tisch reservieren", CallSid: "CA1" }), headers);
    expect(turn.raw).toContain("Für wie viele Personen");
    expect(turn.raw).toContain("<Gather");
    expect(seen[0].output_config.effort).toBe("low");
    expect(seen[0].tools.map((t: any) => t.name)).toContain("end_call");
    fakeClaude([toolUse("end_call", {}), text("Thank you, goodbye!")]);
    const bye = await call("POST", action, undefined, form({ SpeechResult: "No thanks, that's all", CallSid: "CA1" }), headers);
    expect(bye.raw).toContain("<Hangup/>");
    expect(bye.raw).toContain('language="en-GB"');
    // a signed request is required once an auth token is configured
    ctx.db.setSetting("integration.voice", { enabled: true, authToken: "tw-secret" });
    expect((await call("POST", "/api/webhooks/twilio/voice", undefined, form({ From: "+4930123456" }), headers)).status).toBe(401);
    const params = { From: "+4930123456", CallSid: "CA2" };
    const sig = createHmac("sha1", "tw-secret").update("https://pos.example/api/webhooks/twilio/voice" + Object.keys(params).sort().map((k) => k + params[k as keyof typeof params]).join("")).digest("base64");
    expect((await call("POST", "/api/webhooks/twilio/voice", undefined, form(params), { ...headers, "x-twilio-signature": sig })).status).toBe(200);
  });
});

describe("inbound e-mail and simulator", () => {
  it("routes a supplier's e-mail reply to the order", async () => {
    mockFetch();
    ctx.db.setSetting("integration.channels", { locationId: bistroId, inboundEmailKey: "mail-key" });
    const supplier = ctx.db.get<{ id: string; email: string }>("SELECT id, email FROM suppliers WHERE name = 'TechDistri GmbH'")!;
    const product = ctx.db.get<{ id: string }>("SELECT id FROM products WHERE track_stock = 1 LIMIT 1")!.id;
    const po = ok(await call<any>("POST", "/api/purchase-orders", admin, { supplierId: supplier.id, locationId: bistroId, lines: [{ productId: product, quantity: 2 }] }));
    const sent = ok(await call<any>("POST", `/api/purchase-orders/${po.id}/dispatch`, admin, {}));
    expect(sent.channel).toBe("email");
    const mail = ctx.db.get<any>("SELECT subject, body FROM messages_outbox WHERE purpose = 'purchase_order' AND recipient = ?", supplier.email)!;
    expect(mail.subject).toContain(po.number);
    expect((await call("POST", "/api/webhooks/email/wrong", undefined, { from: supplier.email, text: "OK" })).status).toBe(401);
    ok(await call("POST", "/api/webhooks/email/mail-key", undefined, { from: `TechDistri <${supplier.email}>`, subject: `Re: ${mail.subject}`, text: "OK\n\nOn Monday Payrio wrote:\n> Bestellung" }));
    expect(ctx.db.byId<any>("purchase_orders", po.id).confirmation).toBe("confirmed");
  });

  it("simulates incoming messages for testing without keys", async () => {
    mockFetch();
    ctx.db.setSetting("integration.whatsapp", {});
    const r = ok(await call<any>("POST", "/api/channels/simulate", admin, { channel: "whatsapp", from: "+49 151 7654321", text: "Hallo" }));
    expect(r.conversation.messages.length).toBeGreaterThanOrEqual(1);
    // WhatsApp is not configured any more: the answer is kept as "logged"
    expect(r.conversation.messages.filter((m: any) => m.direction === "out").every((m: any) => m.status === "logged")).toBe(true);
    const status = ok(await call<any>("GET", "/api/channels/status", admin));
    expect(status.whatsapp.configured).toBe(false);
    expect(status.telegram.webhook).toBe("https://pos.example/api/webhooks/telegram");
  });
});
