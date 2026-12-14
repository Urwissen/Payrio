import type { Ctx } from "../context.js";
import { badRequest, conflict, notFound } from "../errors.js";
import { getIntegration, logIntegration } from "../integrations/config.js";
import { RsGeClient, rsStatus, RsWaybill, RsWaybillSummary } from "../integrations/rsge.js";
import { moveStock } from "./inventory.js";

/**
 * Georgian waybills (RS.ge). Incoming waybills from suppliers are fetched periodically,
 * matched to products by barcode or name, and booked as goods receipt on confirmation
 * (or automatically). Outgoing waybills are created for B2B sales and stock transfers.
 */

type WaybillLine = { name: string; barcode?: string | null; unit?: string | null; quantity: number; price: number; productId?: string | null };
type WaybillRow = { id: string; rs_id: string | null; direction: "in" | "out"; status: string; lines: WaybillLine[]; location_id: string | null; stock_booked: boolean; amount: number };

export function rsClient(ctx: Ctx) {
  const s = getIntegration(ctx.db, "rsge");
  return new RsGeClient({ su: s.su ?? "", sp: s.sp ?? "" });
}

function matchProduct(ctx: Ctx, l: { barcode?: string | null; name: string }) {
  if (l.barcode) {
    const p = ctx.db.get<{ id: string }>("SELECT id FROM products WHERE barcode = ? OR sku = ?", l.barcode, l.barcode);
    if (p) return p.id;
  }
  return ctx.db.get<{ id: string }>("SELECT id FROM products WHERE lower(name) = lower(?)", l.name)?.id ?? null;
}

/** Stores an RS.ge waybill (with goods) locally. Existing rows are updated, never duplicated. */
export function upsertWaybill(ctx: Ctx, direction: "in" | "out", wb: RsWaybillSummary & { GOODS_LIST?: { GOODS?: Record<string, string>[] } }) {
  const lines: WaybillLine[] = (wb.GOODS_LIST?.GOODS ?? []).map((g) => {
    const l = { name: g.W_NAME ?? "", barcode: g.BAR_CODE || null, unit: g.UNIT_TXT || g.UNIT_ID || null, quantity: Number(g.QUANTITY ?? 0), price: Math.round(Number(g.PRICE ?? 0) * 100) };
    return { ...l, productId: matchProduct(ctx, l) };
  });
  const data = {
    rs_id: String(wb.ID), direction, number: wb.WAYBILL_NUMBER ?? null, type: wb.TYPE ? Number(wb.TYPE) : null, status: rsStatus(wb.STATUS),
    seller_tin: wb.SELLER_TIN ?? null, seller_name: wb.SELLER_NAME ?? null, buyer_tin: wb.BUYER_TIN ?? null, buyer_name: wb.BUYER_NAME ?? null,
    start_address: wb.START_ADDRESS ?? null, end_address: wb.END_ADDRESS ?? null, driver_tin: wb.DRIVER_TIN ?? null, car_number: wb.CAR_NUMBER ?? null,
    amount: Math.round(Number(wb.FULL_AMOUNT ?? 0) * 100), rs_created_at: wb.CREATE_DATE ?? null, updated_at: new Date().toISOString(),
  };
  const existing = ctx.db.get<WaybillRow>("SELECT * FROM waybills WHERE rs_id = ?", String(wb.ID));
  if (existing) {
    const keep = existing.lines.length && !lines.length ? {} : { lines: existing.stock_booked ? existing.lines : lines };
    return ctx.db.update<WaybillRow>("waybills", existing.id, { ...data, ...keep, status: existing.status === "confirmed" || existing.status === "rejected" ? existing.status : data.status })!;
  }
  const row = ctx.db.insert<WaybillRow>("waybills", { ...data, lines, location_id: getIntegration(ctx.db, "rsge").locationId ?? null });
  if (direction === "in") ctx.events.domain("waybill.received", { id: row.id, rsId: row.rs_id, amount: row.amount });
  return row;
}

/** Fetches incoming waybills of the last days (job and "sync now" button). */
export async function pollIncomingWaybills(ctx: Ctx, days = getIntegration(ctx.db, "rsge").pollDays ?? 3) {
  const client = rsClient(ctx);
  const to = new Date(Date.now() + 86_400_000);
  to.setUTCHours(0, 0, 0, 0);
  let fetched = 0;
  // RS.ge allows at most 3 days per request
  for (let end = to; end.getTime() > to.getTime() - days * 86_400_000; end = new Date(end.getTime() - 3 * 86_400_000)) {
    const start = new Date(Math.max(end.getTime() - 3 * 86_400_000, to.getTime() - days * 86_400_000));
    const list = await client.buyerWaybills(start, end);
    for (const s of list) {
      const known = ctx.db.get<{ id: string; lines: WaybillLine[] }>("SELECT id, lines_json FROM waybills WHERE rs_id = ?", String(s.ID));
      const full = known?.lines.length ? s : await client.waybill(s.ID);
      const row = upsertWaybill(ctx, "in", full);
      fetched++;
      if (getIntegration(ctx.db, "rsge").autoBookIncoming && !row.stock_booked && row.status !== "deleted" && row.location_id) {
        try {
          await confirmIncomingWaybill(ctx, row.id, { skipRs: false });
        } catch (e) {
          logIntegration(ctx.db, "rsge", "in", "auto_book", "error", (e as Error).message);
        }
      }
    }
  }
  logIntegration(ctx.db, "rsge", "in", "poll", "ok", `${fetched} waybills`);
  return { fetched };
}

/** Confirms an incoming waybill on RS.ge and books the goods as stock receipt. */
export async function confirmIncomingWaybill(ctx: Ctx, id: string, opts: { locationId?: string; lines?: { index: number; productId: string | null }[]; employeeId?: string; skipRs?: boolean } = {}) {
  const w = ctx.db.byId<WaybillRow>("waybills", id);
  if (!w) throw notFound("waybill");
  if (w.direction !== "in") throw badRequest("Only incoming waybills can be confirmed");
  if (w.stock_booked) throw conflict("Waybill is already booked");
  const locationId = opts.locationId ?? w.location_id;
  if (!locationId) throw badRequest("Choose the location that received the goods");
  const lines = w.lines.map((l, i) => ({ ...l, productId: opts.lines?.find((x) => x.index === i)?.productId ?? l.productId }));
  if (!opts.skipRs && w.rs_id) await rsClient(ctx).confirmWaybill(Number(w.rs_id));
  ctx.db.tx(() => {
    for (const l of lines) {
      if (!l.productId || l.quantity <= 0) continue;
      moveStock(ctx, { productId: l.productId, locationId, type: "receipt", quantity: l.quantity, unitCost: l.price, referenceType: "waybill", referenceId: id, employeeId: opts.employeeId });
    }
    ctx.db.update("waybills", id, { lines, location_id: locationId, status: "confirmed", stock_booked: 1, updated_at: new Date().toISOString() });
  });
  return ctx.db.byId("waybills", id);
}

export async function rejectIncomingWaybill(ctx: Ctx, id: string) {
  const w = ctx.db.byId<WaybillRow>("waybills", id);
  if (!w) throw notFound("waybill");
  if (w.rs_id) await rsClient(ctx).rejectWaybill(Number(w.rs_id));
  return ctx.db.update("waybills", id, { status: "rejected", updated_at: new Date().toISOString() });
}

export interface OutgoingWaybillInput {
  type: number;
  buyerTin?: string;
  buyerName?: string;
  startAddress: string;
  endAddress: string;
  driverTin?: string;
  carNumber?: string;
  locationId: string;
  orderId?: string;
  activate?: boolean;
  lines: { productId?: string; name?: string; quantity: number; price: number; unitId?: number }[];
}

/** Creates an outgoing waybill on RS.ge (and optionally activates it). */
export async function createOutgoingWaybill(ctx: Ctx, input: OutgoingWaybillInput) {
  const s = getIntegration(ctx.db, "rsge");
  const lines = input.lines.map((l) => {
    const p = l.productId ? ctx.db.byId<{ name: string; barcode: string | null; sku: string | null; unit: string }>("products", l.productId) : undefined;
    return { productId: l.productId ?? null, name: l.name ?? p?.name ?? "", barcode: p?.barcode ?? p?.sku ?? null, unit: p?.unit ?? null, unitId: l.unitId ?? 1, quantity: l.quantity, price: l.price };
  });
  const row = ctx.db.insert<WaybillRow>("waybills", {
    direction: "out", type: input.type, status: "draft", buyer_tin: input.buyerTin ?? null, buyer_name: input.buyerName ?? null,
    start_address: input.startAddress, end_address: input.endAddress, driver_tin: input.driverTin ?? null, car_number: input.carNumber ?? null,
    amount: lines.reduce((t, l) => t + Math.round(l.quantity * l.price), 0), lines, location_id: input.locationId, order_id: input.orderId ?? null,
  });
  const rs: RsWaybill = {
    type: input.type, buyerTin: input.buyerTin, buyerName: input.buyerName, startAddress: input.startAddress, endAddress: input.endAddress,
    driverTin: input.driverTin, carNumber: input.carNumber,
    goods: lines.map((l) => ({ name: l.name, unitId: l.unitId, unitText: l.unit ?? undefined, quantity: l.quantity, price: l.price / 100, barcode: l.barcode ?? undefined })),
  };
  try {
    const saved = await rsClient(ctx).saveWaybill(rs, (s.su ?? "").split(":")[0]);
    let number = saved.number ?? null;
    let status = "saved";
    if (input.activate) {
      number = await rsClient(ctx).sendWaybill(saved.id);
      status = "active";
    }
    logIntegration(ctx.db, "rsge", "out", "save_waybill", "ok", String(saved.id));
    return ctx.db.update("waybills", row.id, { rs_id: String(saved.id), number, status });
  } catch (e) {
    logIntegration(ctx.db, "rsge", "out", "save_waybill", "error", (e as Error).message);
    return ctx.db.update("waybills", row.id, { status: "error", error: (e as Error).message });
  }
}

export async function closeOutgoingWaybill(ctx: Ctx, id: string) {
  const w = ctx.db.byId<WaybillRow>("waybills", id);
  if (!w?.rs_id) throw notFound("waybill");
  await rsClient(ctx).closeWaybill(Number(w.rs_id));
  return ctx.db.update("waybills", id, { status: "closed", updated_at: new Date().toISOString() });
}
