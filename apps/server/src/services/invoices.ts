import { allocate, currency, docTexts, EInvoice, fillText, isLang, Lang, LOCALE_TAGS, formatInvoiceNumber, GrossLine, InvoiceLine, InvoiceParty, InvoiceTax, invoiceTotals, negateTotals, toCiiXml, validateEInvoice, VAT_RATES, VatId } from "@payrio/core";
import type { Ctx } from "../context.js";
import { badRequest, conflict, notFound } from "../errors.js";
import { getIntegration } from "../integrations/config.js";
import { documentLang } from "../i18n.js";
import { audit } from "./audit.js";
import { queueMessage } from "./messaging.js";
import type { LineRow, OrderRow } from "./orders.js";

/**
 * Invoices for business customers with e-invoice XML (XRechnung / ZUGFeRD, EN 16931).
 * An invoice is created from a POS order (e.g. a company dinner paid by card, or booked
 * on a house account) or with free lines (catering, events, room hire).
 */

export interface InvoiceRow {
  id: string;
  number: string;
  kind: "invoice" | "credit_note";
  status: "issued" | "paid" | "cancelled";
  location_id: string;
  order_id: string | null;
  customer_id: string | null;
  credit_of: string | null;
  issue_date: string;
  delivery_date: string | null;
  due_date: string | null;
  buyer: InvoiceParty;
  seller: InvoiceParty;
  lines: (InvoiceLine & { gross: number })[];
  taxes: InvoiceTax[];
  net: number;
  tax: number;
  gross: number;
  paid_amount: number;
  currency: string;
  buyer_reference: string | null;
  payment_terms: string | null;
  notes: string | null;
  sent_at: string | null;
  paid_at: string | null;
  created_at: string;
}

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export function sellerParty(ctx: Ctx, locationId: string): InvoiceParty {
  const company = ctx.db.getSetting<{ name?: string; street?: string; zip?: string; city?: string; taxNumber?: string; vatId?: string; email?: string; phone?: string }>("company", {});
  const loc = ctx.db.byId<{ name: string; street: string | null; zip: string | null; city: string | null; country: string | null; phone: string | null; email: string | null; vat_id: string | null; tax_number: string | null }>("locations", locationId);
  if (!loc) throw notFound("location");
  const e = getIntegration(ctx.db, "einvoice");
  return {
    name: company.name ?? loc.name,
    street: company.street ?? loc.street,
    zip: company.zip ?? loc.zip,
    city: company.city ?? loc.city,
    country: loc.country ?? "DE",
    vatId: company.vatId ?? loc.vat_id,
    taxNumber: company.taxNumber ?? loc.tax_number,
    email: company.email ?? loc.email,
    phone: company.phone ?? loc.phone,
    contactName: e.contactName ?? null,
    iban: e.iban ?? null,
    bic: e.bic ?? null,
  };
}

export function buyerParty(ctx: Ctx, customerId: string): InvoiceParty & { buyerReference?: string | null; groupTerms?: number | null } {
  const c = ctx.db.byId<{ first_name: string | null; last_name: string | null; company: string | null; street: string | null; zip: string | null; city: string | null; country: string | null; vat_id: string | null; email: string | null; invoice_email: string | null; phone: string | null; buyer_reference: string | null; group_id: string | null }>("customers", customerId);
  if (!c) throw notFound("customer");
  const person = [c.first_name, c.last_name].filter(Boolean).join(" ");
  const group = c.group_id ? ctx.db.byId<{ payment_terms_days: number | null }>("customer_groups", c.group_id) : undefined;
  return {
    name: c.company || person,
    contactName: c.company ? person || null : null,
    street: c.street,
    zip: c.zip,
    city: c.city,
    country: c.country ?? "DE",
    vatId: c.vat_id,
    email: c.invoice_email ?? c.email,
    phone: c.phone,
    buyerReference: c.buyer_reference,
    groupTerms: group?.payment_terms_days ?? null,
  };
}

const MEANS: Record<string, string> = { cash: "10", card: "48", online: "48", mobile: "48", gift_card: "1", voucher: "1" };

interface CreateOptions {
  customerId?: string | null;
  buyer?: Partial<InvoiceParty> | null;
  buyerReference?: string | null;
  dueDays?: number | null;
  notes?: string | null;
  deliveryDate?: string | null;
}

function insertInvoice(ctx: Ctx, data: { locationId: string; orderId?: string | null; lines: GrossLine[]; paid: number; opts: CreateOptions; employeeId?: string }) {
  const { db } = ctx;
  const settings = getIntegration(db, "einvoice");
  const seller = sellerParty(ctx, data.locationId);
  const fromCustomer = data.opts.customerId ? buyerParty(ctx, data.opts.customerId) : undefined;
  const buyer: InvoiceParty = { ...(fromCustomer ?? { name: "" }), ...Object.fromEntries(Object.entries(data.opts.buyer ?? {}).filter(([, v]) => v != null && v !== "")) } as InvoiceParty;
  delete (buyer as { buyerReference?: unknown }).buyerReference;
  delete (buyer as { groupTerms?: unknown }).groupTerms;
  if (!buyer.name) throw badRequest("Buyer name required (customer or buyer.name)");
  const totals = invoiceTotals(data.lines);
  const issue = today();
  const days = data.opts.dueDays ?? fromCustomer?.groupTerms ?? settings.paymentTermsDays ?? 14;
  const due = totals.gross - data.paid;
  const year = Number(issue.slice(0, 4));
  return db.tx(() => {
    const number = formatInvoiceNumber(settings.prefix || "RE", year, db.nextNumber(`invoice:${year}`));
    const row = db.insert<InvoiceRow>("invoices", {
      number,
      kind: "invoice",
      status: due <= 0 ? "paid" : "issued",
      location_id: data.locationId,
      order_id: data.orderId ?? null,
      customer_id: data.opts.customerId ?? null,
      issue_date: issue,
      delivery_date: data.opts.deliveryDate ?? issue,
      due_date: due > 0 ? addDays(issue, days) : null,
      buyer,
      seller,
      lines: totals.lines.map((l, i) => ({ ...l, gross: data.lines[i].gross })),
      taxes: totals.taxes,
      net: totals.net,
      tax: totals.tax,
      gross: totals.gross,
      paid_amount: Math.min(data.paid, totals.gross),
      currency: getIntegration(db, "locale").currency ?? "EUR",
      buyer_reference: data.opts.buyerReference ?? fromCustomer?.buyerReference ?? null,
      payment_terms: due > 0 ? `Zahlbar innerhalb von ${days} Tagen ohne Abzug.` : "Bereits bezahlt.",
      notes: data.opts.notes ?? null,
      employee_id: data.employeeId ?? null,
      paid_at: due <= 0 ? new Date().toISOString() : null,
    });
    audit(ctx, data.employeeId, "invoice_issued", "invoice", row.id, { number, gross: totals.gross });
    return row;
  });
}

/** Invoice for a POS order. Payments on a house account stay open on the invoice. */
export function invoiceFromOrder(ctx: Ctx, orderId: string, opts: CreateOptions, employeeId?: string) {
  const { db } = ctx;
  const order = db.byId<OrderRow>("orders", orderId);
  if (!order) throw notFound("order");
  if (order.refund_of) throw badRequest("Refunds get a credit note on the original invoice");
  if (order.status === "cancelled") throw conflict("Order is cancelled");
  const existing = db.get<{ number: string }>("SELECT number FROM invoices WHERE order_id = ? AND kind = 'invoice' AND status != 'cancelled'", orderId);
  if (existing) throw conflict(`Order already has invoice ${existing.number}`);
  const lines = db.all<LineRow & { unit: string | null }>("SELECT l.*, p.unit FROM order_lines l LEFT JOIN products p ON p.id = l.product_id WHERE l.order_id = ? AND l.status != 'voided' ORDER BY l.sort", orderId);
  if (!lines.length) throw badRequest("Order has no items");
  // Spread order discounts and the service charge over the lines per VAT rate, so the
  // invoice matches the till receipt exactly.
  const grossLines: GrossLine[] = lines.map((l) => ({ name: l.name, quantity: l.quantity, unit: l.unit, gross: l.total, vatRate: VAT_RATES[l.vat_id as VatId] ?? 0, exempt: l.vat_id === 5 || l.vat_id === 6 }));
  for (const t of order.taxes) {
    const rate = VAT_RATES[t.vatId as VatId] ?? 0;
    const exempt = t.vatId === 5 || t.vatId === 6;
    const idx = grossLines.map((l, i) => ({ l, i })).filter(({ l }) => l.vatRate === rate && !!l.exempt === exempt);
    const diff = t.gross - idx.reduce((s, { l }) => s + l.gross, 0);
    if (diff && idx.length) {
      const parts = allocate(diff, idx.map(({ l }) => Math.max(0, l.gross)));
      idx.forEach(({ i }, k) => (grossLines[i] = { ...grossLines[i], gross: grossLines[i].gross + parts[k] }));
    }
  }
  const cleaned = grossLines;
  const lang = documentLang(ctx, order.location_id);
  const T = docTexts(lang);
  const cur = currency();
  const adjustments = [order.discount_total ? fillText(T.includesDiscounts, { amount: money(lang, order.discount_total, cur) }) : null, order.service_charge ? fillText(T.includesServiceCharge, { amount: money(lang, order.service_charge, cur) }) : null].filter(Boolean).join(". ");
  if (adjustments) opts = { ...opts, notes: [opts.notes, adjustments].filter(Boolean).join(" ") };
  const paid = db.get<{ s: number }>("SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE order_id = ? AND status = 'completed' AND method != 'house_account'", orderId)!.s;
  const inv = insertInvoice(ctx, { locationId: order.location_id, orderId, lines: cleaned, paid: order.status === "paid" || order.status === "partially_refunded" ? paid : Math.min(paid, order.total), opts: { ...opts, customerId: opts.customerId ?? order.customer_id }, employeeId });
  return inv;
}

/** Invoice with free lines (gross prices), e.g. catering or an event. */
export function manualInvoice(ctx: Ctx, data: { locationId: string; lines: { name: string; quantity: number; unitPrice: number; vatId: VatId; unit?: string | null }[]; paid?: number } & CreateOptions, employeeId?: string) {
  if (!data.lines.length) throw badRequest("Invoice needs at least one line");
  const lines: GrossLine[] = data.lines.map((l) => ({ name: l.name, quantity: l.quantity, unit: l.unit, gross: Math.round(l.unitPrice * l.quantity), vatRate: VAT_RATES[l.vatId] ?? 0, exempt: l.vatId === 5 || l.vatId === 6 }));
  return insertInvoice(ctx, { locationId: data.locationId, lines, paid: data.paid ?? 0, opts: data, employeeId });
}

/** Cancels an invoice with a credit note for the full amount (invoices are never deleted). */
export function creditInvoice(ctx: Ctx, id: string, reason: string, employeeId?: string) {
  const { db } = ctx;
  const inv = db.byId<InvoiceRow>("invoices", id);
  if (!inv) throw notFound("invoice");
  if (inv.kind !== "invoice") throw badRequest("Only invoices can be credited");
  if (inv.status === "cancelled") throw conflict("Invoice is already cancelled");
  const neg = negateTotals({ lines: inv.lines, taxes: inv.taxes, net: inv.net, tax: inv.tax, gross: inv.gross });
  const year = Number(today().slice(0, 4));
  const prefix = getIntegration(db, "einvoice").prefix || "RE";
  return db.tx(() => {
    const number = formatInvoiceNumber(`${prefix}-G`, year, db.nextNumber(`invoice:${year}`));
    const credit = db.insert<InvoiceRow>("invoices", {
      number, kind: "credit_note", status: "issued", location_id: inv.location_id, order_id: inv.order_id, customer_id: inv.customer_id, credit_of: inv.id,
      issue_date: today(), delivery_date: inv.delivery_date, due_date: null, buyer: inv.buyer, seller: inv.seller,
      lines: neg.lines.map((l, i) => ({ ...l, gross: -inv.lines[i].gross })), taxes: neg.taxes, net: neg.net, tax: neg.tax, gross: neg.gross,
      paid_amount: 0, currency: inv.currency, buyer_reference: inv.buyer_reference, payment_terms: null, notes: `Gutschrift zu Rechnung ${inv.number}: ${reason}`, employee_id: employeeId ?? null,
    });
    db.update("invoices", id, { status: "cancelled" });
    audit(ctx, employeeId, "invoice_credited", "invoice", id, { credit: number, reason });
    return credit;
  });
}

export function markInvoicePaid(ctx: Ctx, id: string, amount?: number) {
  const inv = ctx.db.byId<InvoiceRow>("invoices", id);
  if (!inv) throw notFound("invoice");
  if (inv.status === "cancelled") throw conflict("Invoice is cancelled");
  const paid = Math.min(inv.gross, inv.paid_amount + (amount ?? inv.gross - inv.paid_amount));
  // a house account balance is settled by paying the invoice
  if (inv.customer_id && inv.order_id) {
    const onAccount = ctx.db.get<{ s: number }>("SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE order_id = ? AND method = 'house_account' AND status = 'completed'", inv.order_id)!.s;
    const settled = Math.min(onAccount, paid - inv.paid_amount);
    if (settled > 0) ctx.db.run("UPDATE customers SET account_balance = MAX(0, account_balance - ?) WHERE id = ?", settled, inv.customer_id);
  }
  return ctx.db.update("invoices", id, { paid_amount: paid, status: paid >= inv.gross ? "paid" : "issued", paid_at: paid >= inv.gross ? new Date().toISOString() : null });
}

export function toEInvoice(ctx: Ctx, inv: InvoiceRow): EInvoice {
  const settings = getIntegration(ctx.db, "einvoice");
  const original = inv.credit_of ? ctx.db.byId<InvoiceRow>("invoices", inv.credit_of) : undefined;
  const open = inv.gross - inv.paid_amount;
  let means = "58";
  if (open <= 0 && inv.order_id) {
    const p = ctx.db.get<{ method: string }>("SELECT method FROM payments WHERE order_id = ? AND status = 'completed' ORDER BY amount DESC LIMIT 1", inv.order_id);
    means = (p && MEANS[p.method]) || "10";
  }
  if (means === "1") means = "10";
  return {
    number: inv.number,
    kind: inv.kind,
    issueDate: inv.issue_date,
    deliveryDate: inv.delivery_date,
    dueDate: inv.due_date,
    currency: inv.currency,
    buyerReference: inv.buyer_reference,
    notes: [inv.notes, inv.seller.taxNumber && !inv.seller.vatId ? `Steuernummer: ${inv.seller.taxNumber}` : null].filter(Boolean) as string[],
    paymentTerms: inv.payment_terms ?? (settings.paymentTermsDays ? `Zahlbar innerhalb von ${settings.paymentTermsDays} Tagen.` : null),
    precedingNumber: original?.number ?? null,
    precedingDate: original?.issue_date ?? null,
    seller: inv.seller,
    buyer: inv.buyer,
    lines: inv.lines,
    taxes: inv.taxes,
    net: inv.net,
    tax: inv.tax,
    gross: inv.gross,
    paid: inv.paid_amount,
    paymentMeansCode: means,
  };
}

export function getInvoice(ctx: Ctx, id: string) {
  const inv = ctx.db.byId<InvoiceRow>("invoices", id);
  if (!inv) throw notFound("invoice");
  const e = toEInvoice(ctx, inv);
  return { ...inv, open: inv.gross - inv.paid_amount, warnings: validateEInvoice(e) };
}

export function invoiceXml(ctx: Ctx, id: string, profile?: "xrechnung" | "en16931") {
  const inv = ctx.db.byId<InvoiceRow>("invoices", id);
  if (!inv) throw notFound("invoice");
  return toCiiXml(toEInvoice(ctx, inv), profile ?? getIntegration(ctx.db, "einvoice").profile ?? "xrechnung");
}

const money = (lang: Lang, c: number, currency: string) => new Intl.NumberFormat(LOCALE_TAGS[lang], { style: "currency", currency }).format(c / 100);
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);
const fmtDate = (lang: Lang, d: string | null) => (d ? new Intl.DateTimeFormat(LOCALE_TAGS[lang], { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(new Date(`${d.slice(0, 10)}T00:00:00Z`)) : "");

/**
 * Printable invoice (A4, print to PDF in the browser). Prices are shown net with VAT per rate.
 * The language is the location's document language unless one is given; the XML stays language neutral.
 */
export function invoiceHtml(ctx: Ctx, id: string, language?: string | null) {
  const inv = ctx.db.byId<InvoiceRow>("invoices", id);
  if (!inv) throw notFound("invoice");
  const lang: Lang = isLang(language) ? language : documentLang(ctx, inv.location_id);
  const T = docTexts(lang);
  const eur = (c: number, currency: string) => money(lang, c, currency);
  const deDate = (d: string | null) => fmtDate(lang, d);
  const s = inv.seller;
  const b = inv.buyer;
  const title = inv.kind === "credit_note" ? T.creditNote : T.invoice;
  const original = inv.credit_of ? ctx.db.byId<InvoiceRow>("invoices", inv.credit_of) : undefined;
  const rows = inv.lines
    .map((l, i) => `<tr><td>${i + 1}</td><td>${esc(l.name)}</td><td class="r">${l.quantity}</td><td class="r">${eur(Math.round(l.netUnitPrice), inv.currency)}</td><td class="r">${l.vatRate} %</td><td class="r">${eur(l.netAmount, inv.currency)}</td></tr>`)
    .join("");
  const taxes = inv.taxes.map((t) => `<tr><td colspan="5" class="r">${esc(fillText(T.vatOn, { rate: t.rate, basis: eur(t.basis, inv.currency) }))}</td><td class="r">${eur(t.tax, inv.currency)}</td></tr>`).join("");
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${title} ${esc(inv.number)}</title><style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,"Noto Sans Georgian",sans-serif;color:#111;max-width:800px;margin:24px auto;padding:0 16px;font-size:14px}
h1{font-size:22px;margin:24px 0 4px}.muted{color:#666}.grid{display:flex;justify-content:space-between;gap:24px;flex-wrap:wrap}
table{width:100%;border-collapse:collapse;margin-top:16px}th,td{padding:6px 4px;border-bottom:1px solid #ddd;text-align:left}.r{text-align:right}
tfoot td{border:none}.total td{font-weight:700;font-size:16px;border-top:2px solid #111}footer{margin-top:32px;font-size:12px;color:#555}
@media print{button{display:none}body{margin:0}}
</style></head><body>
<button onclick="print()">${T.printPdf}</button>
<div class="grid"><div><div class="muted" style="font-size:11px">${esc(s.name)} · ${esc(s.street)} · ${esc(s.zip)} ${esc(s.city)}</div>
<p><strong>${esc(b.name)}</strong><br>${b.contactName ? `${esc(b.contactName)}<br>` : ""}${esc(b.street)}<br>${esc(b.zip)} ${esc(b.city)}${b.vatId ? `<br>${T.vatId} ${esc(b.vatId)}` : ""}</p></div>
<div class="r"><strong>${esc(s.name)}</strong><br>${esc(s.street)}<br>${esc(s.zip)} ${esc(s.city)}<br>${esc(s.phone)}<br>${esc(s.email)}</div></div>
<h1>${title} ${esc(inv.number)}</h1>
<div class="muted">${T.invoiceDate} ${deDate(inv.issue_date)} · ${T.deliveryDate} ${deDate(inv.delivery_date)}${inv.buyer_reference ? ` · ${T.yourReference} ${esc(inv.buyer_reference)}` : ""}${original ? ` · ${esc(fillText(T.toInvoice, { number: original.number, date: deDate(original.issue_date) }))}` : ""}</div>
<table><thead><tr><th>${T.pos}</th><th>${T.description}</th><th class="r">${T.quantity}</th><th class="r">${T.unitNet}</th><th class="r">${T.vat}</th><th class="r">${T.lineNet}</th></tr></thead><tbody>${rows}</tbody>
<tfoot><tr><td colspan="5" class="r">${T.sumNet}</td><td class="r">${eur(inv.net, inv.currency)}</td></tr>${taxes}
<tr class="total"><td colspan="5" class="r">${T.grandTotal}</td><td class="r">${eur(inv.gross, inv.currency)}</td></tr>
${inv.paid_amount ? `<tr><td colspan="5" class="r">${T.alreadyPaid}</td><td class="r">${eur(inv.paid_amount, inv.currency)}</td></tr><tr><td colspan="5" class="r"><strong>${T.openAmount}</strong></td><td class="r"><strong>${eur(inv.gross - inv.paid_amount, inv.currency)}</strong></td></tr>` : ""}</tfoot></table>
${inv.notes ? `<p>${esc(inv.notes)}</p>` : ""}
<p>${esc(inv.payment_terms ?? "")}${inv.due_date ? ` ${esc(fillText(T.dueOn, { date: deDate(inv.due_date) }))}` : ""}</p>
<footer>${esc(s.name)} · ${s.vatId ? `${T.vatId} ${esc(s.vatId)}` : ""} ${s.taxNumber ? `· ${T.taxNumber} ${esc(s.taxNumber)}` : ""} ${s.iban ? `· IBAN ${esc(s.iban)}${s.bic ? ` · BIC ${esc(s.bic)}` : ""}` : ""}<br>${T.einvoiceNote}</footer>
</body></html>`;
}

/** E-mails the invoice with the e-invoice XML attached (the XML is the legally binding invoice). */
export function sendInvoice(ctx: Ctx, id: string, email?: string | null) {
  const inv = ctx.db.byId<InvoiceRow>("invoices", id);
  if (!inv) throw notFound("invoice");
  const to = email || inv.buyer.email;
  if (!to) throw badRequest("No e-mail address for the buyer");
  const lang = documentLang(ctx, inv.location_id);
  const T = docTexts(lang);
  const xml = invoiceXml(ctx, id);
  const html = invoiceHtml(ctx, id, lang);
  const kind = inv.kind === "credit_note" ? T.creditNote : T.invoice;
  const msg = queueMessage(ctx, {
    channel: "email",
    recipient: to,
    subject: `${kind} ${inv.number} – ${inv.seller.name}`,
    body: fillText(T.invoiceMail, { kind, number: inv.number, amount: money(lang, inv.gross, inv.currency), seller: inv.seller.name }),
    html,
    attachments: [{ filename: `${inv.number}.xml`, content: xml, contentType: "application/xml", encoding: "utf8" }],
    purpose: "invoice",
    referenceId: id,
  });
  ctx.db.update("invoices", id, { sent_at: new Date().toISOString() });
  return msg;
}

export function listInvoices(ctx: Ctx, f: { status?: string; customerId?: string; from?: string; to?: string; q?: string }) {
  return ctx.db
    .all<InvoiceRow>(
      `SELECT * FROM invoices WHERE (? IS NULL OR status = ?) AND (? IS NULL OR customer_id = ?) AND (? IS NULL OR issue_date >= ?) AND (? IS NULL OR issue_date <= ?)
       AND (? IS NULL OR number LIKE ? OR buyer_json LIKE ?) ORDER BY created_at DESC LIMIT 500`,
      f.status ?? null, f.status ?? null, f.customerId ?? null, f.customerId ?? null, f.from ?? null, f.from ?? null, f.to ?? null, f.to ?? null,
      f.q ?? null, `%${f.q ?? ""}%`, `%${f.q ?? ""}%`,
    )
    .map((i) => ({ id: i.id, number: i.number, kind: i.kind, status: i.status, issue_date: i.issue_date, due_date: i.due_date, buyer_name: i.buyer.name, gross: i.gross, paid_amount: i.paid_amount, open: i.gross - i.paid_amount, overdue: i.status === "issued" && !!i.due_date && i.due_date < today(), order_id: i.order_id, sent_at: i.sent_at }));
}
