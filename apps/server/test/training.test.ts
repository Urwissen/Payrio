import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { FastifyInstance } from "fastify";
import { builtinCourse } from "@payrio/core";
import { buildApp } from "../src/app.js";
import { createContext, Ctx, loadConfig } from "../src/context.js";
import { Db } from "../src/db/index.js";
import { seed } from "../src/seed.js";
import { ensureCourses, seedCompletion, trainingReminders } from "../src/services/training.js";

let app: FastifyInstance;
let ctx: Ctx;
const tokens: Record<string, string> = {};
let bistroId: string;
const SIG = "data:image/png;base64,iVBORw0KGgo=";

async function call<T = any>(method: string, url: string, token?: string, payload?: unknown) {
  const res = await app.inject({ method: method as never, url, payload: payload as never, headers: token ? { authorization: `Bearer ${token}` } : {} });
  let body: unknown = res.body;
  try {
    body = JSON.parse(res.body);
  } catch {
    /* not json */
  }
  return { status: res.statusCode, body: body as T, headers: res.headers };
}
const ok = <T>(r: { status: number; body: T }) => {
  if (r.status >= 300) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
};
const empId = (first: string) => ctx.db.get<{ id: string }>("SELECT id FROM employees WHERE first_name = ?", first)!.id;
const rightAnswers = (key: string) => Object.fromEntries(builtinCourse(key)!.quiz.map((q) => [q.id, q.correct]));
const readAll = async (token: string, courseId: string) => {
  for (const l of builtinCourse(courseId.replace(/^crs_/, ""))!.lessons) ok(await call("POST", `/api/training/courses/${courseId}/lessons/${l.id}/done`, token));
};

beforeAll(async () => {
  ctx = createContext({ ...loadConfig({}), dbFile: ":memory:" }, new Db(":memory:"));
  seed(ctx);
  app = await buildApp(ctx);
  bistroId = ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE name = 'Payrio Bistro'")!.id;
  const pin = async (p: string) => ok(await call<any>("POST", "/api/auth/pin", undefined, { pin: p, locationId: bistroId })).token as string;
  tokens.server = await pin("1111");
  tokens.manager = await pin("2222");
  tokens.noah = await pin("8888");
  tokens.paul = await pin("4747");
  tokens.mia = await pin("5678");
  tokens.accountant = await pin("1338");
});
afterAll(async () => {
  await app.close();
});

describe("assignment and dashboard", () => {
  it("assigns HACCP to every food handler and shows the quota and blocked staff", async () => {
    const o = ok(await call<any>("GET", "/api/training/overview", tokens.manager));
    const haccp = o.courses.find((c: any) => c.key === "haccp-basic");
    const employees = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM employees WHERE active = 1 AND role_id != 'role_accountant'")!.n;
    expect(haccp.required).toBe(employees);
    expect(o.kpis.haccp.required).toBe(employees);
    expect(o.kpis.haccp.percent).toBeLessThan(100);
    const blocked = o.employees.filter((e: any) => e.blocked).map((e: any) => e.name);
    expect(blocked).toContain("Noah Wolf");
    expect(blocked).toContain("Paul Richter");
    // the accountant does not work with food
    const tamar = o.employees.find((e: any) => e.name.startsWith("Tamar"));
    expect(tamar.cells[haccp.id]).toBeUndefined();
    expect(o.country).toBe("DE");
    expect(o.courses.some((c: any) => c.key === "ifsg-43")).toBe(true);
  });

  it("is only for managers", async () => {
    expect((await call("GET", "/api/training/overview", tokens.server)).status).toBe(403);
    expect((await call("GET", "/api/training/export.csv", tokens.server)).status).toBe(403);
    const csv = await call("GET", "/api/training/export.csv", tokens.manager);
    expect(csv.status).toBe(200);
    expect(String(csv.body)).toContain("Noah Wolf");
  });

  it("lists my courses with role tutorials", async () => {
    const me = ok(await call<any>("GET", "/api/training/me", tokens.server));
    const keys = me.items.map((i: any) => i.key);
    expect(keys).toContain("haccp-basic");
    expect(keys).toContain("rules-service");
    expect(keys).not.toContain("rules-kitchen");
    expect(me.certificates.length).toBeGreaterThan(0);
    expect(me.summary.blocked).toBe(false);
  });
});

describe("check-in gate and learning", () => {
  it("blocks check-in while HACCP has expired", async () => {
    const r = await call<any>("POST", "/api/timeclock", tokens.noah, { action: "in" });
    expect(r.status).toBe(409);
    expect(r.body.details.training.map((x: any) => x.key)).toContain("haccp-basic");
  });

  it("never sends the answers, wants all lessons first, then grades and certifies", async () => {
    const course = ok(await call<any>("GET", "/api/training/courses/crs_haccp-basic/learn", tokens.noah));
    expect(course.quiz.length).toBeGreaterThan(5);
    expect(JSON.stringify(course.quiz)).not.toContain("correct");
    expect(course.assignment.state).toBe("expired");

    const early = await call("POST", "/api/training/courses/crs_haccp-basic/quiz", tokens.noah, { answers: rightAnswers("haccp-basic") });
    expect(early.status).toBe(400);
    await readAll(tokens.noah, "crs_haccp-basic");

    const wrong = ok(await call<any>("POST", "/api/training/courses/crs_haccp-basic/quiz", tokens.noah, { answers: {} }));
    expect(wrong.passed).toBe(false);
    expect(wrong.certificate).toBeNull();
    expect(wrong.feedback[0].correct).toBeUndefined();

    const pass = ok(await call<any>("POST", "/api/training/courses/crs_haccp-basic/quiz", tokens.noah, { answers: rightAnswers("haccp-basic") }));
    expect(pass.passed).toBe(true);
    expect(pass.percent).toBe(100);
    expect(pass.certificate.number).toMatch(/^TR-\d{4}-\d{5}$/);
    const a = ctx.db.get<{ completed_at: string; expires_at: string; attempts: number }>("SELECT * FROM training_assignments WHERE employee_id = ? AND course_id = 'crs_haccp-basic'", empId("Noah"))!;
    expect(a.attempts).toBeGreaterThanOrEqual(2);
    expect(Math.round((Date.parse(a.expires_at) - Date.parse(a.completed_at)) / 86_400_000 / 30)).toBe(6);

    ok(await call("POST", "/api/timeclock", tokens.noah, { action: "in" }));
  });

  it("shows the certificate to its owner and managers, and verifies it publicly", async () => {
    const cert = ctx.db.get<{ id: string; verify_code: string }>("SELECT id, verify_code FROM training_certificates WHERE employee_id = ? AND course_id = 'crs_haccp-basic' ORDER BY created_at DESC", empId("Noah"))!;
    const own = await call("GET", `/api/training/certificates/${cert.id}/html`, tokens.noah);
    expect(own.status).toBe(200);
    expect(String(own.body)).toContain("Noah Wolf");
    expect((await call("GET", `/api/training/certificates/${cert.id}/html`, tokens.server)).status).toBe(403);
    expect((await call("GET", `/api/training/certificates/${cert.id}/html`, tokens.manager)).status).toBe(200);
    const v = ok(await call<any>("GET", `/api/public/training/verify/${cert.verify_code}`));
    expect(v).toMatchObject({ valid: true, employee: "Noah W." });
  });

  it("needs a signature for the IfSG instruction", async () => {
    await readAll(tokens.mia, "crs_ifsg-43");
    const unsigned = await call("POST", "/api/training/courses/crs_ifsg-43/quiz", tokens.mia, { answers: rightAnswers("ifsg-43") });
    expect(unsigned.status).toBe(400);
    const signed = ok(await call<any>("POST", "/api/training/courses/crs_ifsg-43/quiz", tokens.mia, { answers: rightAnswers("ifsg-43"), signature: SIG }));
    expect(signed.passed).toBe(true);
    const cert = ctx.db.get<{ signature: string; expires_at: string; issued_at: string }>("SELECT * FROM training_certificates WHERE id = ?", signed.certificate.id)!;
    expect(cert.signature).toBe(SIG);
    // refreshed every six months (the law requires at least every two years)
    expect(Math.round((Date.parse(cert.expires_at) - Date.parse(cert.issued_at)) / 86_400_000 / 30)).toBe(6);
    expect((await call("POST", "/api/training/courses/crs_ifsg-certificate/quiz", tokens.mia, { answers: {} })).status).toBe(400);
  });

  it("completes a tutorial step by step without a certificate", async () => {
    const steps = builtinCourse("app-team")!.lessons;
    let last: any;
    for (const s of steps) last = ok(await call<any>("POST", `/api/training/courses/crs_app-team/lessons/${s.id}/done`, tokens.mia));
    expect(last.completed).toBe(true);
    const a = ctx.db.get<{ completed_at: string | null; certificate_id: string | null }>("SELECT * FROM training_assignments WHERE employee_id = ? AND course_id = 'crs_app-team'", empId("Mia"))!;
    expect(a.completed_at).not.toBeNull();
    expect(a.certificate_id).toBeNull();
  });

  it("lets a manager record the health authority certificate and grant an exemption", async () => {
    expect((await call("POST", "/api/timeclock", tokens.paul, { action: "in" })).status).toBe(409);
    expect((await call("POST", "/api/training/records", tokens.server, { employeeId: empId("Paul"), courseId: "crs_ifsg-certificate", issuedAt: "2026-11-01" })).status).toBe(403);
    const rec = ok(await call<any>("POST", "/api/training/records", tokens.manager, { employeeId: empId("Paul"), courseId: "crs_ifsg-certificate", issuedAt: new Date(Date.now() - 20 * 86_400_000).toISOString(), issuer: "Gesundheitsamt Berlin-Mitte", document: SIG }));
    expect(rec.number).toBeTruthy();
    // HACCP is still overdue
    expect((await call("POST", "/api/timeclock", tokens.paul, { action: "in" })).status).toBe(409);
    const a = ctx.db.get<{ id: string }>("SELECT id FROM training_assignments WHERE employee_id = ? AND course_id = 'crs_haccp-basic'", empId("Paul"))!;
    expect((await call("POST", `/api/training/assignments/${a.id}/exempt`, tokens.manager, { until: new Date(Date.now() + 60 * 86_400_000).toISOString(), reason: "x" })).status).toBe(400);
    ok(await call("POST", `/api/training/assignments/${a.id}/exempt`, tokens.manager, { until: new Date(Date.now() + 3 * 86_400_000).toISOString(), reason: "Kurs am Donnerstag" }));
    const entry = ok(await call<any>("POST", "/api/timeclock", tokens.paul, { action: "in" }));
    // courses that only flag are returned as a hint
    expect(entry.training.map((x: any) => x.key)).toContain("rules-general");
    const audit = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_log WHERE action IN ('training.exempt', 'training.blocked', 'training.certificate')")!.n;
    expect(audit).toBeGreaterThan(3);
  });

  it("revokes a certificate and restores the previous state", async () => {
    const cert = ctx.db.get<{ id: string }>("SELECT id FROM training_certificates WHERE employee_id = ? AND course_id = 'crs_ifsg-certificate'", empId("Paul"))!;
    ok(await call("POST", `/api/training/certificates/${cert.id}/revoke`, tokens.manager, { reason: "Falsche Person" }));
    const a = ctx.db.get<{ completed_at: string | null }>("SELECT completed_at FROM training_assignments WHERE employee_id = ? AND course_id = 'crs_ifsg-certificate'", empId("Paul"))!;
    expect(a.completed_at).toBeNull();
    expect((await call("POST", `/api/training/certificates/${cert.id}/revoke`, tokens.manager, { reason: "again" })).status).toBe(409);
  });
});

describe("reminders, custom courses and countries", () => {
  it("reminds employees before the due date and sends managers a daily digest", () => {
    const r = trainingReminders(ctx, new Date(new Date().toISOString().slice(0, 10) + "T10:00:00Z"));
    expect(r.sent).toBeGreaterThan(0);
    const mails = ctx.db.all<{ recipient: string; purpose: string; subject: string }>("SELECT recipient, purpose, subject FROM messages_outbox WHERE purpose LIKE 'training_%'");
    const paul = ctx.db.get<{ last_reminder_at: string | null; reminders: number }>("SELECT * FROM training_assignments WHERE employee_id = ? AND course_id = 'crs_rules-general'", empId("Paul"))!;
    expect(paul.reminders).toBe(1);
    expect(mails.some((m) => m.purpose === "training_digest" && m.recipient === "manager@payrio.local")).toBe(true);
    // not again right away
    const again = trainingReminders(ctx, new Date(new Date().toISOString().slice(0, 10) + "T11:00:00Z"));
    expect(again).toEqual({ sent: 0, digest: 0 });
  });

  it("creates, assigns and completes a custom course", async () => {
    const bad = await call("POST", "/api/training/courses", tokens.manager, { title: "Kaffee", quiz: [{ q: "?", options: ["a", "b"], correct: [5] }] });
    expect(bad.status).toBe(400);
    const c = ok(await call<any>("POST", "/api/training/courses", tokens.manager, {
      title: "Siebträger-Kaffee", summary: "Espresso richtig", area: "bar", profiles: ["server"], countries: [], mandatory: false, validity_months: null, due_days: 7, pass_percent: 50, enforcement: "none", requires_signature: false, minutes: 5, active: true,
      lessons: [{ title: "Mahlgrad", points: ["Fein mahlen", "25 Sekunden Durchlauf"] }],
      quiz: [{ q: "Wie lange läuft ein Espresso?", options: ["10 s", "25 s"], correct: [1] }],
    }));
    ok(await call("POST", "/api/training/assign", tokens.manager, { courseId: c.id, employeeIds: [empId("Sam")] }));
    const learn = ok(await call<any>("GET", `/api/training/courses/${c.id}/learn`, tokens.server));
    expect(learn.lessons[0].points).toEqual(["Fein mahlen", "25 Sekunden Durchlauf"]);
    ok(await call("POST", `/api/training/courses/${c.id}/lessons/${learn.lessons[0].id}/done`, tokens.server));
    const r = ok(await call<any>("POST", `/api/training/courses/${c.id}/quiz`, tokens.server, { answers: { [learn.quiz[0].id]: [1] } }));
    expect(r.passed).toBe(true);
    expect((await call("PUT", "/api/training/courses/crs_haccp-basic", tokens.manager, { validity_months: 24 })).status).toBe(200);
    expect((await call("DELETE", "/api/training/courses/crs_haccp-basic", tokens.manager)).status).toBe(400);
  });

  it("reaches 100 % HACCP when everyone has a valid certificate", async () => {
    const missing = ctx.db.all<{ employee_id: string }>("SELECT employee_id FROM training_assignments WHERE course_id = 'crs_haccp-basic' AND completed_at IS NULL");
    for (const m of missing) seedCompletion(ctx, m.employee_id, "haccp-basic", new Date().toISOString(), 90);
    const o = ok(await call<any>("GET", "/api/training/overview", tokens.manager));
    expect(o.kpis.haccp.percent).toBe(100);
  });

  it("drops the German IfSG courses in Georgia", async () => {
    ctx.db.setSetting("integration.locale", { country: "GE", currency: "GEL", language: "ka" });
    const me = ok(await call<any>("GET", "/api/training/me", tokens.accountant));
    expect(me.items.some((i: any) => i.key === "haccp-basic")).toBe(false);
    const o = ok(await call<any>("GET", "/api/training/overview?lang=ka", tokens.manager));
    expect(o.courses.some((c: any) => c.key === "ifsg-43")).toBe(false);
    expect(o.courses.find((c: any) => c.key === "haccp-basic").title).toContain("HACCP");
  });
});

describe("six-month refreshers", () => {
  it("moves existing databases from 12/24 months to six months", () => {
    const old = createContext({ ...loadConfig({}), dbFile: ":memory:" }, new Db(":memory:"));
    old.db.run("INSERT INTO training_courses (id, key, builtin, kind, validity_months) VALUES ('crs_haccp-basic', 'haccp-basic', 1, 'haccp', 12), ('crs_ifsg-43', 'ifsg-43', 1, 'ifsg', 24), ('crs_x', 'own', 0, 'custom', 12)");
    ensureCourses(old);
    const v = (id: string) => old.db.get<{ validity_months: number }>("SELECT validity_months FROM training_courses WHERE id = ?", id)!.validity_months;
    expect(v("crs_haccp-basic")).toBe(6);
    expect(v("crs_ifsg-43")).toBe(6);
    expect(v("crs_x")).toBe(12);
  });
});
