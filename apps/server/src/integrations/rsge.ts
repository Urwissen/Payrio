import { XMLParser } from "fast-xml-parser";
import { escapeXml } from "@payrio/core";
import { http, IntegrationError } from "./http.js";

/**
 * RS.ge (Georgian Revenue Service) waybill web service (SOAP 1.1).
 * Service user ("su", format TIN:username) and password ("sp") are created in the
 * RS.ge portal for the company. Calls are slow; a 90 s timeout is used.
 */

export const RS_WAYBILL_URL = "https://services.rs.ge/WayBillService/WayBillService.asmx";

export interface RsCredentials {
  su: string;
  sp: string;
  url?: string;
}

export interface RsWaybillGoods {
  id?: number;
  name: string;
  unitId: number; // RS.ge unit id (1 = piece, 2 = kg ...)
  unitText?: string;
  quantity: number;
  price: number; // GEL, decimal
  barcode?: string;
  /** 0 = standard VAT, 1 = zero rated, 2 = exempt */
  vatType?: number;
}

export interface RsWaybill {
  id?: number;
  type: number; // 1 internal transfer, 2 transportation, 3 without transportation, 4 distribution, 5 return, 6 sub-waybill
  buyerTin?: string;
  buyerName?: string;
  checkBuyerTin?: boolean;
  startAddress: string;
  endAddress: string;
  driverTin?: string;
  driverName?: string;
  carNumber?: string;
  transportCost?: number;
  transId?: number; // transport type: 1 road, 2 rail, 3 air, 4 other ...
  comment?: string;
  goods: RsWaybillGoods[];
}

export interface RsWaybillSummary {
  ID: string;
  TYPE?: string;
  WAYBILL_NUMBER?: string;
  CREATE_DATE?: string;
  BUYER_TIN?: string;
  BUYER_NAME?: string;
  SELLER_TIN?: string;
  SELLER_NAME?: string;
  START_ADDRESS?: string;
  END_ADDRESS?: string;
  DRIVER_TIN?: string;
  CAR_NUMBER?: string;
  FULL_AMOUNT?: string;
  STATUS?: string;
}

const parser = new XMLParser({ ignoreAttributes: true, removeNSPrefix: true, parseTagValue: false, isArray: (name) => ["WAYBILL", "GOODS"].includes(name) });

/** RS.ge date format: local Tbilisi time without zone. */
export function rsDate(d: Date): string {
  const tz = new Date(d.getTime() + 4 * 3600_000); // Asia/Tbilisi is UTC+4 all year
  return tz.toISOString().slice(0, 19);
}

export class RsGeClient {
  constructor(private cred: RsCredentials) {
    if (!cred.su || !cred.sp) throw new IntegrationError("RS.ge service user and password are required");
  }

  private async call(method: string, params: Record<string, string | number | undefined>, rawXmlParams = "") {
    const args = Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => `<${k}>${escapeXml(String(v))}</${k}>`).join("");
    const body = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${method} xmlns="http://tempuri.org/">${args}${rawXmlParams}</${method}></soap:Body></soap:Envelope>`;
    const { text } = await http<string>(this.cred.url ?? RS_WAYBILL_URL, {
      body, timeoutMs: 90_000,
      headers: { "content-type": "text/xml; charset=utf-8", soapaction: `"http://tempuri.org/${method}"`, accept: "text/xml" },
    });
    const doc = parser.parse(text) as { Envelope: { Body: Record<string, Record<string, unknown>> } };
    const res = doc.Envelope?.Body?.[`${method}Response`]?.[`${method}Result`];
    return res as unknown;
  }

  /** Throws for the negative status codes RS.ge returns instead of SOAP faults. */
  private static check(res: unknown, what: string) {
    const status = typeof res === "string" || typeof res === "number" ? Number(res) : Number((res as { RESULT?: { STATUS?: string }; STATUS?: string })?.RESULT?.STATUS ?? (res as { STATUS?: string })?.STATUS ?? 0);
    if (status < 0) throw new IntegrationError(`RS.ge ${what} failed with code ${status}`, 502, res);
    return status;
  }

  /** Checks the service user credentials. */
  async checkServiceUser(): Promise<{ ok: boolean; unId?: string; sId?: string }> {
    const [tin, user] = this.cred.su.split(":");
    const res = (await this.call("chek_service_user", { su: this.cred.su, sp: this.cred.sp })) as unknown;
    return { ok: res === "true" || res === true, unId: tin, sId: user };
  }

  /** Incoming waybills (we are the buyer) created in a period (max. 3 days per call). */
  async buyerWaybills(from: Date, to: Date): Promise<RsWaybillSummary[]> {
    const res = (await this.call("get_buyer_waybills", { su: this.cred.su, sp: this.cred.sp, create_date_s: rsDate(from), create_date_e: rsDate(to) })) as { WAYBILL_LIST?: { WAYBILL?: RsWaybillSummary[] } };
    RsGeClient.check(res, "get_buyer_waybills");
    return res?.WAYBILL_LIST?.WAYBILL ?? [];
  }

  /** Outgoing waybills (we are the seller). */
  async sellerWaybills(from: Date, to: Date): Promise<RsWaybillSummary[]> {
    const res = (await this.call("get_waybills", { su: this.cred.su, sp: this.cred.sp, create_date_s: rsDate(from), create_date_e: rsDate(to) })) as { WAYBILL_LIST?: { WAYBILL?: RsWaybillSummary[] } };
    RsGeClient.check(res, "get_waybills");
    return res?.WAYBILL_LIST?.WAYBILL ?? [];
  }

  /** One waybill with its goods. */
  async waybill(id: string | number): Promise<RsWaybillSummary & { GOODS_LIST?: { GOODS?: Record<string, string>[] } }> {
    const res = (await this.call("get_waybill", { su: this.cred.su, sp: this.cred.sp, waybill_id: id })) as { WAYBILL?: (RsWaybillSummary & { GOODS_LIST?: { GOODS?: Record<string, string>[] } })[] };
    RsGeClient.check(res, "get_waybill");
    const wb = Array.isArray(res?.WAYBILL) ? res.WAYBILL[0] : (res?.WAYBILL as unknown as RsWaybillSummary);
    if (!wb) throw new IntegrationError(`RS.ge waybill ${id} not found`, 404);
    return wb;
  }

  /** Saves (creates or updates) a waybill. Returns the RS.ge id. */
  async saveWaybill(w: RsWaybill, sellerUnId: string): Promise<{ id: number; number?: string }> {
    const goods = w.goods
      .map((g) => `<GOODS><ID>${g.id ?? 0}</ID><W_NAME>${escapeXml(g.name)}</W_NAME><UNIT_ID>${g.unitId}</UNIT_ID><UNIT_TXT>${escapeXml(g.unitText ?? "")}</UNIT_TXT><QUANTITY>${g.quantity}</QUANTITY><PRICE>${g.price.toFixed(2)}</PRICE><STATUS>1</STATUS><AMOUNT>${(g.quantity * g.price).toFixed(2)}</AMOUNT><BAR_CODE>${escapeXml(g.barcode ?? "")}</BAR_CODE><A_ID>0</A_ID><VAT_TYPE>${g.vatType ?? 0}</VAT_TYPE></GOODS>`)
      .join("");
    const full = w.goods.reduce((s, g) => s + g.quantity * g.price, 0);
    const xml =
      `<waybill><WAYBILL><GOODS_LIST>${goods}</GOODS_LIST><SUB_WAYBILLS/>` +
      `<ID>${w.id ?? 0}</ID><TYPE>${w.type}</TYPE><BUYER_TIN>${escapeXml(w.buyerTin ?? "")}</BUYER_TIN><CHEK_BUYER_TIN>${w.checkBuyerTin === false ? 0 : 1}</CHEK_BUYER_TIN>` +
      `<BUYER_NAME>${escapeXml(w.buyerName ?? "")}</BUYER_NAME><START_ADDRESS>${escapeXml(w.startAddress)}</START_ADDRESS><END_ADDRESS>${escapeXml(w.endAddress)}</END_ADDRESS>` +
      `<DRIVER_TIN>${escapeXml(w.driverTin ?? "")}</DRIVER_TIN><CHEK_DRIVER_TIN>1</CHEK_DRIVER_TIN><DRIVER_NAME>${escapeXml(w.driverName ?? "")}</DRIVER_NAME>` +
      `<TRANSPORT_COAST>${(w.transportCost ?? 0).toFixed(2)}</TRANSPORT_COAST><RECEPTION_INFO/><RECEIVER_INFO/><DELIVERY_DATE/><STATUS>0</STATUS>` +
      `<SELER_UN_ID>${escapeXml(sellerUnId)}</SELER_UN_ID><PAR_ID/><FULL_AMOUNT>${full.toFixed(2)}</FULL_AMOUNT><CAR_NUMBER>${escapeXml(w.carNumber ?? "")}</CAR_NUMBER>` +
      `<WAYBILL_NUMBER/><S_USER_ID/><BEGIN_DATE>${rsDate(new Date())}</BEGIN_DATE><TRAN_COST_PAYER>1</TRAN_COST_PAYER><TRANS_ID>${w.transId ?? 1}</TRANS_ID><TRANS_TXT/>` +
      `<COMMENT>${escapeXml(w.comment ?? "")}</COMMENT></WAYBILL></waybill>`;
    const res = (await this.call("save_waybill", { su: this.cred.su, sp: this.cred.sp }, xml)) as { RESULT?: { STATUS?: string; ID?: string; WAYBILL_NUMBER?: string } };
    RsGeClient.check(res, "save_waybill");
    return { id: Number(res?.RESULT?.ID), number: res?.RESULT?.WAYBILL_NUMBER };
  }

  /** Activates a saved waybill (transport begins). Returns the waybill number. */
  async sendWaybill(id: number): Promise<string> {
    const res = await this.call("send_waybill", { su: this.cred.su, sp: this.cred.sp, waybill_id: id });
    RsGeClient.check(res, "send_waybill");
    return String(res);
  }

  async closeWaybill(id: number) {
    RsGeClient.check(await this.call("close_waybill", { su: this.cred.su, sp: this.cred.sp, waybill_id: id }), "close_waybill");
  }

  /** Buyer confirms an incoming waybill. */
  async confirmWaybill(id: number) {
    RsGeClient.check(await this.call("confirm_waybill", { su: this.cred.su, sp: this.cred.sp, waybill_id: id }), "confirm_waybill");
  }

  async rejectWaybill(id: number) {
    RsGeClient.check(await this.call("reject_waybill", { su: this.cred.su, sp: this.cred.sp, waybill_id: id }), "reject_waybill");
  }
}

/** RS.ge waybill status codes. */
export function rsStatus(code: string | undefined): "saved" | "active" | "completed" | "deleted" | "closed" | "draft" {
  switch (Number(code)) {
    case 0: return "saved";
    case 1: return "active";
    case 2: return "completed";
    case -1: return "deleted";
    case -2: return "closed";
    default: return "draft";
  }
}
