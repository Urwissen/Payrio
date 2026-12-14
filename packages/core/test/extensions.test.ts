import { describe, expect, it } from "bun:test";
import { amountForItems, applyTaxCountry, barcodeSvg, code128Pattern, ean13Pattern, equalShare, formatMoney, setCurrency, unclaimedQuantities, VAT_RATES, xlsxFiles } from "../src/index.js";

describe("split pay", () => {
  const lines = [
    { id: "a", total: 1000, quantity: 3 },
    { id: "b", total: 450, quantity: 1 },
  ];
  it("prices partial quantities and gives the remainder to the last unit", () => {
    const first = amountForItems(lines, [], [{ lineId: "a", quantity: 1 }]);
    expect(first).toBe(333);
    const shares = [{ amount: first, items: [{ lineId: "a", quantity: 1 }] }];
    const second = amountForItems(lines, shares, [{ lineId: "a", quantity: 1 }]);
    const shares2 = [...shares, { amount: second, items: [{ lineId: "a", quantity: 1 }] }];
    const last = amountForItems(lines, shares2, [{ lineId: "a", quantity: 1 }]);
    expect(first + second + last).toBe(1000);
    expect(unclaimedQuantities(lines, shares2).get("a")).toBe(1);
  });
  it("rejects items that were already paid", () => {
    expect(() => amountForItems(lines, [{ amount: 450, items: [{ lineId: "b", quantity: 1 }] }], [{ lineId: "b", quantity: 1 }])).toThrow();
  });
  it("splits equally and the last share takes the rest", () => {
    expect(equalShare(1000, 3, 1, 0)).toBe(333);
    expect(equalShare(1000, 3, 1, 666)).toBe(333);
    expect(equalShare(1000, 3, 3, 666)).toBe(334);
  });
});

describe("barcodes", () => {
  it("encodes EAN-13 with 95 modules and adds the check digit", () => {
    const p = ean13Pattern("400638133393");
    expect(p.digits).toBe("4006381333931");
    expect(p.bits).toHaveLength(95);
  });
  it("encodes Code 128 with start, checksum and stop", () => {
    const bits = code128Pattern("PAYRIO-1");
    // start + 8 chars + checksum = 10 symbols of 11 modules, stop has 13
    expect(bits).toHaveLength(10 * 11 + 13);
    expect(barcodeSvg("PAYRIO-1")).toContain("<svg");
  });
});

describe("country profiles", () => {
  it("switches VAT rates and currency for Georgia", () => {
    applyTaxCountry("GE");
    setCurrency("GEL");
    expect(VAT_RATES[1]).toBe(18);
    expect(formatMoney(1050, "en-US")).toContain("GEL");
    applyTaxCountry("DE");
    setCurrency("EUR");
    expect(VAT_RATES[1]).toBe(19);
  });
});

describe("xlsx", () => {
  it("writes a workbook with typed cells", () => {
    const files = xlsxFiles([{ name: "Sales", rows: [{ product: "Café <Latte>", qty: 3 }] }]);
    expect(files["xl/worksheets/sheet1.xml"]).toContain("<v>3</v>");
    expect(files["xl/worksheets/sheet1.xml"]).toContain("Café &lt;Latte&gt;");
    expect(files["xl/workbook.xml"]).toContain('name="Sales"');
  });
});
