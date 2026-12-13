import { Cents, roundHalfAwayFromZero } from "./money.js";

/**
 * VAT ids as defined by DSFinV-K (appendix "USt-Schlüssel").
 */
export const VAT_IDS = {
  STANDARD: 1, // 19 %
  REDUCED: 2, // 7 %
  AVERAGE_10_7: 3, // average rate, section 24(1) no. 3 UStG
  AVERAGE_5_5: 4, // average rate, section 24(1) no. 1 UStG
  NOT_TAXABLE: 5, // not taxable
  TAX_FREE: 6, // VAT exempt
  NOT_DETERMINABLE: 7, // not determinable
} as const;

export type VatId = (typeof VAT_IDS)[keyof typeof VAT_IDS];

export const VAT_RATES: Record<VatId, number> = {
  1: 19,
  2: 7,
  3: 10.7,
  4: 5.5,
  5: 0,
  6: 0,
  7: 0,
};

export const VAT_LABELS: Record<VatId, string> = {
  1: "19 %",
  2: "7 %",
  3: "10,7 %",
  4: "5,5 %",
  5: "nicht steuerbar",
  6: "steuerfrei",
  7: "nicht ermittelbar",
};

/**
 * Country tax profiles. The VAT ids stay the DSFinV-K ids (so receipts, reports and
 * exports keep one key), but the rate behind each id depends on the country.
 * Georgia: 18 % standard VAT, 0 % for exempt and non-taxable supplies.
 */
export type TaxCountry = "DE" | "GE";

export const TAX_COUNTRIES: Record<TaxCountry, { rates: Record<VatId, number>; labels: Record<VatId, string>; currency: string; fiscal: "kassensichv" | "none" }> = {
  DE: {
    rates: { 1: 19, 2: 7, 3: 10.7, 4: 5.5, 5: 0, 6: 0, 7: 0 },
    labels: { 1: "19 %", 2: "7 %", 3: "10,7 %", 4: "5,5 %", 5: "nicht steuerbar", 6: "steuerfrei", 7: "nicht ermittelbar" },
    currency: "EUR",
    fiscal: "kassensichv",
  },
  GE: {
    rates: { 1: 18, 2: 18, 3: 18, 4: 18, 5: 0, 6: 0, 7: 0 },
    labels: { 1: "18 %", 2: "18 %", 3: "18 %", 4: "18 %", 5: "not taxable", 6: "exempt", 7: "n/a" },
    currency: "GEL",
    fiscal: "none",
  },
};

let currentCountry: TaxCountry = "DE";

/** Switches the process-wide VAT rates to a country profile (called on start and when settings change). */
export function applyTaxCountry(country: TaxCountry) {
  const profile = TAX_COUNTRIES[country] ?? TAX_COUNTRIES.DE;
  currentCountry = TAX_COUNTRIES[country] ? country : "DE";
  Object.assign(VAT_RATES, profile.rates);
  Object.assign(VAT_LABELS, profile.labels);
}

export const taxCountry = () => currentCountry;

/** Where the goods are consumed. In hospitality this decides the VAT rate. */
export type ConsumptionMode = "in_house" | "takeaway" | "delivery";

/**
 * Tax profile of a product. In Germany the rate can depend on eat-in vs. takeaway
 * (e.g. beverages 19 % in both cases, food 7 %). Merchants can set rates per product.
 */
export interface TaxProfile {
  inHouse: VatId;
  takeaway: VatId;
}

export const DEFAULT_TAX_PROFILES: Record<string, TaxProfile> = {
  food: { inHouse: VAT_IDS.REDUCED, takeaway: VAT_IDS.REDUCED },
  beverage: { inHouse: VAT_IDS.STANDARD, takeaway: VAT_IDS.STANDARD },
  standard: { inHouse: VAT_IDS.STANDARD, takeaway: VAT_IDS.STANDARD },
  reduced: { inHouse: VAT_IDS.REDUCED, takeaway: VAT_IDS.REDUCED },
  voucher: { inHouse: VAT_IDS.NOT_TAXABLE, takeaway: VAT_IDS.NOT_TAXABLE },
};

export function vatIdFor(profile: TaxProfile, mode: ConsumptionMode): VatId {
  return mode === "in_house" ? profile.inHouse : profile.takeaway;
}

export interface TaxBreakdownLine {
  vatId: VatId;
  rate: number;
  gross: Cents;
  net: Cents;
  tax: Cents;
}

/** Net amount from gross amount. */
export function netFromGross(gross: Cents, rate: number): Cents {
  return roundHalfAwayFromZero((gross * 100) / (100 + rate));
}

export function grossFromNet(net: Cents, rate: number): Cents {
  return roundHalfAwayFromZero((net * (100 + rate)) / 100);
}

/**
 * Sums gross amounts per VAT rate and derives net and tax from that sum,
 * matching how taxes are shown on a receipt.
 */
export function taxBreakdown(lines: { vatId: VatId; gross: Cents }[]): TaxBreakdownLine[] {
  const byId = new Map<VatId, Cents>();
  for (const l of lines) byId.set(l.vatId, (byId.get(l.vatId) ?? 0) + l.gross);
  return [...byId.entries()]
    .sort(([a], [b]) => a - b)
    .map(([vatId, gross]) => {
      const rate = VAT_RATES[vatId];
      const net = netFromGross(gross, rate);
      return { vatId, rate, gross, net, tax: gross - net };
    });
}
