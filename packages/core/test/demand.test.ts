import { describe, expect, it } from "bun:test";
import { calendarBetween, calendarForYear, DayActual, easterSunday, forecastDays, learnFactors, staffingNeeds, weatherTags, weekdayBaseline } from "../src/index.js";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (date: string, n: number) => iso(new Date(new Date(`${date}T00:00:00Z`).getTime() + n * 86_400_000));

describe("holidays", () => {
  it("computes Easter and moveable feasts", () => {
    expect(iso(easterSunday(2026))).toBe("2026-04-05");
    expect(iso(easterSunday(2027))).toBe("2027-03-28");
    const days = calendarForYear(2026, "DE");
    const find = (k: string) => days.find((d) => d.key === k)?.date;
    expect(find("good_friday")).toBe("2026-04-03");
    expect(find("ascension")).toBe("2026-05-14");
    expect(find("whit_monday")).toBe("2026-05-25");
    expect(find("mothers_day")).toBe("2026-05-10");
    expect(find("corpus_christi")).toBeUndefined(); // regional only
  });
  it("includes state holidays and bridge days", () => {
    const by = calendarForYear(2026, "DE", "DE-BY");
    expect(by.find((d) => d.key === "corpus_christi")?.date).toBe("2026-06-04");
    // Ascension is a Thursday: the Friday after is a bridge day
    expect(by.some((d) => d.key === "bridge_day" && d.date === "2026-05-15")).toBe(true);
    expect(calendarForYear(2026, "DE", "DE-SN").find((d) => d.key === "repentance_day")?.date).toBe("2026-11-18");
    expect(calendarBetween("2026-12-20", "2027-01-02", "AT").map((d) => d.key)).toEqual(["christmas_eve", "christmas_day", "boxing_day", "new_years_eve", "new_year"]);
  });
});

/** 12 weeks of history: Fri/Sat busy, rain on some Tuesdays, a holiday Monday. */
function history(): DayActual[] {
  const out: DayActual[] = [];
  const start = "2026-01-05"; // Monday
  for (let i = 0; i < 84; i++) {
    const date = addDays(start, i);
    const wd = new Date(`${date}T00:00:00Z`).getUTCDay();
    let revenue = wd === 5 || wd === 6 ? 300_000 : 150_000;
    const tags: string[] = [];
    if (wd === 2 && i % 14 === 1) {
      tags.push("weather:rain");
      revenue *= 0.8;
    }
    if (i === 70) {
      tags.push("holiday:test_day");
      revenue = 60_000;
    }
    out.push({ date, revenue, orders: revenue / 3000, guests: revenue / 2500, tags });
  }
  return out;
}

describe("forecast", () => {
  const h = history();
  it("uses the same weekday as baseline and ignores special days", () => {
    const sat = weekdayBaseline(h, "2026-03-28");
    expect(Math.round(sat.revenue)).toBe(300_000);
    expect(sat.samples).toBe(8);
    const mon = weekdayBaseline(h, "2026-03-30");
    expect(Math.round(mon.revenue)).toBe(150_000);
  });
  it("learns weather and holiday factors from history", () => {
    const f = learnFactors(h);
    expect(f.get("weather:rain")!.factor).toBeCloseTo(0.8, 2);
    expect(f.get("weather:rain")!.samples).toBeGreaterThanOrEqual(5);
    expect(f.get("holiday:test_day")!.factor).toBeCloseTo(0.4, 2);
  });
  it("combines baseline, factors and extra demand", () => {
    const [rainyTue, party, closed] = forecastDays(h, [
      { date: "2026-03-31", tags: ["weather:rain"] },
      { date: "2026-04-04", tags: [], extraDemand: [{ label: "Party", revenue: 100_000, orders: 10, guests: 40 }], extraFactors: [{ label: "Stadtfest", factor: 1.1 }] },
      { date: "2026-04-01", tags: [], closed: true },
    ]);
    // rain factor blended with its prior (0.92) while samples are few
    expect(rainyTue.revenue).toBeLessThan(150_000 * 0.86);
    expect(rainyTue.revenue).toBeGreaterThan(150_000 * 0.8);
    expect(rainyTue.low).toBeLessThan(rainyTue.revenue);
    expect(party.revenue).toBe(Math.round(300_000 * 1.1 + 100_000));
    expect(party.confidence).toBe("high");
    expect(closed.revenue).toBe(0);
  });
  it("derives weather tags and staff per hour", () => {
    expect(weatherTags({ temp_max: 28, precipitation_mm: 0, weather_code: 0 })).toEqual(["weather:hot"]);
    expect(weatherTags({ temp_max: 1, precipitation_mm: 3, weather_code: 73 })).toEqual(["weather:snow", "weather:cold"]);
    const needs = staffingNeeds({ orders: 100, guests: 200 }, [{ hour: 12, orders: 0.5, guests: 0.5 }, { hour: 15, orders: 0, guests: 0 }, { hour: 19, orders: 0.5, guests: 0.5 }]);
    expect(needs[0]).toMatchObject({ hour: 12, service: 8, bar: 3, kitchen: 4 });
    expect(needs[1].total).toBe(0);
  });
});
