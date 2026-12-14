import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { requireAnyPermission, requirePermission } from "../auth.js";
import type { Ctx } from "../context.js";
import { HttpError, notFound } from "../errors.js";
import { IntegrationError, safeEqual } from "../integrations/http.js";
import { ChannelName, telegramParse, telegramSetWebhook, telegramVerify, twilioVerify, twimlGather, twimlSayHangup, twimlTransfer, whatsappParse, whatsappVerify } from "../integrations/channels.js";
import { getIntegration } from "../integrations/config.js";
import { documentLang } from "../i18n.js";
import * as ch from "../services/channels.js";
import * as so from "../services/supplier-orders.js";
import { voiceText } from "../services/reservation-agent.js";
import { body, param, query, user } from "./util.js";

/**
 * Messaging channels:
 *  - webhooks for WhatsApp, Telegram, Twilio (SMS and phone calls) and inbound e-mail,
 *  - the website chat and the supplier order page (no login),
 *  - the inbox, team notifications and sending purchase orders (back office).
 */
export function registerChannelRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const pub = { config: { public: true } };
  const fail = (e: unknown) => {
    if (e instanceof IntegrationError) throw new HttpError(e.status && e.status < 500 ? e.status : 400, e.message);
    throw e;
  };
  const raw = (req: FastifyRequest) => req.rawBody ?? JSON.stringify(req.body ?? {});
  const base = () => ctx.config.publicBaseUrl.replace(/\/$/, "");

  // ------------------------------------------------------------ WhatsApp Cloud API
  // verification handshake when the webhook is registered in the Meta app
  app.get("/api/webhooks/whatsapp", pub, async (req, reply) => {
    const q = query(req);
    const token = getIntegration(db, "whatsapp").verifyToken;
    if (q["hub.mode"] !== "subscribe" || !token || !safeEqual(q["hub.verify_token"], token)) throw new HttpError(403, "Verification failed");
    return reply.type("text/plain").send(q["hub.challenge"] ?? "");
  });
  app.post("/api/webhooks/whatsapp", pub, async (req) => {
    try {
      whatsappVerify(db, raw(req), req.headers);
    } catch (e) {
      fail(e);
    }
    const { messages, statuses } = whatsappParse(req.body);
    ch.applyStatusUpdates(ctx, statuses);
    for (const m of messages) await ch.handleInbound(ctx, m);
    return { ok: true };
  });

  // ------------------------------------------------------------ Telegram bot
  app.post("/api/webhooks/telegram", pub, async (req) => {
    try {
      telegramVerify(db, req.headers);
    } catch (e) {
      fail(e);
    }
    const m = telegramParse(req.body);
    if (m) await ch.handleInbound(ctx, m);
    return { ok: true };
  });

  // ------------------------------------------------------------ Twilio: SMS and phone calls
  const twilioParams = (req: FastifyRequest) => {
    const p = (req.body ?? {}) as Record<string, string>;
    try {
      twilioVerify(db, `${base()}${req.url}`, p, req.headers);
    } catch (e) {
      fail(e);
    }
    return p;
  };
  const twiml = (reply: FastifyReply, xml: string) => reply.type("text/xml").send(xml);

  app.post("/api/webhooks/twilio/sms", pub, async (req, reply) => {
    const p = twilioParams(req);
    if (p.From && p.Body) await ch.handleInbound(ctx, { channel: "sms", from: p.From, text: p.Body, externalId: p.MessageSid ?? null });
    return twiml(reply, `<?xml version="1.0" encoding="UTF-8"?><Response></Response>`);
  });

  /** An incoming call: greeting, then the caller speaks; every answer goes to /turn. */
  app.post("/api/webhooks/twilio/voice", pub, async (req, reply) => {
    const p = twilioParams(req);
    const v = getIntegration(db, "voice");
    const locationId = ch.defaultLocation(ctx);
    const lang = documentLang(ctx, locationId);
    if (!v.enabled) return twiml(reply, twimlSayHangup(voiceText("noAgent", lang), lang));
    const contact = ch.contactFor(ctx, "voice", p.From || "anonymous");
    const conv = ch.openConversation(ctx, contact, "reservation", { locationId, referenceId: p.CallSid ?? null, fresh: true });
    const name = db.get<{ name: string }>("SELECT name FROM locations WHERE id = ?", locationId)?.name ?? ch.companyName(ctx);
    const greeting = v.greeting?.trim() || voiceText("greeting", contact.language ?? lang, { name });
    ch.sendToConversation(ctx, conv, greeting, { sender: "ai", immediate: true });
    return twiml(reply, twimlGather({ say: greeting, action: `${base()}/api/webhooks/twilio/voice/turn?c=${conv.id}&l=${contact.language ?? lang}&n=0`, lang: contact.language ?? lang, voice: v.voice }));
  });

  app.post("/api/webhooks/twilio/voice/turn", pub, async (req, reply) => {
    const p = twilioParams(req);
    const q = query(req);
    const v = getIntegration(db, "voice");
    const conv = q.c ? db.byId<ch.ConversationRow>("conversations", q.c) : undefined;
    if (!conv || conv.channel !== "voice") throw notFound("conversation");
    const lang = q.l ?? "de";
    const silent = Number(q.n ?? 0);
    const action = (l: string, n: number) => `${base()}/api/webhooks/twilio/voice/turn?c=${conv.id}&l=${l}&n=${n}`;
    const speech = (p.SpeechResult ?? "").trim();
    if (!speech) {
      // nothing heard twice in a row: goodbye
      if (silent >= 1) return twiml(reply, twimlSayHangup(voiceText("goodbye", lang), lang, v.voice));
      return twiml(reply, twimlGather({ say: voiceText("notUnderstood", lang), action: action(lang, silent + 1), lang, voice: v.voice }));
    }
    const contact = db.byId<ch.ContactRow>("channel_contacts", conv.contact_id)!;
    const res = await ch.handleInbound(ctx, { channel: "voice", from: contact.address, text: speech }, { conversationId: conv.id });
    const l = res.lang ?? lang;
    if (res.transfer && v.transferNumber) return twiml(reply, twimlTransfer(res.reply || voiceText("transfer", l), l, v.transferNumber));
    if (res.endCall) return twiml(reply, twimlSayHangup(res.reply || voiceText("goodbye", l), l, v.voice));
    return twiml(reply, twimlGather({ say: res.reply || voiceText("notUnderstood", l), action: action(l, 0), lang: l, voice: v.voice }));
  });

  // ------------------------------------------------------------ inbound e-mail (Postmark, Mailgun, SendGrid inbound parse)
  app.post("/api/webhooks/email/:key", pub, async (req) => {
    const key = getIntegration(db, "channels").inboundEmailKey;
    if (!key || !safeEqual(param(req, "key"), key)) throw new HttpError(401, "Unauthorized");
    const b = (req.body ?? {}) as Record<string, unknown>;
    const pick = (...keys: string[]) => keys.map((k) => b[k]).find((v) => typeof v === "string" && v) as string | undefined;
    const fromRaw = pick("FromFull", "from", "From", "sender") ?? (typeof b.FromFull === "object" ? (b.FromFull as { Email?: string }).Email : undefined) ?? "";
    const from = /<([^>]+)>/.exec(fromRaw)?.[1] ?? fromRaw;
    const text = pick("StrippedTextReply", "stripped-text", "TextBody", "text", "body-plain", "body") ?? "";
    if (!from || !text) throw new HttpError(400, "Sender and text required");
    // only the new part of a reply, without the quoted order
    const reply = text.split(/\n(?:>|On .+wrote:|Am .+schrieb|-----Original)/)[0].trim() || text;
    await ch.handleInbound(ctx, { channel: "email", from, text: reply.slice(0, 5000), subject: pick("Subject", "subject") ?? null, name: /^(.*?)\s*</.exec(fromRaw)?.[1]?.replace(/"/g, "") || null });
    return { ok: true };
  });

  // ------------------------------------------------------------ website chat (widget)
  const chatHits = new Map<string, number[]>();
  app.post("/api/public/locations/:id/chat", pub, async (req) => {
    const b = body(z.object({ session: z.string().uuid().optional(), message: z.string().min(1).max(1000), name: z.string().max(80).optional(), lang: z.enum(["de", "en", "ka"]).optional() }), req.body);
    const locationId = param(req, "id");
    if (!db.get("SELECT id FROM locations WHERE id = ? AND active = 1", locationId)) throw notFound("location");
    const session = b.session ?? randomUUID();
    // 30 messages per session and hour
    const now = Date.now();
    const hits = (chatHits.get(session) ?? []).filter((t) => now - t < 3600_000);
    if (hits.length >= 30) throw new HttpError(429, "Too many messages. Please try again later.");
    chatHits.set(session, [...hits, now]);
    const contact = ch.contactFor(ctx, "web", session, b.name);
    if (b.lang && !contact.language) db.update("channel_contacts", contact.id, { language: b.lang });
    const res = await ch.handleInbound(ctx, { channel: "web", from: session, text: b.message, name: b.name ?? null, language: b.lang ?? null }, { locationId });
    return { session, reply: res.reply, messages: webHistory(res.conversationId) };
  });
  app.get("/api/public/locations/:id/chat/:session", pub, async (req) => {
    const s = param(req, "session");
    if (!z.string().uuid().safeParse(s).success) throw notFound("conversation");
    const contact = db.get<{ id: string }>("SELECT id FROM channel_contacts WHERE channel = 'web' AND address = ?", s);
    const conv = contact ? db.get<{ id: string }>("SELECT id FROM conversations WHERE contact_id = ? AND location_id = ? ORDER BY updated_at DESC LIMIT 1", contact.id, param(req, "id")) : undefined;
    return { session: s, messages: webHistory(conv?.id ?? null) };
  });
  function webHistory(conversationId: string | null) {
    if (!conversationId) return [];
    return db.all<{ direction: string; sender: string; body: string; created_at: string }>("SELECT direction, sender, body, created_at FROM conversation_messages WHERE conversation_id = ? ORDER BY created_at, rowid", conversationId)
      .map((m) => ({ from: m.direction === "in" ? "guest" : m.sender === "staff" ? "staff" : "assistant", text: m.body, at: m.created_at }));
  }

  // ------------------------------------------------------------ supplier order page (token link in the order)
  app.get("/api/public/supplier-orders/:token", pub, async (req) => so.supplierOrderView(ctx, param(req, "token")));
  app.post("/api/public/supplier-orders/:token/respond", pub, async (req) => {
    const b = body(z.object({
      status: z.enum(["confirmed", "changed", "rejected"]),
      deliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      note: z.string().max(1000).nullable().optional(),
      lines: z.array(z.object({ lineId: z.string(), confirmedQuantity: z.number().min(0).nullable().optional(), availability: z.enum(["ok", "partial", "out_of_stock", "substitute"]).nullable().optional() })).max(500).optional(),
    }), req.body);
    const r = so.supplierRespond(ctx, param(req, "token"), b);
    await ch.deliverChannelMessages(ctx);
    return r;
  });

  // ------------------------------------------------------------ back office: inbox
  const inbox = { preHandler: requireAnyPermission("reservations.manage", "purchasing.manage", "employees.manage") };
  const admin = { preHandler: requirePermission("integrations.manage") };
  app.get("/api/conversations", inbox, async (req) => {
    const q = query(req);
    return ch.listConversations(ctx, user(req).perms, { purpose: q.purpose, status: q.status, locationId: q.location_id, search: q.q });
  });
  app.get("/api/conversations/unread", inbox, async (req) => {
    const purposes = ch.allowedPurposes(user(req).perms);
    if (!purposes.length) return { unread: 0, needsAttention: 0 };
    const r = db.get<{ unread: number | null; attention: number | null }>(
      `SELECT SUM(unread) AS unread, SUM(CASE WHEN status = 'needs_attention' THEN 1 ELSE 0 END) AS attention FROM conversations WHERE purpose IN (${purposes.map(() => "?").join(",")}) AND status != 'closed'`,
      ...purposes,
    );
    return { unread: r?.unread ?? 0, needsAttention: r?.attention ?? 0 };
  });
  app.get("/api/conversations/:id", inbox, async (req) => ch.getConversation(ctx, param(req, "id"), user(req).perms, { markRead: true }));
  app.post("/api/conversations/:id/messages", inbox, async (req) => {
    const b = body(z.object({ text: z.string().min(1).max(4000), takeOver: z.boolean().optional() }), req.body);
    return ch.staffReply(ctx, param(req, "id"), b.text, user(req).perms, { takeOver: b.takeOver });
  });
  app.post("/api/conversations/:id/status", inbox, async (req) => {
    const b = body(z.object({ status: z.enum(["open", "needs_attention", "closed"]) }), req.body);
    ch.getConversation(ctx, param(req, "id"), user(req).perms);
    ch.setConversationStatus(ctx, param(req, "id"), b.status);
    return ch.getConversation(ctx, param(req, "id"), user(req).perms);
  });

  // ------------------------------------------------------------ setup and testing
  app.get("/api/channels/status", inbox, async () => ch.channelStatus(ctx));
  app.post("/api/channels/telegram/webhook", admin, async () => {
    const r = await telegramSetWebhook(db, `${base()}/api/webhooks/telegram`).catch(fail);
    if (r?.username) db.setSetting("integration.telegram", { ...getIntegration(db, "telegram"), botUsername: r.username });
    return r;
  });
  /** Simulates an incoming message (any channel) to try the flows without provider keys. */
  app.post("/api/channels/simulate", inbox, async (req) => {
    const b = body(z.object({ channel: z.enum(["whatsapp", "telegram", "sms", "web", "email", "voice"]), from: z.string().min(3).max(120), name: z.string().max(80).optional(), text: z.string().min(1).max(2000), locationId: z.string().optional() }), req.body);
    const res = await ch.handleInbound(ctx, { channel: b.channel as ChannelName, from: b.from, name: b.name ?? null, text: b.text }, { locationId: b.locationId });
    return { ...res, conversation: res.conversationId ? ch.getConversation(ctx, res.conversationId, ["reservations.manage", "purchasing.manage", "employees.manage"]) : null };
  });
  app.post("/api/channels/link-code", { preHandler: requireAnyPermission("purchasing.manage", "employees.manage") }, async (req) => {
    const b = body(z.object({ supplierId: z.string().optional(), employeeId: z.string().optional() }).refine((x) => !!x.supplierId !== !!x.employeeId), req.body);
    const perms = user(req).perms;
    if (b.supplierId && !perms.includes("purchasing.manage")) throw new HttpError(403, "Missing permission: purchasing.manage");
    if (b.employeeId && !perms.includes("employees.manage") && b.employeeId !== user(req).sub) throw new HttpError(403, "Missing permission: employees.manage");
    return ch.createLinkCode(ctx, b);
  });
  app.post("/api/team/notify", { preHandler: requireAnyPermission("employees.manage", "timeclock.manage") }, async (req) => {
    const b = body(z.object({ text: z.string().min(1).max(1000), locationId: z.string().optional() }), req.body);
    const sent = ch.notifyTeam(ctx, { text: b.text, locationId: b.locationId ?? null });
    await ch.deliverChannelMessages(ctx);
    return { sent };
  });

  // ------------------------------------------------------------ purchase orders over chat
  app.post("/api/purchase-orders/:id/dispatch", { preHandler: requirePermission("purchasing.manage") }, async (req) => {
    const b = body(z.object({ channel: z.enum(["whatsapp", "telegram", "email"]).optional() }), req.body);
    return so.dispatchPurchaseOrder(ctx, param(req, "id"), { channel: b.channel });
  });
  app.post("/api/purchase-orders/:id/supplier-response", { preHandler: requirePermission("purchasing.manage") }, async (req) => {
    // the team records an answer given by phone
    const b = body(z.object({
      status: z.enum(["confirmed", "changed", "rejected"]), deliveryDate: z.string().nullable().optional(), note: z.string().max(1000).nullable().optional(),
      lines: z.array(z.object({ lineId: z.string(), confirmedQuantity: z.number().min(0).nullable().optional(), availability: z.enum(["ok", "partial", "out_of_stock", "substitute"]).nullable().optional() })).optional(),
    }), req.body);
    return so.applySupplierResponse(ctx, param(req, "id"), b, "staff");
  });
  app.get("/api/purchase-orders/:id/conversation", { preHandler: requirePermission("purchasing.manage") }, async (req) => {
    const c = db.get<{ id: string }>("SELECT id FROM conversations WHERE purpose = 'supplier' AND reference_id = ? ORDER BY updated_at DESC LIMIT 1", param(req, "id"));
    const po = db.get<{ supplier_token: string | null; confirmation: string | null; sent_via: string | null; confirmed_at: string | null; supplier_note: string | null }>("SELECT supplier_token, confirmation, sent_via, confirmed_at, supplier_note FROM purchase_orders WHERE id = ?", param(req, "id"));
    if (!po) throw notFound("purchase order");
    return { ...po, supplier_link: po.supplier_token ? so.supplierLink(ctx, po.supplier_token) : null, supplier_token: undefined, conversation: c ? ch.getConversation(ctx, c.id, user(req).perms) : null };
  });
}
