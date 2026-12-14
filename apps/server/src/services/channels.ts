import { randomBytes } from "node:crypto";
import { isLang, Lang } from "@payrio/core";
import type { Ctx } from "../context.js";
import { notFound } from "../errors.js";
import { getIntegration, logIntegration } from "../integrations/config.js";
import { ChannelName, channelConfigured, InboundMessage, normalisePhone, smsSend, StatusUpdate, telegramSend, whatsappSend } from "../integrations/channels.js";
import { defaultLang, documentLang } from "../i18n.js";
import { queueMessage } from "./messaging.js";

/**
 * Conversations over WhatsApp, Telegram, SMS, phone, website chat and e-mail.
 *
 * Every inbound message is matched to a contact (guest, supplier or employee) and a conversation:
 *  - guests talk to the reservation agent (services/reservation-agent.ts),
 *  - suppliers answer purchase orders (services/supplier-orders.ts),
 *  - employees receive team notifications and can link their chat with a code.
 * Outgoing messages are queued in conversation_messages and delivered by the channel adapters;
 * without provider keys they are kept with status "logged", so everything can be tried out first.
 */

export type Purpose = "reservation" | "supplier" | "team";

export interface ContactRow {
  id: string;
  channel: ChannelName;
  address: string;
  name: string | null;
  kind: "guest" | "supplier" | "employee";
  supplier_id: string | null;
  employee_id: string | null;
  customer_id: string | null;
  language: string | null;
  last_inbound_at: string | null;
}

export interface ConversationRow {
  id: string;
  location_id: string | null;
  contact_id: string;
  channel: ChannelName;
  purpose: Purpose;
  status: "open" | "needs_attention" | "closed";
  reference_id: string | null;
  ai_messages: unknown[];
  summary: string | null;
  unread: number;
  updated_at: string;
}

const PHONE_CHANNELS: ChannelName[] = ["whatsapp", "sms", "voice"];
const isPhoneChannel = (c: ChannelName) => PHONE_CHANNELS.includes(c);

/** Short texts the system sends itself, in the contact's language. */
export const SYS_TEXT: Record<string, Record<Lang, string>> = {
  linkedSupplier: {
    de: "Verbunden: Sie erhalten Bestellungen von {company} ab jetzt hier. Antworten Sie einfach auf eine Bestellung, um sie zu bestätigen oder zu ändern.",
    en: "Connected: you will receive orders from {company} here from now on. Just reply to an order to confirm or change it.",
    ka: "დაკავშირებულია: {company}-ის შეკვეთებს ამიერიდან აქ მიიღებთ. შეკვეთის დასადასტურებლად ან შესაცვლელად უბრალოდ უპასუხეთ.",
  },
  linkedEmployee: {
    de: "Verbunden: Hallo {name}, Sie erhalten Team-Benachrichtigungen von {company} ab jetzt hier. Mit STOP schalten Sie sie ab.",
    en: "Connected: hi {name}, you will receive team notifications from {company} here from now on. Send STOP to turn them off.",
    ka: "დაკავშირებულია: გამარჯობა {name}, {company}-ის გუნდის შეტყობინებებს ამიერიდან აქ მიიღებთ. გასათიშად გამოგზავნეთ STOP.",
  },
  invalidCode: {
    de: "Dieser Verbindungscode ist ungültig oder abgelaufen. Bitte fordern Sie einen neuen an.",
    en: "This link code is invalid or has expired. Please ask for a new one.",
    ka: "ეს კოდი არასწორია ან ვადაგასულია. გთხოვთ, მოითხოვოთ ახალი.",
  },
  notificationsOff: {
    de: "Team-Benachrichtigungen sind ausgeschaltet. Mit START schalten Sie sie wieder ein.",
    en: "Team notifications are turned off. Send START to turn them on again.",
    ka: "გუნდის შეტყობინებები გამორთულია. ხელახლა ჩასართავად გამოგზავნეთ START.",
  },
  notificationsOn: {
    de: "Team-Benachrichtigungen sind eingeschaltet.",
    en: "Team notifications are turned on.",
    ka: "გუნდის შეტყობინებები ჩართულია.",
  },
  teamReceived: {
    de: "Danke, Ihre Nachricht ist im Posteingang angekommen.",
    en: "Thanks, your message has reached the inbox.",
    ka: "მადლობა, თქვენი შეტყობინება მიღებულია.",
  },
};

export function sysText(key: keyof typeof SYS_TEXT, lang: string | null | undefined, vars: Record<string, string> = {}) {
  const l: Lang = isLang(lang) ? lang : "de";
  return SYS_TEXT[key][l].replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");
}

export const companyName = (ctx: Ctx) => ctx.db.getSetting<{ name?: string }>("company", {}).name ?? "Payrio";

// ---------------------------------------------------------------------------- contacts

/** Normalised address for a channel: phone numbers as digits with country code, e-mail in lower case. */
export function channelAddress(channel: ChannelName, raw: string) {
  if (isPhoneChannel(channel)) return normalisePhone(raw);
  if (channel === "email") return raw.trim().toLowerCase();
  return raw.trim();
}

/** Finds the supplier, employee or customer behind an address. */
function identify(ctx: Ctx, channel: ChannelName, address: string): Partial<ContactRow> {
  const db = ctx.db;
  if (channel === "telegram") {
    const s = db.get<{ id: string; name: string; language: string | null }>("SELECT id, name, language FROM suppliers WHERE telegram_chat_id = ? AND active = 1", address);
    if (s) return { kind: "supplier", supplier_id: s.id, name: s.name, language: s.language };
    const e = db.get<{ id: string; first_name: string; language: string | null }>("SELECT id, first_name, language FROM employees WHERE telegram_chat_id = ? AND active = 1", address);
    if (e) return { kind: "employee", employee_id: e.id, name: e.first_name, language: e.language };
    return {};
  }
  if (channel === "email") {
    const s = db.get<{ id: string; name: string; language: string | null }>("SELECT id, name, language FROM suppliers WHERE lower(email) = ? AND active = 1", address);
    if (s) return { kind: "supplier", supplier_id: s.id, name: s.name, language: s.language };
    const e = db.get<{ id: string; first_name: string; language: string | null }>("SELECT id, first_name, language FROM employees WHERE lower(email) = ? AND active = 1", address);
    if (e) return { kind: "employee", employee_id: e.id, name: e.first_name, language: e.language };
    const c = db.get<{ id: string }>("SELECT id FROM customers WHERE lower(email) = ?", address);
    return c ? { customer_id: c.id } : {};
  }
  if (isPhoneChannel(channel)) {
    const same = (p: string | null) => !!p && normalisePhone(p) === address;
    const s = db.all<{ id: string; name: string; whatsapp: string | null; phone: string | null; language: string | null }>("SELECT id, name, whatsapp, phone, language FROM suppliers WHERE active = 1").find((x) => same(x.whatsapp) || same(x.phone));
    if (s) return { kind: "supplier", supplier_id: s.id, name: s.name, language: s.language };
    const e = db.all<{ id: string; first_name: string; phone: string | null; language: string | null }>("SELECT id, first_name, phone, language FROM employees WHERE active = 1 AND phone IS NOT NULL").find((x) => same(x.phone));
    if (e) return { kind: "employee", employee_id: e.id, name: e.first_name, language: e.language };
    const c = db.all<{ id: string; phone: string | null; first_name: string | null; last_name: string | null }>("SELECT id, phone, first_name, last_name FROM customers WHERE phone IS NOT NULL").find((x) => same(x.phone));
    if (c) return { customer_id: c.id, name: [c.first_name, c.last_name].filter(Boolean).join(" ") || null };
  }
  return {};
}

export function contactFor(ctx: Ctx, channel: ChannelName, rawAddress: string, name?: string | null): ContactRow {
  const address = channelAddress(channel, rawAddress);
  const existing = ctx.db.get<ContactRow>("SELECT * FROM channel_contacts WHERE channel = ? AND address = ?", channel, address);
  // suppliers and staff may be added or linked later: re-identify guests on every message
  if (existing && existing.kind !== "guest") return existing;
  const who = identify(ctx, channel, address);
  if (existing) {
    if (who.kind || who.customer_id) ctx.db.update("channel_contacts", existing.id, { ...who, name: existing.name ?? who.name ?? name ?? null });
    else if (!existing.name && name) ctx.db.update("channel_contacts", existing.id, { name });
    return ctx.db.byId<ContactRow>("channel_contacts", existing.id)!;
  }
  return ctx.db.insert<ContactRow>("channel_contacts", { channel, address, kind: "guest", ...who, name: who.name ?? name ?? null });
}

/** Contact for an employee's notification channel (Telegram chat, WhatsApp/SMS number or e-mail). */
export function employeeContact(ctx: Ctx, employeeId: string): ContactRow | null {
  const e = ctx.db.byId<{ id: string; first_name: string; phone: string | null; email: string | null; telegram_chat_id: string | null; notify_channel: string | null; language: string | null }>("employees", employeeId);
  if (!e?.notify_channel || e.notify_channel === "none") return null;
  const channel = e.notify_channel as ChannelName;
  const address = channel === "telegram" ? e.telegram_chat_id : channel === "email" ? e.email : e.phone;
  if (!address) return null;
  const c = contactFor(ctx, channel, address, e.first_name);
  if (c.kind !== "employee") ctx.db.update("channel_contacts", c.id, { kind: "employee", employee_id: e.id, language: e.language });
  return ctx.db.byId<ContactRow>("channel_contacts", c.id)!;
}

/** Contact for a supplier on a channel, or null if the supplier has no address there. */
export function supplierContact(ctx: Ctx, supplierId: string, channel: ChannelName): ContactRow | null {
  const s = ctx.db.byId<{ id: string; name: string; email: string | null; phone: string | null; whatsapp: string | null; telegram_chat_id: string | null; language: string | null }>("suppliers", supplierId);
  if (!s) throw notFound("supplier");
  const address = channel === "whatsapp" ? (s.whatsapp ?? null) : channel === "telegram" ? s.telegram_chat_id : channel === "email" ? s.email : channel === "sms" ? s.phone : null;
  if (!address) return null;
  const c = contactFor(ctx, channel, address, s.name);
  if (c.supplier_id !== s.id) ctx.db.update("channel_contacts", c.id, { kind: "supplier", supplier_id: s.id, employee_id: null, name: s.name, language: s.language });
  return ctx.db.byId<ContactRow>("channel_contacts", c.id)!;
}

export function contactLang(ctx: Ctx, contact: ContactRow, locationId?: string | null): Lang {
  if (isLang(contact.language)) return contact.language;
  return locationId ? documentLang(ctx, locationId) : defaultLang(ctx);
}

// ---------------------------------------------------------------------------- link codes

/** One-time code that links a Telegram chat or WhatsApp number to a supplier or employee (valid 7 days). */
export function createLinkCode(ctx: Ctx, target: { supplierId?: string; employeeId?: string }) {
  if (target.supplierId && !ctx.db.byId("suppliers", target.supplierId)) throw notFound("supplier");
  if (target.employeeId && !ctx.db.byId("employees", target.employeeId)) throw notFound("employee");
  const code = randomBytes(4).toString("hex").toUpperCase();
  ctx.db.insert("channel_link_codes", { code, supplier_id: target.supplierId ?? null, employee_id: target.employeeId ?? null, expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString() });
  const tg = getIntegration(ctx.db, "telegram").botUsername;
  return { code, telegramUrl: tg ? `https://t.me/${tg.replace(/^@/, "")}?start=${code}` : null, whatsappText: `LINK ${code}` };
}

const LINK_RE = /^(?:\/start\s+|link\s+|verbinden\s+|code\s+)([0-9A-F]{8})\b/i;

function tryLink(ctx: Ctx, contact: ContactRow, text: string): string | null {
  const m = LINK_RE.exec(text.trim());
  if (!m) return null;
  const row = ctx.db.get<{ code: string; supplier_id: string | null; employee_id: string | null; expires_at: string }>("SELECT * FROM channel_link_codes WHERE code = ?", m[1].toUpperCase());
  if (!row || row.expires_at < new Date().toISOString()) return sysText("invalidCode", contact.language);
  ctx.db.run("DELETE FROM channel_link_codes WHERE code = ?", row.code);
  if (row.supplier_id) {
    const s = ctx.db.byId<{ name: string; language: string | null }>("suppliers", row.supplier_id)!;
    if (contact.channel === "telegram") ctx.db.update("suppliers", row.supplier_id, { telegram_chat_id: contact.address, order_channel: "telegram" });
    if (contact.channel === "whatsapp") ctx.db.update("suppliers", row.supplier_id, { whatsapp: `+${contact.address}`, order_channel: "whatsapp" });
    ctx.db.update("channel_contacts", contact.id, { kind: "supplier", supplier_id: row.supplier_id, employee_id: null, name: s.name, language: s.language ?? contact.language });
    return sysText("linkedSupplier", s.language ?? contact.language, { company: companyName(ctx) });
  }
  const e = ctx.db.byId<{ first_name: string; language: string | null }>("employees", row.employee_id!)!;
  if (contact.channel === "telegram") ctx.db.update("employees", row.employee_id!, { telegram_chat_id: contact.address, notify_channel: "telegram" });
  if (contact.channel === "whatsapp") ctx.db.update("employees", row.employee_id!, { phone: `+${contact.address}`, notify_channel: "whatsapp" });
  ctx.db.update("channel_contacts", contact.id, { kind: "employee", employee_id: row.employee_id, supplier_id: null, name: e.first_name, language: e.language ?? contact.language });
  return sysText("linkedEmployee", e.language ?? contact.language, { name: e.first_name, company: companyName(ctx) });
}

// ---------------------------------------------------------------------------- conversations and messages

/** The open conversation with a contact for a purpose (a new one after 3 days of silence). */
export function openConversation(ctx: Ctx, contact: ContactRow, purpose: Purpose, opts: { locationId?: string | null; referenceId?: string | null; fresh?: boolean } = {}): ConversationRow {
  const since = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const existing = opts.fresh
    ? undefined
    : ctx.db.get<ConversationRow>(
        `SELECT * FROM conversations WHERE contact_id = ? AND purpose = ? AND status != 'closed' AND updated_at >= ? ${opts.referenceId ? "AND (reference_id = ? OR reference_id IS NULL)" : ""} ORDER BY updated_at DESC LIMIT 1`,
        contact.id, purpose, since, ...(opts.referenceId ? [opts.referenceId] : []),
      );
  if (existing) {
    if (opts.referenceId && existing.reference_id !== opts.referenceId) ctx.db.update("conversations", existing.id, { reference_id: opts.referenceId });
    return ctx.db.byId<ConversationRow>("conversations", existing.id)!;
  }
  return ctx.db.insert<ConversationRow>("conversations", { contact_id: contact.id, channel: contact.channel, purpose, location_id: opts.locationId ?? defaultLocation(ctx), reference_id: opts.referenceId ?? null });
}

export function defaultLocation(ctx: Ctx): string | null {
  const configured = getIntegration(ctx.db, "channels").locationId;
  if (configured && ctx.db.byId("locations", configured)) return configured;
  return ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE active = 1 ORDER BY CASE kind WHEN 'hospitality' THEN 0 WHEN 'hybrid' THEN 1 ELSE 2 END, created_at LIMIT 1")?.id ?? null;
}

function touch(ctx: Ctx, conv: ConversationRow, patch: Record<string, unknown> = {}) {
  ctx.db.update("conversations", conv.id, { updated_at: new Date().toISOString(), ...patch });
  const c = ctx.db.byId<ConversationRow>("conversations", conv.id)!;
  ctx.events.publish({ type: "conversation.updated", conversationId: c.id, purpose: c.purpose, status: c.status, ...(c.location_id ? { locationId: c.location_id } : {}) });
  return c;
}

export function setConversationStatus(ctx: Ctx, id: string, status: ConversationRow["status"]) {
  const conv = ctx.db.byId<ConversationRow>("conversations", id);
  if (!conv) throw notFound("conversation");
  return touch(ctx, conv, { status });
}

export function recordInbound(ctx: Ctx, conv: ConversationRow, sender: string, text: string, externalId?: string | null, meta?: Record<string, unknown>) {
  ctx.db.insert("conversation_messages", { conversation_id: conv.id, direction: "in", sender, body: text, status: "received", external_id: externalId ?? null, meta: meta ?? null, sent_at: new Date().toISOString() });
  return touch(ctx, conv, { unread: conv.unread + 1 });
}

export interface OutgoingOptions {
  sender?: "ai" | "staff" | "system";
  /** WhatsApp template used when the 24 hour window is closed */
  template?: { name: string; params: string[] };
  /** e-mail subject */
  subject?: string;
  /** web and voice answers are delivered in the HTTP response */
  immediate?: boolean;
  meta?: Record<string, unknown>;
  /** purpose in the e-mail outbox */
  purpose?: string;
}

/** Queues a message to the conversation's contact. */
export function sendToConversation(ctx: Ctx, conv: ConversationRow, text: string, opts: OutgoingOptions = {}) {
  if (conv.channel === "email") {
    // e-mail has its own outbox with retries: hand it over right away
    const contact = ctx.db.byId<ContactRow>("channel_contacts", conv.contact_id)!;
    const mail = queueMessage(ctx, { channel: "email", recipient: contact.address, subject: opts.subject ?? companyName(ctx), body: text, purpose: opts.purpose ?? `conversation_${conv.purpose}`, referenceId: conv.reference_id ?? conv.id });
    const m = ctx.db.insert<{ id: string }>("conversation_messages", { conversation_id: conv.id, direction: "out", sender: opts.sender ?? "system", body: text, status: "sent", external_id: mail.id, sent_at: new Date().toISOString(), meta: { subject: opts.subject, ...(opts.meta ?? {}) } });
    touch(ctx, conv);
    return m;
  }
  const immediate = opts.immediate ?? (conv.channel === "web" || conv.channel === "voice");
  const m = ctx.db.insert<{ id: string }>("conversation_messages", {
    conversation_id: conv.id, direction: "out", sender: opts.sender ?? "system", body: text,
    status: immediate ? "sent" : "queued", sent_at: immediate ? new Date().toISOString() : null,
    meta: opts.template || opts.subject || opts.meta ? { ...(opts.meta ?? {}), template: opts.template, subject: opts.subject } : null,
  });
  touch(ctx, conv);
  return m;
}

type OutRow = { id: string; body: string; attempts: number; meta: { template?: { name: string; params: string[] }; subject?: string } | null; channel: ChannelName; address: string; last_inbound_at: string | null; conversation_id: string; purpose: Purpose; reference_id: string | null };

async function deliverOne(ctx: Ctx, m: OutRow): Promise<string | null> {
  switch (m.channel) {
    case "whatsapp": {
      const windowOpen = !!m.last_inbound_at && Date.now() - new Date(m.last_inbound_at).getTime() < 23.5 * 3600_000;
      if (windowOpen || !m.meta?.template) {
        const tpl = getIntegration(ctx.db, "whatsapp").notifyTemplate;
        // outside the window: wrap the text in the general notification template if there is one
        if (!windowOpen && tpl) return whatsappSend(ctx.db, m.address, { template: tpl, params: [m.body] });
        return whatsappSend(ctx.db, m.address, { text: m.body });
      }
      return whatsappSend(ctx.db, m.address, { template: m.meta.template.name, params: m.meta.template.params });
    }
    case "telegram":
      return telegramSend(ctx.db, m.address, m.body);
    case "sms":
      return smsSend(ctx.db, m.address, m.body);
    case "email": {
      const r = queueMessage(ctx, { channel: "email", recipient: m.address, subject: m.meta?.subject ?? companyName(ctx), body: m.body, purpose: `conversation_${m.purpose}`, referenceId: m.reference_id ?? m.conversation_id });
      return r.id;
    }
    default:
      return null;
  }
}

/** Delivers queued chat messages (background job; also called right after a webhook was handled). */
export async function deliverChannelMessages(ctx: Ctx, opts: { conversationId?: string; limit?: number } = {}) {
  const rows = ctx.db.all<OutRow>(
    `SELECT m.id, m.body, m.attempts, m.meta_json, m.conversation_id, c.channel, c.purpose, c.reference_id, k.address, k.last_inbound_at
       FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id JOIN channel_contacts k ON k.id = c.contact_id
      WHERE m.direction = 'out' AND m.status = 'queued' AND m.attempts < 5 ${opts.conversationId ? "AND m.conversation_id = ?" : ""}
      ORDER BY m.created_at LIMIT ?`,
    ...(opts.conversationId ? [opts.conversationId] : []), opts.limit ?? 50,
  );
  let sent = 0;
  for (const m of rows) {
    if (!channelConfigured(ctx.db, m.channel)) {
      ctx.db.update("conversation_messages", m.id, { status: "logged", sent_at: new Date().toISOString() });
      continue;
    }
    try {
      const externalId = await deliverOne(ctx, m);
      ctx.db.update("conversation_messages", m.id, { status: "sent", external_id: externalId, sent_at: new Date().toISOString(), attempts: m.attempts + 1, error: null });
      sent++;
    } catch (e) {
      const attempts = m.attempts + 1;
      ctx.db.update("conversation_messages", m.id, { status: attempts >= 5 ? "failed" : "queued", attempts, error: (e as Error).message.slice(0, 500) });
      logIntegration(ctx.db, m.channel, "out", "send", "error", `${(e as Error).message} ${JSON.stringify((e as { body?: unknown }).body ?? "")}`);
    }
  }
  return sent;
}

/** Delivery receipts (WhatsApp statuses). */
export function applyStatusUpdates(ctx: Ctx, updates: StatusUpdate[]) {
  const rank: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };
  for (const u of updates) {
    const m = ctx.db.get<{ id: string; status: string }>("SELECT id, status FROM conversation_messages WHERE external_id = ? AND direction = 'out'", u.externalId);
    if (!m || (rank[m.status] ?? 0) >= rank[u.status]) continue;
    ctx.db.update("conversation_messages", m.id, { status: u.status, error: u.error ?? null });
  }
}

// ---------------------------------------------------------------------------- team notifications

/**
 * Sends a notification to employees with a notification channel (Telegram, WhatsApp, SMS or
 * e-mail) who hold `permission` and work at the location.
 */
export function notifyTeam(ctx: Ctx, n: { text: string; locationId?: string | null; permission?: string; referenceId?: string | null }) {
  if (getIntegration(ctx.db, "channels").notifyTeam === false) return 0;
  const employees = ctx.db.all<{ id: string; location_ids: string[]; permissions: string[] }>(
    `SELECT e.id, e.location_ids_json, r.permissions_json FROM employees e JOIN roles r ON r.id = e.role_id
      WHERE e.active = 1 AND e.notify_channel IS NOT NULL AND e.notify_channel != 'none'`,
  );
  let count = 0;
  for (const e of employees) {
    if (n.permission && !e.permissions.includes(n.permission)) continue;
    if (n.locationId && e.location_ids.length && !e.location_ids.includes(n.locationId)) continue;
    const contact = employeeContact(ctx, e.id);
    if (!contact) continue;
    const conv = openConversation(ctx, contact, "team", { locationId: n.locationId });
    sendToConversation(ctx, conv, n.text, { sender: "system", subject: `${companyName(ctx)}: Team`, meta: n.referenceId ? { reference: n.referenceId } : undefined });
    count++;
  }
  return count;
}

// ---------------------------------------------------------------------------- inbound

export interface InboundResult {
  conversationId: string | null;
  /** answer for channels that reply in the HTTP response (website chat, phone) */
  reply: string | null;
  endCall?: boolean;
  transfer?: boolean;
  /** language of the answer (phone: next speech recognition language) */
  lang?: string;
}

/** Hooks set by the supplier and reservation modules (avoids an import cycle). */
export const handlers: {
  supplier?: (ctx: Ctx, conv: ConversationRow, contact: ContactRow, msg: InboundMessage) => Promise<string | null>;
  guest?: (ctx: Ctx, conv: ConversationRow, contact: ContactRow, msg: InboundMessage, mode: "chat" | "voice") => Promise<{ reply: string | null; endCall?: boolean; transfer?: boolean; lang?: string }>;
} = {};

/** Handles one inbound message from any channel. */
export async function handleInbound(ctx: Ctx, msg: InboundMessage, opts: { locationId?: string | null; conversationId?: string } = {}): Promise<InboundResult> {
  const contact0 = contactFor(ctx, msg.channel, msg.from, msg.name);
  const patch: Record<string, unknown> = { last_inbound_at: new Date().toISOString() };
  if (!contact0.language && isLang(msg.language?.slice(0, 2))) patch.language = msg.language!.slice(0, 2);
  ctx.db.update("channel_contacts", contact0.id, patch);
  let contact = ctx.db.byId<ContactRow>("channel_contacts", contact0.id)!;
  logIntegration(ctx.db, msg.channel, "in", "message", "ok", `${contact.kind} ${contact.address.slice(-4)}`);

  // link a chat to a supplier or employee
  const linked = tryLink(ctx, contact, msg.text);
  if (linked) {
    contact = ctx.db.byId<ContactRow>("channel_contacts", contact.id)!;
    const conv = openConversation(ctx, contact, contact.kind === "supplier" ? "supplier" : contact.kind === "employee" ? "team" : "reservation");
    recordInbound(ctx, conv, contact.kind, msg.text, msg.externalId);
    sendToConversation(ctx, conv, linked, { sender: "system" });
    await deliverChannelMessages(ctx);
    return { conversationId: conv.id, reply: linked };
  }

  if (contact.kind === "supplier") {
    const conv = opts.conversationId ? ctx.db.byId<ConversationRow>("conversations", opts.conversationId)! : openConversation(ctx, contact, "supplier");
    const c = recordInbound(ctx, conv, "supplier", msg.text, msg.externalId, msg.subject ? { subject: msg.subject } : undefined);
    const reply = handlers.supplier ? await handlers.supplier(ctx, c, contact, msg) : null;
    await deliverChannelMessages(ctx);
    return { conversationId: conv.id, reply };
  }

  if (contact.kind === "employee") {
    const conv = openConversation(ctx, contact, "team");
    const c = recordInbound(ctx, conv, "employee", msg.text, msg.externalId);
    const word = msg.text.trim().toUpperCase();
    let reply: string | null = null;
    if (word === "STOP") {
      ctx.db.update("employees", contact.employee_id!, { notify_channel: "none" });
      reply = sysText("notificationsOff", contact.language);
    } else if (word === "START") {
      ctx.db.update("employees", contact.employee_id!, { notify_channel: contact.channel });
      reply = sysText("notificationsOn", contact.language);
    } else {
      touch(ctx, c, { status: "needs_attention" });
      reply = sysText("teamReceived", contact.language);
    }
    sendToConversation(ctx, c, reply, { sender: "system" });
    await deliverChannelMessages(ctx);
    return { conversationId: conv.id, reply };
  }

  // guests: reservations
  const conv = opts.conversationId ? ctx.db.byId<ConversationRow>("conversations", opts.conversationId)! : openConversation(ctx, contact, "reservation", { locationId: opts.locationId });
  const c = recordInbound(ctx, conv, "guest", msg.text, msg.externalId);
  if (c.status === "needs_attention" && msg.channel !== "voice") {
    // staff has taken over: no automatic answer
    notifyTeam(ctx, { text: `💬 ${contact.name ?? contact.address}: ${msg.text.slice(0, 300)}`, locationId: c.location_id, permission: "reservations.manage", referenceId: c.id });
    await deliverChannelMessages(ctx);
    return { conversationId: c.id, reply: null };
  }
  const res = handlers.guest ? await handlers.guest(ctx, c, contact, msg, msg.channel === "voice" ? "voice" : "chat") : { reply: null };
  if (res.reply) sendToConversation(ctx, ctx.db.byId<ConversationRow>("conversations", c.id)!, res.reply, { sender: "ai" });
  await deliverChannelMessages(ctx);
  return { conversationId: c.id, ...res };
}

// ---------------------------------------------------------------------------- inbox (back office)

const PURPOSE_PERMISSION: Record<Purpose, string> = { reservation: "reservations.manage", supplier: "purchasing.manage", team: "employees.manage" };
export const allowedPurposes = (perms: string[]) => (Object.keys(PURPOSE_PERMISSION) as Purpose[]).filter((p) => perms.includes(PURPOSE_PERMISSION[p]));

export function listConversations(ctx: Ctx, perms: string[], q: { purpose?: string; status?: string; locationId?: string; search?: string } = {}) {
  const purposes = allowedPurposes(perms).filter((p) => !q.purpose || p === q.purpose);
  if (!purposes.length) return [];
  const where = [`c.purpose IN (${purposes.map(() => "?").join(",")})`];
  const params: unknown[] = [...purposes];
  if (q.status) (where.push("c.status = ?"), params.push(q.status));
  if (q.locationId) (where.push("(c.location_id = ? OR c.location_id IS NULL)"), params.push(q.locationId));
  if (q.search) (where.push("(k.name LIKE ? OR k.address LIKE ?)"), params.push(`%${q.search}%`, `%${q.search}%`));
  return ctx.db.all(
    `SELECT c.id, c.channel, c.purpose, c.status, c.unread, c.updated_at, c.reference_id, c.location_id, c.summary, k.name AS contact_name, k.address, k.kind AS contact_kind,
            (SELECT body FROM conversation_messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,
            (SELECT direction FROM conversation_messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS last_direction
       FROM conversations c JOIN channel_contacts k ON k.id = c.contact_id
      WHERE ${where.join(" AND ")} ORDER BY CASE c.status WHEN 'needs_attention' THEN 0 ELSE 1 END, c.updated_at DESC LIMIT 200`,
    ...params,
  );
}

export function getConversation(ctx: Ctx, id: string, perms: string[], opts: { markRead?: boolean } = {}) {
  const c = ctx.db.get<ConversationRow & { contact_name: string | null; address: string; contact_kind: string; supplier_id: string | null; employee_id: string | null }>(
    "SELECT c.*, k.name AS contact_name, k.address, k.kind AS contact_kind, k.supplier_id, k.employee_id FROM conversations c JOIN channel_contacts k ON k.id = c.contact_id WHERE c.id = ?",
    id,
  );
  if (!c || !allowedPurposes(perms).includes(c.purpose)) throw notFound("conversation");
  if (opts.markRead && c.unread) ctx.db.update("conversations", id, { unread: 0 });
  const messages = ctx.db.all("SELECT id, direction, sender, body, status, error, created_at, sent_at FROM conversation_messages WHERE conversation_id = ? ORDER BY created_at, rowid", id);
  const reservations = ctx.db.all("SELECT id, name, party_size, starts_at, status, table_ids_json FROM reservations WHERE conversation_id = ? ORDER BY starts_at", id);
  const { ai_messages: _, ...rest } = c;
  return { ...rest, unread: opts.markRead ? 0 : c.unread, messages, reservations };
}

/** A staff answer in the inbox. Staff taking over stops the AI for this conversation. */
export async function staffReply(ctx: Ctx, id: string, text: string, perms: string[], opts: { takeOver?: boolean } = {}) {
  const c = getConversation(ctx, id, perms);
  const conv = ctx.db.byId<ConversationRow>("conversations", c.id)!;
  sendToConversation(ctx, conv, text, { sender: "staff", immediate: conv.channel === "voice" ? true : conv.channel === "web" ? true : false });
  if (opts.takeOver !== false && conv.purpose === "reservation") touch(ctx, conv, { status: "needs_attention" });
  await deliverChannelMessages(ctx);
  return getConversation(ctx, id, perms);
}

/** Status of all channels for the integrations page. */
export function channelStatus(ctx: Ctx) {
  const base = ctx.config.publicBaseUrl.replace(/\/$/, "");
  const ch = getIntegration(ctx.db, "channels");
  return {
    whatsapp: { configured: channelConfigured(ctx.db, "whatsapp"), webhook: `${base}/api/webhooks/whatsapp` },
    telegram: { configured: channelConfigured(ctx.db, "telegram"), webhook: `${base}/api/webhooks/telegram`, bot: getIntegration(ctx.db, "telegram").botUsername ?? null },
    sms: { configured: channelConfigured(ctx.db, "sms"), webhook: `${base}/api/webhooks/twilio/sms` },
    voice: { configured: channelConfigured(ctx.db, "voice"), webhook: `${base}/api/webhooks/twilio/voice`, number: getIntegration(ctx.db, "voice").number ?? null },
    email: { configured: channelConfigured(ctx.db, "email"), webhook: ch.inboundEmailKey ? `${base}/api/webhooks/email/${ch.inboundEmailKey}` : null },
    web: { configured: true, widget: `${base}/widget.js`, page: `${base}/chat/${defaultLocation(ctx) ?? ""}` },
    stats: ctx.db.get("SELECT COUNT(*) AS conversations, SUM(CASE WHEN status = 'needs_attention' THEN 1 ELSE 0 END) AS needs_attention, SUM(unread) AS unread FROM conversations WHERE updated_at >= ?", new Date(Date.now() - 7 * 86_400_000).toISOString()),
  };
}
