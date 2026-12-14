import { Socket } from "node:net";
import { docTexts, EntertainmentDetails, entertainmentReceiptLines, kitchenTicketToEscPos, ReceiptData, receiptToEscPos, renderReceiptText, VatId } from "@payrio/core";
import { documentLang } from "../i18n.js";
import type { Ctx } from "../context.js";
import { badRequest, notFound } from "../errors.js";
import { audit } from "./audit.js";
import type { LineRow, OrderRow } from "./orders.js";

/** Builds the receipt document for an order (used for printing, preview and e-mail). */
/** Receipt titles; the text depends on the receipt language. */
export type ReceiptTitle = "refundCancel" | "interimBill" | "giftReceipt" | "entertainmentReceipt" | "copy";

export function buildReceiptData(ctx: Ctx, orderId: string, titleKey?: ReceiptTitle): ReceiptData {
  const { db } = ctx;
  const order = db.get<OrderRow & { table_name: string | null; employee_name: string | null }>(
    "SELECT o.*, t.name AS table_name, e.first_name AS employee_name FROM orders o LEFT JOIN tables t ON t.id = o.table_id LEFT JOIN employees e ON e.id = o.employee_id WHERE o.id = ?",
    orderId,
  );
  if (!order) throw notFound("order");
  const loc = db.byId<{ name: string; street: string; zip: string; city: string; phone: string; tax_number: string; vat_id: string }>("locations", order.location_id)!;
  const company = db.getSetting<{ name?: string; footer?: string[] }>("company", {});
  const lines = db.all<LineRow>("SELECT * FROM order_lines WHERE order_id = ? AND status != 'voided' ORDER BY sort, created_at", orderId);
  const payments = db.all<{ method: string; amount: number; change_given: number; tip: number }>("SELECT * FROM payments WHERE order_id = ? AND status = 'completed'", orderId);
  const fiscal = db.get<{ transaction_number: number; signature_counter: number; signature: string; start_time: string; end_time: string; qr_code: string; error: string | null; tse_id: number; register_id: string }>(
    "SELECT * FROM fiscal_transactions WHERE order_id = ? AND process_type = 'Kassenbeleg-V1' ORDER BY created_at DESC LIMIT 1",
    orderId,
  );
  const tse = fiscal ? db.get<{ serial: string }>("SELECT serial FROM tse_devices WHERE id = ?", fiscal.tse_id) : undefined;
  const register = order.register_id ? db.byId<{ serial: string }>("registers", order.register_id) : undefined;
  const customer = order.customer_id ? db.byId<{ first_name: string; last_name: string; company: string; loyalty_points: number }>("customers", order.customer_id) : undefined;
  const lang = documentLang(ctx, order.location_id);
  const T = docTexts(lang);

  return {
    lang,
    header: {
      name: company.name ?? loc.name,
      address: [loc.street, `${loc.zip ?? ""} ${loc.city ?? ""}`.trim()].filter(Boolean) as string[],
      phone: loc.phone ?? undefined,
      taxNumber: loc.tax_number ?? undefined,
      vatId: loc.vat_id ?? undefined,
    },
    title: titleKey ? T[titleKey] : order.training ? T.trainingReceipt : order.refund_of ? T.refund : undefined,
    receiptNumber: order.receipt_number ?? `#${order.number}`,
    table: order.table_name,
    operator: order.employee_name ?? "-",
    startedAt: order.opened_at,
    finishedAt: order.closed_at ?? new Date().toISOString(),
    lines: lines.map((l) => ({
      quantity: l.quantity,
      name: l.name,
      total: l.total,
      vatId: l.vat_id as VatId,
      modifiers: l.modifiers.map((m) => m.name),
      note: l.serial_number ? `SN ${l.serial_number}` : (l.gift_card_code ?? undefined),
    })),
    discountTotal: order.discount_total || undefined,
    serviceCharge: order.service_charge || undefined,
    total: order.total,
    taxes: order.taxes,
    payments: payments.map((p) => ({ method: T.methods[p.method] ?? p.method, amount: p.amount + p.tip + p.change_given })),
    tip: order.tip || undefined,
    change: payments.reduce((a, p) => a + p.change_given, 0) || undefined,
    customer: customer ? { name: [customer.first_name, customer.last_name].filter(Boolean).join(" ") || customer.company, points: customer.loyalty_points } : null,
    tse:
      fiscal && order.status !== "open"
        ? {
            serialNumber: tse?.serial ?? "",
            transactionNumber: fiscal.transaction_number,
            signatureCounter: fiscal.signature_counter,
            startTime: fiscal.start_time,
            endTime: fiscal.end_time,
            signature: fiscal.signature,
            cashRegisterSerial: register?.serial ?? fiscal.register_id,
            qrCodeData: fiscal.qr_code ?? "",
            error: fiscal.error ?? undefined,
          }
        : null,
    footer: company.footer ?? [T.thanks],
  };
}

export function printReceipt(ctx: Ctx, orderId: string, opts: { openDrawer?: boolean; title?: ReceiptTitle; printerId?: string } = {}) {
  const { db } = ctx;
  const order = db.byId<OrderRow>("orders", orderId);
  if (!order) return null;
  const register = order.register_id ? db.byId<{ receipt_printer_id: string | null }>("registers", order.register_id) : undefined;
  const printerId = opts.printerId ?? register?.receipt_printer_id ?? null;
  const printer = printerId ? db.byId<{ width: number }>("printers", printerId) : undefined;
  const data = buildReceiptData(ctx, orderId, opts.title);
  const width = printer?.width ?? 42;
  return queueJob(ctx, printerId, "receipt", receiptToEscPos(data, width, opts.openDrawer), renderReceiptText(data, width));
}

/**
 * Receipt with the Bewirtungsbeleg form for business meals (guests deduct 70 % of the
 * costs). Printed as a copy of the fiscal receipt with the form below.
 */
export function printEntertainmentReceipt(ctx: Ctx, orderId: string, details: EntertainmentDetails, opts: { printerId?: string } = {}) {
  const { db } = ctx;
  const order = db.byId<OrderRow>("orders", orderId);
  if (!order) throw notFound("order");
  if (order.status !== "paid") throw badRequest("The entertainment receipt is printed after payment");
  const loc = db.byId<{ name: string; street: string | null; zip: string | null; city: string | null }>("locations", order.location_id)!;
  // the Bewirtungsbeleg is a German tax form: always printed in German
  const data = { ...buildReceiptData(ctx, orderId), lang: "de" as const, title: docTexts("de").entertainmentReceipt };
  const fmt = (c: number) => (c / 100).toFixed(2).replace(".", ",") + " EUR";
  const form = entertainmentReceiptLines(
    { ...details, date: details.date ?? new Date(order.closed_at ?? order.opened_at).toLocaleDateString("de-DE"), place: details.place ?? [loc.name, loc.street, `${loc.zip ?? ""} ${loc.city ?? ""}`.trim()].filter(Boolean).join(", ") },
    fmt(order.total + order.tip),
    order.tip ? fmt(order.tip) : undefined,
  );
  data.footer = [...form, "", ...(data.footer ?? [])];
  const register = order.register_id ? db.byId<{ receipt_printer_id: string | null }>("registers", order.register_id) : undefined;
  const printerId = opts.printerId ?? register?.receipt_printer_id ?? null;
  const width = (printerId ? db.byId<{ width: number }>("printers", printerId)?.width : undefined) ?? 42;
  audit(ctx, undefined, "entertainment_receipt", "order", orderId, { occasion: details.occasion });
  const text = renderReceiptText(data, width);
  queueJob(ctx, printerId, "receipt", receiptToEscPos(data, width), text);
  return { text };
}

/** Interim bill ("Zwischenrechnung"), not a fiscal receipt. */
export function printInterimBill(ctx: Ctx, orderId: string) {
  return printReceipt(ctx, orderId, { title: "interimBill" });
}

export function printKitchenTickets(ctx: Ctx, order: OrderRow, lines: LineRow[], isVoid = false, rush = false) {
  const { db } = ctx;
  const table = order.table_id ? db.byId<{ name: string }>("tables", order.table_id) : undefined;
  const server = order.employee_id ? db.byId<{ first_name: string }>("employees", order.employee_id) : undefined;
  const byStation = new Map<string, LineRow[]>();
  for (const l of lines) if (l.kitchen_station_id) byStation.set(l.kitchen_station_id, [...(byStation.get(l.kitchen_station_id) ?? []), l]);
  const lang = documentLang(ctx, order.location_id);
  const T = docTexts(lang);
  for (const [stationId, items] of byStation) {
    const station = db.byId<{ name: string; printer_id: string | null }>("kitchen_stations", stationId);
    if (!station?.printer_id) continue;
    const ticket = {
      station: isVoid ? `${T.voidTicket} ${station.name}` : station.name,
      orderNumber: String(order.number),
      table: table?.name,
      server: server?.first_name ?? "",
      course: items[0].course ? `${T.course} ${items[0].course}` : null,
      createdAt: new Date().toISOString(),
      rush,
      lang,
      items: items.map((i) => ({ quantity: i.quantity, name: i.name, modifiers: i.modifiers.map((m) => m.name), note: i.note ?? undefined, seat: i.seat })),
    };
    const preview = [ticket.station, ticket.table ? `${T.tableShort} ${ticket.table}` : `#${ticket.orderNumber}`, ...ticket.items.map((i) => `${i.quantity}x ${i.name}`)].join("\n");
    queueJob(ctx, station.printer_id, "kitchen", kitchenTicketToEscPos(ticket), preview);
  }
}

export function queueJob(ctx: Ctx, printerId: string | null, kind: string, bytes: Uint8Array, preview: string) {
  const job = ctx.db.insert<{ id: string }>("print_jobs", { printer_id: printerId, kind, payload_base64: Buffer.from(bytes).toString("base64"), text_preview: preview });
  ctx.events.publish({ type: "print.job", jobId: job.id, printerId });
  if (ctx.config.directPrint && printerId) void sendDirect(ctx, job.id, printerId, bytes);
  return job;
}

/** Sends raw ESC/POS bytes to a network printer (RAW port 9100). */
async function sendDirect(ctx: Ctx, jobId: string, printerId: string, bytes: Uint8Array) {
  const printer = ctx.db.byId<{ host: string | null; port: number }>("printers", printerId);
  if (!printer?.host) return;
  try {
    await new Promise<void>((resolve, reject) => {
      const socket = new Socket();
      socket.setTimeout(5000);
      socket.once("timeout", () => reject(new Error("Printer timeout")));
      socket.once("error", reject);
      socket.connect(printer.port || 9100, printer.host!, () => socket.end(Buffer.from(bytes), () => resolve()));
    });
    ctx.db.update("print_jobs", jobId, { status: "printed" });
  } catch (e) {
    ctx.db.update("print_jobs", jobId, { status: "failed", error: String((e as Error).message) });
  }
}
