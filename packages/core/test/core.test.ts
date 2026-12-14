import { describe, expect, it } from "bun:test";
import {
  allocate,
  applyPromotions,
  buildDsfinvkExport,
  buildKassenbelegProcessData,
  complianceWarnings,
  computeTip,
  countVariance,
  distributeTipPool,
  generateGiftCardCode,
  generateInStoreEan,
  isValidGiftCardCode,
  isValidGtin,
  movingAverageCost,
  parseEUR,
  parseScan,
  pointsEarned,
  priceOrder,
  recipeConsumption,
  redemptionValue,
  renderReceiptText,
  reorderSuggestion,
  replayQueue,
  splitByItems,
  splitBySeat,
  splitEqual,
  taxBreakdown,
  DEFAULT_LOYALTY,
  workedMinutes,
  receiptToEscPos,
  DsfinvkClosing,
} from "../src/index.js";

describe("money", () => {
  it("allocates without losing cents", () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
    expect(allocate(1000, [0, 0])).toEqual([500, 500]);
  });
  it("parses German and English input", () => {
    expect(parseEUR("12,50")).toBe(1250);
    expect(parseEUR("1.234,56 €")).toBe(123456);
    expect(parseEUR("3.5")).toBe(350);
  });
});

describe("tax", () => {
  it("derives net and tax from gross per rate", () => {
    const t = taxBreakdown([
      { vatId: 1, gross: 1190 },
      { vatId: 2, gross: 1070 },
      { vatId: 1, gross: 1190 },
    ]);
    expect(t).toEqual([
      { vatId: 1, rate: 19, gross: 2380, net: 2000, tax: 380 },
      { vatId: 2, rate: 7, gross: 1070, net: 1000, tax: 70 },
    ]);
  });
});

describe("pricing", () => {
  const lines = [
    { id: "a", name: "Burger", quantity: 2, unitPrice: 1200, vatId: 2 as const, modifiers: [{ name: "Bacon", price: 150 }] },
    { id: "b", name: "Cola", quantity: 1, unitPrice: 400, vatId: 1 as const, discount: { type: "percent" as const, value: 50 } },
    { id: "c", name: "Storniert", quantity: 1, unitPrice: 999, vatId: 1 as const, voided: true },
  ];
  it("prices lines with modifiers, discounts and voids", () => {
    const r = priceOrder(lines);
    expect(r.subtotal).toBe(2700 + 400);
    expect(r.total).toBe(2700 + 200);
    expect(r.discountTotal).toBe(200);
    expect(r.lines).toHaveLength(2);
  });
  it("allocates an order discount across VAT rates", () => {
    const r = priceOrder(lines, { orderDiscount: { type: "amount", value: 290 } });
    expect(r.total).toBe(2610);
    expect(r.taxes.reduce((a, t) => a + t.gross, 0)).toBe(2610);
  });
  it("adds a service charge", () => {
    const r = priceOrder([{ id: "x", name: "Menu", quantity: 1, unitPrice: 10000, vatId: 2 }], { serviceChargePercent: 10 });
    expect(r.serviceCharge).toBe(1000);
    expect(r.total).toBe(11000);
  });
  it("applies buy-x-get-y and bundle promotions", () => {
    const beer = { name: "Bier", vatId: 1 as const, productId: "beer", unitPrice: 450 };
    const promo = applyPromotions(
      [{ id: "1", quantity: 3, ...beer }],
      [{ id: "p", name: "3 für 2", type: "buy_x_get_y", buy: 2, get: 1, percent: 100, productIds: ["beer"] }],
    );
    expect(promo.perLine["1"]).toBe(450);
    const bundle = applyPromotions(
      [
        { id: "m", name: "Burger", quantity: 1, unitPrice: 1200, vatId: 2, categoryId: "main" },
        { id: "d", name: "Cola", quantity: 1, unitPrice: 400, vatId: 1, categoryId: "drink" },
      ],
      [{ id: "b", name: "Menü", type: "bundle_price", price: 1400, groups: [{ categoryIds: ["main"] }, { categoryIds: ["drink"] }] }],
    );
    expect(bundle.applied[0].amount).toBe(200);
    expect(bundle.perLine.m + bundle.perLine.d).toBe(200);
  });
  it("respects happy hour schedules", () => {
    const rule = { id: "h", name: "Happy Hour", type: "percent_off" as const, percent: 50, schedule: { from: "17:00", to: "19:00" } };
    const l = [{ id: "1", name: "Cocktail", quantity: 1, unitPrice: 1000, vatId: 1 as const }];
    expect(applyPromotions(l, [rule], new Date(2026, 0, 1, 18, 0)).perLine["1"]).toBe(500);
    expect(applyPromotions(l, [rule], new Date(2026, 0, 1, 20, 0)).perLine["1"]).toBeUndefined();
  });
});

describe("split bills and tips", () => {
  const lines = [
    { id: "a", total: 1000, quantity: 2, seat: 1 },
    { id: "b", total: 500, quantity: 1, seat: 2 },
    { id: "c", total: 301, quantity: 1, seat: null },
  ];
  it("splits evenly with exact sums", () => {
    const parts = splitEqual(lines, 3);
    expect(parts.reduce((a, p) => a + p.amount, 0)).toBe(1801);
  });
  it("splits by seat and shares unseated items", () => {
    const parts = splitBySeat(lines);
    expect(parts.map((p) => p.amount)).toEqual([1151, 650]);
  });
  it("splits by items with partial quantities", () => {
    const parts = splitByItems(lines, [
      { partIndex: 0, lineId: "a", quantity: 1 },
      { partIndex: 1, lineId: "a", quantity: 1 },
      { partIndex: 1, lineId: "b", quantity: 1 },
    ]);
    expect(parts.map((p) => p.amount)).toEqual([500, 1000]);
    expect(() => splitByItems(lines, [{ partIndex: 0, lineId: "b", quantity: 2 }])).toThrow();
  });
  it("computes tips and tip pools", () => {
    expect(computeTip(4560, { type: "percent", value: 10 })).toBe(456);
    expect(computeTip(4560, { type: "round_up_to", value: 5000 })).toBe(440);
    expect(distributeTipPool(1000, [{ employeeId: "a", hours: 6 }, { employeeId: "b", hours: 4, weight: 0.5 }])).toEqual([
      { employeeId: "a", amount: 750 },
      { employeeId: "b", amount: 250 },
    ]);
  });
});

describe("loyalty and gift cards", () => {
  it("earns points with tier multiplier", () => {
    expect(pointsEarned(DEFAULT_LOYALTY, 2599, 0)).toBe(25);
    expect(pointsEarned(DEFAULT_LOYALTY, 2599, 300_000)).toBe(37);
  });
  it("caps redemption at the amount due", () => {
    expect(redemptionValue(DEFAULT_LOYALTY, 500, 800, 1000)).toEqual({ points: 200, value: 1000 });
    expect(() => redemptionValue(DEFAULT_LOYALTY, 50, 800, 1000)).toThrow();
  });
  it("generates valid gift card codes", () => {
    const code = generateGiftCardCode();
    expect(isValidGiftCardCode(code)).toBe(true);
    expect(isValidGiftCardCode(code.slice(0, -1) + (code.endsWith("A") ? "B" : "A"))).toBe(false);
  });
});

describe("barcodes", () => {
  it("validates GTINs and builds in-store EANs", () => {
    expect(isValidGtin("4006381333931")).toBe(true);
    expect(isValidGtin("4006381333932")).toBe(false);
    expect(isValidGtin(generateInStoreEan(42))).toBe(true);
  });
  it("parses variable weight and price codes", () => {
    const weight = "2812345" + "0" + "1250";
    const code = weight + gtinCheck(weight);
    expect(parseScan(code)).toMatchObject({ kind: "variable_weight", plu: "12345", grams: 1250 });
    expect(parseScan("PAYR-AAAA-BBBB-CCCC").kind).toBe("giftcard");
  });
});

function gtinCheck(s: string) {
  let t = 0;
  s.split("").reverse().forEach((d, i) => (t += Number(d) * (i % 2 === 0 ? 3 : 1)));
  return String((10 - (t % 10)) % 10);
}

describe("inventory", () => {
  it("computes moving average cost", () => {
    expect(movingAverageCost(10, 100, 10, 200)).toBe(150);
    expect(movingAverageCost(-5, 100, 10, 200)).toBe(200);
  });
  it("suggests reorder quantities rounded to pack size", () => {
    expect(reorderSuggestion({ onHand: 3, onOrder: 0, reorderPoint: 5, maxStock: 20, packSize: 6 })).toBe(18);
    expect(reorderSuggestion({ onHand: 30, onOrder: 0, reorderPoint: 5 })).toBe(0);
  });
  it("calculates recipe consumption and count variance", () => {
    expect(recipeConsumption([{ ingredientId: "beef", quantity: 0.18, wastePercent: 10 }], 2)).toEqual([{ ingredientId: "beef", quantity: 0.396 }]);
    expect(countVariance([{ productId: "x", expected: 10, counted: 8, unitCost: 250 }]).totalValue).toBe(-500);
  });
});

describe("time tracking", () => {
  it("subtracts breaks and warns about short breaks", () => {
    const e = { clockIn: "2026-01-01T08:00:00Z", clockOut: "2026-01-01T17:00:00Z", breaks: [{ start: "2026-01-01T12:00:00Z", end: "2026-01-01T12:15:00Z" }] };
    expect(workedMinutes(e)).toBe(525);
    expect(complianceWarnings(e).map((w) => w.code)).toContain("break_too_short");
  });
});

describe("fiscal", () => {
  it("builds TSE process data", () => {
    expect(buildKassenbelegProcessData("Beleg", { 1: 7533, 2: 799 }, [{ amount: 1000, type: "Bar" }, { amount: 7332, type: "Unbar" }])).toBe(
      "Beleg^75.33_7.99_0.00_0.00_0.00^10.00:Bar_73.32:Unbar",
    );
  });

  it("builds a DSFinV-K export with consistent totals", () => {
    const closing: DsfinvkClosing = {
      cashRegisterId: "KASSE-1",
      createdAt: "2026-12-13T23:00:00+01:00",
      zNr: 1,
      businessDay: "2026-12-13",
      firstBonId: "1",
      lastBonId: "1",
      company: { name: "Testbetrieb", street: "Hauptstr. 1", zip: "10115", city: "Berlin", country: "DEU", taxNumber: "12/345/67890", vatId: "DE123456789" },
      location: { name: "Filiale Mitte", street: "Hauptstr. 1", zip: "10115", city: "Berlin", country: "DEU", vatId: "DE123456789" },
      cashRegister: { brand: "Payrio", model: "Web", serial: "KASSE-1", swBrand: "Payrio", swVersion: "0.1.0", currency: "EUR" },
      terminals: [],
      tse: [{ id: 1, serial: "abc", signatureAlgorithm: "ecdsa-plain-SHA256", timeFormat: "utcTime", publicKey: "pk" }],
      transactions: [
        {
          bonId: "1",
          bonNr: 1,
          bonTyp: "Beleg",
          terminalId: "T1",
          storno: false,
          start: "2026-12-13T12:00:00+01:00",
          end: "2026-12-13T12:05:00+01:00",
          operatorId: "e1",
          operatorName: "Anna",
          gross: 1650,
          lines: [
            { lineNo: 1, text: "Schnitzel", gvTyp: "Umsatz", inHouse: true, voided: false, quantity: 1, unitPriceGross: 1250, gross: 1250, vatId: 2 },
            { lineNo: 2, text: "Bier", gvTyp: "Umsatz", inHouse: true, voided: false, quantity: 1, unitPriceGross: 400, gross: 400, vatId: 1 },
          ],
          payments: [{ type: "Bar", currency: "EUR", amount: 1650 }],
          tse: { tseId: 1, transactionNumber: 1, start: "2026-12-13T11:00:00Z", end: "2026-12-13T11:05:00Z", processType: "Kassenbeleg-V1", signatureCounter: 2, signature: "sig", processData: "Beleg^4.00_12.50_0.00_0.00_0.00^16.50:Bar" },
        },
      ],
    };
    const { files } = buildDsfinvkExport([closing]);
    expect(Object.keys(files)).toContain("transactions.csv");
    expect(Object.keys(files)).toContain("index.xml");
    expect(files["lines.csv"].split("\r\n")[1]).toContain('"Schnitzel"');
    expect(files["payment.csv"]).toContain('"Bar";"";16,50');
    expect(files["businesscases.csv"]).toContain('"Umsatz";"";0;2;12,50000;11,68000;0,82000');
    expect(files["index.xml"]).toContain("<URL>transactions_tse.csv</URL>");
  });

  it("renders a receipt with TSE data", () => {
    const text = renderReceiptText({
      header: { name: "Café Test", address: ["Hauptstr. 1", "10115 Berlin"], taxNumber: "12/345/67890" },
      receiptNumber: "42",
      operator: "Anna",
      startedAt: "2026-12-13T12:00:00Z",
      finishedAt: "2026-12-13T12:05:00Z",
      lines: [{ quantity: 2, name: "Cappuccino", total: 760, vatId: 1 }],
      total: 760,
      taxes: [{ vatId: 1, gross: 760, net: 639, tax: 121 }],
      payments: [{ method: "Bar", amount: 1000 }],
      change: 240,
      tse: { serialNumber: "abc", transactionNumber: 7, signatureCounter: 15, startTime: "s", endTime: "e", signature: "SIG", cashRegisterSerial: "K1", qrCodeData: "V0;..." },
    });
    expect(text).toContain("TSE-Signaturzähler: 15");
    expect(text).toContain("Rückgeld");
    const bytes = receiptToEscPos({ header: { name: "X", address: [] }, receiptNumber: "1", operator: "a", startedAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:00:00Z", lines: [], total: 0, taxes: [], payments: [] });
    expect(bytes[0]).toBe(0x1b);
  });
});

describe("offline sync", () => {
  it("replays in order and stops on retryable errors", async () => {
    const ops = ["a", "b", "c"].map((id) => ({ id, method: "POST" as const, path: "/x", createdAt: "", attempts: 0 }));
    const statuses: Record<string, number> = { a: 201, b: 503, c: 201 };
    const r = await replayQueue(ops, async (op) => statuses[op.id]);
    expect(r.done).toEqual(["a"]);
    expect(r.remaining.map((o) => o.id)).toEqual(["b", "c"]);
    expect(r.remaining[0].attempts).toBe(1);
  });
});
