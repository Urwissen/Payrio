import { describe, expect, it } from "bun:test";
import { bestPostTime, eventImpactPercent, hashtagsFor, matchTrend, simulateSignals, termMatches, trendDemandFactor } from "../src/index.js";

describe("event impact", () => {
  it("grows with attendance and falls with distance", () => {
    const big = eventImpactPercent({ attendance: 40000, distance_km: 0.4, category: "sports" });
    const far = eventImpactPercent({ attendance: 40000, distance_km: 8, category: "sports" });
    expect(big).toBeGreaterThan(far);
    expect(big).toBeLessThanOrEqual(60);
    expect(eventImpactPercent({ attendance: 100 })).toBe(0);
    expect(eventImpactPercent({ attendance: 5000, distance_km: 1 })).toBeGreaterThan(eventImpactPercent({ attendance: 1000, distance_km: 1 }));
  });
});

describe("trends", () => {
  it("limits the demand factor", () => {
    expect(trendDemandFactor(80)).toBe(1.2);
    expect(trendDemandFactor(1000)).toBe(1.25);
    expect(trendDemandFactor(-300)).toBe(0.85);
    expect(trendDemandFactor(null)).toBe(1);
  });
  it("matches trend keywords to products", () => {
    expect(termMatches("Smash Burger", "Smash Burger Deluxe")).toBe(true);
    expect(termMatches("Burger", "Payrio Burger")).toBe(true);
    expect(termMatches("Spritz", "Aperol Spritz")).toBe(true);
    expect(termMatches("Glühwein", "Gluehwein 0,2l")).toBe(true);
    expect(termMatches("Burger", "Pils vom Fass")).toBe(false);
    const m = matchTrend({ keyword: "Burger", title: "Burger" }, [{ id: "1", name: "Payrio Burger" }, { id: "2", name: "Pils", category: "Bier" }]);
    expect(m.map((x) => x.product_id)).toEqual(["1"]);
  });
});

describe("social helpers", () => {
  it("posts two hours before the peak", () => {
    expect(bestPostTime([{ hour: 12, orders: 5 }, { hour: 19, orders: 9 }], "peak")).toBe("17:00");
    expect(bestPostTime([{ hour: 12, orders: 5 }, { hour: 19, orders: 9 }], "lunch")).toBe("10:30");
    expect(bestPostTime(undefined, "evening")).toBe("17:00");
  });
  it("builds hashtags without duplicates", () => {
    expect(hashtagsFor({ city: "Berlin", keywords: ["Smash Burger", "smash burger", null], extra: ["#Bistro"] })).toEqual(["#SmashBurger", "#Bistro", "#Berlin", "#BerlinFood", "#BerlinEats"]);
  });
});

describe("simulator", () => {
  const o = { seed: "loc1", city: "Berlin", from: "2026-12-14", to: "2027-01-28", today: "2026-12-14", products: [{ name: "Payrio Burger" }, { name: "Pils vom Fass 0,4l" }] };
  it("is deterministic and covers all kinds", () => {
    const a = simulateSignals(o);
    expect(a).toEqual(simulateSignals(o));
    const kinds = new Set(a.map((s) => s.kind));
    for (const k of ["local_event", "school_holiday", "food_trend", "drink_trend", "social_trend"]) expect(kinds.has(k as never)).toBe(true);
    expect(a.every((s) => s.simulated)).toBe(true);
    expect(a.filter((s) => s.kind === "local_event").every((e) => e.starts_on! >= o.from && e.starts_on! <= o.to)).toBe(true);
    // winter: mulled wine is in season
    expect(a.some((s) => s.keyword === "Glühwein")).toBe(true);
    expect(simulateSignals({ ...o, seed: "loc2" })).not.toEqual(a);
  });
});
