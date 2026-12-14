import { Socket } from "node:net";
import type { Ctx } from "../context.js";
import { badRequest } from "../errors.js";

/**
 * Card payment terminals.
 *
 *  - "simulator": approves every amount except ones ending in ,13 (declined) for testing.
 *  - "external": the cashier runs the payment on a standalone terminal and confirms it.
 *  - "zvt": German ZVT protocol (ZVT-ECR interface, TCP) as used by most German terminals
 *    (Ingenico, Verifone, CCV, Worldline ...). Implements registration, authorisation and abort.
 */
export interface TerminalResult {
  approved: boolean;
  reference?: string;
  cardBrand?: string;
  cardLast4?: string;
  message?: string;
}

export interface PaymentTerminal {
  pay(amount: number): Promise<TerminalResult>;
  abort?(): Promise<void>;
}

export interface TerminalConfig {
  type: "simulator" | "external" | "zvt";
  host?: string;
  port?: number;
  password?: string; // 6 digit ZVT password, default 000000
}

export function terminalFor(ctx: Ctx, registerId: string): PaymentTerminal {
  const all = ctx.db.getSetting<Record<string, TerminalConfig>>("terminals", {});
  const cfg = all[registerId] ?? { type: "simulator" };
  if (cfg.type === "zvt") {
    if (!cfg.host) throw badRequest("ZVT terminal host is not configured");
    return new ZvtTerminal(cfg.host, cfg.port ?? 20007, cfg.password ?? "000000");
  }
  if (cfg.type === "external") return { pay: async () => ({ approved: true, message: "Confirm on the external terminal" }) };
  return new SimulatorTerminal();
}

export class SimulatorTerminal implements PaymentTerminal {
  async pay(amount: number): Promise<TerminalResult> {
    await new Promise((r) => setTimeout(r, 50));
    if (amount % 100 === 13) return { approved: false, message: "Declined by issuer (simulated)" };
    return { approved: true, reference: `SIM${Date.now().toString().slice(-8)}`, cardBrand: "VISA", cardLast4: "4242" };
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
    const { frames } = await this.session([registrationApdu(this.password), authorizationApdu(amount)]);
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
