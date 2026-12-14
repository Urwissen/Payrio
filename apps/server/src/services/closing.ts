import { buildDsfinvkExport, Cents, DsfinvkClosing, DsfinvkTransaction, GvTyp, VatId, ZahlartTyp } from "@payrio/core";
import type { Ctx } from "../context.js";
import { badRequest, notFound } from "../errors.js";
import { signCashMovement, tseDevice } from "./fiscal.js";
import { audit } from "./audit.js";

type CashType = "opening" | "deposit" | "withdrawal" | "tip_payout" | "transit" | "private_withdrawal" | "private_deposit" | "difference";

const OUTFLOW: CashType[] = ["withdrawal", "tip_payout", "transit", "private_withdrawal"];

export async function addCashMovement(ctx: Ctx, registerId: string, type: CashType, amount: Cents, reason: string | undefined, employeeId: string) {
  if (amount <= 0) throw badRequest("Amount must be positive");
  if (!ctx.db.byId("registers", registerId)) throw notFound("register");
  const signed = OUTFLOW.includes(type) ? -amount : amount;
  const m = ctx.db.insert("cash_movements", { register_id: registerId, type, amount: signed, reason, employee_id: employeeId });
  await signCashMovement(ctx, registerId, signed);
  audit(ctx, employeeId, "cash_movement", "register", registerId, { type, amount: signed, reason });
  return m;
}

/** Totals since the last Z report of a register (= X report when not persisted). */
export function shiftReport(ctx: Ctx, registerId: string) {
  const { db } = ctx;
  const orders = db.all<{ id: string; total: number; tip: number; taxes: { vatId: VatId; gross: number; net: number; tax: number }[]; refund_of: string | null; discount_total: number; status: string; opened_at: string }>(
    "SELECT * FROM orders WHERE register_id = ? AND closing_id IS NULL AND status IN ('paid', 'refunded', 'partially_refunded') AND training = 0 ORDER BY closed_at",
    registerId,
  );
  const payments = db.all<{ method: string; amount: number; tip: number; change_given: number }>(
    `SELECT p.* FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.register_id = ? AND o.closing_id IS NULL AND o.training = 0 AND o.status IN ('paid', 'refunded', 'partially_refunded') AND p.status = 'completed'`,
    registerId,
  );
  const cash = db.all<{ type: CashType; amount: number }>("SELECT type, amount FROM cash_movements WHERE register_id = ? AND closing_id IS NULL", registerId);
  const voids = db.get<{ n: number; s: number }>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(l.unit_price * l.quantity), 0) AS s FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE o.register_id = ? AND o.closing_id IS NULL AND l.status = 'voided' AND l.sent_at IS NOT NULL`,
    registerId,
  )!;

  const byVat = new Map<VatId, { gross: number; net: number; tax: number }>();
  for (const o of orders)
    for (const t of o.taxes) {
      const v = byVat.get(t.vatId) ?? { gross: 0, net: 0, tax: 0 };
      v.gross += t.gross;
      v.net += t.net;
      v.tax += t.tax;
      byVat.set(t.vatId, v);
    }
  const byMethod = new Map<string, { amount: number; tips: number; count: number }>();
  for (const p of payments) {
    const m = byMethod.get(p.method) ?? { amount: 0, tips: 0, count: 0 };
    m.amount += p.amount;
    m.tips += p.tip;
    m.count++;
    byMethod.set(p.method, m);
  }
  const cashSales = payments.filter((p) => p.method === "cash").reduce((a, p) => a + p.amount + p.tip, 0);
  const cashMovements = cash.reduce((a, c) => a + c.amount, 0);
  const sales = orders.filter((o) => !o.refund_of);
  const refunds = orders.filter((o) => o.refund_of);
  return {
    registerId,
    from: orders[0]?.opened_at ?? null,
    orderCount: sales.length,
    grossSales: sales.reduce((a, o) => a + o.total, 0),
    refunds: refunds.reduce((a, o) => a + o.total, 0),
    discounts: sales.reduce((a, o) => a + o.discount_total, 0),
    tips: orders.reduce((a, o) => a + o.tip, 0),
    voids: { count: voids.n, amount: voids.s },
    taxes: [...byVat.entries()].map(([vatId, v]) => ({ vatId, ...v })),
    payments: [...byMethod.entries()].map(([method, v]) => ({ method, ...v })),
    cashMovements: cash,
    expectedCash: cashSales + cashMovements,
    orderIds: orders.map((o) => o.id),
  };
}

/** Z report / daily closing ("Kassenabschluss"). Locks all included records. */
export function closeRegister(ctx: Ctx, registerId: string, countedCash: Cents, employeeId: string, cashCount?: Record<string, number>) {
  const { db } = ctx;
  const openOrders = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM orders WHERE register_id = ? AND status IN ('open', 'parked') AND paid > 0", registerId)!.n;
  if (openOrders) throw badRequest(`${openOrders} partially paid orders must be completed first`);
  const report = shiftReport(ctx, registerId);
  return db.tx(() => {
    const zNumber = db.nextNumber(`z:${registerId}`);
    const difference = countedCash - report.expectedCash;
    const closing = db.insert<{ id: string }>("closings", {
      register_id: registerId,
      z_number: zNumber,
      business_day: new Date().toISOString().slice(0, 10),
      expected_cash: report.expectedCash,
      counted_cash: countedCash,
      difference,
      totals: { ...report, cashCount: cashCount ?? null },
      first_order_id: report.orderIds[0] ?? null,
      last_order_id: report.orderIds.at(-1) ?? null,
      employee_id: employeeId,
    });
    if (difference !== 0) db.insert("cash_movements", { register_id: registerId, type: "difference", amount: difference, reason: "Cash count difference", employee_id: employeeId, closing_id: closing.id });
    db.run("UPDATE orders SET closing_id = ? WHERE register_id = ? AND closing_id IS NULL AND status NOT IN ('open', 'parked')", closing.id, registerId);
    db.run("UPDATE cash_movements SET closing_id = ? WHERE register_id = ? AND closing_id IS NULL", closing.id, registerId);
    db.run("UPDATE fiscal_transactions SET closing_id = ? WHERE register_id = ? AND closing_id IS NULL AND end_time IS NOT NULL", closing.id, registerId);
    audit(ctx, employeeId, "z_report", "register", registerId, { zNumber, countedCash, difference });
    return db.byId("closings", closing.id);
  });
}

// ---------------------------------------------------------------------------
// DSFinV-K
// ---------------------------------------------------------------------------

const ZAHLART: Record<string, ZahlartTyp> = {
  cash: "Bar", card: "Unbar", gift_card: "Unbar", house_account: "Keine", voucher: "Unbar", mobile: "ElZahlungsdienstleister", other: "Unbar",
};
const CASH_GV: Record<CashType, GvTyp> = {
  opening: "Anfangsbestand", deposit: "Einzahlung", withdrawal: "Auszahlung", tip_payout: "TrinkgeldAN", transit: "Geldtransit",
  private_withdrawal: "Privatentnahme", private_deposit: "Privateinlage", difference: "DifferenzSollIst",
};

/** Builds the DSFinV-K export for all closings of a period (optionally one register). */
export function dsfinvkExport(ctx: Ctx, from: string, to: string, registerId?: string) {
  const { db } = ctx;
  const closings = db.all<{ id: string; register_id: string; z_number: number; business_day: string; created_at: string; counted_cash: number; first_order_id: string; last_order_id: string }>(
    `SELECT * FROM closings WHERE business_day >= ? AND business_day <= ? ${registerId ? "AND register_id = ?" : ""} ORDER BY created_at`,
    ...(registerId ? [from, to, registerId] : [from, to]),
  );
  const company = db.getSetting<{ name?: string; street?: string; zip?: string; city?: string; taxNumber?: string; vatId?: string }>("company", {});
  const result: DsfinvkClosing[] = closings.map((c) => {
    const register = db.byId<{ serial: string; location_id: string; name: string }>("registers", c.register_id)!;
    const loc = db.byId<{ name: string; street: string; zip: string; city: string; country: string; vat_id: string; tax_number: string }>("locations", register.location_id)!;
    const fiscal = db.all<{ id: string; order_id: string | null; tse_id: number; bon_type: string; process_type: string; process_data: string; transaction_number: number; signature_counter: number; signature: string; start_time: string; end_time: string; error: string | null }>(
      "SELECT * FROM fiscal_transactions WHERE closing_id = ? ORDER BY created_at",
      c.id,
    );
    const tseIds = [...new Set(fiscal.map((f) => f.tse_id))];
    const transactions: DsfinvkTransaction[] = fiscal
      .filter((f) => f.process_type === "Kassenbeleg-V1")
      .map((f) => {
        const order = f.order_id ? db.byId<{ id: string; receipt_number: string; number: number; opened_at: string; closed_at: string; total: number; tip: number; type: string; refund_of: string | null; table_id: string | null; employee_id: string | null; customer_id: string | null; status: string }>("orders", f.order_id) : undefined;
        const lines = order
          ? db.all<{ id: string; name: string; quantity: number; unit_price: number; total: number; vat_id: VatId; status: string; product_id: string | null; modifiers: { name: string; price: number }[]; gift_card_code: string | null }>(
              "SELECT * FROM order_lines WHERE order_id = ? ORDER BY sort, created_at",
              order.id,
            )
          : [];
        const payments = order ? db.all<{ method: string; amount: number; tip: number }>("SELECT * FROM payments WHERE order_id = ? AND status = 'completed'", order.id) : [];
        const employee = order?.employee_id ? db.byId<{ first_name: string; last_name: string }>("employees", order.employee_id) : undefined;
        const table = order?.table_id ? db.byId<{ name: string }>("tables", order.table_id) : undefined;
        const cash = !order ? db.get<{ type: CashType; amount: number }>("SELECT type, amount FROM cash_movements WHERE closing_id = ? AND created_at <= ? ORDER BY created_at DESC LIMIT 1", c.id, f.end_time) : undefined;
        const dLines = lines
          .filter((l) => l.status !== "voided")
          .map((l, i) => {
            const product = l.product_id ? db.byId<{ sku: string; barcode: string; category_id: string; kind: string }>("products", l.product_id) : undefined;
            const cat = product?.category_id ? db.byId<{ name: string }>("categories", product.category_id) : undefined;
            const kind = (l as { line_kind?: string }).line_kind;
            const gvTyp: GvTyp = product?.kind === "gift_card" ? "MehrzweckgutscheinKauf" : kind === "deposit" ? "Pfand" : kind === "deposit_return" ? "PfandRueckzahlung" : "Umsatz";
            return {
              lineNo: i + 1, text: l.name, gvTyp, inHouse: order?.type === "dine_in", voided: false,
              articleNo: product?.sku ?? undefined, gtin: product?.barcode ?? undefined, groupId: product?.category_id ?? undefined, groupName: cat?.name,
              quantity: l.quantity, unitPriceGross: l.unit_price, gross: l.total, vatId: l.vat_id, voucherNo: l.gift_card_code ?? undefined,
              basePriceGross: Math.round(l.unit_price * l.quantity), discountGross: Math.round(l.unit_price * l.quantity) + l.modifiers.reduce((a, m) => a + m.price * l.quantity, 0) - l.total || undefined,
              subItems: l.modifiers.map((m) => ({ name: m.name, quantity: l.quantity, vatId: l.vat_id, priceGross: m.price })),
            };
          });
        if (order?.tip) dLines.push({ lineNo: dLines.length + 1, text: "Trinkgeld", gvTyp: "TrinkgeldAN", inHouse: false, voided: false, quantity: 1, unitPriceGross: order.tip, gross: order.tip, vatId: 5 } as never);
        for (const p of payments.filter((p) => p.method === "gift_card")) {
          dLines.push({ lineNo: dLines.length + 1, text: "Gutscheineinlösung", gvTyp: "MehrzweckgutscheinEinloesung", inHouse: false, voided: false, quantity: 1, unitPriceGross: -p.amount, gross: -p.amount, vatId: 5 } as never);
        }
        if (cash) dLines.push({ lineNo: 1, text: cash.type, gvTyp: CASH_GV[cash.type], inHouse: false, voided: false, quantity: 1, unitPriceGross: cash.amount, gross: cash.amount, vatId: 5 } as never);
        const gross = dLines.reduce((a, l) => a + l.gross, 0);
        return {
          bonId: order?.id ?? f.id,
          bonNr: order ? Number(order.receipt_number ?? order.number) || order.number : f.transaction_number,
          bonTyp: (f.bon_type as DsfinvkTransaction["bonTyp"]) ?? "Beleg",
          terminalId: register.serial,
          storno: !!order?.refund_of,
          start: order?.opened_at ?? f.start_time,
          end: order?.closed_at ?? f.end_time,
          operatorId: order?.employee_id ?? "system",
          operatorName: employee ? `${employee.first_name} ${employee.last_name ?? ""}`.trim() : "System",
          gross,
          allocationGroup: table?.name,
          lines: dLines,
          payments: order
            ? payments.map((p) => ({ type: ZAHLART[p.method] ?? "Unbar", name: p.method, currency: "EUR", amount: p.amount + p.tip }))
            : cash
              ? [{ type: "Bar" as ZahlartTyp, currency: "EUR", amount: cash.amount }]
              : [],
          references: order?.refund_of ? [{ type: "Transaktion" as const, cashRegisterId: register.serial, bonId: order.refund_of }] : undefined,
          tse: {
            tseId: f.tse_id, transactionNumber: f.transaction_number, start: f.start_time, end: f.end_time, processType: f.process_type,
            signatureCounter: f.signature_counter ?? 0, signature: f.signature ?? "", error: f.error ?? undefined, processData: f.process_data,
          },
        };
      });
    // Hospitality order transactions (Bestellung-V1) are referenced in transactions_tse
    for (const f of fiscal.filter((x) => x.process_type === "Bestellung-V1")) {
      transactions.push({
        bonId: f.id, bonNr: f.transaction_number, bonTyp: "AVBestellung", terminalId: register.serial, storno: false, start: f.start_time, end: f.end_time,
        operatorId: "system", operatorName: "System", gross: 0, lines: [], payments: [],
        tse: { tseId: f.tse_id, transactionNumber: f.transaction_number, start: f.start_time, end: f.end_time, processType: f.process_type, signatureCounter: f.signature_counter ?? 0, signature: f.signature ?? "", error: f.error ?? undefined, processData: f.process_data },
      });
    }
    return {
      cashRegisterId: register.serial,
      createdAt: c.created_at,
      zNr: c.z_number,
      businessDay: c.business_day,
      firstBonId: c.first_order_id ?? "",
      lastBonId: c.last_order_id ?? "",
      company: { name: company.name ?? loc.name, street: company.street ?? loc.street ?? "", zip: company.zip ?? loc.zip ?? "", city: company.city ?? loc.city ?? "", country: "DEU", taxNumber: company.taxNumber ?? loc.tax_number ?? "", vatId: company.vatId ?? loc.vat_id ?? "" },
      location: { name: loc.name, street: loc.street ?? "", zip: loc.zip ?? "", city: loc.city ?? "", country: loc.country ?? "DEU", vatId: loc.vat_id ?? "" },
      cashRegister: { brand: "Payrio", model: "Payrio POS", serial: register.serial, swBrand: "Payrio", swVersion: "0.1.0", currency: "EUR" },
      terminals: [{ id: register.serial, brand: "Payrio", model: register.name, serial: register.serial, swBrand: "Payrio", swVersion: "0.1.0" }],
      tse: tseIds.map((id) => tseDevice(db, id)!).map((d) => ({ id: d.id, serial: d.serial, signatureAlgorithm: d.signature_algorithm, timeFormat: d.time_format, publicKey: d.public_key, certificate: d.certificate ?? undefined })),
      transactions,
      cashCounted: [{ currency: "EUR", amount: c.counted_cash }],
    };
  });
  return buildDsfinvkExport(result);
}

/** Minimal ZIP (store, no compression) so the export can be downloaded as one file. */
export function zipFiles(files: Record<string, string>, now = new Date()): Buffer {
  // MS-DOS time and date fields for the file entries.
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8");
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored, no compression
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(dosTime, 12);
    cd.writeUInt16LE(dosDate, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cdBuf, end]);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
