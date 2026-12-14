import { describe, expect, it } from "bun:test";
import { addMonths, assignmentState, BUILTIN_COURSES, compliancePercent, courseApplies, expiryFor, gradeQuiz, LANGUAGES, pickText, trainingReminderDue } from "../src/index.js";

const NOW = new Date("2026-12-14T12:00:00Z");
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString();

describe("training rules", () => {
  it("grades single and multiple choice; multiple choice needs exactly the right options", () => {
    const quiz = [
      { id: "a", q: "x", options: ["1", "2"], correct: [1] },
      { id: "b", q: "y", options: ["1", "2", "3"], correct: [0, 2] },
    ];
    expect(gradeQuiz(quiz, { a: [1], b: [2, 0] }, 80)).toMatchObject({ correct: 2, percent: 100, passed: true });
    const r = gradeQuiz(quiz, { a: [1], b: [0] }, 80);
    expect(r).toMatchObject({ correct: 1, percent: 50, passed: false });
    expect(r.results.find((x) => x.id === "b")!.ok).toBe(false);
    expect(gradeQuiz([], {}, 80).passed).toBe(true);
  });

  it("derives the state from due date, completion, expiry and exemptions", () => {
    expect(assignmentState({ due_at: day(3), completed_at: null, expires_at: null }, NOW)).toBe("open");
    expect(assignmentState({ due_at: day(3), started_at: day(-1), completed_at: null, expires_at: null }, NOW)).toBe("in_progress");
    expect(assignmentState({ due_at: day(-1), completed_at: null, expires_at: null }, NOW)).toBe("overdue");
    expect(assignmentState({ due_at: day(-1), completed_at: null, expires_at: null, exempt_until: day(5) }, NOW)).toBe("exempt");
    expect(assignmentState({ due_at: null, completed_at: day(-10), expires_at: day(300) }, NOW)).toBe("done");
    expect(assignmentState({ due_at: null, completed_at: day(-10), expires_at: day(20) }, NOW)).toBe("expiring");
    expect(assignmentState({ due_at: null, completed_at: day(-400), expires_at: day(-35) }, NOW)).toBe("expired");
    expect(assignmentState({ due_at: null, completed_at: day(-400), expires_at: null }, NOW)).toBe("done");
  });

  it("adds calendar months for the expiry", () => {
    expect(addMonths("2026-01-31T10:00:00.000Z", 1)).toBe("2026-02-28T10:00:00.000Z");
    expect(expiryFor("2026-12-14T10:00:00.000Z", 24)).toBe("2028-12-14T10:00:00.000Z");
    expect(expiryFor("2026-12-14T10:00:00.000Z", null)).toBeNull();
  });

  it("counts compliance and reminder timing", () => {
    expect(compliancePercent(["done", "expiring", "overdue"])).toBe(66.6);
    expect(compliancePercent([])).toBe(100);
    const a = { due_at: day(20), completed_at: null, expires_at: null, last_reminder_at: null };
    expect(trainingReminderDue(a, NOW, 14, 3)).toBe(false);
    expect(trainingReminderDue({ ...a, due_at: day(10) }, NOW, 14, 3)).toBe(true);
    expect(trainingReminderDue({ ...a, due_at: day(10), last_reminder_at: day(-1) }, NOW, 14, 3)).toBe(false);
    expect(trainingReminderDue({ ...a, due_at: day(-2), last_reminder_at: day(-3) }, NOW, 14, 3)).toBe(true);
  });

  it("applies courses by role and country", () => {
    const ifsg = BUILTIN_COURSES.find((c) => c.key === "ifsg-43")!;
    expect(courseApplies(ifsg, "kitchen", "DE")).toBe(true);
    expect(courseApplies(ifsg, "kitchen", "GE")).toBe(false);
    expect(courseApplies(ifsg, "accountant", "DE")).toBe(false);
    const haccp = BUILTIN_COURSES.find((c) => c.key === "haccp-basic")!;
    for (const p of ["owner", "manager", "server", "bartender", "kitchen", "cashier", "stock"]) expect(courseApplies(haccp, p, "GE")).toBe(true);
  });

  it("has complete texts in all three languages and valid quizzes", () => {
    const keys = new Set<string>();
    for (const c of BUILTIN_COURSES) {
      expect(keys.has(c.key)).toBe(false);
      keys.add(c.key);
      const texts = [c.title, c.summary, ...c.lessons.flatMap((l) => [l.title, l.intro, ...(l.points ?? []), ...(l.dos ?? []), ...(l.donts ?? []), l.tip, l.tryIt]), ...c.quiz.flatMap((q) => [q.q, ...q.options, q.explain])].filter(Boolean);
      for (const t of texts) for (const lang of LANGUAGES) expect(pickText(t!, lang).trim().length, `${c.key} ${lang}`).toBeGreaterThan(0);
      for (const t of texts) if (typeof t === "object") expect(Object.keys(t!).sort()).toEqual(["de", "en", "ka"]);
      for (const q of c.quiz) {
        expect(q.correct.length).toBeGreaterThan(0);
        expect(q.correct.every((i) => i >= 0 && i < q.options.length)).toBe(true);
      }
      expect(new Set(c.lessons.map((l) => l.id)).size).toBe(c.lessons.length);
      if (c.kind === "tutorial") expect(c.lessons.every((l) => l.to?.startsWith("/"))).toBe(true);
    }
    expect(keys.has("haccp-basic") && keys.has("ifsg-43") && keys.has("rules-general")).toBe(true);
  });
});
