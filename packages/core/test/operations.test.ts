import { describe, expect, it } from "bun:test";
import {
  addDays,
  checkMeasurement,
  checkShift,
  deepRecipeCost,
  explodeRecipe,
  foodCostPercent,
  forecastDay,
  forecastHours,
  forecastReorder,
  isOpen,
  labourPercent,
  menuEngineering,
  minutesLate,
  pickEmployee,
  priceForFoodCost,
  qualityScore,
  reminderDue,
  requiredStaff,
  shiftBlocks,
  weekStart,
  type EmployeePlanInfo,
} from "../src/index.js";

describe("forecast", () => {
  it("weights recent weeks higher", () => {
    // Mondays: 2026-11-30 (1 week ago) 1000, 2026-11-23 500
    const h = [
      { date: "2026-11-30", value: 1000 },
      { date: "2026-11-23", value: 500 },
    ];
    // weeks=2: weight 2 for last week, 1 for the one before
    expect(forecastDay(h, "2026-12-07", { weeks: 2 })).toBeCloseTo((1000 * 2 + 500) / 3, 5);
  });
  it("blends with the baseline while history is short", () => {
    const h = [{ date: "2026-11-30", value: 1000 }];
    // one observation of three needed: 1/3 history, 2/3 baseline
    expect(forecastDay(h, "2026-12-07", { weeks: 4, baseline: 400 })).toBeCloseTo(1000 / 3 + (400 * 2) / 3, 5);
    expect(forecastDay([], "2026-12-07", { baseline: 400 })).toBe(400);
  });
  it("counts observed days without sales as zero", () => {
    const h = [{ date: "2026-11-16", value: 900 }];
    expect(forecastDay(h, "2026-12-07", { weeks: 3 })).toBeCloseTo(900 / 6, 5);
  });
  it("spreads the baseline over the opening hours", () => {
    const hours = forecastHours([], "2026-12-07", { baseline: 100_000, openHours: [11, 23] });
    expect(hours[9]).toBe(0);
    expect(hours[12]).toBeGreaterThan(hours[15]);
    expect(hours.reduce((a, b) => a + b, 0)).toBeGreaterThan(99_900);
  });
  it("handles dates and opening hours past midnight", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(weekStart("2026-12-13")).toBe("2026-12-07");
    expect(weekStart("2026-12-14")).toBe("2026-12-14");
    expect(isOpen(1, [18, 26])).toBe(true);
    expect(isOpen(3, [18, 26])).toBe(false);
  });
  it("orders forecast usage plus safety stock in full packs", () => {
    expect(forecastReorder({ onHand: 2, onOrder: 0, forecastUsage: 10, safetyPercent: 20, packSize: 5 })).toMatchObject({ quantity: 10, target: 12, reason: "forecast" });
    expect(forecastReorder({ onHand: 20, onOrder: 0, forecastUsage: 10 }).quantity).toBe(0);
    expect(forecastReorder({ onHand: 1, onOrder: 0, forecastUsage: 0, reorderPoint: 5, maxStock: 12 })).toMatchObject({ quantity: 11, target: 12, reason: "reorder_point" });
  });
  it("never orders more perishables than can be used within the shelf life", () => {
    // 2 kg a day, 3 days shelf life: at most 6 kg on hand, packs of 5 rounded down
    const r = forecastReorder({ onHand: 0, onOrder: 0, forecastUsage: 10, packSize: 5, maxUsable: 6 });
    expect(r).toMatchObject({ quantity: 5, cappedByShelfLife: true });
  });
});

describe("staffing", () => {
  const rules = [{ position: "Service", revenuePerStaffHour: 10_000, min: 1, max: 4 }];
  it("derives staff per hour from the forecast", () => {
    const f = new Array(24).fill(0);
    f[12] = 25_000;
    const need = requiredStaff(f, rules, [11, 15]);
    expect(need.find((n) => n.hour === 12)!.required).toBe(3);
    expect(need.find((n) => n.hour === 11)!.required).toBe(1);
    expect(need.find((n) => n.hour === 16)).toBeUndefined();
  });
  it("cuts the need into shift blocks with min and max length", () => {
    const f = new Array(24).fill(0);
    for (const h of [12, 13]) f[h] = 20_000;
    const blocks = shiftBlocks(requiredStaff(f, rules, [10, 22]), { openHours: [10, 22], minHours: 4, maxHours: 8 });
    // layer 1: 10-22 (12h) split in two; layer 2: 12-14 stretched to 4h
    expect(blocks.filter((b) => b.position === "Service").length).toBe(3);
    expect(blocks.every((b) => b.end - b.start >= 4 && b.end - b.start <= 8)).toBe(true);
  });
  const emp = (id: string, extra: Partial<EmployeePlanInfo> = {}): EmployeePlanInfo => ({ id, name: id, positions: ["Service"], hourlyWage: 1500, availability: [], leave: [], contractHoursWeek: 20, ...extra });
  it("flags overlaps, leave, unavailability and rest periods", () => {
    const shift = { employeeId: "a", startsAt: "2026-12-14T09:00:00Z", endsAt: "2026-12-14T15:00:00Z", position: "Service" };
    const other = { id: "x", employeeId: "a", startsAt: "2026-12-14T14:00:00Z", endsAt: "2026-12-14T18:00:00Z" };
    expect(checkShift(shift, emp("a"), [other]).map((i) => i.code)).toContain("overlap");
    const late = { id: "y", employeeId: "a", startsAt: "2026-12-13T19:00:00Z", endsAt: "2026-12-14T01:00:00Z" };
    expect(checkShift(shift, emp("a"), [late]).map((i) => i.code)).toContain("rest_period");
    expect(checkShift(shift, emp("a", { leave: [{ from: "2026-12-14", to: "2026-12-20" }] }), []).map((i) => i.code)).toContain("leave");
    const monday = { weekday: 1, date: null, start: null, end: null, kind: "unavailable" as const };
    expect(checkShift(shift, emp("a", { availability: [monday] }), [])[0].severity).toBe("error");
  });
  it("assigns the employee with the most contract hours left", () => {
    const shift = { employeeId: null, startsAt: "2026-12-14T09:00:00Z", endsAt: "2026-12-14T15:00:00Z", position: "Service" };
    const planned = [{ id: "p", employeeId: "a", startsAt: "2026-12-15T09:00:00Z", endsAt: "2026-12-15T17:00:00Z" }];
    expect(pickEmployee(shift, [emp("a"), emp("b")], planned)).toBe("b");
    expect(pickEmployee(shift, [emp("c", { positions: ["Küche"] })], [])).toBeNull();
  });
  it("computes the labour cost ratio", () => {
    expect(labourPercent(30_000, 100_000)).toBe(30);
    expect(labourPercent(0, 0)).toBe(0);
  });
});

describe("food cost and menu engineering", () => {
  const recipes: Record<string, { componentId: string; quantity: number; wastePercent?: number }[]> = {
    burger: [{ componentId: "beef", quantity: 0.2, wastePercent: 5 }, { componentId: "sauce", quantity: 0.05 }],
    sauce: [{ componentId: "mayo", quantity: 0.5 }, { componentId: "ketchup", quantity: 0.5 }],
  };
  const cost: Record<string, number> = { beef: 1000, mayo: 400, ketchup: 200 };
  it("costs nested recipes and explodes them to stock items", () => {
    expect(deepRecipeCost("burger", (id) => recipes[id] ?? [], (id) => cost[id] ?? 0)).toBeCloseTo(0.2 * 1.05 * 1000 + 0.05 * 300, 5);
    const parts = explodeRecipe("burger", (id) => recipes[id] ?? [], (id) => id in cost, 2);
    expect(parts.get("beef")).toBeCloseTo(0.42, 5);
    expect(parts.get("mayo")).toBeCloseTo(0.05, 5);
  });
  it("calculates food cost and price for a target", () => {
    expect(foodCostPercent(1070, 300, 7)).toBe(30);
    expect(priceForFoodCost(300, 30, 7)).toBe(1070);
  });
  it("classifies menu items", () => {
    const r = menuEngineering([
      { id: "a", name: "A", sold: 100, netRevenue: 100_000, cost: 30_000 },
      { id: "b", name: "B", sold: 100, netRevenue: 60_000, cost: 30_000 },
      { id: "c", name: "C", sold: 10, netRevenue: 15_000, cost: 3_000 },
      { id: "d", name: "D", sold: 5, netRevenue: 2_000, cost: 1_000 },
    ]);
    const cls = Object.fromEntries(r.items.map((i) => [i.id, i.class]));
    expect(cls).toEqual({ a: "star", b: "plowhorse", c: "puzzle", d: "dog" });
  });
});

describe("quality", () => {
  it("checks HACCP limits, punctuality and reminders", () => {
    expect(checkMeasurement(8, 0, 7)).toBe("high");
    expect(checkMeasurement(-20, -25, -18)).toBe("ok");
    expect(minutesLate("2026-12-14T09:00:00Z", "2026-12-14T09:04:00Z")).toBe(0);
    expect(minutesLate("2026-12-14T09:00:00Z", "2026-12-14T09:12:00Z")).toBe(12);
    expect(reminderDue("2026-12-14T09:00:00Z", 60, new Date("2026-12-14T10:00:00Z"))).toBe(true);
  });
  it("scores the team", () => {
    expect(qualityScore({ checklistsAssigned: 10, checklistsDone: 10, hygieneDue: 10, hygieneConfirmed: 5, shifts: 4, lateShifts: 1 })).toBe(40 + 15 + 23);
    expect(qualityScore({ checklistsAssigned: 0, checklistsDone: 0, hygieneDue: 0, hygieneConfirmed: 0, shifts: 0, lateShifts: 0 })).toBe(100);
  });
});
