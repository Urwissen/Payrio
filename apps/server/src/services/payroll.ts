import { addSfn, calendarBetween, commissionFor, DEFAULT_WAGE_TYPES, lodasExport, payrollCsv, PayrollRow, sfnAmounts, sfnMinutes, SfnMinutes, VAT_RATES, VatId } from "@payrio/core";
import type { Ctx } from "../context.js";
import { getIntegration } from "../integrations/config.js";

/**
 * Monthly payroll preparation: hours, tax-free Sunday/holiday/night surcharges (§ 3b EStG),
 * declared tips, leave and sick days and sales commission per employee, exported for
 * DATEV LODAS or as CSV for other payroll software.
 */

const monthRange = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  const from = `${month}-01`;
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const last = new Date(Date.parse(`${next}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return { from, next, last };
};

/** Sales commission per employee: net line totals × product, category or employee rate. */
export function commissions(ctx: Ctx, from: string, to: string) {
  const rows = ctx.db.all<{ employee_id: string; name: string; total: number; vat_id: number; product_rate: number | null; category_rate: number | null; employee_rate: number; refund: number }>(
    `SELECT o.employee_id, TRIM(e.first_name || ' ' || COALESCE(e.last_name, '')) AS name, l.total, l.vat_id,
            p.commission_percent AS product_rate, c.commission_percent AS category_rate, e.commission_percent AS employee_rate,
            CASE WHEN o.refund_of IS NULL THEN 0 ELSE 1 END AS refund
       FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN employees e ON e.id = o.employee_id
       LEFT JOIN products p ON p.id = l.product_id LEFT JOIN categories c ON c.id = p.category_id
      WHERE o.status IN ('paid', 'refunded', 'partially_refunded') AND o.training = 0 AND l.status != 'voided' AND COALESCE(l.line_kind, 'item') = 'item'
        AND o.closed_at >= ? AND o.closed_at < ?`,
    from,
    to,
  );
  const by = new Map<string, { employee_id: string; name: string; net_sales: number; commission: number }>();
  for (const r of rows) {
    const rate = r.product_rate ?? r.category_rate ?? r.employee_rate ?? 0;
    const net = Math.round((r.total * 100) / (100 + (VAT_RATES[r.vat_id as VatId] ?? 0)));
    const s = by.get(r.employee_id) ?? { employee_id: r.employee_id, name: r.name, net_sales: 0, commission: 0 };
    s.net_sales += net;
    s.commission += commissionFor(net, rate);
    by.set(r.employee_id, s);
  }
  return [...by.values()].filter((s) => s.net_sales || s.commission).sort((a, b) => b.commission - a.commission);
}

export function payrollMonth(ctx: Ctx, month: string) {
  const { from, next, last } = monthRange(month);
  const settings = getIntegration(ctx.db, "payroll");
  const holidays = new Set(calendarBetween(from, last, "DE", settings.region).filter((d) => d.kind === "public_holiday").map((d) => d.date));
  const employees = ctx.db.all<{ id: string; first_name: string; last_name: string | null; personnel_number: string | null; hourly_wage: number }>("SELECT * FROM employees ORDER BY last_name, first_name");
  const entries = ctx.db.all<{ employee_id: string; clock_in: string; clock_out: string | null; breaks: { start: string; end?: string | null }[]; declared_tips: number; location_id: string | null }>(
    "SELECT * FROM time_entries WHERE clock_out IS NOT NULL AND clock_in >= ? AND clock_in < ?",
    `${from}T00:00:00`,
    `${next}T00:00:00`,
  );
  const leave = ctx.db.all<{ employee_id: string; kind: string; starts_on: string; ends_on: string; days: number | null }>(
    "SELECT * FROM leave_requests WHERE status = 'approved' AND starts_on <= ? AND ends_on >= ?",
    last,
    from,
  );
  const commission = new Map(commissions(ctx, `${from}T00:00:00`, `${next}T00:00:00`).map((c) => [c.employee_id, c.commission]));
  const tz = ctx.db.get<{ timezone: string }>("SELECT timezone FROM locations WHERE active = 1 LIMIT 1")?.timezone ?? "Europe/Berlin";
  const rows: (PayrollRow & { employeeId: string; surcharge: ReturnType<typeof sfnAmounts> })[] = [];
  for (const e of employees) {
    let sfn: SfnMinutes = { worked: 0, night25: 0, night40: 0, sunday50: 0, holiday125: 0, holiday150: 0 };
    let tips = 0;
    for (const t of entries.filter((x) => x.employee_id === e.id)) {
      sfn = addSfn(sfn, sfnMinutes(t.clock_in, t.clock_out!, holidays, { timeZone: tz, breaks: t.breaks }));
      tips += t.declared_tips ?? 0;
    }
    const days = (kind: string) =>
      leave
        .filter((l) => l.employee_id === e.id && l.kind === kind)
        .reduce((s, l) => {
          // count only the days of the month (weekdays Mon-Sat as in hospitality six-day weeks)
          let n = 0;
          for (let d = l.starts_on > from ? l.starts_on : from; d <= (l.ends_on < last ? l.ends_on : last); d = new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
            if (new Date(`${d}T12:00:00Z`).getUTCDay() !== 0 && !holidays.has(d)) n++;
          }
          return s + n;
        }, 0);
    const row = {
      employeeId: e.id,
      personnelNumber: e.personnel_number ?? e.id.slice(0, 8),
      name: `${e.first_name} ${e.last_name ?? ""}`.trim(),
      hours: Number((sfn.worked / 60).toFixed(2)),
      sfn,
      hourlyWage: e.hourly_wage ?? 0,
      tips,
      vacationDays: days("vacation"),
      sickDays: days("sick"),
      commission: commission.get(e.id) ?? 0,
    };
    if (!row.hours && !row.vacationDays && !row.sickDays && !row.commission) continue;
    rows.push({ ...row, surcharge: sfnAmounts(sfn, row.hourlyWage) });
  }
  return { month, holidays: [...holidays], rows, missingPersonnelNumbers: rows.filter((r) => !employees.find((e) => e.id === r.employeeId)?.personnel_number).map((r) => r.name) };
}

export function payrollExport(ctx: Ctx, month: string, format: "lodas" | "csv") {
  const data = payrollMonth(ctx, month);
  if (format === "csv") return { filename: `lohn-${month}.csv`, contentType: "text/csv; charset=utf-8", body: "﻿" + payrollCsv(data.rows) };
  const s = getIntegration(ctx.db, "payroll");
  const body = lodasExport(data.rows, { consultantNumber: s.consultantNumber ?? "", clientNumber: s.clientNumber ?? "", month, types: { ...DEFAULT_WAGE_TYPES, ...(s.wageTypes ?? {}) } });
  return { filename: `lodas-${month}.txt`, contentType: "text/plain; charset=windows-1252", body };
}
