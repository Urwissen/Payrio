import { allocate, Cents, roundHalfAwayFromZero } from "./money.js";

/**
 * Electronic invoices (EN 16931) for German B2B customers.
 *
 * Payrio prices are gross (VAT included). An e-invoice is net based: each VAT rate has a
 * net basis (sum of the line nets) and a tax amount, and gross = basis + tax. To keep the
 * invoice equal to what the guest paid, the gross amount per rate is split into basis and
 * tax first, then the basis is spread over the lines so that the lines add up exactly.
 *
 * Output: UN/CEFACT CII (D16B), the syntax used by XRechnung (CIUS of the German public
 * sector, mandatory there) and by ZUGFeRD / Factur-X (profile EN 16931). Receiving
 * e-invoices is mandatory for all German businesses since 2025, issuing them for B2B from
 * 2027 (turnover above 800,000 €) or 2028. Invoices up to 250 € (Kleinbetragsrechnung)
 * are exempt, which is why ordinary till receipts do not need one.
 */

export interface InvoiceParty {
  name: string;
  street?: string | null;
  zip?: string | null;
  city?: string | null;
  /** ISO 3166-1 alpha-2, e.g. DE */
  country?: string | null;
  vatId?: string | null;
  taxNumber?: string | null;
  email?: string | null;
  phone?: string | null;
  contactName?: string | null;
  iban?: string | null;
  bic?: string | null;
}

export interface GrossLine {
  name: string;
  quantity: number;
  /** Unit like "Stück", "kg", "l" */
  unit?: string | null;
  /** Gross amount of the line after discounts */
  gross: Cents;
  vatRate: number;
  /** Tax exempt or not taxable supplies */
  exempt?: boolean;
}

export interface InvoiceLine {
  id: string;
  name: string;
  quantity: number;
  unitCode: string;
  netAmount: Cents;
  /** Net price per unit in cents, may have decimals */
  netUnitPrice: number;
  vatRate: number;
  category: "S" | "Z" | "E";
}

export interface InvoiceTax {
  category: "S" | "Z" | "E";
  rate: number;
  basis: Cents;
  tax: Cents;
}

export interface InvoiceTotals {
  lines: InvoiceLine[];
  taxes: InvoiceTax[];
  net: Cents;
  tax: Cents;
  gross: Cents;
}

export interface EInvoice extends InvoiceTotals {
  number: string;
  kind: "invoice" | "credit_note";
  /** YYYY-MM-DD */
  issueDate: string;
  deliveryDate?: string | null;
  dueDate?: string | null;
  currency: string;
  /** Leitweg-ID for public authorities, otherwise the buyer's order or cost centre reference */
  buyerReference?: string | null;
  notes?: string[];
  paymentTerms?: string | null;
  /** Number of the invoice a credit note refers to */
  precedingNumber?: string | null;
  precedingDate?: string | null;
  seller: InvoiceParty;
  buyer: InvoiceParty;
  /** Already paid (e.g. at the till) */
  paid: Cents;
  /** UNTDID 4461: 10 cash, 30 credit transfer, 48 card, 58 SEPA credit transfer, 59 SEPA direct debit */
  paymentMeansCode: string;
}

const UNIT_CODES: Record<string, string> = {
  stück: "H87", stk: "H87", piece: "H87", pcs: "H87", kg: "KGM", g: "GRM", l: "LTR", liter: "LTR", ml: "MLT", cl: "CLT", m: "MTR", h: "HUR", std: "HUR", stunde: "HUR", portion: "H87", flasche: "H87", glas: "H87",
};

/** UN/ECE Recommendation 20 unit code for a unit name ("C62" = one / unit). */
export function unitCode(unit?: string | null): string {
  if (!unit) return "C62";
  return UNIT_CODES[unit.trim().toLowerCase()] ?? "C62";
}

/**
 * Splits gross lines into net lines, VAT breakdown and totals. Per rate the tax is
 * computed from the gross total (as on the till receipt), so invoice gross = paid gross.
 */
export function invoiceTotals(lines: GrossLine[]): InvoiceTotals {
  const groups = new Map<string, { rate: number; category: InvoiceTax["category"]; idx: number[] }>();
  lines.forEach((l, i) => {
    const category: InvoiceTax["category"] = l.exempt ? "E" : l.vatRate === 0 ? "Z" : "S";
    const key = `${category}:${l.vatRate}`;
    const g = groups.get(key) ?? { rate: category === "E" ? 0 : l.vatRate, category, idx: [] };
    g.idx.push(i);
    groups.set(key, g);
  });
  const out: InvoiceLine[] = new Array(lines.length);
  const taxes: InvoiceTax[] = [];
  for (const g of groups.values()) {
    const gross = g.idx.reduce((s, i) => s + lines[i].gross, 0);
    const basis = roundHalfAwayFromZero((gross * 100) / (100 + g.rate));
    const tax = gross - basis;
    // spread the basis over the lines in proportion to their gross amounts
    const weights = g.idx.map((i) => lines[i].gross);
    const nets = weights.some((w) => w !== 0) && weights.every((w) => w >= 0) ? allocate(basis, weights) : g.idx.map((i) => roundHalfAwayFromZero((lines[i].gross * 100) / (100 + g.rate)));
    // credit lines (negative) cannot be allocated proportionally; fix the remainder on the last line
    const diff = basis - nets.reduce((s, n) => s + n, 0);
    if (diff) nets[nets.length - 1] += diff;
    g.idx.forEach((i, k) => {
      const l = lines[i];
      out[i] = {
        id: String(i + 1),
        name: l.name,
        quantity: l.quantity,
        unitCode: unitCode(l.unit),
        netAmount: nets[k],
        netUnitPrice: l.quantity ? nets[k] / l.quantity : nets[k],
        vatRate: g.rate,
        category: g.category,
      };
    });
    taxes.push({ category: g.category, rate: g.rate, basis, tax });
  }
  taxes.sort((a, b) => b.rate - a.rate);
  const net = taxes.reduce((s, t) => s + t.basis, 0);
  const tax = taxes.reduce((s, t) => s + t.tax, 0);
  return { lines: out, taxes, net, tax, gross: net + tax };
}

/** Invoice number like RE-2026-00042. */
export function formatInvoiceNumber(prefix: string, year: number, seq: number): string {
  return `${prefix}-${year}-${String(seq).padStart(5, "0")}`;
}

/** Credit notes repeat the original amounts with a negative sign. */
export function negateTotals(t: InvoiceTotals): InvoiceTotals {
  return {
    lines: t.lines.map((l) => ({ ...l, quantity: -l.quantity, netAmount: -l.netAmount, netUnitPrice: l.netUnitPrice })),
    taxes: t.taxes.map((x) => ({ ...x, basis: -x.basis, tax: -x.tax })),
    net: -t.net,
    tax: -t.tax,
    gross: -t.gross,
  };
}

// ---------------------------------------------------------------------------
// CII XML
// ---------------------------------------------------------------------------

export const XRECHNUNG_GUIDELINE = "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0";
export const EN16931_GUIDELINE = "urn:cen.eu:en16931:2017";
const PEPPOL_PROCESS = "urn:fdc:peppol.eu:2017:poacc:billing:01.0";

const esc = (s: unknown) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const amt = (c: Cents) => (c / 100).toFixed(2);
const price = (c: number) => {
  const s = (Math.abs(c) / 100).toFixed(4).replace(/(\.\d\d\d*?)0+$/, "$1");
  return s;
};
const qty = (q: number) => String(Number(q.toFixed(4)));
const rate = (r: number) => String(Number(r.toFixed(2)));
const date102 = (d: string) => `<udt:DateTimeString format="102">${d.slice(0, 10).replace(/-/g, "")}</udt:DateTimeString>`;
const country = (c?: string | null) => {
  const v = (c ?? "DE").toUpperCase();
  return v === "DEU" ? "DE" : v === "GEO" ? "GE" : v === "AUT" ? "AT" : v === "CHE" ? "CH" : v.slice(0, 2);
};

function party(tag: string, p: InvoiceParty, seller: boolean): string {
  const contact =
    seller || p.contactName || p.phone || p.email
      ? `<ram:DefinedTradeContact>${p.contactName || seller ? `<ram:PersonName>${esc(p.contactName || p.name)}</ram:PersonName>` : ""}${p.phone ? `<ram:TelephoneUniversalCommunication><ram:CompleteNumber>${esc(p.phone)}</ram:CompleteNumber></ram:TelephoneUniversalCommunication>` : ""}${p.email ? `<ram:EmailURIUniversalCommunication><ram:URIID>${esc(p.email)}</ram:URIID></ram:EmailURIUniversalCommunication>` : ""}</ram:DefinedTradeContact>`
      : "";
  const address = `<ram:PostalTradeAddress>${p.zip ? `<ram:PostcodeCode>${esc(p.zip)}</ram:PostcodeCode>` : ""}${p.street ? `<ram:LineOne>${esc(p.street)}</ram:LineOne>` : ""}${p.city ? `<ram:CityName>${esc(p.city)}</ram:CityName>` : ""}<ram:CountryID>${country(p.country)}</ram:CountryID></ram:PostalTradeAddress>`;
  const uri = p.email ? `<ram:URIUniversalCommunication><ram:URIID schemeID="EM">${esc(p.email)}</ram:URIID></ram:URIUniversalCommunication>` : "";
  const tax = `${p.vatId ? `<ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${esc(p.vatId.replace(/\s/g, ""))}</ram:ID></ram:SpecifiedTaxRegistration>` : ""}${seller && p.taxNumber ? `<ram:SpecifiedTaxRegistration><ram:ID schemeID="FC">${esc(p.taxNumber)}</ram:ID></ram:SpecifiedTaxRegistration>` : ""}`;
  return `<ram:${tag}><ram:Name>${esc(p.name)}</ram:Name>${seller ? contact : ""}${address}${uri}${tax}</ram:${tag}>`;
}

function taxXml(t: Pick<InvoiceTax, "category" | "rate">, amounts?: { basis: Cents; tax: Cents }) {
  return `<ram:ApplicableTradeTax>${amounts ? `<ram:CalculatedAmount>${amt(amounts.tax)}</ram:CalculatedAmount>` : ""}<ram:TypeCode>VAT</ram:TypeCode>${amounts && t.category === "E" ? "<ram:ExemptionReason>Steuerbefreite Leistung</ram:ExemptionReason>" : ""}${amounts ? `<ram:BasisAmount>${amt(amounts.basis)}</ram:BasisAmount>` : ""}<ram:CategoryCode>${t.category}</ram:CategoryCode><ram:RateApplicablePercent>${rate(t.rate)}</ram:RateApplicablePercent></ram:ApplicableTradeTax>`;
}

/**
 * Builds the CII XML. `profile` "xrechnung" uses the XRechnung 3.0 guideline id
 * (buyer reference mandatory), "en16931" the plain EN 16931 id used by ZUGFeRD 2.x.
 */
export function toCiiXml(inv: EInvoice, profile: "xrechnung" | "en16931" = "xrechnung"): string {
  const typeCode = inv.kind === "credit_note" ? "381" : "380";
  // credit notes in CII are written with positive amounts and type code 381
  const sign = inv.kind === "credit_note" && inv.gross < 0 ? -1 : 1;
  const lines = inv.lines
    .map(
      (l) =>
        `<ram:IncludedSupplyChainTradeLineItem><ram:AssociatedDocumentLineDocument><ram:LineID>${esc(l.id)}</ram:LineID></ram:AssociatedDocumentLineDocument><ram:SpecifiedTradeProduct><ram:Name>${esc(l.name)}</ram:Name></ram:SpecifiedTradeProduct><ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>${price(l.netUnitPrice)}</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement><ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="${l.unitCode}">${qty(l.quantity * sign)}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery><ram:SpecifiedLineTradeSettlement>${taxXml({ category: l.category, rate: l.vatRate })}<ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>${amt(l.netAmount * sign)}</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation></ram:SpecifiedLineTradeSettlement></ram:IncludedSupplyChainTradeLineItem>`,
    )
    .join("");
  const notes = (inv.notes ?? []).filter(Boolean).map((n) => `<ram:IncludedNote><ram:Content>${esc(n)}</ram:Content></ram:IncludedNote>`).join("");
  const means =
    inv.paymentMeansCode === "58" || inv.paymentMeansCode === "30"
      ? `<ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>${inv.paymentMeansCode}</ram:TypeCode>${inv.seller.iban ? `<ram:PayeePartyCreditorFinancialAccount><ram:IBANID>${esc(inv.seller.iban.replace(/\s/g, ""))}</ram:IBANID><ram:AccountName>${esc(inv.seller.name)}</ram:AccountName></ram:PayeePartyCreditorFinancialAccount>` : ""}${inv.seller.bic ? `<ram:PayeeSpecifiedCreditorFinancialInstitution><ram:BICID>${esc(inv.seller.bic)}</ram:BICID></ram:PayeeSpecifiedCreditorFinancialInstitution>` : ""}</ram:SpecifiedTradeSettlementPaymentMeans>`
      : `<ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>${inv.paymentMeansCode}</ram:TypeCode></ram:SpecifiedTradeSettlementPaymentMeans>`;
  const taxes = inv.taxes.map((t) => taxXml(t, { basis: t.basis * sign, tax: t.tax * sign })).join("");
  const due = inv.gross * sign - inv.paid * sign;
  const terms =
    inv.paymentTerms || inv.dueDate
      ? `<ram:SpecifiedTradePaymentTerms>${inv.paymentTerms ? `<ram:Description>${esc(inv.paymentTerms)}</ram:Description>` : ""}${inv.dueDate ? `<ram:DueDateDateTime>${date102(inv.dueDate)}</ram:DueDateDateTime>` : ""}</ram:SpecifiedTradePaymentTerms>`
      : "";
  const preceding = inv.precedingNumber
    ? `<ram:InvoiceReferencedDocument><ram:IssuerAssignedID>${esc(inv.precedingNumber)}</ram:IssuerAssignedID>${inv.precedingDate ? `<ram:FormattedIssueDateTime><qdt:DateTimeString format="102">${inv.precedingDate.slice(0, 10).replace(/-/g, "")}</qdt:DateTimeString></ram:FormattedIssueDateTime>` : ""}</ram:InvoiceReferencedDocument>`
    : "";
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">` +
    `<rsm:ExchangedDocumentContext><ram:BusinessProcessSpecifiedDocumentContextParameter><ram:ID>${PEPPOL_PROCESS}</ram:ID></ram:BusinessProcessSpecifiedDocumentContextParameter><ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>${profile === "xrechnung" ? XRECHNUNG_GUIDELINE : EN16931_GUIDELINE}</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter></rsm:ExchangedDocumentContext>` +
    `<rsm:ExchangedDocument><ram:ID>${esc(inv.number)}</ram:ID><ram:TypeCode>${typeCode}</ram:TypeCode><ram:IssueDateTime>${date102(inv.issueDate)}</ram:IssueDateTime>${notes}</rsm:ExchangedDocument>` +
    `<rsm:SupplyChainTradeTransaction>${lines}` +
    `<ram:ApplicableHeaderTradeAgreement>${inv.buyerReference || profile === "xrechnung" ? `<ram:BuyerReference>${esc(inv.buyerReference || "n/a")}</ram:BuyerReference>` : ""}${party("SellerTradeParty", inv.seller, true)}${party("BuyerTradeParty", inv.buyer, false)}</ram:ApplicableHeaderTradeAgreement>` +
    `<ram:ApplicableHeaderTradeDelivery>${inv.deliveryDate ? `<ram:ActualDeliverySupplyChainEvent><ram:OccurrenceDateTime>${date102(inv.deliveryDate)}</ram:OccurrenceDateTime></ram:ActualDeliverySupplyChainEvent>` : ""}</ram:ApplicableHeaderTradeDelivery>` +
    `<ram:ApplicableHeaderTradeSettlement><ram:InvoiceCurrencyCode>${esc(inv.currency)}</ram:InvoiceCurrencyCode>${means}${taxes}${terms}` +
    `<ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:LineTotalAmount>${amt(inv.net * sign)}</ram:LineTotalAmount><ram:TaxBasisTotalAmount>${amt(inv.net * sign)}</ram:TaxBasisTotalAmount><ram:TaxTotalAmount currencyID="${esc(inv.currency)}">${amt(inv.tax * sign)}</ram:TaxTotalAmount><ram:GrandTotalAmount>${amt(inv.gross * sign)}</ram:GrandTotalAmount><ram:TotalPrepaidAmount>${amt(inv.paid * sign)}</ram:TotalPrepaidAmount><ram:DuePayableAmount>${amt(due)}</ram:DuePayableAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation>` +
    `${preceding}</ram:ApplicableHeaderTradeSettlement></rsm:SupplyChainTradeTransaction></rsm:CrossIndustryInvoice>\n`
  );
}

/** Basic checks of the mandatory XRechnung fields before an invoice is issued. */
export function validateEInvoice(inv: EInvoice): string[] {
  const errors: string[] = [];
  if (!inv.seller.name) errors.push("Seller name missing");
  if (!inv.seller.street || !inv.seller.zip || !inv.seller.city) errors.push("Seller address incomplete");
  if (!inv.seller.vatId && !inv.seller.taxNumber) errors.push("Seller VAT ID or tax number missing");
  if (!inv.seller.email) errors.push("Seller e-mail missing (electronic address and contact)");
  if (!inv.buyer.name) errors.push("Buyer name missing");
  if (!inv.buyer.city) errors.push("Buyer address incomplete");
  if (!inv.lines.length) errors.push("Invoice has no lines");
  if (inv.paymentMeansCode === "58" && !inv.seller.iban && inv.gross - inv.paid > 0) errors.push("IBAN missing for bank transfer");
  const lineSum = inv.lines.reduce((s, l) => s + l.netAmount, 0);
  if (lineSum !== inv.net) errors.push("Line totals do not match the net total");
  return errors;
}

// ---------------------------------------------------------------------------
// Bewirtungsbeleg (entertainment expenses receipt, § 4 Abs. 5 Nr. 2 EStG)
// ---------------------------------------------------------------------------

export interface EntertainmentDetails {
  occasion: string;
  attendees: string[];
  host: string;
  place?: string;
  date?: string;
}

/** Text block printed below the receipt so the guest can deduct 70 % of the costs. */
export function entertainmentReceiptLines(d: EntertainmentDetails, totalText: string, tipText?: string): string[] {
  return [
    "",
    "BEWIRTUNGSBELEG",
    "Angaben zum Nachweis der Höhe und der",
    "betrieblichen Veranlassung von",
    "Bewirtungsaufwendungen (§ 4 Abs. 5 Ziff. 2 EStG)",
    "",
    `Tag der Bewirtung: ${d.date ?? ""}`,
    `Ort der Bewirtung: ${d.place ?? ""}`,
    `Bewirtete Personen:`,
    ...d.attendees.map((a) => `  - ${a}`),
    `Anlass der Bewirtung: ${d.occasion}`,
    `Höhe der Aufwendungen: ${totalText}`,
    ...(tipText ? [`davon Trinkgeld: ${tipText}`] : []),
    "",
    `Bewirtende Person: ${d.host}`,
    "",
    "",
    "________________________________",
    "Ort, Datum            Unterschrift",
  ];
}
