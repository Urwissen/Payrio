import { createHmac } from "node:crypto";
import type { Db } from "../db/index.js";
import { getIntegration, isConfigured } from "./config.js";
import { header, hmacHex, http, IntegrationError, safeEqual } from "./http.js";

/**
 * Provider adapters for chat channels. Each adapter sends plain text and turns a provider
 * webhook into neutral inbound messages; the conversation logic lives in services/channels.ts.
 *
 *  - WhatsApp Business Cloud API (Meta Graph API)
 *  - Telegram Bot API
 *  - SMS and phone calls through Twilio
 */

export type ChannelName = "whatsapp" | "telegram" | "sms" | "voice" | "web" | "email";
export const CHAT_CHANNELS: ChannelName[] = ["whatsapp", "telegram", "sms", "voice", "web", "email"];

export interface InboundMessage {
  channel: ChannelName;
  /** phone number (digits only), Telegram chat id, web session or e-mail address */
  from: string;
  name?: string | null;
  text: string;
  externalId?: string | null;
  /** language hint from the provider (Telegram user language) */
  language?: string | null;
  /** e-mail subject, used to find the purchase order a supplier answers */
  subject?: string | null;
}

export interface StatusUpdate {
  externalId: string;
  status: "sent" | "delivered" | "read" | "failed";
  error?: string;
}

/** Phone numbers are stored as digits with country code (WhatsApp format, no +). */
export function normalisePhone(raw: string, defaultCountry = "49"): string {
  let p = raw.replace(/[^\d+]/g, "");
  if (p.startsWith("+")) p = p.slice(1);
  else if (p.startsWith("00")) p = p.slice(2);
  else if (p.startsWith("0")) p = defaultCountry + p.slice(1);
  return p;
}

// ---------------------------------------------------------------------------- WhatsApp

const graph = (db: Db) => {
  const s = getIntegration(db, "whatsapp");
  return { s, base: `https://graph.facebook.com/${s.apiVersion || "v23.0"}/${s.phoneNumberId}` };
};

/**
 * Sends a WhatsApp message. Free text is only allowed within 24 hours after the contact's last
 * message; outside that window an approved template is used (`template` with body parameters).
 */
export async function whatsappSend(db: Db, to: string, msg: { text: string } | { template: string; params: string[]; language?: string }): Promise<string | null> {
  const { s, base } = graph(db);
  const payload =
    "text" in msg
      ? { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { preview_url: true, body: msg.text.slice(0, 4096) } }
      : {
          messaging_product: "whatsapp", to, type: "template",
          template: {
            name: msg.template,
            language: { code: msg.language ?? s.templateLanguage ?? "de" },
            // template parameters must not contain line breaks or tabs
            components: msg.params.length ? [{ type: "body", parameters: msg.params.map((p) => ({ type: "text", text: p.replace(/[\n\t]+/g, " · ").replace(/ {4,}/g, " ").slice(0, 1000) })) }] : [],
          },
        };
  const res = await http<{ messages?: { id: string }[] }>(`${base}/messages`, { headers: { authorization: `Bearer ${s.accessToken}` }, json: payload });
  return res.data.messages?.[0]?.id ?? null;
}

/** Checks X-Hub-Signature-256 (HMAC-SHA256 of the raw body with the app secret). */
export function whatsappVerify(db: Db, rawBody: string, headers: Record<string, string | string[] | undefined>) {
  const secret = getIntegration(db, "whatsapp").appSecret;
  if (!secret) return; // not configured yet: accepted so the setup can be tested; configure the app secret in production
  const sig = header(headers, "x-hub-signature-256");
  if (!safeEqual(sig, `sha256=${hmacHex(secret, rawBody)}`)) throw new IntegrationError("Invalid WhatsApp signature", 401);
}

interface WaWebhook {
  entry?: {
    changes?: {
      value?: {
        contacts?: { wa_id: string; profile?: { name?: string } }[];
        messages?: { from: string; id: string; type: string; text?: { body: string }; button?: { text: string }; interactive?: { button_reply?: { title: string }; list_reply?: { title: string } }; audio?: unknown; image?: { caption?: string } }[];
        statuses?: { id: string; status: string; errors?: { title?: string; message?: string }[] }[];
      };
    }[];
  }[];
}

export function whatsappParse(body: unknown): { messages: InboundMessage[]; statuses: StatusUpdate[] } {
  const messages: InboundMessage[] = [];
  const statuses: StatusUpdate[] = [];
  for (const e of (body as WaWebhook).entry ?? [])
    for (const c of e.changes ?? []) {
      const v = c.value ?? {};
      for (const m of v.messages ?? []) {
        const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? m.image?.caption ?? (m.type === "audio" ? "[Sprachnachricht]" : `[${m.type}]`);
        messages.push({ channel: "whatsapp", from: m.from, name: v.contacts?.find((x) => x.wa_id === m.from)?.profile?.name ?? null, text, externalId: m.id });
      }
      for (const st of v.statuses ?? []) {
        if (["sent", "delivered", "read", "failed"].includes(st.status))
          statuses.push({ externalId: st.id, status: st.status as StatusUpdate["status"], error: st.errors?.map((x) => x.message ?? x.title).join("; ") });
      }
    }
  return { messages, statuses };
}

// ---------------------------------------------------------------------------- Telegram

const tgUrl = (db: Db, method: string) => `https://api.telegram.org/bot${getIntegration(db, "telegram").botToken}/${method}`;

export async function telegramSend(db: Db, chatId: string, text: string): Promise<string | null> {
  const res = await http<{ ok: boolean; result?: { message_id: number } }>(tgUrl(db, "sendMessage"), { json: { chat_id: chatId, text: text.slice(0, 4096), link_preview_options: { is_disabled: true } } });
  return res.data.result ? String(res.data.result.message_id) : null;
}

/** Registers the webhook with Telegram (secret token header is checked on every update). */
export async function telegramSetWebhook(db: Db, url: string) {
  const s = getIntegration(db, "telegram");
  const res = await http<{ ok: boolean; description?: string }>(tgUrl(db, "setWebhook"), { json: { url, secret_token: s.webhookSecret || undefined, allowed_updates: ["message", "edited_message"] } });
  const me = await http<{ result?: { username?: string } }>(tgUrl(db, "getMe"));
  return { ok: res.data.ok, description: res.data.description, username: me.data.result?.username ?? null };
}

export function telegramVerify(db: Db, headers: Record<string, string | string[] | undefined>) {
  const secret = getIntegration(db, "telegram").webhookSecret;
  if (!secret) return;
  if (!safeEqual(header(headers, "x-telegram-bot-api-secret-token"), secret)) throw new IntegrationError("Invalid Telegram secret token", 401);
}

interface TgUpdate {
  message?: { message_id: number; chat: { id: number; type: string }; from?: { first_name?: string; last_name?: string; language_code?: string }; text?: string; caption?: string; voice?: unknown; contact?: { phone_number: string } };
  edited_message?: TgUpdate["message"];
}

export function telegramParse(body: unknown): InboundMessage | null {
  const m = (body as TgUpdate).message ?? (body as TgUpdate).edited_message;
  if (!m || m.chat.type !== "private") return null;
  const text = m.text ?? m.caption ?? (m.contact ? `Meine Telefonnummer: ${m.contact.phone_number}` : m.voice ? "[Sprachnachricht]" : null);
  if (!text) return null;
  const name = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ") || null;
  return { channel: "telegram", from: String(m.chat.id), name, text, externalId: String(m.message_id), language: m.from?.language_code ?? null };
}

// ---------------------------------------------------------------------------- Twilio (SMS and voice)

export function twilioCredentials(db: Db) {
  const v = getIntegration(db, "voice");
  const sms = getIntegration(db, "sms");
  return { accountSid: v.accountSid || sms.accountSid, authToken: v.authToken || sms.authToken, from: sms.from };
}

export async function smsSend(db: Db, to: string, text: string): Promise<string | null> {
  const s = getIntegration(db, "sms");
  const res = await http<{ sid?: string }>(`https://api.twilio.com/2010-04-01/Accounts/${s.accountSid}/Messages.json`, {
    headers: { authorization: `Basic ${Buffer.from(`${s.accountSid}:${s.authToken}`).toString("base64")}` },
    form: { To: `+${to}`, From: s.from, Body: text },
  });
  return res.data.sid ?? null;
}

/**
 * Twilio request signature: base64(HMAC-SHA1(authToken, url + sorted form key/value pairs)).
 * Skipped while no auth token is configured (local testing).
 */
export function twilioVerify(db: Db, url: string, params: Record<string, string>, headers: Record<string, string | string[] | undefined>) {
  const token = twilioCredentials(db).authToken;
  if (!token) return;
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  const expected = createHmac("sha1", token).update(data).digest("base64");
  if (!safeEqual(header(headers, "x-twilio-signature"), expected)) throw new IntegrationError("Invalid Twilio signature", 401);
}

const xml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);

export const SPEECH_LOCALES: Record<string, string> = { de: "de-DE", en: "en-GB", ka: "ka-GE" };

/** TwiML: say something, then listen for the caller's answer (speech) and post it to `action`. */
export function twimlGather(opts: { say: string; action: string; lang: string; voice?: string; hints?: string }) {
  const locale = SPEECH_LOCALES[opts.lang] ?? "de-DE";
  // the configured voice is used for its own language; other languages use Twilio's default voice for the locale
  const voice = opts.voice && opts.voice.includes(locale) ? ` voice="${xml(opts.voice)}"` : "";
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="speech" language="${locale}" speechTimeout="auto" speechModel="googlev2_telephony" action="${xml(opts.action)}" method="POST"${opts.hints ? ` hints="${xml(opts.hints)}"` : ""}><Say language="${locale}"${voice}>${xml(opts.say)}</Say></Gather><Redirect method="POST">${xml(opts.action)}</Redirect></Response>`;
}

export function twimlSayHangup(say: string, lang: string, voice?: string) {
  const locale = SPEECH_LOCALES[lang] ?? "de-DE";
  const v = voice && voice.includes(locale) ? ` voice="${xml(voice)}"` : "";
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say language="${locale}"${v}>${xml(say)}</Say><Hangup/></Response>`;
}

export function twimlTransfer(say: string, lang: string, number: string) {
  const locale = SPEECH_LOCALES[lang] ?? "de-DE";
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say language="${locale}">${xml(say)}</Say><Dial>${xml(number)}</Dial></Response>`;
}

/** Whether a channel can actually deliver (otherwise outgoing messages are only logged). */
export function channelConfigured(db: Db, channel: ChannelName): boolean {
  switch (channel) {
    case "whatsapp":
      return isConfigured(db, "whatsapp");
    case "telegram":
      return isConfigured(db, "telegram");
    case "sms":
      return isConfigured(db, "sms");
    case "email":
      return isConfigured(db, "email");
    case "voice":
      return !!getIntegration(db, "voice").enabled;
    case "web":
      return true;
  }
}
