import { describe, expect, it } from "bun:test";
import { ageOn, bottleUnits, DEFAULT_WAGE_TYPES, entertainmentReceiptLines, invoiceTotals, latestBirthDate, lodasExport, negateTotals, payrollCsv, priceOrder, sfnAmounts, sfnMinutes, toCiiXml, validateEInvoice, type EInvoice } from "../src/index.js";

describe("e-invoice totals", () => {
  it("keeps the gross amount per VAT rate and lines add up to the basis", () => {
    const t = invoiceTotals([
      { name: "Menü", quantity: 12, gross: 35_880, vatRate: 7 },
      { name: "Wein", quantity: 6, gross: 17_400, vatRate: 19 },
      { name: "Wasser", quantity: 10, gross: 6_501, vatRate: 19 },
    ]);
    expect(t.gross).toBe(35_880 + 17_400 + 6_501);
    for (const tax of t.taxes) {
      const lines = t.lines.filter((l) => l.vatRate === tax.rate);
      expect(lines.reduce((s, l) => s + l.netAmount, 0)).toBe(tax.basis);
      // EN 16931 BR-CO-17: tax = basis × rate, rounding tolerance one cent
      expect(Math.abs(tax.tax - Math.round((tax.basis * tax.rate) / 100))).toBeLessThanOrEqual(1);
    }
    expect(t.taxes.find((x) => x.rate === 7)!.basis).toBe(33_533);
    expect(t.net + t.tax).toBe(t.gross);
  });

  it("writes a CII XRechnung with the mandatory parts", () => {
    const t = invoiceTotals([{ name: "Catering <Buffet> & Getränke", quantity: 1, gross: 119_00, vatRate: 19 }]);
    const inv: EInvoice = {
      ...t, number: "RE-2026-00001", kind: "invoice", issueDate: "2026-12-14", deliveryDate: "2026-12-12", dueDate: "2026-12-28", currency: "EUR", buyerReference: "04011000-1234512345-06",
      seller: { name: "Bar GmbH", street: "Torstr. 1", zip: "10119", city: "Berlin", country: "DEU", vatId: "DE123456789", email: "rechnung@bar.example", iban: "DE02120300000000202051" },
      buyer: { name: "Kunde AG", street: "Weg 2", zip: "20457", city: "Hamburg", country: "DE", email: "ap@kunde.example" },
      paid: 0, paymentMeansCode: "58",
    };
    expect(validateEInvoice(inv)).toEqual([]);
    const xml = toCiiXml(inv);
    expect(xml).toContain("urn:xeinkauf.de:kosit:xrechnung_3.0");
    expect(xml).toContain("<ram:TypeCode>380</ram:TypeCode>");
    expect(xml).toContain("<ram:BuyerReference>04011000-1234512345-06</ram:BuyerReference>");
    expect(xml).toContain("Catering &lt;Buffet&gt; &amp; Getränke");
    expect(xml).toContain("<ram:CountryID>DE</ram:CountryID>");
    expect(xml).toContain("<ram:TaxBasisTotalAmount>100.00</ram:TaxBasisTotalAmount>");
    expect(xml).toContain('<ram:TaxTotalAmount currencyID="EUR">19.00</ram:TaxTotalAmount>');
    expect(xml).toContain("<ram:DuePayableAmount>119.00</ram:DuePayableAmount>");
    expect(xml).toContain("<ram:IBANID>DE02120300000000202051</ram:IBANID>");
    expect(xml).toContain('<udt:DateTimeString format="102">20261228</udt:DateTimeString>');
  });

  it("writes credit notes with type 381 and positive amounts", () => {
    const t = negateTotals(invoiceTotals([{ name: "Raummiete", quantity: 1, gross: 50_000, vatRate: 19 }]));
    const xml = toCiiXml({ ...t, number: "RE-G-2026-00002", kind: "credit_note", issueDate: "2026-12-14", currency: "EUR", precedingNumber: "RE-2026-00001", seller: { name: "S", city: "B", email: "s@x" }, buyer: { name: "B", city: "H" }, paid: 0, paymentMeansCode: "30" });
    expect(xml).toContain("<ram:TypeCode>381</ram:TypeCode>");
    expect(xml).toContain("<ram:GrandTotalAmount>500.00</ram:GrandTotalAmount>");
    expect(xml).toContain("<ram:IssuerAssignedID>RE-2026-00001</ram:IssuerAssignedID>");
  });

  it("prints the Bewirtungsbeleg form", () => {
    const lines = entertainmentReceiptLines({ occasion: "Projektabschluss", attendees: ["A. Muster (Kunde AG)"], host: "B. Wirt" }, "84,50 EUR", "5,00 EUR");
    expect(lines.join("\n")).toContain("Anlass der Bewirtung: Projektabschluss");
    expect(lines.join("\n")).toContain("davon Trinkgeld: 5,00 EUR");
  });
});

describe("SFN surcharges (§ 3b EStG)", () => {
  const none = new Set<string>();
  it("splits a Saturday night shift into night 25 %, 40 % and Sunday", () => {
    // Sat 2026-12-12 18:00 to Sun 03:00 Berlin (UTC+1)
    const m = sfnMinutes("2026-12-12T17:00:00Z", "2026-12-13T02:00:00Z", none);
    expect(m.worked).toBe(9 * 60);
    expect(m.night25).toBe(4 * 60); // 20-24
    expect(m.night40).toBe(3 * 60); // 0-3, shift started before midnight
    expect(m.sunday50).toBe(3 * 60);
  });

  it("counts Monday 0-4 as Sunday work when the shift started on Sunday", () => {
    const m = sfnMinutes("2026-12-13T19:00:00Z", "2026-12-14T01:00:00Z", none); // Sun 20:00 - Mon 02:00
    expect(m.sunday50).toBe(6 * 60);
    expect(m.night25).toBe(4 * 60);
    expect(m.night40).toBe(2 * 60);
  });

  it("applies holiday rates, Christmas Eve from 14:00 and excludes breaks", () => {
    const m = sfnMinutes("2026-12-24T11:00:00Z", "2026-12-24T17:00:00Z", none, { breaks: [{ start: "2026-12-24T14:00:00Z", end: "2026-12-24T14:30:00Z" }] }); // 12:00-18:00
    expect(m.worked).toBe(330);
    expect(m.holiday150).toBe(210); // 14:00-18:00 minus 30 min break
    const h = sfnMinutes("2026-10-03T08:00:00Z", "2026-10-03T12:00:00Z", new Set(["2026-10-03"]));
    expect(h.holiday125).toBe(240);
    expect(h.sunday50).toBe(0);
  });

  it("caps the tax-free base wage at 50 €", () => {
    const a = sfnAmounts({ worked: 60, night25: 60, night40: 0, sunday50: 0, holiday125: 0, holiday150: 0 }, 6000);
    expect(a.total).toBe(1500);
    expect(a.taxFree).toBe(1250);
  });

  it("writes LODAS and CSV exports", () => {
    const row = { personnelNumber: "1001", name: "Lea Muster", hours: 160.5, sfn: { worked: 9630, night25: 600, night40: 0, sunday50: 480, holiday125: 0, holiday150: 0 }, hourlyWage: 1450, tips: 12000, vacationDays: 2, sickDays: 0, commission: 0 };
    const lodas = lodasExport([row], { consultantNumber: "12345", clientNumber: "678", month: "2026-12", types: DEFAULT_WAGE_TYPES });
    expect(lodas).toContain("BeraterNr=12345");
    expect(lodas).toContain("10;01.12.2026;1001;100;160,50;");
    expect(lodas).toContain("10;01.12.2026;1001;200;10,00;");
    expect(lodas).toContain("10;01.12.2026;1001;202;8,00;");
    expect(lodas).toContain("10;01.12.2026;1001;300;2,00;");
    expect(payrollCsv([row]).split("\r\n")[1]).toStartWith("1001;Lea Muster;160,50;10,00");
  });
});

describe("bar helpers", () => {
  it("converts bottle weights into stock units", () => {
    expect(bottleUnits(800, 1150, 450)).toBe(0.5);
    expect(bottleUnits(1200, 1150, 450)).toBe(1);
    expect(bottleUnits(400, 1150, 450)).toBe(0);
  });
  it("checks ages", () => {
    expect(ageOn("2008-12-15", "2026-12-14")).toBe(17);
    expect(ageOn("2008-12-14", "2026-12-14")).toBe(18);
    expect(latestBirthDate(18, "2026-12-14")).toBe("2008-12-14");
  });
  it("never discounts container deposits", () => {
    const t = priceOrder(
      [
        { id: "beer", name: "Bier", quantity: 2, unitPrice: 450, vatId: 1 },
        { id: "pfand", name: "Pfand", quantity: 2, unitPrice: 8, vatId: 1, noDiscount: true },
      ],
      { orderDiscount: { type: "percent", value: 10 }, serviceChargePercent: 10 },
    );
    expect(t.lines.find((l) => l.id === "pfand")!.total).toBe(16);
    expect(t.lines.find((l) => l.id === "beer")!.total).toBe(810);
    expect(t.serviceCharge).toBe(81);
  });
});
