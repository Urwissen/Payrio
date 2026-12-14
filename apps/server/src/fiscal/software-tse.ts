import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, KeyObject, sign, verify as cryptoVerify } from "node:crypto";
import { buildReceiptQrCode, TseInfo, TseProcessType, TseProvider, TseTransactionResult } from "@payrio/core";
import type { Db } from "../db/index.js";

/**
 * Local software TSE simulation.
 *
 * WARNING: This is NOT a certified TSE (BSI TR-03153). It mirrors the behaviour of a real
 * TSE (transaction numbers, signature counters, ECDSA signatures, QR data) so that the
 * whole fiscal flow can be developed, tested and used in training mode. For live operation
 * in Germany configure a certified provider (see fiskaly.ts) in the fiscal settings.
 */
export class SoftwareTse implements TseProvider {
  readonly id = "software";

  constructor(
    private db: Db,
    private deviceId: number,
  ) {}

  /** Creates (or loads) the simulated device and returns its id. */
  static ensureDevice(db: Db): number {
    const existing = db.get<{ id: number }>("SELECT id FROM tse_devices WHERE provider = 'software' ORDER BY id LIMIT 1");
    if (existing) return existing.id;
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pubDer = publicKey.export({ type: "spki", format: "der" });
    const serial = createHash("sha256").update(pubDer).digest("hex");
    db.run(
      "INSERT INTO tse_devices (provider, serial, public_key, signature_algorithm, time_format, certified, private_key) VALUES ('software', ?, ?, 'ecdsa-plain-SHA256', 'utcTime', 0, ?)",
      serial,
      pubDer.toString("base64"),
      privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    );
    return db.get<{ id: number }>("SELECT id FROM tse_devices WHERE serial = ?", serial)!.id;
  }

  private device() {
    return this.db.get<{ serial: string; public_key: string; private_key: string; signature_algorithm: string; time_format: string; tx_counter: number; signature_counter: number }>(
      "SELECT * FROM tse_devices WHERE id = ?",
      this.deviceId,
    )!;
  }

  async info(): Promise<TseInfo> {
    const d = this.device();
    return { serialNumber: d.serial, publicKey: d.public_key, signatureAlgorithm: d.signature_algorithm, timeFormat: "utcTime", processDataEncoding: "UTF-8", certified: false };
  }

  async startTransaction(_clientId: string) {
    this.db.run("UPDATE tse_devices SET tx_counter = tx_counter + 1, signature_counter = signature_counter + 1 WHERE id = ?", this.deviceId);
    const d = this.device();
    return { transactionNumber: d.tx_counter, startTime: new Date().toISOString() };
  }

  async finishTransaction(clientId: string, transactionNumber: number, processType: TseProcessType, processData: string): Promise<TseTransactionResult> {
    this.db.run("UPDATE tse_devices SET signature_counter = signature_counter + 1 WHERE id = ?", this.deviceId);
    const d = this.device();
    const startRow = this.db.get<{ start_time: string }>("SELECT start_time FROM fiscal_transactions WHERE tse_id = ? AND transaction_number = ?", this.deviceId, transactionNumber);
    const startTime = startRow?.start_time ?? new Date().toISOString();
    const endTime = new Date().toISOString();
    const message = ["finishTransaction", clientId, transactionNumber, d.signature_counter, endTime, processType, processData].join("|");
    const key = createPrivateKey(d.private_key);
    const signature = sign("sha256", Buffer.from(message), { key, dsaEncoding: "ieee-p1363" }).toString("base64");
    const result = {
      transactionNumber,
      signatureCounter: d.signature_counter,
      signature,
      startTime,
      endTime,
      processType,
      processData,
      serialNumber: d.serial,
      signatureAlgorithm: d.signature_algorithm,
      timeFormat: d.time_format,
      publicKey: d.public_key,
    };
    return { ...result, qrCodeData: buildReceiptQrCode({ clientId, ...result }) };
  }

  /** Verifies a signature produced by this device (used by tests and the audit view). */
  verify(clientId: string, r: TseTransactionResult): boolean {
    const d = this.device();
    const pub = createPublicKey({ key: Buffer.from(d.public_key, "base64"), format: "der", type: "spki" });
    const message = ["finishTransaction", clientId, r.transactionNumber, r.signatureCounter, r.endTime, r.processType, r.processData].join("|");
    return verifySig(pub, message, r.signature);
  }
}

function verifySig(pub: KeyObject, message: string, signature: string): boolean {
  return cryptoVerify("sha256", Buffer.from(message), { key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64"));
}
