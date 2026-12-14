import nodemailer, { type Transporter } from "nodemailer";
import { docTexts, fillText, formatMoneyIn, LOCALE_TAGS, renderReceiptText } from "@payrio/core";
import { documentLang } from "../i18n.js";
import type { Ctx } from "../context.js";
import { getIntegration, isConfigured, logIntegration } from "../integrations/config.js";
import { http } from "../integrations/http.js";
import { buildReceiptData } from "./printing.js";

/**
 * Outgoing e-mail and SMS. Messages are written to messages_outbox first and
 * delivered by the background job, so a slow mail server never blocks the till.
 * Without SMTP / Twilio settings, messages are kept with status "logged".
 */

export interface OutgoingMessage {
  channel: "email" | "sms";
  recipient: string;
  subject?: string;
  body: string;
  html?: string;
  attachments?: { filename: string; content: string; contentType?: string; encoding?: "base64" | "utf8" }[];
  purpose?: string;
  referenceId?: string;
}

export function queueMessage(ctx: Ctx, m: OutgoingMessage) {
  return ctx.db.insert<{ id: string }>("messages_outbox", {
    channel: m.channel, recipient: m.recipient, subject: m.subject ?? null, body: m.body, html: m.html ?? null,
    attachments: m.attachments ?? null, purpose: m.purpose ?? null, reference_id: m.referenceId ?? null,
  });
}

type OutboxRow = { id: string; channel: "email" | "sms"; recipient: string; subject: string | null; body: string; html: string | null; attachments: OutgoingMessage["attachments"] | null; attempts: number };

let transport: Transporter | undefined;
let transportKey = "";

async function sendEmail(ctx: Ctx, m: OutboxRow) {
  const s = getIntegration(ctx.db, "email");
  const key = JSON.stringify(s);
  if (!transport || key !== transportKey) {
    transport = nodemailer.createTransport({ host: s.smtpHost, port: s.smtpPort ?? 587, secure: s.secure ?? s.smtpPort === 465, auth: s.user ? { user: s.user, pass: s.password } : undefined });
    transportKey = key;
  }
  await transport.sendMail({
    from: s.from, to: m.recipient, subject: m.subject ?? "", text: m.body, html: m.html ?? undefined,
    attachments: m.attachments?.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType, encoding: a.encoding })),
  });
}

async function sendSms(ctx: Ctx, m: OutboxRow) {
  const s = getIntegration(ctx.db, "sms");
  await http(`https://api.twilio.com/2010-04-01/Accounts/${s.accountSid}/Messages.json`, {
    headers: { authorization: `Basic ${Buffer.from(`${s.accountSid}:${s.authToken}`).toString("base64")}` },
    form: { To: m.recipient, From: s.from, Body: m.body },
  });
}

/** Delivers queued messages. Called by the job runner. */
export async function deliverOutbox(ctx: Ctx, limit = 50) {
  const rows = ctx.db.all<OutboxRow>("SELECT * FROM messages_outbox WHERE status = 'queued' AND attempts < 5 ORDER BY created_at LIMIT ?", limit);
  for (const m of rows) {
    const configured = isConfigured(ctx.db, m.channel === "email" ? "email" : "sms");
    if (!configured) {
      ctx.db.update("messages_outbox", m.id, { status: "logged", sent_at: new Date().toISOString() });
      continue;
    }
    try {
      if (m.channel === "email") await sendEmail(ctx, m);
      else await sendSms(ctx, m);
      ctx.db.update("messages_outbox", m.id, { status: "sent", sent_at: new Date().toISOString(), attempts: m.attempts + 1, error: null });
    } catch (e) {
      const attempts = m.attempts + 1;
      ctx.db.update("messages_outbox", m.id, { status: attempts >= 5 ? "failed" : "queued", attempts, error: String((e as Error).message) });
      logIntegration(ctx.db, m.channel, "out", "send", "error", (e as Error).message);
    }
  }
  return rows.length;
}

/** Fills {{placeholders}} in templates. */
export function fillTemplate(template: string, vars: Record<string, unknown>) {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => (vars[k] == null ? "" : String(vars[k])));
}

const htmlEscape = (s: string) => s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);

/**
 * E-mails the receipt of an order. Gift receipts leave out all prices.
 * The text is the same as the printed receipt, including the TSE data.
 */
export function emailReceipt(ctx: Ctx, orderId: string, email: string, opts: { gift?: boolean } = {}) {
  const data = buildReceiptData(ctx, orderId, opts.gift ? "giftReceipt" : undefined);
  const T = docTexts(data.lang);
  let text: string;
  if (opts.gift) {
    const title = T.giftReceipt.toLocaleUpperCase(LOCALE_TAGS[data.lang ?? "de"]);
    text = [data.header.name, ...data.header.address, "", title, "", ...data.lines.map((l) => `${l.quantity} x ${l.name}`), "", `${T.receipt} ${data.receiptNumber}`, ...(data.footer ?? [])].join("\n");
  } else text = renderReceiptText(data, 48);
  const company = ctx.db.getSetting<{ name?: string }>("company", {});
  const subject = `${opts.gift ? T.giftReceipt : T.yourReceipt} ${data.receiptNumber ?? ""} – ${company.name ?? "Payrio"}`;
  const html = `<!doctype html><html><body style="font-family:ui-monospace,Menlo,monospace;background:#f5f5f5;padding:24px"><pre style="background:#fff;padding:24px;max-width:480px;margin:auto;border-radius:8px">${htmlEscape(text)}</pre></body></html>`;
  ctx.db.run("UPDATE orders SET customer_email = COALESCE(customer_email, ?) WHERE id = ?", email, orderId);
  return queueMessage(ctx, { channel: "email", recipient: email, subject, body: text, html, purpose: opts.gift ? "gift_receipt" : "receipt", referenceId: orderId });
}

/** SMS receipt: a short text with a link to the digital receipt. */
export function smsReceipt(ctx: Ctx, orderId: string, phone: string) {
  const o = ctx.db.byId<{ total: number; receipt_number: string; id: string; location_id: string }>("orders", orderId);
  if (!o) throw new Error("order not found");
  const url = `${ctx.config.publicBaseUrl}/receipt/${o.id}`;
  const lang = documentLang(ctx, o.location_id);
  const body = fillText(docTexts(lang).receiptSms, { number: o.receipt_number ?? "", amount: formatMoneyIn(lang, o.total), url });
  return queueMessage(ctx, { channel: "sms", recipient: phone, body, purpose: "receipt", referenceId: orderId });
}
