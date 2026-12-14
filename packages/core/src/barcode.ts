/**
 * Barcode helpers: EAN-8/EAN-13/UPC-A/GTIN-14 validation, check digit calculation,
 * in-store EAN generation and GS1 variable-measure (price/weight embedded) barcodes.
 */

export function gtinCheckDigit(digitsWithoutCheck: string): number {
  let total = 0;
  const rev = digitsWithoutCheck.split("").reverse();
  rev.forEach((d, i) => (total += Number(d) * (i % 2 === 0 ? 3 : 1)));
  return (10 - (total % 10)) % 10;
}

export function isValidGtin(code: string): boolean {
  if (!/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return false;
  return gtinCheckDigit(code.slice(0, -1)) === Number(code.at(-1));
}

/** Generates an in-store EAN-13 in the GS1 restricted range 20-29 (prefix "20" by default). */
export function generateInStoreEan(sequence: number, prefix = "20"): string {
  const body = prefix + String(sequence).padStart(12 - prefix.length, "0");
  if (body.length !== 12) throw new Error("Sequence too large for in-store EAN");
  return body + gtinCheckDigit(body);
}

export type ScanResult =
  | { kind: "gtin"; code: string }
  | { kind: "variable_price"; plu: string; priceCents: number; code: string }
  | { kind: "variable_weight"; plu: string; grams: number; code: string }
  | { kind: "giftcard"; code: string }
  | { kind: "serial"; code: string }
  | { kind: "unknown"; code: string };

/**
 * Parses a scanned code. German retail convention for variable-measure EAN-13:
 * prefix 21/22 = price embedded, 28/29 = weight embedded: PP IIIII C VVVV C
 * (PP prefix, IIIII PLU, C price check digit (ignored), VVVV value, C check digit).
 */
export function parseScan(raw: string): ScanResult {
  const code = raw.trim();
  if (/^PAYR-/i.test(code)) return { kind: "giftcard", code: code.toUpperCase() };
  if (/^\d{13}$/.test(code) && isValidGtin(code)) {
    const prefix = code.slice(0, 2);
    const plu = code.slice(2, 7);
    const value = Number(code.slice(8, 12));
    if (prefix === "21" || prefix === "22") return { kind: "variable_price", plu, priceCents: value, code };
    if (prefix === "28" || prefix === "29") return { kind: "variable_weight", plu, grams: value, code };
    return { kind: "gtin", code };
  }
  if (/^\d+$/.test(code) && isValidGtin(code)) return { kind: "gtin", code };
  if (/^[A-Z0-9-]{6,}$/i.test(code)) return { kind: "serial", code };
  return { kind: "unknown", code };
}
