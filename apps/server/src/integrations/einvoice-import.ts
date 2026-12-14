import { inflateSync } from "node:zlib";
import { XMLParser } from "fast-xml-parser";
import type { SupplierDocument } from "./ai.js";

/**
 * Reads incoming supplier e-invoices without AI: XRechnung and ZUGFeRD / Factur-X in CII
 * syntax, XRechnung / Peppol in UBL syntax, and ZUGFeRD PDFs (the XML embedded in the PDF).
 */

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@", removeNSPrefix: true, parseTagValue: false, isArray: (name) => ["IncludedSupplyChainTradeLineItem", "InvoiceLine", "CreditNoteLine", "SpecifiedTaxRegistration", "PartyTaxScheme", "IncludedNote"].includes(name) });

type Node = Record<string, unknown> | string | undefined;

const text = (n: unknown): string | null => {
  if (n == null) return null;
  if (typeof n === "string" || typeof n === "number") return String(n).trim() || null;
  if (Array.isArray(n)) return text(n[0]);
  if (typeof n === "object" && "#text" in (n as Record<string, unknown>)) return text((n as Record<string, unknown>)["#text"]);
  return null;
};
const attr = (n: unknown, name: string): string | null => (n && typeof n === "object" && !Array.isArray(n) ? ((n as Record<string, unknown>)[`@${name}`] as string) ?? null : null);
const num = (n: unknown): number | null => {
  const t = text(n);
  if (t == null) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
};
const get = (n: unknown, path: string): unknown => path.split(".").reduce<unknown>((cur, key) => (cur && typeof cur === "object" ? (Array.isArray(cur) ? (cur[0] as Record<string, unknown>)?.[key] : (cur as Record<string, unknown>)[key]) : undefined), n);
const arr = (v: unknown): unknown[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
const isoDate = (s: string | null) => (s && /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : (s?.slice(0, 10) ?? null));

export function isEInvoiceXml(xml: string): boolean {
  return /CrossIndustryInvoice|<(\w+:)?Invoice[\s>]|<(\w+:)?CreditNote[\s>]/.test(xml.slice(0, 4000));
}

/** Parses a CII or UBL e-invoice into the same shape the AI import produces. */
export function parseEInvoiceXml(xml: string): SupplierDocument {
  const doc = parser.parse(xml) as Record<string, Node>;
  if (doc.CrossIndustryInvoice) return parseCii(doc.CrossIndustryInvoice as Record<string, unknown>);
  if (doc.Invoice) return parseUbl(doc.Invoice as Record<string, unknown>, false);
  if (doc.CreditNote) return parseUbl(doc.CreditNote as Record<string, unknown>, true);
  throw new Error("Not an e-invoice (CII or UBL)");
}

function parseCii(root: Record<string, unknown>): SupplierDocument {
  const tx = get(root, "SupplyChainTradeTransaction") as Record<string, unknown>;
  const seller = get(tx, "ApplicableHeaderTradeAgreement.SellerTradeParty") as Record<string, unknown>;
  const taxRegs = arr(seller?.SpecifiedTaxRegistration);
  const vatId = taxRegs.map((r) => get(r as Node, "ID")).find((id) => attr(id, "schemeID") === "VA");
  const sum = get(tx, "ApplicableHeaderTradeSettlement.SpecifiedTradeSettlementHeaderMonetarySummation");
  const type = text(get(root, "ExchangedDocument.TypeCode"));
  return {
    documentType: type === "381" ? "credit_note" : "invoice",
    supplierName: text(seller?.Name),
    supplierVatId: text(vatId),
    documentNumber: text(get(root, "ExchangedDocument.ID")),
    documentDate: isoDate(text(get(root, "ExchangedDocument.IssueDateTime.DateTimeString"))),
    currency: text(get(tx, "ApplicableHeaderTradeSettlement.InvoiceCurrencyCode")),
    totalNet: num(get(sum, "TaxBasisTotalAmount")),
    totalGross: num(get(sum, "GrandTotalAmount")),
    lines: arr(tx?.IncludedSupplyChainTradeLineItem).map((li) => {
      const l = li as Record<string, unknown>;
      const qtyNode = get(l, "SpecifiedLineTradeDelivery.BilledQuantity");
      const quantity = num(qtyNode) ?? 1;
      const charge = num(get(l, "SpecifiedLineTradeAgreement.NetPriceProductTradePrice.ChargeAmount"));
      const basisQty = num(get(l, "SpecifiedLineTradeAgreement.NetPriceProductTradePrice.BasisQuantity")) ?? 1;
      const lineTotal = num(get(l, "SpecifiedLineTradeSettlement.SpecifiedTradeSettlementLineMonetarySummation.LineTotalAmount"));
      const gtin = get(l, "SpecifiedTradeProduct.GlobalID");
      return {
        description: text(get(l, "SpecifiedTradeProduct.Name")) ?? "",
        supplierSku: text(get(l, "SpecifiedTradeProduct.SellerAssignedID")),
        gtin: attr(gtin, "schemeID") === "0160" || /^\d{8,14}$/.test(text(gtin) ?? "") ? text(gtin) : null,
        quantity,
        unit: attr(qtyNode, "unitCode"),
        unitPriceNet: charge != null ? charge / (basisQty || 1) : lineTotal != null && quantity ? lineTotal / quantity : null,
        vatPercent: num(get(l, "SpecifiedLineTradeSettlement.ApplicableTradeTax.RateApplicablePercent")),
      };
    }),
  };
}

function parseUbl(root: Record<string, unknown>, credit: boolean): SupplierDocument {
  const party = get(root, "AccountingSupplierParty.Party") as Record<string, unknown>;
  const vat = arr(party?.PartyTaxScheme).map((p) => text(get(p as Node, "CompanyID"))).find(Boolean) ?? null;
  const total = get(root, "LegalMonetaryTotal");
  return {
    documentType: credit ? "credit_note" : "invoice",
    supplierName: text(get(party, "PartyName.Name")) ?? text(get(party, "PartyLegalEntity.RegistrationName")),
    supplierVatId: vat,
    documentNumber: text(root.ID),
    documentDate: isoDate(text(root.IssueDate)),
    currency: text(root.DocumentCurrencyCode),
    totalNet: num(get(total, "TaxExclusiveAmount")),
    totalGross: num(get(total, "TaxInclusiveAmount")),
    lines: arr(credit ? root.CreditNoteLine : root.InvoiceLine).map((li) => {
      const l = li as Record<string, unknown>;
      const qtyNode = credit ? l.CreditedQuantity : l.InvoicedQuantity;
      const quantity = num(qtyNode) ?? 1;
      const price = num(get(l, "Price.PriceAmount"));
      const base = num(get(l, "Price.BaseQuantity")) ?? 1;
      const lineTotal = num(l.LineExtensionAmount);
      return {
        description: text(get(l, "Item.Name")) ?? "",
        supplierSku: text(get(l, "Item.SellersItemIdentification.ID")),
        gtin: text(get(l, "Item.StandardItemIdentification.ID")),
        quantity,
        unit: attr(qtyNode, "unitCode"),
        unitPriceNet: price != null ? price / (base || 1) : lineTotal != null && quantity ? lineTotal / quantity : null,
        vatPercent: num(get(l, "Item.ClassifiedTaxCategory.Percent")),
      };
    }),
  };
}

/**
 * Finds the embedded factur-x.xml / zugferd-invoice.xml / xrechnung.xml in a PDF: the
 * attachment is a (usually Flate compressed) stream that contains a CII document.
 */
export function extractXmlFromPdf(pdf: Buffer): string | null {
  const s = pdf.toString("latin1");
  let i = 0;
  while ((i = s.indexOf("stream", i)) !== -1) {
    let start = i + 6;
    if (s[start] === "\r") start++;
    if (s[start] === "\n") start++;
    const end = s.indexOf("endstream", start);
    if (end === -1) break;
    const raw = pdf.subarray(start, end);
    const dict = s.slice(Math.max(0, s.lastIndexOf("<<", i)), i);
    let content: string | null = null;
    try {
      content = /FlateDecode/.test(dict) ? inflateSync(raw).toString("utf8") : raw.toString("utf8");
    } catch {
      content = null;
    }
    if (content && /CrossIndustryInvoice|urn:oasis:names:specification:ubl:schema:xsd:Invoice/.test(content)) {
      const at = content.indexOf("<?xml");
      return at >= 0 ? content.slice(at) : content.slice(content.indexOf("<"));
    }
    i = end + 9;
  }
  return null;
}
