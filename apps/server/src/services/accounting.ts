import { VAT_RATES, VatId } from "@payrio/core";
import type { Ctx } from "../context.js";
import { getIntegration, logIntegration } from "../integrations/config.js";
import { http } from "../integrations/http.js";
import { ReportFilter } from "./reports.js";

/**
 * Accounting exports:
 *  - DATEV Buchungsstapel (EXTF format 700, category 21) as CSV for the tax adviser
 *  - lexoffice: daily revenue as a voucher via the public API
 * Revenue is booked per day, VAT rate and payment method (cash vs. bank account).
 */

type DayRow = { day: string; vat_id: VatId; method: string; gross: number };

/** Daily gross revenue split by VAT rate and payment method. */
export function dailyRevenue(ctx: Ctx, f: ReportFilter): DayRow[] {
  const where = ["o.status IN ('paid', 'refunded', 'partially_refunded')", "o.training = 0", "o.closed_at >= ?", "o.closed_at < ?"];
  const params: unknown[] = [f.from, f.to];
  if (f.locationId) (where.push("o.location_id = ?"), params.push(f.locationId));
  // payment share per VAT rate: allocate each order's tax breakdown proportionally to its payments
  const ordersRows = ctx.db.all<{ id: string; day: string; total: number; taxes: { vatId: VatId; gross: number }[] }>(
    `SELECT o.id, substr(o.closed_at, 1, 10) AS day, o.total, o.taxes_json FROM orders o WHERE ${where.join(" AND ")}`,
    ...params,
  );
  const acc = new Map<string, DayRow>();
  for (const o of ordersRows) {
    const pays = ctx.db.all<{ method: string; amount: number }>("SELECT method, SUM(amount) AS amount FROM payments WHERE order_id = ? AND status = 'completed' GROUP BY method", o.id);
    const payTotal = pays.reduce((s, p) => s + p.amount, 0) || 1;
    for (const t of o.taxes) {
      for (const p of pays) {
        const gross = Math.round((t.gross * p.amount) / payTotal);
        const key = `${o.day}|${t.vatId}|${p.method}`;
        const row = acc.get(key) ?? { day: o.day, vat_id: t.vatId, method: p.method, gross: 0 };
        row.gross += gross;
        acc.set(key, row);
      }
    }
  }
  return [...acc.values()].filter((r) => r.gross !== 0).sort((a, b) => a.day.localeCompare(b.day));
}

const de = (cents: number) => (Math.abs(cents) / 100).toFixed(2).replace(".", ",");
const q = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** DATEV EXTF Buchungsstapel. Accounts come from the DATEV settings (SKR03 defaults). */
export function datevExport(ctx: Ctx, f: ReportFilter) {
  const s = getIntegration(ctx.db, "datev");
  const rows = dailyRevenue(ctx, f);
  const from = f.from.slice(0, 10).replace(/-/g, "");
  const to = new Date(new Date(f.to).getTime() - 1).toISOString().slice(0, 10).replace(/-/g, "");
  const now = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14) + "000";
  const header = [
    q("EXTF"), 700, 21, q("Buchungsstapel"), 13, now, "", q("PY"), q("Payrio"), "", s.consultantNumber ?? "", s.clientNumber ?? "", `${from.slice(0, 4)}0101`, s.accountLength ?? 4, from, to,
    q("Payrio Kassenumsätze"), "", 1, 0, 0, q("EUR"), "", "", "", "", "", "", "", "", "",
  ].join(";");
  const cols = ["Umsatz (ohne Soll/Haben-Kz)", "Soll/Haben-Kennzeichen", "WKZ Umsatz", "Kurs", "Basis-Umsatz", "WKZ Basis-Umsatz", "Konto", "Gegenkonto (ohne BU-Schlüssel)", "BU-Schlüssel", "Belegdatum", "Belegfeld 1", "Belegfeld 2", "Skonto", "Buchungstext"];
  const lines = rows.map((r) => {
    const debit = r.method === "cash" ? (s.cashAccount ?? "1000") : r.method === "voucher" || r.method === "gift_card" ? "1590" : (s.cardAccount ?? "1360");
    const revenue = s.revenueAccounts?.[String(r.vat_id)] ?? "8400";
    const d = r.day.slice(8, 10) + r.day.slice(5, 7);
    return [de(r.gross), r.gross >= 0 ? q("S") : q("H"), q("EUR"), "", "", "", debit, revenue, "", d, q(`Z${r.day.replace(/-/g, "")}`), "", "", q(`Umsatz ${VAT_RATES[r.vat_id]}% ${r.method}`)].join(";");
  });
  return `${header}\r\n${cols.map(q).join(";")}\r\n${lines.join("\r\n")}\r\n`;
}

/** Sends one revenue voucher per day to lexoffice. Returns the created voucher ids. */
export async function pushToLexoffice(ctx: Ctx, f: ReportFilter) {
  const s = getIntegration(ctx.db, "lexoffice");
  if (!s.apiKey) throw new Error("lexoffice API key missing");
  const rows = dailyRevenue(ctx, f);
  const byDay = new Map<string, DayRow[]>();
  for (const r of rows) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
  const ids: string[] = [];
  for (const [day, list] of byDay) {
    const byVat = new Map<number, number>();
    for (const r of list) byVat.set(VAT_RATES[r.vat_id], (byVat.get(VAT_RATES[r.vat_id]) ?? 0) + r.gross);
    const items = [...byVat].map(([rate, gross]) => ({ amount: gross / 100, taxAmount: Math.round(gross - gross / (1 + rate / 100)) / 100, taxRatePercent: rate, categoryId: "8f8664a8-fd86-11e1-a21f-0800200c9a66" }));
    const total = items.reduce((t, i) => t + i.amount, 0);
    try {
      const { data } = await http<{ id: string }>("https://api.lexoffice.io/v1/vouchers", {
        headers: { authorization: `Bearer ${s.apiKey}` },
        json: { type: "salesinvoice", voucherNumber: `KASSE-${day}`, voucherDate: day, totalGrossAmount: Number(total.toFixed(2)), totalTaxAmount: Number(items.reduce((t, i) => t + i.taxAmount, 0).toFixed(2)), taxType: "gross", useCollectiveContact: true, voucherItems: items, remark: "Tagesumsatz Kasse (Payrio)" },
      });
      ids.push(data.id);
      logIntegration(ctx.db, "lexoffice", "out", "voucher", "ok", day);
    } catch (e) {
      logIntegration(ctx.db, "lexoffice", "out", "voucher", "error", `${day}: ${(e as Error).message}`);
      throw e;
    }
  }
  return { vouchers: ids };
}
