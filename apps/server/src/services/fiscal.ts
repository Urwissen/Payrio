import {
  buildBestellungProcessData,
  buildKassenbelegProcessData,
  Cents,
  TsePaymentType,
  TseTransactionResult,
  VatId,
} from "@payrio/core";
import type { Ctx } from "../context.js";
import { Db } from "../db/index.js";
import { fiscalCountryEnabled } from "../integrations/config.js";

/**
 * Glue between orders and the TSE. All fiscal transactions are persisted in
 * fiscal_transactions, including failed ones (the receipt then states "TSE ausgefallen"
 * as required by the KassenSichV).
 */

export interface FiscalRow {
  id: string;
  order_id: string | null;
  register_id: string;
  tse_id: number;
  bon_type: string;
  process_type: string;
  process_data: string;
  transaction_number: number;
  signature_counter: number | null;
  signature: string | null;
  start_time: string;
  end_time: string | null;
  qr_code: string | null;
  error: string | null;
}

function clientId(ctx: Ctx, registerId: string): string {
  const reg = ctx.db.get<{ serial: string; tse_client_id: string | null }>("SELECT serial, tse_client_id FROM registers WHERE id = ?", registerId);
  return reg?.tse_client_id || reg?.serial || registerId;
}

/** Starts the receipt transaction for an order when the first item is booked. */
export async function ensureOrderTransaction(ctx: Ctx, orderId: string, registerId: string): Promise<void> {
  if (!fiscalCountryEnabled(ctx.db)) return;
  const existing = ctx.db.get<FiscalRow>("SELECT * FROM fiscal_transactions WHERE order_id = ? AND process_type = 'Kassenbeleg-V1' AND end_time IS NULL", orderId);
  if (existing) return;
  const tseId = ctx.tseDeviceId();
  try {
    const { transactionNumber, startTime } = await ctx.tse().startTransaction(clientId(ctx, registerId));
    ctx.db.insert("fiscal_transactions", {
      order_id: orderId, register_id: registerId, tse_id: tseId, bon_type: "Beleg", process_type: "Kassenbeleg-V1",
      process_data: "", transaction_number: transactionNumber, start_time: startTime,
    });
    ctx.db.run("UPDATE orders SET tse_tx_number = ? WHERE id = ?", transactionNumber, orderId);
  } catch (e) {
    ctx.db.insert("fiscal_transactions", {
      order_id: orderId, register_id: registerId, tse_id: tseId, bon_type: "Beleg", process_type: "Kassenbeleg-V1",
      process_data: "", transaction_number: 0, start_time: new Date().toISOString(), error: String((e as Error).message ?? e),
    });
  }
}

/** Hospitality: every order sent to the kitchen is signed as "Bestellung-V1". */
export async function signKitchenOrder(ctx: Ctx, orderId: string, registerId: string, lines: { quantity: number; name: string; unitPrice: Cents }[]): Promise<FiscalRow | null> {
  if (!fiscalCountryEnabled(ctx.db)) return null;
  const processData = buildBestellungProcessData(lines);
  return runCompleteTransaction(ctx, { orderId, registerId, bonType: "AVBestellung", processType: "Bestellung-V1", processData });
}

/** Finishes the receipt transaction of an order with its final amounts and payments. */
export async function finishOrderTransaction(
  ctx: Ctx,
  orderId: string,
  registerId: string,
  bonType: string,
  grossByVat: Partial<Record<VatId, Cents>>,
  payments: { amount: Cents; type: TsePaymentType }[],
): Promise<FiscalRow | null> {
  // The TSE requirement (KassenSichV) only applies in Germany; other countries skip signing.
  if (!fiscalCountryEnabled(ctx.db)) return null;
  await ensureOrderTransaction(ctx, orderId, registerId);
  const row = ctx.db.get<FiscalRow>("SELECT * FROM fiscal_transactions WHERE order_id = ? AND process_type = 'Kassenbeleg-V1' AND end_time IS NULL ORDER BY created_at DESC LIMIT 1", orderId)!;
  const processData = buildKassenbelegProcessData(bonType, grossByVat, payments);
  if (row.error) {
    return ctx.db.update<FiscalRow>("fiscal_transactions", row.id, { bon_type: bonType, process_data: processData, end_time: new Date().toISOString() })!;
  }
  try {
    const r = await ctx.tse().finishTransaction(clientId(ctx, registerId), row.transaction_number, "Kassenbeleg-V1", processData);
    return ctx.db.update<FiscalRow>("fiscal_transactions", row.id, resultColumns(r, bonType))!;
  } catch (e) {
    return ctx.db.update<FiscalRow>("fiscal_transactions", row.id, { bon_type: bonType, process_data: processData, end_time: new Date().toISOString(), error: String((e as Error).message ?? e) })!;
  }
}

/** Cash movements without sale (deposits, withdrawals, opening float...) are signed too. */
export async function signCashMovement(ctx: Ctx, registerId: string, amount: Cents): Promise<FiscalRow | null> {
  if (!fiscalCountryEnabled(ctx.db)) return null;
  const processData = buildKassenbelegProcessData("Beleg", { 5: 0 }, [{ amount, type: "Bar" }]);
  return runCompleteTransaction(ctx, { orderId: null, registerId, bonType: "Beleg", processType: "Kassenbeleg-V1", processData });
}

async function runCompleteTransaction(
  ctx: Ctx,
  a: { orderId: string | null; registerId: string; bonType: string; processType: "Kassenbeleg-V1" | "Bestellung-V1" | "SonstigerVorgang"; processData: string },
): Promise<FiscalRow> {
  const tseId = ctx.tseDeviceId();
  const cid = clientId(ctx, a.registerId);
  const base = { order_id: a.orderId, register_id: a.registerId, tse_id: tseId, bon_type: a.bonType, process_type: a.processType, process_data: a.processData };
  try {
    const start = await ctx.tse().startTransaction(cid);
    const row = ctx.db.insert<FiscalRow>("fiscal_transactions", { ...base, transaction_number: start.transactionNumber, start_time: start.startTime });
    const r = await ctx.tse().finishTransaction(cid, start.transactionNumber, a.processType, a.processData);
    return ctx.db.update<FiscalRow>("fiscal_transactions", row.id, resultColumns(r, a.bonType))!;
  } catch (e) {
    const now = new Date().toISOString();
    return ctx.db.insert<FiscalRow>("fiscal_transactions", { ...base, transaction_number: 0, start_time: now, end_time: now, error: String((e as Error).message ?? e) });
  }
}

function resultColumns(r: TseTransactionResult, bonType: string) {
  return {
    bon_type: bonType,
    process_data: r.processData,
    signature_counter: r.signatureCounter,
    signature: r.signature,
    start_time: r.startTime,
    end_time: r.endTime,
    qr_code: r.qrCodeData,
    error: r.error ?? null,
  };
}

export function tseDevice(db: Db, id: number) {
  return db.get<{ id: number; serial: string; public_key: string; signature_algorithm: string; time_format: string; certificate: string | null; certified: boolean; provider: string }>(
    "SELECT id, provider, serial, public_key, signature_algorithm, time_format, certificate, certified FROM tse_devices WHERE id = ?",
    id,
  );
}

/** Maps a payment method to the TSE payment type (cash vs. non-cash). */
export const tsePaymentType = (method: string): TsePaymentType => (method === "cash" ? "Bar" : "Unbar");
