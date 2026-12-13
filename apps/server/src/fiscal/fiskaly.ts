import { randomUUID } from "node:crypto";
import { TseInfo, TseProcessType, TseProvider, TseTransactionResult } from "@payrio/core";

/**
 * Adapter for the fiskaly SIGN DE cloud TSE (API v2).
 *
 * Configure in Settings > Fiscal: API key/secret, TSS id and the client id per register
 * (registers.tse_client_id). The TSS and clients must be created and initialised in the
 * fiskaly dashboard or via their API beforehand.
 *
 * Reference: https://developer.fiskaly.com/api/kassensichv/v2
 * Verify request/response fields against the current API version before going live.
 */
export interface FiskalyConfig {
  apiKey: string;
  apiSecret: string;
  tssId: string;
  baseUrl?: string;
}

interface FiskalyTx {
  number: number;
  time_start: number;
  time_end?: number;
  tss_serial_number: string;
  qr_code_data?: string;
  signature?: { value: string; counter: number; algorithm: string; public_key: string };
  log?: { timestamp_format: string };
}

export class FiskalyTse implements TseProvider {
  readonly id = "fiskaly";
  private token?: { value: string; expires: number };
  private txIds = new Map<number, string>();
  private base: string;

  constructor(
    private cfg: FiskalyConfig,
    private fetchImpl: typeof fetch = fetch,
  ) {
    this.base = cfg.baseUrl ?? "https://kassensichv-middleware.fiskaly.com/api/v2";
  }

  private async auth(): Promise<string> {
    if (this.token && this.token.expires > Date.now() + 30_000) return this.token.value;
    const res = await this.fetchImpl(`${this.base}/auth`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: this.cfg.apiKey, api_secret: this.cfg.apiSecret }),
    });
    if (!res.ok) throw new Error(`fiskaly auth failed: HTTP ${res.status}`);
    const body = (await res.json()) as { access_token: string; access_token_expires_in: number };
    this.token = { value: body.access_token, expires: Date.now() + body.access_token_expires_in * 1000 };
    return body.access_token;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(`${this.base}${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${await this.auth()}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`fiskaly ${method} ${path} failed: HTTP ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  }

  async info(): Promise<TseInfo> {
    const tss = await this.call<{ serial_number: string; public_key: string; signature_algorithm: string; certificate?: string }>("GET", `/tss/${this.cfg.tssId}`);
    return {
      serialNumber: tss.serial_number,
      publicKey: tss.public_key,
      signatureAlgorithm: tss.signature_algorithm,
      timeFormat: "unixTime",
      processDataEncoding: "UTF-8",
      certified: true,
      certificate: tss.certificate,
    };
  }

  async startTransaction(clientId: string) {
    const txId = randomUUID();
    const tx = await this.call<FiskalyTx>("PUT", `/tss/${this.cfg.tssId}/tx/${txId}?tx_revision=1`, { state: "ACTIVE", client_id: clientId });
    this.txIds.set(tx.number, txId);
    return { transactionNumber: tx.number, startTime: new Date(tx.time_start * 1000).toISOString() };
  }

  async finishTransaction(clientId: string, transactionNumber: number, processType: TseProcessType, processData: string): Promise<TseTransactionResult> {
    const txId = this.txIds.get(transactionNumber);
    if (!txId) throw new Error(`Unknown fiskaly transaction ${transactionNumber}`);
    const tx = await this.call<FiskalyTx>("PUT", `/tss/${this.cfg.tssId}/tx/${txId}?tx_revision=2`, {
      state: "FINISHED",
      client_id: clientId,
      schema: { raw: { process_type: processType, process_data: Buffer.from(processData).toString("base64") } },
    });
    this.txIds.delete(transactionNumber);
    return {
      transactionNumber: tx.number,
      signatureCounter: tx.signature?.counter ?? 0,
      signature: tx.signature?.value ?? "",
      startTime: new Date(tx.time_start * 1000).toISOString(),
      endTime: new Date((tx.time_end ?? tx.time_start) * 1000).toISOString(),
      processType,
      processData,
      serialNumber: tx.tss_serial_number,
      signatureAlgorithm: tx.signature?.algorithm ?? "",
      timeFormat: tx.log?.timestamp_format ?? "unixTime",
      publicKey: tx.signature?.public_key ?? "",
      qrCodeData: tx.qr_code_data ?? "",
    };
  }
}
