import { Socket } from "node:net";
import type { Ctx } from "../context.js";
import { Db } from "../db/index.js";
import { badRequest } from "../errors.js";
import { getIntegration } from "../integrations/config.js";
import { http } from "../integrations/http.js";

/**
 * Card payment terminals.
 *
 *  - "simulator": approves every amount except ones ending in ,13 (declined) for testing.
 *  - "external": the cashier runs the payment on a standalone terminal and confirms it.
 *  - "zvt": German ZVT protocol (ZVT-ECR interface, TCP) as used by most German terminals
 *    (Ingenico, Verifone, CCV, Worldline ...). Implements registration, authorisation,
 *    pre-authorisation (reservation), booking of a reservation and abort.
 *  - "sumup": SumUp Solo readers through the SumUp Cloud API; the result arrives by webhook.
 *  - "stripe": Stripe Terminal smart readers (WisePOS E, S700) driven from the server.
 *
 * Pre-authorisation reserves an amount on the card (bar tabs); capture books the final
 * amount (with tip) and release cancels the reservation.
 */
export interface TerminalResult {
  approved: boolean;
  reference?: string;
  cardBrand?: string;
  cardLast4?: string;
  message?: string;
}

export interface PaymentTerminal {
  readonly provider: string;
  pay(amount: number): Promise<TerminalResult>;
  abort?(): Promise<void>;
  /** Reserves an amount on the card (bar tab). */
  preauthorize?(amount: number): Promise<TerminalResult>;
  /** Books a reservation with the final amount (may be below or, within limits, above the reserved amount). */
  capture?(reference: string, amount: number, reserved: number): Promise<TerminalResult>;
  /** Cancels a reservation. */
  release?(reference: string, reserved: number): Promise<TerminalResult>;
}

export interface TerminalConfig {
  type: "simulator" | "external" | "zvt" | "sumup" | "stripe";
  host?: string;
  port?: number;
  password?: string; // 6 digit ZVT password, default 000000
  /** SumUp reader id or Stripe Terminal reader id (tmr_...) */
  readerId?: string;
}

export function terminalConfig(db: Db, registerId: string): TerminalConfig {
  const all = db.getSetting<Record<string, TerminalConfig>>("terminals", {});
  return all[registerId] ?? { type: "simulator" };
}

export function terminalFor(ctx: Ctx, registerId: string): PaymentTerminal {
  const cfg = terminalConfig(ctx.db, registerId);
  if (cfg.type === "zvt") {
    if (!cfg.host) throw badRequest("ZVT terminal host is not configured");
    return new ZvtTerminal(cfg.host, cfg.port ?? 20007, cfg.password ?? "000000");
  }
  if (cfg.type === "sumup") {
    if (!cfg.readerId) throw badRequest("SumUp reader id is not configured");
    return new SumUpTerminal(ctx, registerId, cfg.readerId);
  }
  if (cfg.type === "stripe") {
    if (!cfg.readerId) throw badRequest("Stripe reader id is not configured");
    return new StripeTerminal(ctx.db, cfg.readerId);
  }
  if (cfg.type === "external") return { provider: "external", pay: async () => ({ approved: true, message: "Confirm on the external terminal" }) };
  return new SimulatorTerminal();
}

export class SimulatorTerminal implements PaymentTerminal {
  readonly provider = "simulator";
  async pay(amount: number): Promise<TerminalResult> {
    await new Promise((r) => setTimeout(r, 50));
    if (amount % 100 === 13) return { approved: false, message: "Declined by issuer (simulated)" };
    return { approved: true, reference: `SIM${Date.now().toString().slice(-8)}`, cardBrand: "VISA", cardLast4: "4242" };
  }
  async preauthorize(amount: number): Promise<TerminalResult> {
    const r = await this.pay(amount);
    return r.approved ? { ...r, reference: `PRE${Date.now().toString().slice(-8)}` } : r;
  }
  async capture(reference: string, amount: number, reserved: number): Promise<TerminalResult> {
    // card schemes allow a small overshoot for tips (simulated: 20 %)
    if (amount > Math.round(reserved * 1.2)) return { approved: false, message: "Amount exceeds the reservation (simulated)" };
    return { approved: true, reference: reference.replace("PRE", "CAP"), cardBrand: "VISA", cardLast4: "4242" };
  }
  async release(reference: string): Promise<TerminalResult> {
    return { approved: true, reference };
  }
}

// ---------------------------------------------------------------------------
// SumUp Cloud API (Solo readers)
// ---------------------------------------------------------------------------

const SUMUP_API = "https://api.sumup.com/v0.1";

/**
 * Starts a checkout on a SumUp Solo reader. The result is posted to
 * /api/webhooks/terminals/sumup; `pay` waits for it (the POS shows "follow the reader").
 */
export class SumUpTerminal implements PaymentTerminal {
  readonly provider = "sumup";
  constructor(
    private ctx: Ctx,
    private registerId: string,
    private readerId: string,
    private timeoutMs = 120_000,
    private pollMs = 500,
  ) {}

  private cfg() {
    const c = getIntegration(this.ctx.db, "sumup");
    if (!c.apiKey || !c.merchantCode) throw badRequest("SumUp is not configured (API key and merchant code)");
    return c as { apiKey: string; merchantCode: string };
  }

  async pay(amount: number): Promise<TerminalResult> {
    const c = this.cfg();
    const row = this.ctx.db.insert<{ id: string }>("terminal_checkouts", { provider: "sumup", register_id: this.registerId, amount });
    const currency = getIntegration(this.ctx.db, "locale").currency ?? "EUR";
    try {
      const res = await http<{ data?: { client_transaction_id?: string } }>(`${SUMUP_API}/merchants/${encodeURIComponent(c.merchantCode)}/readers/${encodeURIComponent(this.readerId)}/checkout`, {
        headers: { authorization: `Bearer ${c.apiKey}` },
        json: { total_amount: { currency, value: amount, minor_unit: 2 }, return_url: `${this.ctx.config.publicBaseUrl.replace(/\/$/, "")}/api/webhooks/terminals/sumup`, description: `Payrio ${row.id.slice(0, 8)}` },
      });
      this.ctx.db.update("terminal_checkouts", row.id, { external_id: res.data?.data?.client_transaction_id ?? null });
    } catch (e) {
      this.ctx.db.update("terminal_checkouts", row.id, { status: "failed", message: (e as Error).message });
      return { approved: false, message: (e as Error).message };
    }
    const end = Date.now() + this.timeoutMs;
    while (Date.now() < end) {
      const r = this.ctx.db.byId<{ status: string; message: string | null; external_id: string | null; card_brand: string | null; card_last4: string | null }>("terminal_checkouts", row.id)!;
      if (r.status === "successful") return { approved: true, reference: r.external_id ?? row.id, cardBrand: r.card_brand ?? undefined, cardLast4: r.card_last4 ?? undefined };
      if (r.status !== "pending") return { approved: false, message: r.message ?? "Payment failed on the reader" };
      await new Promise((res) => setTimeout(res, this.pollMs));
    }
    await this.abort().catch(() => undefined);
    this.ctx.db.update("terminal_checkouts", row.id, { status: "cancelled", message: "Timeout" });
    return { approved: false, message: "Timeout waiting for the reader" };
  }

  async abort() {
    const c = this.cfg();
    await http(`${SUMUP_API}/merchants/${encodeURIComponent(c.merchantCode)}/readers/${encodeURIComponent(this.readerId)}/terminate`, { method: "POST", headers: { authorization: `Bearer ${c.apiKey}` } });
  }
}

/** Webhook from SumUp: { event_type: "solo.transaction.updated", payload: { client_transaction_id, status, failure_reason } }. */
export function handleSumUpWebhook(db: Db, body: { event_type?: string; payload?: { client_transaction_id?: string; status?: string; failure_reason?: string; card?: { type?: string; last_4_digits?: string } } }) {
  const p = body.payload;
  if (!p?.client_transaction_id) return { ok: false };
  const row = db.get<{ id: string }>("SELECT id FROM terminal_checkouts WHERE provider = 'sumup' AND external_id = ?", p.client_transaction_id);
  if (!row) return { ok: false };
  const status = p.status === "successful" ? "successful" : p.status === "failed" ? "failed" : "pending";
  db.update("terminal_checkouts", row.id, { status, message: p.failure_reason ?? null, card_brand: p.card?.type ?? null, card_last4: p.card?.last_4_digits ?? null, updated_at: new Date().toISOString() });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Stripe Terminal (server-driven smart readers)
// ---------------------------------------------------------------------------

interface StripeReader {
  action?: { status: "in_progress" | "succeeded" | "failed"; failure_message?: string | null; failure_code?: string | null } | null;
}
interface StripeIntent {
  id: string;
  status: string;
  latest_charge?: { payment_method_details?: { card_present?: { brand?: string; last4?: string } } } | string | null;
}

export class StripeTerminal implements PaymentTerminal {
  readonly provider = "stripe";
  constructor(
    private db: Db,
    private readerId: string,
    private timeoutMs = 120_000,
    private pollMs = 1000,
    private base = "https://api.stripe.com",
  ) {}

  private headers() {
    const key = getIntegration(this.db, "stripe").secretKey;
    if (!key) throw badRequest("Stripe is not configured");
    return { authorization: `Bearer ${key}` };
  }

  private async run(amount: number, capture: "automatic" | "manual"): Promise<TerminalResult> {
    const currency = (getIntegration(this.db, "locale").currency ?? "EUR").toLowerCase();
    const intent = (
      await http<StripeIntent>(`${this.base}/v1/payment_intents`, {
        headers: this.headers(),
        form: { amount, currency, "payment_method_types[]": "card_present", capture_method: capture },
      })
    ).data;
    await http(`${this.base}/v1/terminal/readers/${encodeURIComponent(this.readerId)}/process_payment_intent`, { headers: this.headers(), form: { payment_intent: intent.id } });
    const end = Date.now() + this.timeoutMs;
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, this.pollMs));
      const reader = (await http<StripeReader>(`${this.base}/v1/terminal/readers/${encodeURIComponent(this.readerId)}`, { headers: this.headers() })).data;
      const st = reader.action?.status;
      if (st === "failed") return { approved: false, message: reader.action?.failure_message ?? "Payment failed on the reader" };
      if (st === "succeeded" || !reader.action) break;
    }
    const pi = (await http<StripeIntent>(`${this.base}/v1/payment_intents/${intent.id}?expand[]=latest_charge`, { headers: this.headers() })).data;
    const ok = capture === "manual" ? pi.status === "requires_capture" : pi.status === "succeeded";
    if (!ok) {
      await this.abort().catch(() => undefined);
      return { approved: false, message: `Payment not completed (${pi.status})` };
    }
    const card = typeof pi.latest_charge === "object" ? pi.latest_charge?.payment_method_details?.card_present : undefined;
    return { approved: true, reference: pi.id, cardBrand: card?.brand, cardLast4: card?.last4 };
  }

  pay(amount: number) {
    return this.run(amount, "automatic");
  }
  preauthorize(amount: number) {
    return this.run(amount, "manual");
  }
  async capture(reference: string, amount: number): Promise<TerminalResult> {
    const pi = (await http<StripeIntent>(`${this.base}/v1/payment_intents/${reference}/capture`, { headers: this.headers(), form: { amount_to_capture: amount } })).data;
    return { approved: pi.status === "succeeded", reference: pi.id, message: pi.status === "succeeded" ? undefined : `Capture failed (${pi.status})` };
  }
  async release(reference: string): Promise<TerminalResult> {
    const pi = (await http<StripeIntent>(`${this.base}/v1/payment_intents/${reference}/cancel`, { headers: this.headers(), form: {} })).data;
    return { approved: pi.status === "canceled", reference: pi.id };
  }
  async abort() {
    await http(`${this.base}/v1/terminal/readers/${encodeURIComponent(this.readerId)}/cancel_action`, { headers: this.headers(), form: {} });
  }
}

// ---------------------------------------------------------------------------
// ZVT
// ---------------------------------------------------------------------------

const ACK = Buffer.from([0x80, 0x00, 0x00]);

export function bcd(value: number | string, bytes: number): Buffer {
  const s = String(value).padStart(bytes * 2, "0");
  if (s.length > bytes * 2) throw new Error("Value too long for BCD field");
  return Buffer.from(s, "hex");
}

export function apdu(cls: number, ins: number, data: Buffer = Buffer.alloc(0)): Buffer {
  const len = data.length < 0xff ? Buffer.from([data.length]) : Buffer.from([0xff, data.length & 0xff, data.length >> 8]);
  return Buffer.concat([Buffer.from([cls, ins]), len, data]);
}

/** Registration (06 00): password, config byte (ECR prints receipts, ECR controls payment), currency EUR. */
export const registrationApdu = (password: string) => apdu(0x06, 0x00, Buffer.concat([bcd(password, 3), Buffer.from([0x86]), Buffer.from([0x09, 0x78])]));

/** Authorisation (06 01): BMP 04 amount (6 byte BCD cents) + BMP 49 currency. */
export const authorizationApdu = (amountCents: number) => apdu(0x06, 0x01, Buffer.concat([Buffer.from([0x04]), bcd(amountCents, 6), Buffer.from([0x49, 0x09, 0x78])]));

export const abortApdu = () => apdu(0x06, 0xb0);

/** Reservation / pre-authorisation (06 22): BMP 04 amount + BMP 49 currency. */
export const reservationApdu = (amountCents: number) => apdu(0x06, 0x22, Buffer.concat([Buffer.from([0x04]), bcd(amountCents, 6), Buffer.from([0x49, 0x09, 0x78])]));

/** Book total of a reservation (06 24): BMP 87 receipt number of the reservation + BMP 04 final amount. */
export const bookReservationApdu = (receiptNo: string, amountCents: number) => apdu(0x06, 0x24, Buffer.concat([Buffer.from([0x87]), bcd(receiptNo, 2), Buffer.from([0x04]), bcd(amountCents, 6), Buffer.from([0x49, 0x09, 0x78])]));

/** Partial reversal of a reservation (06 25): releases the given amount of the reservation. */
export const partialReversalApdu = (receiptNo: string, amountCents: number) => apdu(0x06, 0x25, Buffer.concat([Buffer.from([0x87]), bcd(receiptNo, 2), Buffer.from([0x04]), bcd(amountCents, 6), Buffer.from([0x49, 0x09, 0x78])]));

/** Splits a byte stream into APDUs. Returns frames and the unconsumed rest. */
export function parseFrames(buf: Buffer): { frames: { cls: number; ins: number; data: Buffer }[]; rest: Buffer } {
  const frames: { cls: number; ins: number; data: Buffer }[] = [];
  let i = 0;
  while (buf.length - i >= 3) {
    let len = buf[i + 2];
    let header = 3;
    if (len === 0xff) {
      if (buf.length - i < 5) break;
      len = buf[i + 3] | (buf[i + 4] << 8);
      header = 5;
    }
    if (buf.length - i < header + len) break;
    frames.push({ cls: buf[i], ins: buf[i + 1], data: buf.subarray(i + header, i + header + len) });
    i += header + len;
  }
  return { frames, rest: buf.subarray(i) };
}

const FIXED_BMP: Record<number, number> = {
  0x27: 1, 0x04: 6, 0x0b: 3, 0x0c: 3, 0x0d: 2, 0x0e: 2, 0x17: 2, 0x19: 1, 0x29: 4, 0x2a: 15, 0x37: 3, 0x3b: 8, 0x49: 2, 0x87: 2, 0x88: 3, 0x8a: 1, 0x8c: 1, 0xa0: 1, 0xba: 5,
};
const LLVAR = new Set([0x22, 0x23, 0x2d, 0x2e, 0x8b, 0x92]);
const LLLVAR = new Set([0x24, 0x3c, 0x60, 0x3d]);
const CARD_TYPES: Record<number, string> = { 5: "girocard", 6: "Mastercard", 10: "VISA", 8: "American Express", 12: "Diners", 14: "JCB", 46: "Maestro", 117: "V PAY" };

/** Parses the BMP fields of a status information message (04 0F). */
export function parseStatusInfo(data: Buffer): { result?: number; amount?: number; trace?: string; pan?: string; cardType?: number; receiptNo?: string } {
  const out: ReturnType<typeof parseStatusInfo> = {};
  let i = 0;
  while (i < data.length) {
    const bmp = data[i++];
    let value: Buffer<ArrayBufferLike>;
    if (FIXED_BMP[bmp] !== undefined) {
      value = data.subarray(i, i + FIXED_BMP[bmp]);
      i += FIXED_BMP[bmp];
    } else if (LLVAR.has(bmp)) {
      const len = (data[i] & 0x0f) * 10 + (data[i + 1] & 0x0f);
      value = data.subarray(i + 2, i + 2 + len);
      i += 2 + len;
    } else if (LLLVAR.has(bmp)) {
      const len = (data[i] & 0x0f) * 100 + (data[i + 1] & 0x0f) * 10 + (data[i + 2] & 0x0f);
      value = data.subarray(i + 3, i + 3 + len);
      i += 3 + len;
    } else if (bmp === 0x06) {
      // TLV container: length byte(s) then content; skip
      let len = data[i++];
      if (len & 0x80) {
        const n = len & 0x7f;
        len = 0;
        for (let k = 0; k < n; k++) len = (len << 8) | data[i++];
      }
      i += len;
      continue;
    } else break; // unknown BMP, stop parsing
    if (bmp === 0x27) out.result = value[0];
    if (bmp === 0x04) out.amount = Number(value.toString("hex"));
    if (bmp === 0x0b) out.trace = value.toString("hex");
    if (bmp === 0x87) out.receiptNo = value.toString("hex");
    if (bmp === 0x8a) out.cardType = value[0];
    if (bmp === 0x22) out.pan = value.toString("hex").replace(/e/gi, "*").replace(/f+$/i, "");
  }
  return out;
}

export class ZvtTerminal implements PaymentTerminal {
  readonly provider = "zvt";
  constructor(
    private host: string,
    private port: number,
    private password: string,
    private timeoutMs = 120_000,
  ) {}

  private session(commands: Buffer[]): Promise<{ frames: { cls: number; ins: number; data: Buffer }[] }> {
    return new Promise((resolve, reject) => {
      const socket = new Socket();
      const frames: { cls: number; ins: number; data: Buffer }[] = [];
      let buf: Buffer<ArrayBufferLike> = Buffer.alloc(0);
      let step = 0;
      const timer = setTimeout(() => (socket.destroy(), reject(new Error("Terminal timeout"))), this.timeoutMs);
      const finish = () => (clearTimeout(timer), socket.end(), resolve({ frames }));
      socket.on("error", (e) => (clearTimeout(timer), reject(e)));
      socket.on("data", (chunk: Buffer) => {
        const parsed = parseFrames(Buffer.concat([buf, chunk]));
        buf = parsed.rest;
        for (const f of parsed.frames) {
          frames.push(f);
          if (f.cls === 0x80 && f.ins === 0x00) continue; // ACK from terminal
          if (f.cls === 0x84) return finish(); // negative ACK / error
          socket.write(ACK);
          if (f.cls === 0x06 && (f.ins === 0x0f || f.ins === 0x1e)) {
            step++;
            if (step < commands.length) socket.write(commands[step]);
            else return finish();
          }
        }
      });
      socket.connect(this.port, this.host, () => socket.write(commands[0]));
    });
  }

  async pay(amount: number): Promise<TerminalResult> {
    return this.transaction(authorizationApdu(amount));
  }

  preauthorize(amount: number) {
    return this.transaction(reservationApdu(amount));
  }

  capture(reference: string, amount: number) {
    return this.transaction(bookReservationApdu(reference, amount));
  }

  release(reference: string, reserved: number) {
    return this.transaction(partialReversalApdu(reference, reserved));
  }

  private async transaction(command: Buffer): Promise<TerminalResult> {
    const { frames } = await this.session([registrationApdu(this.password), command]);
    const status = frames.filter((f) => f.cls === 0x04 && f.ins === 0x0f).map((f) => parseStatusInfo(f.data)).at(-1);
    const completed = frames.some((f) => f.cls === 0x06 && f.ins === 0x0f) && !frames.slice(-2).some((f) => f.cls === 0x06 && f.ins === 0x1e);
    const approved = completed && (status?.result ?? 0) === 0;
    return {
      approved,
      reference: status?.receiptNo ?? status?.trace,
      cardBrand: status?.cardType != null ? (CARD_TYPES[status.cardType] ?? `Type ${status.cardType}`) : undefined,
      cardLast4: status?.pan?.slice(-4),
      message: approved ? undefined : `Terminal declined (result ${status?.result?.toString(16) ?? "unknown"})`,
    };
  }

  async abort() {
    await this.session([abortApdu()]);
  }
}
