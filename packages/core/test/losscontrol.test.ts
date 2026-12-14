import { describe, expect, it } from "bun:test";
import { EmployeeLossStats, pickOtherPerson, pourVariance, receiptDiscrepancies, riskScores, temperatureStatus, weightedSample } from "../src/index.js";

const base = (id: string, extra: Partial<EmployeeLossStats> = {}): EmployeeLossStats => ({
  employeeId: id, name: id, orders: 100, revenue: 300_000, voids: 2, voidAmount: 1500, corrections: 5, cancellations: 0, discounts: 3, discountAmount: 3000,
  refunds: 1, refundAmount: 1000, cashRefundAmount: 0, selfRefunds: 0, priceOverrides: 0, noSales: 1, lateVoids: 0, cashCounts: 5, cashDifference: 0, shortages: 0, ...extra,
});

describe("risk score", () => {
  it("ranks the outlier first and explains why", () => {
    const r = riskScores([base("a"), base("b"), base("c"), base("d", { voidAmount: 30_000, voids: 25, noSales: 20, cashDifference: -6000 })]);
    expect(r[0].employeeId).toBe("d");
    expect(r[0].level).toBe("high");
    expect(r[0].factors.map((f) => f.key)).toContain("voids");
    expect(r.find((x) => x.employeeId === "a")!.level).toBe("low");
  });

  it("damps employees with very few orders", () => {
    const [r] = riskScores([base("x", { orders: 2, revenue: 2000, voidAmount: 500, voids: 1, discountAmount: 0, refundAmount: 0, noSales: 0 })]);
    expect(r.score).toBeLessThan(25);
  });
});

describe("bar reconciliation", () => {
  it("computes poured vs. sold in units, value and pours", () => {
    const r = pourVariance([{ productId: "gin", name: "Gin", unit: "bottle", opening: 6, received: 6, transfers: 0, closing: 8, sold: 3, waste: 0.5, unitCost: 1890, bottleMl: 700, pourMl: 40 }], 5);
    expect(r.lines[0].used).toBe(4);
    expect(r.lines[0].variance).toBe(0.5);
    expect(r.lines[0].missingPours).toBe(9);
    expect(r.lines[0].status).toBe("critical");
    expect(r.missingValue).toBe(945);
  });
});

describe("goods receiving", () => {
  it("finds short, rejected, price and unordered lines", () => {
    const d = receiptDiscrepancies([
      { lineId: "1", productId: "p1", name: "A", ordered: 10, delivered: 8, rejected: 2, orderedUnitCost: 100, invoicedUnitCost: 120, issue: "damaged" },
      { lineId: "2", productId: "p2", name: "B", ordered: null, delivered: 3, rejected: 0, orderedUnitCost: 50, invoicedUnitCost: null },
      { lineId: "3", productId: "p3", name: "C", ordered: 5, delivered: 5, rejected: 0, orderedUnitCost: 50, invoicedUnitCost: 40 },
    ]);
    expect(d.map((x) => [x.kind, x.amount])).toEqual([["short", 200], ["rejected", 240], ["price", 120], ["unordered", 0]]);
    expect(temperatureStatus(8, 0, 7)).toBe("high");
    expect(temperatureStatus(-20, null, -18)).toBe("ok");
    expect(temperatureStatus(null, 0, 7)).toBeNull();
  });
});

describe("spot checks", () => {
  it("prefers heavy items, never repeats and skips the excluded person", () => {
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const hits = { heavy: 0, light: 0 };
    for (let i = 0; i < 300; i++) {
      const [x] = weightedSample([{ id: "heavy", weight: 9 }, { id: "light", weight: 1 }], 1, rnd);
      hits[x.id as "heavy" | "light"]++;
    }
    expect(hits.heavy).toBeGreaterThan(hits.light * 4);
    expect(new Set(weightedSample([{ id: 1, weight: 1 }, { id: 2, weight: 1 }, { id: 3, weight: 1 }], 5, rnd).map((x) => x.id)).size).toBe(3);
    expect(pickOtherPerson(["a", "b"], ["a"], rnd)).toBe("b");
    expect(pickOtherPerson(["a"], ["a"])).toBeNull();
  });
});
