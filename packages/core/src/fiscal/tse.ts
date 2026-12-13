/**
 * TSE (Technische Sicherheitseinrichtung) integration for the German KassenSichV.
 *
 * Every business transaction recorded by the POS must be signed by a certified TSE.
 * The flow is: startTransaction -> (updateTransaction) -> finishTransaction.
 * The returned signature data must be printed on the receipt (as text and/or QR code)
 * and stored for the DSFinV-K export.
 *
 * Providers:
 *  - SoftwareTse: a local, NON-CERTIFIED simulation for development, tests and training
 *    mode. It must never be used for live fiscal operation in Germany.
 *  - FiskalyTse (see fiskaly.ts): adapter for a certified cloud TSE.
 */
import { Cents } from "../money.js";
import { VatId } from "../tax.js";

export type TseProcessType = "Kassenbeleg-V1" | "Bestellung-V1" | "SonstigerVorgang";

export interface TseInfo {
  serialNumber: string; // hex encoded hash of the public key
  publicKey: string; // base64
  signatureAlgorithm: string; // e.g. ecdsa-plain-SHA256
  timeFormat: "unixTime" | "utcTime" | "generalizedTime";
  processDataEncoding: "UTF-8";
  certified: boolean;
  certificate?: string;
}

export interface TseTransactionResult {
  transactionNumber: number;
  signatureCounter: number;
  signature: string; // base64
  startTime: string; // ISO 8601
  endTime: string; // ISO 8601
  processType: TseProcessType;
  processData: string;
  serialNumber: string;
  signatureAlgorithm: string;
  timeFormat: string;
  publicKey: string;
  /** Data string for the receipt QR code as defined by DSFinV-K appendix I */
  qrCodeData: string;
  /** Set when the TSE failed; the receipt must then show "TSE ausgefallen" */
  error?: string;
}

export interface TseProvider {
  readonly id: string;
  info(): Promise<TseInfo>;
  /** Starts a transaction and returns its number. */
  startTransaction(clientId: string): Promise<{ transactionNumber: number; startTime: string }>;
  finishTransaction(
    clientId: string,
    transactionNumber: number,
    processType: TseProcessType,
    processData: string,
  ): Promise<TseTransactionResult>;
  /** Optional: TAR export of the TSE log for tax audits. */
  exportTar?(): Promise<Uint8Array>;
}

// ---------------------------------------------------------------------------
// processData for "Kassenbeleg-V1" (DSFinV-K appendix I / BSI TR-03153)
// ---------------------------------------------------------------------------

const VAT_ORDER: VatId[] = [1, 2, 3, 4, 5];

const fmt = (c: Cents) => (c / 100).toFixed(2);

export type TsePaymentType = "Bar" | "Unbar";

/**
 * Builds the processData string, e.g.
 * "Beleg^75.33_7.99_0.00_0.00_0.00^10.00:Bar_5.00:Unbar"
 * The first part is the receipt type (Beleg, AVTraining, AVBelegstorno, ...),
 * the second part gross amounts per VAT id 1..5, the third the payments.
 */
export function buildKassenbelegProcessData(
  receiptType: string,
  grossByVat: Partial<Record<VatId, Cents>>,
  payments: { amount: Cents; type: TsePaymentType; currency?: string }[],
): string {
  // VAT ids 6/7 (exempt/not determinable) are reported in the 5th slot (0 %).
  const slots = VAT_ORDER.map((id) => grossByVat[id] ?? 0);
  slots[4] += (grossByVat[6] ?? 0) + (grossByVat[7] ?? 0);
  const amounts = slots.map(fmt).join("_");
  const pays = payments
    .filter((p) => p.amount !== 0)
    .map((p) => `${fmt(p.amount)}:${p.type}${p.currency && p.currency !== "EUR" ? `:${p.currency}` : ""}`)
    .join("_");
  return `${receiptType}^${amounts}^${pays}`;
}

/** Process data for orders that are not yet paid (hospitality "Bestellung-V1"). */
export function buildBestellungProcessData(lines: { quantity: number; name: string; unitPrice: Cents }[]): string {
  return lines.map((l) => `${l.quantity};"${l.name.replace(/"/g, '""')}";${fmt(l.unitPrice)}`).join("\r");
}

/**
 * QR code content for the receipt (DSFinV-K appendix I):
 * V0;<cash register serial>;<process type>;<process data>;<tx number>;<signature counter>;
 * <start time>;<log time>;<signature algorithm>;<time format>;<signature>;<public key>
 */
export function buildReceiptQrCode(args: {
  clientId: string;
  processType: string;
  processData: string;
  transactionNumber: number;
  signatureCounter: number;
  startTime: string;
  endTime: string;
  signatureAlgorithm: string;
  timeFormat: string;
  signature: string;
  publicKey: string;
}): string {
  return [
    "V0",
    args.clientId,
    args.processType,
    args.processData,
    args.transactionNumber,
    args.signatureCounter,
    args.startTime,
    args.endTime,
    args.signatureAlgorithm,
    args.timeFormat,
    args.signature,
    args.publicKey,
  ].join(";");
}
