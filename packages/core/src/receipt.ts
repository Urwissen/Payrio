/**
 * Receipt rendering: a plain text layout (used for previews, email and PDF) and an
 * ESC/POS byte encoder for thermal printers (receipt, kitchen and bar printers).
 *
 * German receipts must contain (section 6 KassenSichV): company name and address,
 * date and time of start and end, quantity and description of goods, transaction number,
 * gross amounts and VAT per rate, payment type, TSE serial number and signature counter,
 * the signature and the cash register serial number. The TSE data can be shown as QR code.
 */
import { Cents, currency, formatEUR } from "./money.js";
import { VAT_LABELS, VatId } from "./tax.js";

export interface ReceiptData {
  header: { name: string; address: string[]; taxNumber?: string; vatId?: string; phone?: string };
  title?: string; // e.g. "Rechnung", "Storno", "Training"
  receiptNumber: string;
  table?: string | null;
  operator: string;
  startedAt: string;
  finishedAt: string;
  lines: { quantity: number; name: string; total: Cents; vatId: VatId; modifiers?: string[]; note?: string }[];
  discountTotal?: Cents;
  serviceCharge?: Cents;
  total: Cents;
  taxes: { vatId: VatId; gross: Cents; net: Cents; tax: Cents }[];
  payments: { method: string; amount: Cents }[];
  tip?: Cents;
  change?: Cents;
  customer?: { name: string; points?: number } | null;
  tse?: {
    serialNumber: string;
    transactionNumber: number;
    signatureCounter: number;
    startTime: string;
    endTime: string;
    signature: string;
    cashRegisterSerial: string;
    qrCodeData: string;
    error?: string;
  } | null;
  footer?: string[];
}

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

function lr(left: string, right: string, width: number): string {
  const space = width - left.length - right.length;
  if (space >= 1) return left + " ".repeat(space) + right;
  return left.slice(0, width - right.length - 1) + " " + right;
}

function center(text: string, width: number): string {
  if (text.length >= width) return text.slice(0, width);
  const pad = Math.floor((width - text.length) / 2);
  return " ".repeat(pad) + text;
}

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += width) out.push(text.slice(i, i + width));
  return out.length ? out : [""];
}

/** Letters A, B, C... mark VAT rates on lines; the tax table uses the same letters. */
const vatLetter = (id: VatId) => "ABCDEFG"[id - 1];

export function renderReceiptText(r: ReceiptData, width = 42): string {
  const L: string[] = [];
  const rule = "-".repeat(width);
  L.push(center(r.header.name, width));
  r.header.address.forEach((a) => L.push(center(a, width)));
  if (r.header.phone) L.push(center(`Tel. ${r.header.phone}`, width));
  if (r.header.taxNumber) L.push(center(`St.-Nr. ${r.header.taxNumber}`, width));
  if (r.header.vatId) L.push(center(`USt-IdNr. ${r.header.vatId}`, width));
  L.push(rule);
  if (r.title) L.push(center(r.title.toUpperCase(), width));
  L.push(lr(`Beleg ${r.receiptNumber}`, fmtDate(r.finishedAt), width));
  if (r.table) L.push(`Tisch: ${r.table}`);
  L.push(`Bedient von: ${r.operator}`);
  L.push(rule);
  for (const l of r.lines) {
    const qty = Number.isInteger(l.quantity) ? `${l.quantity}x` : `${l.quantity.toFixed(3)}`;
    L.push(lr(`${qty} ${l.name}`, `${formatEUR(l.total)} ${vatLetter(l.vatId)}`, width));
    for (const m of l.modifiers ?? []) L.push(`   + ${m}`);
    if (l.note) wrap(`   "${l.note}"`, width).forEach((s) => L.push(s));
  }
  L.push(rule);
  if (r.discountTotal) L.push(lr("Rabatt", `-${formatEUR(r.discountTotal)}`, width));
  if (r.serviceCharge) L.push(lr("Servicezuschlag", formatEUR(r.serviceCharge), width));
  L.push(lr(`SUMME ${currency()}`, formatEUR(r.total), width));
  L.push("");
  for (const p of r.payments) L.push(lr(p.method, formatEUR(p.amount), width));
  if (r.tip) L.push(lr("Trinkgeld", formatEUR(r.tip), width));
  if (r.change) L.push(lr("Rückgeld", formatEUR(r.change), width));
  L.push(rule);
  L.push(lr("USt", "Netto      USt     Brutto", width));
  for (const t of r.taxes) {
    const cols = `${formatEUR(t.net).padStart(9)} ${formatEUR(t.tax).padStart(8)} ${formatEUR(t.gross).padStart(9)}`;
    L.push(lr(`${vatLetter(t.vatId)} ${VAT_LABELS[t.vatId]}`, cols, width));
  }
  if (r.customer) {
    L.push(rule);
    L.push(`Kunde: ${r.customer.name}`);
    if (r.customer.points != null) L.push(`Bonuspunkte: ${r.customer.points}`);
  }
  if (r.tse) {
    L.push(rule);
    if (r.tse.error) {
      L.push("TSE ausgefallen");
      wrap(r.tse.error, width).forEach((s) => L.push(s));
    } else {
      L.push(`Kassen-Seriennr.: ${r.tse.cashRegisterSerial}`);
      wrap(`TSE-Seriennr.: ${r.tse.serialNumber}`, width).forEach((s) => L.push(s));
      L.push(`TSE-Transaktion: ${r.tse.transactionNumber}`);
      L.push(`TSE-Signaturzähler: ${r.tse.signatureCounter}`);
      L.push(`TSE-Start: ${r.tse.startTime}`);
      L.push(`TSE-Ende: ${r.tse.endTime}`);
      wrap(`TSE-Signatur: ${r.tse.signature}`, width).forEach((s) => L.push(s));
    }
  }
  if (r.footer?.length) {
    L.push(rule);
    r.footer.forEach((f) => L.push(center(f, width)));
  }
  return L.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// ESC/POS
// ---------------------------------------------------------------------------

const ESC = 0x1b;
const GS = 0x1d;

/** Minimal ESC/POS builder. Text is encoded as CP858 (Western European incl. euro sign). */
export class EscPos {
  private bytes: number[] = [];

  init() {
    this.bytes.push(ESC, 0x40, ESC, 0x74, 19); // initialize, code page 858
    return this;
  }
  align(a: "left" | "center" | "right") {
    this.bytes.push(ESC, 0x61, a === "left" ? 0 : a === "center" ? 1 : 2);
    return this;
  }
  bold(on: boolean) {
    this.bytes.push(ESC, 0x45, on ? 1 : 0);
    return this;
  }
  size(width: 1 | 2, height: 1 | 2) {
    this.bytes.push(GS, 0x21, ((width - 1) << 4) | (height - 1));
    return this;
  }
  text(s: string) {
    for (const ch of s) this.bytes.push(cp858(ch));
    return this;
  }
  line(s = "") {
    return this.text(s).feed(1);
  }
  feed(n = 1) {
    for (let i = 0; i < n; i++) this.bytes.push(0x0a);
    return this;
  }
  /** QR code (model 2, error correction M) */
  qr(data: string, moduleSize = 4) {
    const d = new TextEncoder().encode(data);
    const len = d.length + 3;
    this.bytes.push(GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0x00); // model 2
    this.bytes.push(GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, moduleSize); // module size
    this.bytes.push(GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31); // error correction M
    this.bytes.push(GS, 0x28, 0x6b, len & 0xff, len >> 8, 0x31, 0x50, 0x30, ...d); // store
    this.bytes.push(GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30); // print
    return this;
  }
  /** Opens the cash drawer connected to the printer (pin 2). */
  drawer() {
    this.bytes.push(ESC, 0x70, 0, 25, 250);
    return this;
  }
  beep(times = 2) {
    this.bytes.push(ESC, 0x42, times, 3);
    return this;
  }
  cut() {
    this.bytes.push(GS, 0x56, 0x42, 3);
    return this;
  }
  build(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

const CP858: Record<string, number> = {
  "€": 0xd5, "ä": 0x84, "ö": 0x94, "ü": 0x81, "Ä": 0x8e, "Ö": 0x99, "Ü": 0x9a, "ß": 0xe1, "é": 0x82, "è": 0x8a, "à": 0x85, "ç": 0x87, "°": 0xf8,
};

function cp858(ch: string): number {
  const c = ch.charCodeAt(0);
  if (c < 0x80) return c;
  return CP858[ch] ?? 0x3f; // "?"
}

export function receiptToEscPos(r: ReceiptData, width = 42, openDrawer = false): Uint8Array {
  const p = new EscPos().init();
  const text = renderReceiptText({ ...r, tse: r.tse ? { ...r.tse } : r.tse }, width).split("\n");
  p.align("center").bold(true).size(2, 2).line(r.header.name.slice(0, Math.floor(width / 2))).size(1, 1).bold(false).align("left");
  text.slice(1).forEach((l) => p.line(l));
  if (r.tse && !r.tse.error) p.align("center").qr(r.tse.qrCodeData).feed(1).align("left");
  p.feed(3).cut();
  if (openDrawer) p.drawer();
  return p.build();
}

export interface KitchenTicket {
  station: string;
  orderNumber: string;
  table?: string | null;
  server: string;
  course?: string | null;
  createdAt: string;
  items: { quantity: number; name: string; modifiers?: string[]; note?: string; seat?: number | null }[];
  rush?: boolean;
}

export function kitchenTicketToEscPos(t: KitchenTicket): Uint8Array {
  const p = new EscPos().init().align("center").bold(true).size(2, 2);
  p.line(t.table ? `Tisch ${t.table}` : `#${t.orderNumber}`).size(1, 1);
  if (t.rush) p.line("*** EILIG ***");
  p.line(`${t.station}${t.course ? ` - ${t.course}` : ""}`).bold(false).align("left");
  p.line(`${t.server}  ${new Date(t.createdAt).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}`).line("-".repeat(32));
  for (const i of t.items) {
    p.size(1, 2).bold(true).line(`${i.quantity}x ${i.name}${i.seat ? ` (P${i.seat})` : ""}`).size(1, 1).bold(false);
    for (const m of i.modifiers ?? []) p.line(`   ${m}`);
    if (i.note) p.line(`   >> ${i.note}`);
  }
  return p.feed(3).beep().cut().build();
}
