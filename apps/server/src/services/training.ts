import { randomBytes } from "node:crypto";
import {
  addDaysIso, assignmentState, AssignmentState, BUILTIN_COURSES, builtinCourse, certificateNumber, compliancePercent, courseApplies, expiryFor, formatDateWith, gradeQuiz,
  isCompliant, isLang, isLapsed, Lang, lessonProgress, localizeLesson, localizeQuestion, pickText, profileFor, trainingReminderDue,
  type AnyText, type Enforcement, type TrainingLesson, type TrainingQuestion,
} from "@payrio/core";
import type { Ctx } from "../context.js";
import type { Db } from "../db/index.js";
import { badRequest, conflict, HttpError, notFound } from "../errors.js";
import { defaultLang, employeeLang } from "../i18n.js";
import { getIntegration } from "../integrations/config.js";
import { audit } from "./audit.js";
import { queueMessage } from "./messaging.js";

/**
 * Staff training: onboarding rules per area, interactive tutorials per role, HACCP and the
 * instruction under § 43 IfSG.
 *
 *  - Courses are assigned automatically by role workspace and country (onboarding and refreshers)
 *    or by a manager; each assignment has a due date.
 *  - Employees read the lessons in the team app, take the quiz and receive a certificate with a
 *    validity; documented instructions are signed. Managers record external proof such as the
 *    health authority certificate.
 *  - Reminders before the due date and the expiry, a daily digest to managers, and a gate at
 *    check-in: courses with enforcement "block" stop an employee from clocking in when they are
 *    overdue or expired (unless a manager granted an exemption).
 */

export interface TrainingSettings {
  /** Assign mandatory courses and tutorials by role automatically. */
  autoAssign: boolean;
  /** Courses with enforcement "block" stop clocking in when overdue or expired. */
  blockClockIn: boolean;
  /** First reminder this many days before the due date or the expiry. */
  reminderDaysBefore: number;
  /** Then every … days. */
  reminderIntervalDays: number;
  /** Certificates running out within … days count as "expiring". */
  expiringDays: number;
  /** Daily e-mail to managers listing overdue and expired training. */
  escalateToManagers: boolean;
}

export const DEFAULT_TRAINING_SETTINGS: TrainingSettings = {
  autoAssign: true,
  blockClockIn: true,
  reminderDaysBefore: 14,
  reminderIntervalDays: 3,
  expiringDays: 30,
  escalateToManagers: true,
};

export const trainingSettings = (ctx: Ctx): TrainingSettings => ({ ...DEFAULT_TRAINING_SETTINGS, ...ctx.db.getSetting<Partial<TrainingSettings>>("training", {}) });

export interface CourseRow {
  id: string;
  key: string | null;
  builtin: boolean;
  kind: string;
  area: string;
  icon: string | null;
  title: AnyText;
  summary: AnyText;
  profiles: string[];
  countries: string[];
  mandatory: boolean;
  validity_months: number | null;
  due_days: number;
  pass_percent: number;
  enforcement: Enforcement;
  requires_signature: boolean;
  minutes: number;
  lessons: TrainingLesson[] | null;
  quiz: TrainingQuestion[] | null;
  active: boolean;
  sort: number;
}

export interface AssignmentRow {
  id: string;
  course_id: string;
  employee_id: string;
  source: string;
  assigned_by: string | null;
  assigned_at: string;
  due_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  expires_at: string | null;
  progress: string[];
  attempts: number;
  best_percent: number | null;
  certificate_id: string | null;
  exempt_until: string | null;
  exempt_reason: string | null;
  last_reminder_at: string | null;
  reminders: number;
}

interface EmployeeRow {
  id: string;
  first_name: string;
  last_name: string | null;
  email: string | null;
  role_id: string;
  location_ids: string[];
  personnel_number: string | null;
  language: string | null;
  created_at: string;
  active: boolean;
}

// ---------------------------------------------------------------------------
// Courses
// ---------------------------------------------------------------------------

const seeded = new WeakSet<Db>();

/** Creates the rows of the built-in courses (settings only; texts come from @payrio/core). */
export function ensureCourses(ctx: Ctx) {
  if (seeded.has(ctx.db)) return;
  ctx.db.tx(() => {
    BUILTIN_COURSES.forEach((c, i) => {
      ctx.db.run(
        `INSERT OR IGNORE INTO training_courses (id, key, builtin, kind, area, icon, title_json, summary_json, profiles_json, countries_json, mandatory, validity_months, due_days, pass_percent, enforcement, requires_signature, minutes, sort)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        `crs_${c.key}`, c.key, c.kind, c.area, c.icon, c.title, c.summary, c.profiles, c.countries ?? [], c.mandatory, c.validityMonths, c.dueDays, c.passPercent, c.enforcement, !!c.requiresSignature, c.minutes, (i + 1) * 10,
      );
    });
  });
  // 2026-12: refreshers every six months instead of 12/24 months (existing databases)
  if (!ctx.db.getSetting<boolean>("training_six_months", false)) {
    ctx.db.tx(() => {
      for (const c of BUILTIN_COURSES.filter((x) => x.validityMonths === 6)) {
        const row = ctx.db.get<{ id: string; validity_months: number | null }>("SELECT id, validity_months FROM training_courses WHERE key = ?", c.key);
        if (!row || row.validity_months === 6 || ![12, 24].includes(row.validity_months ?? 0)) continue;
        ctx.db.run("UPDATE training_courses SET validity_months = 6 WHERE id = ?", row.id);
        for (const a of ctx.db.all<{ id: string; completed_at: string }>("SELECT id, completed_at FROM training_assignments WHERE course_id = ? AND completed_at IS NOT NULL", row.id)) {
          ctx.db.run("UPDATE training_assignments SET expires_at = ? WHERE id = ?", expiryFor(a.completed_at, 6), a.id);
        }
      }
      ctx.db.setSetting("training_six_months", true);
    });
  }
  seeded.add(ctx.db);
}

/** Lessons and quiz of a course (built-in: from @payrio/core, merchant course: stored). */
export function courseContent(c: CourseRow): { title: AnyText; summary: AnyText; lessons: TrainingLesson[]; quiz: TrainingQuestion[] } {
  const def = c.builtin ? builtinCourse(c.key) : undefined;
  if (def) return { title: def.title, summary: def.summary, lessons: def.lessons, quiz: def.quiz };
  return { title: c.title, summary: c.summary, lessons: c.lessons ?? [], quiz: c.quiz ?? [] };
}

export function listCourses(ctx: Ctx, opts: { activeOnly?: boolean } = {}) {
  ensureCourses(ctx);
  return ctx.db.all<CourseRow>(`SELECT * FROM training_courses ${opts.activeOnly ? "WHERE active = 1" : ""} ORDER BY sort, created_at`);
}

function getCourse(ctx: Ctx, id: string) {
  ensureCourses(ctx);
  const c = ctx.db.byId<CourseRow>("training_courses", id) ?? ctx.db.get<CourseRow>("SELECT * FROM training_courses WHERE key = ?", id);
  if (!c) throw notFound("course");
  return c;
}

const merchantCountry = (ctx: Ctx) => getIntegration(ctx.db, "locale").country;

function employeeProfile(ctx: Ctx, roleId: string) {
  const role = ctx.db.byId<{ id: string; profile: string | null; permissions: string[] }>("roles", roleId);
  return profileFor(role ?? null, role?.permissions ?? []);
}

/** Courses an employee needs by role and country. */
export function requiredCourses(ctx: Ctx, roleId: string, courses = listCourses(ctx, { activeOnly: true })) {
  const profile = employeeProfile(ctx, roleId);
  const country = merchantCountry(ctx);
  return courses.filter((c) => (c.mandatory || c.kind === "tutorial") && courseApplies(c, profile, country));
}

const titleIn = (c: CourseRow, lang: Lang) => pickText(courseContent(c).title, lang);
const fullName = (e: { first_name: string; last_name: string | null }) => `${e.first_name} ${e.last_name ?? ""}`.trim();

// ---------------------------------------------------------------------------
// Assignments
// ---------------------------------------------------------------------------

/**
 * Creates the assignments that are missing (onboarding: due `due_days` after today or the
 * employee's start), removes automatic ones that no longer apply after a role change, and
 * restarts the progress of certificates that run out soon (refresher).
 */
export function syncAssignments(ctx: Ctx, opts: { employeeId?: string; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const settings = trainingSettings(ctx);
  const courses = listCourses(ctx, { activeOnly: true });
  const employees = ctx.db.all<EmployeeRow>(`SELECT * FROM employees WHERE active = 1 ${opts.employeeId ? "AND id = ?" : ""}`, ...(opts.employeeId ? [opts.employeeId] : []));
  let created = 0;
  ctx.db.tx(() => {
    for (const e of employees) {
      const required = settings.autoAssign ? requiredCourses(ctx, e.role_id, courses) : [];
      const existing = ctx.db.all<AssignmentRow>("SELECT * FROM training_assignments WHERE employee_id = ?", e.id);
      for (const c of required) {
        if (existing.some((a) => a.course_id === c.id)) continue;
        const start = Date.parse(e.created_at) > now.getTime() ? e.created_at : nowIso;
        ctx.db.insert("training_assignments", { course_id: c.id, employee_id: e.id, source: "auto", assigned_at: nowIso, due_at: addDaysIso(start, c.due_days) });
        created++;
      }
      for (const a of existing) {
        const course = courses.find((c) => c.id === a.course_id);
        if (a.source === "auto" && !a.completed_at && !required.some((c) => c.id === a.course_id)) {
          ctx.db.run("DELETE FROM training_assignments WHERE id = ?", a.id);
          continue;
        }
        // refresher: once the certificate is about to run out, the lessons are read again
        if (course && a.completed_at && a.expires_at && a.started_at && a.started_at <= a.completed_at && Date.parse(a.expires_at) - now.getTime() <= settings.reminderDaysBefore * 86_400_000) {
          ctx.db.update("training_assignments", a.id, { progress: [], started_at: null, due_at: a.expires_at });
        }
      }
    }
  });
  return created;
}

const stateOf = (ctx: Ctx, a: AssignmentRow, now = new Date()) => assignmentState(a, now, trainingSettings(ctx).expiringDays);

function getAssignment(ctx: Ctx, employeeId: string, courseId: string, create = true) {
  let a = ctx.db.get<AssignmentRow>("SELECT * FROM training_assignments WHERE employee_id = ? AND course_id = ?", employeeId, courseId);
  if (!a && create) a = ctx.db.insert<AssignmentRow>("training_assignments", { course_id: courseId, employee_id: employeeId, source: "self", due_at: null });
  return a;
}

/** The training of one employee for the team app. */
export function myTraining(ctx: Ctx, employeeId: string, lang: Lang) {
  syncAssignments(ctx, { employeeId });
  const now = new Date();
  const courses = listCourses(ctx);
  const rows = ctx.db.all<AssignmentRow>("SELECT * FROM training_assignments WHERE employee_id = ?", employeeId);
  const order: Record<AssignmentState, number> = { expired: 0, overdue: 1, in_progress: 2, open: 3, expiring: 4, exempt: 5, done: 6 };
  const items = rows
    .map((a) => {
      const c = courses.find((x) => x.id === a.course_id);
      if (!c || !c.active) return null;
      const content = courseContent(c);
      const state = stateOf(ctx, a, now);
      return {
        assignmentId: a.id, courseId: c.id, key: c.key, kind: c.kind, area: c.area, icon: c.icon, title: pickText(content.title, lang), summary: pickText(content.summary, lang),
        mandatory: c.mandatory, enforcement: c.enforcement, minutes: c.minutes, state, dueAt: a.due_at, completedAt: a.completed_at, expiresAt: a.expires_at,
        progress: lessonProgress(a.progress, content.lessons), lessons: content.lessons.length, questions: content.quiz.length, certificateId: a.certificate_id,
        attempts: a.attempts, bestPercent: a.best_percent, exemptUntil: a.exempt_until, sort: c.sort,
      };
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => order[a.state] - order[b.state] || (a.kind === "tutorial" ? 1 : 0) - (b.kind === "tutorial" ? 1 : 0) || a.sort - b.sort);
  const required = items.filter((i) => i.mandatory);
  const haccp = items.find((i) => i.key === "haccp-basic");
  return {
    items,
    summary: {
      open: required.filter((i) => !isCompliant(i.state) && i.state !== "exempt").length,
      lapsed: required.filter((i) => isLapsed(i.state)).length,
      blocked: trainingSettings(ctx).blockClockIn && required.some((i) => i.enforcement === "block" && isLapsed(i.state)),
      compliance: compliancePercent(required.map((i) => i.state)),
      haccp: haccp ? { state: haccp.state, expiresAt: haccp.expiresAt, dueAt: haccp.dueAt } : null,
    },
    certificates: ctx.db.all("SELECT id, number, course_id, course_title, issued_at, expires_at, source, percent, revoked_at FROM training_certificates WHERE employee_id = ? ORDER BY issued_at DESC", employeeId),
  };
}

/** A course for learning: lessons and questions in the employee's language, without the answers. */
export function learnCourse(ctx: Ctx, employeeId: string, courseId: string, lang: Lang) {
  const c = getCourse(ctx, courseId);
  if (!c.active) throw notFound("course");
  const a = getAssignment(ctx, employeeId, c.id, c.kind !== "document")!;
  const content = courseContent(c);
  const last = a ? ctx.db.get<{ percent: number; passed: boolean; created_at: string }>("SELECT percent, passed, created_at FROM training_attempts WHERE assignment_id = ? ORDER BY created_at DESC LIMIT 1", a.id) : undefined;
  return {
    id: c.id, key: c.key, kind: c.kind, area: c.area, icon: c.icon, title: pickText(content.title, lang), summary: pickText(content.summary, lang), minutes: c.minutes,
    mandatory: c.mandatory, passPercent: c.pass_percent, requiresSignature: c.requires_signature, validityMonths: c.validity_months,
    lessons: content.lessons.map((l) => localizeLesson(l, lang)), quiz: content.quiz.map((q) => localizeQuestion(q, lang)),
    assignment: a ? { id: a.id, state: stateOf(ctx, a), progress: a.progress, dueAt: a.due_at, completedAt: a.completed_at, expiresAt: a.expires_at, certificateId: a.certificate_id, attempts: a.attempts, bestPercent: a.best_percent } : null,
    lastAttempt: last ?? null,
  };
}

/** Marks a lesson (or tutorial step) as read. Tutorials and courses without a quiz are completed with the last lesson. */
export function completeLesson(ctx: Ctx, employeeId: string, courseId: string, lessonId: string) {
  const c = getCourse(ctx, courseId);
  const content = courseContent(c);
  if (!content.lessons.some((l) => l.id === lessonId)) throw notFound("lesson");
  const a = getAssignment(ctx, employeeId, c.id)!;
  const progress = a.progress.includes(lessonId) ? a.progress : [...a.progress, lessonId];
  ctx.db.update("training_assignments", a.id, { progress, started_at: a.started_at && (!a.completed_at || a.started_at > a.completed_at) ? a.started_at : new Date().toISOString() });
  const allRead = content.lessons.every((l) => progress.includes(l.id));
  let completed = false;
  if (allRead && !content.quiz.length && !c.requires_signature && c.kind !== "document" && (!a.completed_at || isLapsed(stateOf(ctx, a)) || stateOf(ctx, a) === "expiring")) {
    finish(ctx, c, ctx.db.byId<AssignmentRow>("training_assignments", a.id)!, { percent: 100, issueCertificate: c.kind !== "tutorial" });
    completed = true;
  }
  return { progress: lessonProgress(progress, content.lessons), done: progress, completed };
}

/** Grades the quiz; passing completes the course and issues the certificate. */
export function submitQuiz(ctx: Ctx, employeeId: string, courseId: string, answers: Record<string, number[]>, signature: string | null | undefined, lang: Lang) {
  const c = getCourse(ctx, courseId);
  if (c.kind === "document") throw badRequest("This record is entered by a manager");
  const content = courseContent(c);
  const a = getAssignment(ctx, employeeId, c.id)!;
  if (!content.lessons.every((l) => a.progress.includes(l.id))) throw badRequest("Please read all lessons first");
  if (c.requires_signature && !signature) throw badRequest("Please sign to confirm the instruction");
  const result = gradeQuiz(content.quiz, answers, c.pass_percent);
  ctx.db.insert("training_attempts", { assignment_id: a.id, course_id: c.id, employee_id: employeeId, answers, correct: result.correct, total: result.total, percent: result.percent, passed: result.passed });
  ctx.db.update("training_assignments", a.id, { attempts: a.attempts + 1, best_percent: Math.max(a.best_percent ?? 0, result.percent) });
  let certificate: { id: string; number: string } | null = null;
  if (result.passed) certificate = finish(ctx, c, ctx.db.byId<AssignmentRow>("training_assignments", a.id)!, { percent: result.percent, signature: signature ?? null, issueCertificate: true });
  return {
    ...result,
    passPercent: c.pass_percent,
    // the right answers are shown only after passing, explanations always
    feedback: content.quiz.map((q, i) => ({ id: q.id, ok: result.results[i].ok, explain: q.explain ? pickText(q.explain, lang) : null, correct: result.passed ? q.correct : undefined })),
    certificate,
  };
}

/** Completes an assignment and, unless it is a tutorial, issues the certificate. */
function finish(ctx: Ctx, c: CourseRow, a: AssignmentRow, o: { percent: number; signature?: string | null; issueCertificate: boolean; at?: string }) {
  const now = o.at ?? new Date().toISOString();
  if (!o.issueCertificate) {
    ctx.db.update("training_assignments", a.id, { completed_at: now, expires_at: expiryFor(now, c.validity_months), exempt_until: null, exempt_reason: null });
    return null;
  }
  return issueCertificate(ctx, c, a, { source: "course", issuedAt: now, percent: o.percent, signature: o.signature ?? null, recordedBy: null });
}

function issueCertificate(ctx: Ctx, c: CourseRow, a: AssignmentRow, o: { source: "course" | "external"; issuedAt: string; percent?: number | null; signature?: string | null; issuer?: string | null; document?: string | null; note?: string | null; recordedBy: string | null; expiresAt?: string | null }) {
  const emp = ctx.db.byId<EmployeeRow>("employees", a.employee_id);
  if (!emp) throw notFound("employee");
  const issuer = o.issuer ?? ctx.db.getSetting<{ name?: string }>("company", {}).name ?? ctx.db.get<{ name: string }>("SELECT name FROM locations WHERE id = ?", emp.location_ids[0] ?? "")?.name ?? "Payrio";
  const expiresAt = o.expiresAt !== undefined ? o.expiresAt : expiryFor(o.issuedAt, c.validity_months);
  const cert = ctx.db.insert<{ id: string; number: string }>("training_certificates", {
    number: certificateNumber(ctx.db.nextNumber("training_certificate"), o.issuedAt),
    verify_code: randomBytes(6).toString("hex"),
    course_id: c.id, employee_id: a.employee_id, assignment_id: a.id, source: o.source,
    course_title: titleIn(c, defaultLang(ctx)), employee_name: fullName(emp),
    issued_at: o.issuedAt, expires_at: expiresAt, percent: o.percent ?? null, issuer, document: o.document ?? null, signature: o.signature ?? null, note: o.note ?? null, recorded_by: o.recordedBy,
  });
  // an older external proof does not replace a newer certificate
  if (!a.completed_at || o.issuedAt >= a.completed_at || isLapsed(stateOf(ctx, a))) {
    ctx.db.update("training_assignments", a.id, { completed_at: o.issuedAt, expires_at: expiresAt, certificate_id: cert.id, exempt_until: null, exempt_reason: null, exempt_by: null, due_at: a.due_at });
  }
  audit(ctx, o.recordedBy ?? a.employee_id, "training.certificate", "training_certificates", cert.id, { course: c.key ?? c.id, employee: a.employee_id, source: o.source, number: cert.number, expiresAt });
  return { id: cert.id, number: cert.number };
}

/** Demo data and imports: a completed course at a given date (all lessons read). */
export function seedCompletion(ctx: Ctx, employeeId: string, courseKey: string, issuedAt: string, percent = 100) {
  const c = getCourse(ctx, `crs_${courseKey}`);
  const a = getAssignment(ctx, employeeId, c.id)!;
  ctx.db.update("training_assignments", a.id, { progress: courseContent(c).lessons.map((l) => l.id), started_at: issuedAt, attempts: a.attempts + 1, best_percent: percent });
  return finish(ctx, c, ctx.db.byId<AssignmentRow>("training_assignments", a.id)!, { percent, issueCertificate: c.kind !== "tutorial", at: issuedAt });
}

/** External proof recorded by a manager: health authority certificate, external HACCP course, paper instruction. */
export function recordExternal(ctx: Ctx, managerId: string, b: { employeeId: string; courseId: string; issuedAt: string; issuer?: string | null; document?: string | null; note?: string | null; expiresAt?: string | null }) {
  const c = getCourse(ctx, b.courseId);
  const emp = ctx.db.byId<EmployeeRow>("employees", b.employeeId);
  if (!emp) throw notFound("employee");
  if (Date.parse(b.issuedAt) > Date.now() + 86_400_000) throw badRequest("The date must not be in the future");
  const a = getAssignment(ctx, b.employeeId, c.id)!;
  const cert = issueCertificate(ctx, c, a, { source: "external", issuedAt: new Date(b.issuedAt).toISOString(), issuer: b.issuer ?? null, document: b.document ?? null, note: b.note ?? null, recordedBy: managerId, expiresAt: b.expiresAt === undefined ? undefined : b.expiresAt });
  const warnings: string[] = [];
  // § 43 (1) IfSG: the certificate must not be older than three months when the employee starts
  if (c.key === "ifsg-certificate" && Date.parse(emp.created_at) - Date.parse(b.issuedAt) > 92 * 86_400_000) warnings.push("older_than_3_months");
  return { ...cert, warnings };
}

export function revokeCertificate(ctx: Ctx, managerId: string, id: string, reason: string) {
  const cert = ctx.db.byId<{ id: string; assignment_id: string | null; course_id: string; employee_id: string; revoked_at: string | null }>("training_certificates", id);
  if (!cert) throw notFound("certificate");
  if (cert.revoked_at) throw conflict("Certificate already revoked");
  ctx.db.update("training_certificates", id, { revoked_at: new Date().toISOString(), revoked_reason: reason });
  const a = ctx.db.get<AssignmentRow>("SELECT * FROM training_assignments WHERE employee_id = ? AND course_id = ?", cert.employee_id, cert.course_id);
  if (a && a.certificate_id === id) {
    const prev = ctx.db.get<{ id: string; issued_at: string; expires_at: string | null }>(
      "SELECT id, issued_at, expires_at FROM training_certificates WHERE employee_id = ? AND course_id = ? AND revoked_at IS NULL ORDER BY issued_at DESC LIMIT 1", cert.employee_id, cert.course_id,
    );
    ctx.db.update("training_assignments", a.id, { certificate_id: prev?.id ?? null, completed_at: prev?.issued_at ?? null, expires_at: prev?.expires_at ?? null, progress: prev ? a.progress : [] });
  }
  audit(ctx, managerId, "training.revoke", "training_certificates", id, { reason });
  return { ok: true };
}

/** Manual assignment to employees (e.g. a new custom course or an extra refresher). */
export function assign(ctx: Ctx, managerId: string, b: { courseId: string; employeeIds: string[]; dueAt?: string | null; refresh?: boolean }) {
  const c = getCourse(ctx, b.courseId);
  const nowIso = new Date().toISOString();
  const dueAt = b.dueAt ? new Date(b.dueAt).toISOString() : addDaysIso(nowIso, c.due_days);
  let assigned = 0;
  ctx.db.tx(() => {
    for (const employeeId of b.employeeIds) {
      if (!ctx.db.byId("employees", employeeId)) throw notFound("employee");
      const a = ctx.db.get<AssignmentRow>("SELECT * FROM training_assignments WHERE employee_id = ? AND course_id = ?", employeeId, c.id);
      if (!a) ctx.db.insert("training_assignments", { course_id: c.id, employee_id: employeeId, source: "manual", assigned_by: managerId, assigned_at: nowIso, due_at: dueAt });
      else if (!a.completed_at || b.refresh) ctx.db.update("training_assignments", a.id, { due_at: dueAt, assigned_by: managerId, ...(b.refresh ? { progress: [], started_at: null, expires_at: nowIso } : {}) });
      else continue;
      assigned++;
    }
  });
  audit(ctx, managerId, "training.assign", "training_courses", c.id, { employees: b.employeeIds, dueAt, refresh: !!b.refresh });
  return { assigned };
}

export function exempt(ctx: Ctx, managerId: string, assignmentId: string, until: string | null, reason: string | null) {
  const a = ctx.db.byId<AssignmentRow>("training_assignments", assignmentId);
  if (!a) throw notFound("assignment");
  if (until && Date.parse(until) > Date.now() + 31 * 86_400_000) throw badRequest("An exemption can last at most 31 days");
  ctx.db.update("training_assignments", a.id, { exempt_until: until ? new Date(until).toISOString() : null, exempt_reason: reason, exempt_by: until ? managerId : null });
  audit(ctx, managerId, until ? "training.exempt" : "training.exempt_end", "training_assignments", a.id, { until, reason });
  return ctx.db.byId("training_assignments", a.id);
}

// ---------------------------------------------------------------------------
// Check-in gate
// ---------------------------------------------------------------------------

/**
 * Checked when an employee clocks in. Overdue or expired mandatory courses with enforcement
 * "block" stop the check-in (HTTP 409 with the courses); "warn" courses are returned as a hint.
 */
export function clockInGate(ctx: Ctx, employeeId: string, now = new Date()) {
  syncAssignments(ctx, { employeeId, now });
  const settings = trainingSettings(ctx);
  const lang = employeeLang(ctx, employeeId);
  const rows = ctx.db.all<AssignmentRow & { enforcement: Enforcement; mandatory: boolean; key: string | null }>(
    `SELECT a.*, c.enforcement, c.mandatory, c.key FROM training_assignments a JOIN training_courses c ON c.id = a.course_id WHERE a.employee_id = ? AND c.active = 1 AND c.mandatory = 1 AND c.enforcement != 'none'`,
    employeeId,
  );
  const courses = listCourses(ctx);
  const lapsed = rows
    .map((a) => ({ a, state: assignmentState(a, now, settings.expiringDays) }))
    .filter((x) => isLapsed(x.state))
    .map((x) => ({ courseId: x.a.course_id, key: x.a.key, title: titleIn(courses.find((c) => c.id === x.a.course_id)!, lang), state: x.state, enforcement: x.a.enforcement }));
  const blocking = lapsed.filter((l) => l.enforcement === "block");
  if (settings.blockClockIn && blocking.length) {
    audit(ctx, employeeId, "training.blocked", "employees", employeeId, { courses: blocking.map((b) => b.key ?? b.courseId) });
    throw new HttpError(409, "Mandatory training is missing or expired. Please complete it first or ask a manager.", { training: blocking });
  }
  return lapsed;
}

// ---------------------------------------------------------------------------
// Management dashboard
// ---------------------------------------------------------------------------

/** Who is missing what: matrix of employees × mandatory courses, HACCP and IfSG quota, KPIs. */
export function trainingOverview(ctx: Ctx, opts: { locationId?: string; lang: Lang; now?: Date }) {
  const now = opts.now ?? new Date();
  syncAssignments(ctx, { now });
  const settings = trainingSettings(ctx);
  const courses = listCourses(ctx, { activeOnly: true });
  const country = merchantCountry(ctx);
  const required = courses.filter((c) => c.mandatory && (!c.countries.length || c.countries.includes(country)));
  const employees = ctx.db
    .all<EmployeeRow & { role_name: string }>("SELECT e.*, r.name AS role_name FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.active = 1 ORDER BY e.first_name, e.last_name")
    .filter((e) => !opts.locationId || !e.location_ids.length || e.location_ids.includes(opts.locationId));
  const assignments = ctx.db.all<AssignmentRow>("SELECT * FROM training_assignments");
  const cellStates: { courseId: string; key: string | null; kind: string; state: AssignmentState }[] = [];
  const rows = employees.map((e) => {
    const mine = assignments.filter((a) => a.employee_id === e.id);
    const cells: Record<string, { assignmentId: string; state: AssignmentState; dueAt: string | null; completedAt: string | null; expiresAt: string | null; certificateId: string | null; exemptUntil: string | null; progress: number }> = {};
    for (const c of required) {
      const a = mine.find((x) => x.course_id === c.id);
      if (!a) continue;
      const state = assignmentState(a, now, settings.expiringDays);
      cells[c.id] = { assignmentId: a.id, state, dueAt: a.due_at, completedAt: a.completed_at, expiresAt: a.expires_at, certificateId: a.certificate_id, exemptUntil: a.exempt_until, progress: lessonProgress(a.progress, courseContent(c).lessons) };
      cellStates.push({ courseId: c.id, key: c.key, kind: c.kind, state });
    }
    const states = Object.entries(cells).map(([courseId, x]) => ({ c: required.find((r) => r.id === courseId)!, s: x.state }));
    const tutorials = courses.filter((c) => c.kind === "tutorial").map((c) => mine.find((a) => a.course_id === c.id)).filter(Boolean) as AssignmentRow[];
    return {
      id: e.id, name: fullName(e), personnelNumber: e.personnel_number, role: e.role_name, profile: employeeProfile(ctx, e.role_id), email: e.email,
      cells,
      compliance: compliancePercent(states.map((x) => x.s)),
      blocked: settings.blockClockIn && states.some((x) => x.c.enforcement === "block" && isLapsed(x.s)),
      flagged: states.some((x) => isLapsed(x.s)),
      tutorialsDone: tutorials.filter((a) => a.completed_at).length,
      tutorials: tutorials.length,
    };
  });
  const quota = (pred: (k: { key: string | null; kind: string }) => boolean) => {
    const s = cellStates.filter(pred);
    // per employee: compliant only if every matching course is valid
    const byEmployee = rows.filter((r) => Object.entries(r.cells).some(([cid]) => pred(required.find((c) => c.id === cid)!)));
    const ok = byEmployee.filter((r) => Object.entries(r.cells).filter(([cid]) => pred(required.find((c) => c.id === cid)!)).every(([, x]) => isCompliant(x.state)));
    return { required: byEmployee.length, compliant: ok.length, percent: byEmployee.length ? Math.floor((ok.length / byEmployee.length) * 1000) / 10 : 100, lapsed: s.filter((x) => isLapsed(x.state)).length };
  };
  return {
    settings,
    country,
    courses: required.map((c) => {
      const s = cellStates.filter((x) => x.courseId === c.id).map((x) => x.state);
      return { id: c.id, key: c.key, kind: c.kind, icon: c.icon, title: titleIn(c, opts.lang), enforcement: c.enforcement, validityMonths: c.validity_months, required: s.length, compliant: s.filter(isCompliant).length, percent: compliancePercent(s), overdue: s.filter((x) => x === "overdue").length, expired: s.filter((x) => x === "expired").length, expiring: s.filter((x) => x === "expiring").length };
    }),
    employees: rows,
    kpis: {
      overall: compliancePercent(cellStates.map((x) => x.state)),
      haccp: quota((c) => c.key === "haccp-basic"),
      ifsg: quota((c) => c.key === "ifsg-43" || c.key === "ifsg-certificate"),
      overdue: cellStates.filter((x) => x.state === "overdue").length,
      expired: cellStates.filter((x) => x.state === "expired").length,
      expiring: cellStates.filter((x) => x.state === "expiring").length,
      exempt: cellStates.filter((x) => x.state === "exempt").length,
      blocked: rows.filter((r) => r.blocked).length,
      flagged: rows.filter((r) => r.flagged).length,
      employees: rows.length,
    },
  };
}

/** Training record of one employee: assignments, certificates and attempts. */
export function employeeRecord(ctx: Ctx, employeeId: string, lang: Lang) {
  const emp = ctx.db.byId<EmployeeRow>("employees", employeeId);
  if (!emp) throw notFound("employee");
  const mine = myTraining(ctx, employeeId, lang);
  const attempts = ctx.db.all("SELECT t.course_id, t.percent, t.passed, t.created_at FROM training_attempts t WHERE t.employee_id = ? ORDER BY t.created_at DESC LIMIT 100", employeeId);
  const certificates = ctx.db.all(
    "SELECT id, number, course_id, course_title, issued_at, expires_at, source, percent, issuer, note, revoked_at, revoked_reason, document IS NOT NULL AS has_document, signature IS NOT NULL AS has_signature FROM training_certificates WHERE employee_id = ? ORDER BY issued_at DESC",
    employeeId,
  );
  return { employee: { id: emp.id, name: fullName(emp), personnelNumber: emp.personnel_number, createdAt: emp.created_at }, items: mine.items, summary: mine.summary, certificates, attempts };
}

/** Evidence list for the food inspector or the auditor (CSV). */
export function evidenceRows(ctx: Ctx, lang: Lang) {
  const o = trainingOverview(ctx, { lang });
  const out: Record<string, unknown>[] = [];
  for (const e of o.employees) {
    for (const c of o.courses) {
      const cell = e.cells[c.id];
      if (!cell) continue;
      const cert = cell.certificateId ? ctx.db.get<{ number: string; source: string; issuer: string | null; percent: number | null }>("SELECT number, source, issuer, percent FROM training_certificates WHERE id = ?", cell.certificateId) : undefined;
      out.push({
        employee: e.name, personnel_number: e.personnelNumber ?? "", role: e.role, course: c.title, status: cell.state,
        due: cell.dueAt?.slice(0, 10) ?? "", completed: cell.completedAt?.slice(0, 10) ?? "", valid_until: cell.expiresAt?.slice(0, 10) ?? "",
        certificate: cert?.number ?? "", source: cert?.source ?? "", issuer: cert?.issuer ?? "", score: cert?.percent ?? "", exempt_until: cell.exemptUntil?.slice(0, 10) ?? "",
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

const MAIL: Record<"dueSubject" | "dueBody" | "expiredSubject" | "expiredBody" | "digestSubject" | "digestBody", LTextLike> = {
  dueSubject: { de: "Schulung fällig: {course}", en: "Training due: {course}", ka: "ტრენინგის ვადა: {course}" },
  dueBody: {
    de: "Hallo {name},\n\nbitte schließe die Schulung „{course}“ bis {date} ab. Du findest sie in der Payrio Team-App unter „Lernen“.\n\nDanke!",
    en: "Hello {name},\n\nplease complete the training \"{course}\" by {date}. You find it in the Payrio team app under \"Learn\".\n\nThank you!",
    ka: "გამარჯობა {name},\n\nგთხოვთ, დაასრულოთ ტრენინგი „{course}“ {date}-მდე. იპოვით Payrio-ს გუნდის აპში, განყოფილებაში „სწავლა“.\n\nგმადლობთ!",
  },
  expiredSubject: { de: "Schulung überfällig: {course}", en: "Training overdue: {course}", ka: "ტრენინგის ვადა გავიდა: {course}" },
  expiredBody: {
    de: "Hallo {name},\n\ndie Schulung „{course}“ ist überfällig oder abgelaufen. Bitte schließe sie vor deiner nächsten Schicht in der Payrio Team-App ab.",
    en: "Hello {name},\n\nthe training \"{course}\" is overdue or has expired. Please complete it in the Payrio team app before your next shift.",
    ka: "გამარჯობა {name},\n\nტრენინგის „{course}“ ვადა გავიდა. გთხოვთ, დაასრულოთ Payrio-ს გუნდის აპში შემდეგ ცვლამდე.",
  },
  digestSubject: { de: "Schulungen: {n} überfällig oder abgelaufen", en: "Training: {n} overdue or expired", ka: "ტრენინგები: {n} ვადაგასული" },
  digestBody: {
    de: "Offene Pflichtschulungen (HACCP-Quote {haccp} %):\n\n{list}\n\nDetails: Personal → Schulungen.",
    en: "Open mandatory training (HACCP quota {haccp} %):\n\n{list}\n\nDetails: Staff → Training.",
    ka: "ღია სავალდებულო ტრენინგები (HACCP წილი {haccp} %):\n\n{list}\n\nდეტალები: პერსონალი → ტრენინგები.",
  },
};
type LTextLike = Record<Lang, string>;
const fill = (s: string, vars: Record<string, string | number>) => Object.entries(vars).reduce((out, [k, v]) => out.replaceAll(`{${k}}`, String(v)), s);

function remind(ctx: Ctx, a: AssignmentRow, c: CourseRow, state: AssignmentState, nowIso: string) {
  const emp = ctx.db.byId<EmployeeRow>("employees", a.employee_id)!;
  const lang = isLang(emp.language) ? emp.language : defaultLang(ctx);
  const course = titleIn(c, lang);
  const lapsed = isLapsed(state);
  const date = formatDateWith(lang, (a.completed_at ? a.expires_at : a.due_at) ?? nowIso, { day: "2-digit", month: "2-digit", year: "numeric" });
  if (emp.email) {
    queueMessage(ctx, {
      channel: "email", recipient: emp.email, purpose: "training_reminder", referenceId: a.id,
      subject: fill(MAIL[lapsed ? "expiredSubject" : "dueSubject"][lang], { course }),
      body: fill(MAIL[lapsed ? "expiredBody" : "dueBody"][lang], { name: emp.first_name, course, date }),
    });
  }
  ctx.events.publish({ type: "training.due", employeeId: emp.id, courseId: c.id, state });
  ctx.db.update("training_assignments", a.id, { last_reminder_at: nowIso, reminders: a.reminders + 1 });
}

/**
 * Background job: reminders to employees before the due date and the expiry (then every few
 * days), and a daily digest of overdue/expired training to managers.
 */
export function trainingReminders(ctx: Ctx, now = new Date()) {
  syncAssignments(ctx, { now });
  const s = trainingSettings(ctx);
  const nowIso = now.toISOString();
  const courses = listCourses(ctx, { activeOnly: true }).filter((c) => c.mandatory);
  const rows = ctx.db.all<AssignmentRow>(`SELECT a.* FROM training_assignments a JOIN employees e ON e.id = a.employee_id WHERE e.active = 1`);
  let sent = 0;
  for (const a of rows) {
    const c = courses.find((x) => x.id === a.course_id);
    if (!c || c.kind === "document") continue;
    if (!trainingReminderDue(a, now, s.reminderDaysBefore, s.reminderIntervalDays)) continue;
    remind(ctx, a, c, assignmentState(a, now, s.expiringDays), nowIso);
    sent++;
  }
  let digest = 0;
  const today = nowIso.slice(0, 10);
  if (s.escalateToManagers && ctx.db.getSetting<string | null>("training_digest_date", null) !== today && now.getUTCHours() >= 5) {
    digest = sendDigest(ctx, now);
    ctx.db.setSetting("training_digest_date", today);
  }
  return { sent, digest };
}

function sendDigest(ctx: Ctx, now: Date) {
  const lang = defaultLang(ctx);
  const o = trainingOverview(ctx, { lang, now });
  const lines: string[] = [];
  for (const e of o.employees) {
    for (const c of o.courses) {
      const cell = e.cells[c.id];
      if (cell && isLapsed(cell.state)) lines.push(`• ${e.name}: ${c.title} (${cell.state}${e.blocked && c.enforcement === "block" ? ", check-in blocked" : ""})`);
    }
  }
  if (!lines.length) return 0;
  const managers = ctx.db
    .all<{ email: string | null; language: string | null; permissions: string[] }>("SELECT e.email, e.language, r.permissions_json FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.active = 1 AND e.email IS NOT NULL")
    .filter((m) => m.permissions.includes("training.manage") || m.permissions.includes("employees.manage"));
  for (const m of managers) {
    const l = isLang(m.language) ? m.language : lang;
    queueMessage(ctx, { channel: "email", recipient: m.email!, purpose: "training_digest", subject: fill(MAIL.digestSubject[l], { n: lines.length }), body: fill(MAIL.digestBody[l], { haccp: o.kpis.haccp.percent, list: lines.join("\n") }) });
  }
  return managers.length;
}

/** Reminders now, regardless of the interval (from the dashboard). */
export function remindNow(ctx: Ctx, managerId: string, assignmentIds?: string[]) {
  const s = trainingSettings(ctx);
  const now = new Date();
  const courses = listCourses(ctx);
  const rows = assignmentIds?.length
    ? assignmentIds.map((id) => ctx.db.byId<AssignmentRow>("training_assignments", id)).filter((a): a is AssignmentRow => !!a)
    : ctx.db.all<AssignmentRow>("SELECT a.* FROM training_assignments a JOIN training_courses c ON c.id = a.course_id JOIN employees e ON e.id = a.employee_id WHERE c.mandatory = 1 AND c.active = 1 AND e.active = 1");
  let sent = 0;
  for (const a of rows) {
    const c = courses.find((x) => x.id === a.course_id);
    const state = assignmentState(a, now, s.expiringDays);
    if (!c || c.kind === "document" || state === "done" || state === "exempt") continue;
    remind(ctx, a, c, state, now.toISOString());
    sent++;
  }
  audit(ctx, managerId, "training.remind", "training_assignments", undefined, { sent });
  return { sent };
}

// ---------------------------------------------------------------------------
// Certificates: printable page and public verification
// ---------------------------------------------------------------------------

const CERT_TEXT: Record<string, LTextLike> = {
  title: { de: "Teilnahmebescheinigung", en: "Certificate of completion", ka: "დასრულების სერტიფიკატი" },
  external: { de: "Nachweis", en: "Record of proof", ka: "დამადასტურებელი ჩანაწერი" },
  intro: { de: "Hiermit wird bestätigt, dass", en: "This is to certify that", ka: "ადასტურებს, რომ" },
  completed: { de: "die folgende Schulung erfolgreich abgeschlossen hat:", en: "has successfully completed the following training:", ka: "წარმატებით დაასრულა შემდეგი ტრენინგი:" },
  recorded: { de: "folgenden Nachweis erbracht hat:", en: "has provided the following proof:", ka: "წარმოადგინა შემდეგი დადასტურება:" },
  date: { de: "Datum", en: "Date", ka: "თარიღი" },
  valid: { de: "Gültig bis", en: "Valid until", ka: "მოქმედებს" },
  unlimited: { de: "unbefristet", en: "no expiry", ka: "უვადო" },
  score: { de: "Ergebnis", en: "Score", ka: "შედეგი" },
  number: { de: "Nr.", en: "No.", ka: "№" },
  issuer: { de: "Aussteller", en: "Issued by", ka: "გამცემი" },
  signature: { de: "Unterschrift Teilnehmer/in", en: "Participant's signature", ka: "მონაწილის ხელმოწერა" },
  verify: { de: "Prüfen", en: "Verify", ka: "შემოწმება" },
  revoked: { de: "WIDERRUFEN", en: "REVOKED", ka: "გაუქმებულია" },
  print: { de: "Drucken", en: "Print", ka: "ბეჭდვა" },
};
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function getCertificate(ctx: Ctx, id: string) {
  const cert = ctx.db.byId<Record<string, unknown> & { employee_id: string; course_id: string }>("training_certificates", id);
  if (!cert) throw notFound("certificate");
  return cert;
}

export function certificateHtml(ctx: Ctx, id: string, lang: Lang) {
  const c = getCertificate(ctx, id) as Record<string, string | number | null> & { employee_id: string; course_id: string };
  const course = ctx.db.byId<CourseRow>("training_courses", c.course_id);
  const L = (k: string) => CERT_TEXT[k][lang];
  const d = (iso: unknown) => (iso ? formatDateWith(lang, String(iso), { day: "2-digit", month: "2-digit", year: "numeric" }) : L("unlimited"));
  const title = course ? titleIn(course, lang) : String(c.course_title);
  const verifyUrl = `${ctx.config.publicBaseUrl.replace(/\/$/, "")}/verify/${c.verify_code}`;
  return `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><title>${esc(L("title"))} ${esc(c.number)}</title>
<style>
@page { size: A4 landscape; margin: 14mm; }
body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #1d2433; margin: 0; }
.cert { border: 3px solid #2a9d8f; border-radius: 14px; padding: 36px 48px; max-width: 980px; margin: 24px auto; position: relative; }
h1 { font-size: 34px; margin: 0 0 6px; color: #2a9d8f; letter-spacing: .02em; }
.name { font-size: 30px; font-weight: 800; margin: 14px 0; }
.course { font-size: 22px; font-weight: 700; margin: 8px 0 20px; }
.grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-top: 18px; }
.grid div { background: #f3f6f8; border-radius: 8px; padding: 10px 12px; }
.grid small { display: block; color: #667; font-size: 12px; }
.foot { display: flex; justify-content: space-between; align-items: flex-end; margin-top: 28px; gap: 24px; }
.sig img { max-height: 70px; display: block; } .sig { border-top: 1px solid #999; min-width: 240px; padding-top: 4px; font-size: 12px; color: #667; }
.revoked { position: absolute; top: 40%; left: 20%; transform: rotate(-18deg); font-size: 70px; color: rgba(200,0,0,.35); font-weight: 900; }
.muted { color: #667; font-size: 12px; } button { margin: 12px auto; display: block; }
@media print { button { display: none; } .cert { margin: 0; } }
</style></head><body>
<button onclick="print()">${esc(L("print"))}</button>
<div class="cert">
${c.revoked_at ? `<div class="revoked">${esc(L("revoked"))}</div>` : ""}
<h1>${esc(c.source === "external" ? L("external") : L("title"))}</h1>
<div class="muted">${esc(L("number"))} ${esc(c.number)}</div>
<p>${esc(L("intro"))}</p>
<div class="name">${esc(c.employee_name)}</div>
<p>${esc(c.source === "external" ? L("recorded") : L("completed"))}</p>
<div class="course">${esc(title)}</div>
<div class="grid">
<div><small>${esc(L("date"))}</small>${esc(d(c.issued_at))}</div>
<div><small>${esc(L("valid"))}</small>${esc(d(c.expires_at))}</div>
<div><small>${esc(L("score"))}</small>${c.percent != null ? `${esc(c.percent)} %` : "–"}</div>
<div><small>${esc(L("issuer"))}</small>${esc(c.issuer)}</div>
</div>
<div class="foot">
<div class="sig">${c.signature ? `<img src="${esc(c.signature)}" alt="">` : ""}${esc(L("signature"))}</div>
<div class="muted">${esc(L("verify"))}: ${esc(verifyUrl)}<br>${esc(c.verify_code)}</div>
</div>
</div></body></html>`;
}

/** Public check of a certificate by its code (name shortened). */
export function verifyCertificate(ctx: Ctx, code: string, lang: Lang) {
  const c = ctx.db.get<{ number: string; employee_name: string; course_id: string; course_title: string; issued_at: string; expires_at: string | null; revoked_at: string | null; source: string }>(
    "SELECT number, employee_name, course_id, course_title, issued_at, expires_at, revoked_at, source FROM training_certificates WHERE verify_code = ?", code,
  );
  if (!c) throw notFound("certificate");
  const course = ctx.db.byId<CourseRow>("training_courses", c.course_id);
  const [first, ...rest] = c.employee_name.split(" ");
  return {
    number: c.number, employee: `${first} ${rest.length ? `${rest.join(" ")[0]}.` : ""}`.trim(), course: course ? titleIn(course, lang) : c.course_title,
    issuedAt: c.issued_at, expiresAt: c.expires_at, source: c.source,
    valid: !c.revoked_at && (!c.expires_at || Date.parse(c.expires_at) > Date.now()), revoked: !!c.revoked_at,
  };
}

// ---------------------------------------------------------------------------
// Course management
// ---------------------------------------------------------------------------

export interface CourseInput {
  title?: AnyText;
  summary?: AnyText;
  area?: string;
  icon?: string | null;
  profiles?: string[];
  countries?: string[];
  mandatory?: boolean;
  validity_months?: number | null;
  due_days?: number;
  pass_percent?: number;
  enforcement?: Enforcement;
  requires_signature?: boolean;
  minutes?: number;
  lessons?: TrainingLesson[];
  quiz?: TrainingQuestion[];
  active?: boolean;
}

function checkQuiz(quiz: TrainingQuestion[] | undefined) {
  for (const q of quiz ?? []) {
    if (q.options.length < 2) throw badRequest("Every question needs at least two answers");
    if (!q.correct.length || q.correct.some((i) => i < 0 || i >= q.options.length)) throw badRequest("Every question needs a correct answer");
  }
}

export function createCourse(ctx: Ctx, managerId: string, b: CourseInput) {
  ensureCourses(ctx);
  if (!b.title || !pickText(b.title, "en").trim()) throw badRequest("A course needs a title");
  checkQuiz(b.quiz);
  const lessons = (b.lessons ?? []).map((l, i) => ({ ...l, id: l.id || `l${i + 1}` }));
  const quiz = (b.quiz ?? []).map((q, i) => ({ ...q, id: q.id || `q${i + 1}` }));
  const c = ctx.db.insert<CourseRow>("training_courses", { ...b, kind: "custom", builtin: false, lessons, quiz, sort: 1000 });
  audit(ctx, managerId, "training.course_create", "training_courses", c.id, { title: b.title });
  return c;
}

export function updateCourse(ctx: Ctx, managerId: string, id: string, b: CourseInput) {
  const c = getCourse(ctx, id);
  // built-in texts come from the code; only the settings can be changed
  const data: Record<string, unknown> = c.builtin
    ? { profiles: b.profiles, countries: b.countries, mandatory: b.mandatory, validity_months: b.validity_months, due_days: b.due_days, pass_percent: b.pass_percent, enforcement: b.enforcement, requires_signature: b.requires_signature, active: b.active }
    : { ...b, lessons: b.lessons?.map((l, i) => ({ ...l, id: l.id || `l${i + 1}` })), quiz: b.quiz?.map((q, i) => ({ ...q, id: q.id || `q${i + 1}` })) };
  if (!c.builtin) checkQuiz(b.quiz);
  const updated = ctx.db.update<CourseRow>("training_courses", c.id, { ...data, updated_at: new Date().toISOString() });
  // validity changed: recompute the expiry of current certificates
  if (b.validity_months !== undefined && b.validity_months !== c.validity_months) {
    for (const a of ctx.db.all<AssignmentRow>("SELECT * FROM training_assignments WHERE course_id = ? AND completed_at IS NOT NULL", c.id)) {
      ctx.db.update("training_assignments", a.id, { expires_at: expiryFor(a.completed_at!, b.validity_months) });
    }
  }
  audit(ctx, managerId, "training.course_update", "training_courses", c.id, data);
  return updated;
}

export function deleteCourse(ctx: Ctx, managerId: string, id: string) {
  const c = getCourse(ctx, id);
  if (c.builtin) throw badRequest("Built-in courses can only be deactivated");
  const certs = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM training_certificates WHERE course_id = ?", c.id)!.n;
  if (certs) ctx.db.update("training_courses", c.id, { active: false });
  else ctx.db.run("DELETE FROM training_courses WHERE id = ?", c.id);
  audit(ctx, managerId, "training.course_delete", "training_courses", c.id, { deactivated: certs > 0 });
  return { ok: true, deactivated: certs > 0 };
}

/** Full course for managers, with the answers, for preview and editing. */
export function coursePreview(ctx: Ctx, id: string, lang: Lang) {
  const c = getCourse(ctx, id);
  const content = courseContent(c);
  return {
    ...c,
    titleText: pickText(content.title, lang), summaryText: pickText(content.summary, lang),
    lessonsText: content.lessons.map((l) => localizeLesson(l, lang)),
    quizText: content.quiz.map((q) => ({ ...localizeQuestion(q, lang), correct: q.correct, explain: q.explain ? pickText(q.explain, lang) : null })),
  };
}

export function courseList(ctx: Ctx, lang: Lang) {
  const counts = ctx.db.all<{ course_id: string; n: number; done: number }>("SELECT course_id, COUNT(*) AS n, SUM(completed_at IS NOT NULL) AS done FROM training_assignments GROUP BY course_id");
  return listCourses(ctx).map((c) => {
    const content = courseContent(c);
    const n = counts.find((x) => x.course_id === c.id);
    return {
      id: c.id, key: c.key, builtin: c.builtin, kind: c.kind, area: c.area, icon: c.icon, title: pickText(content.title, lang), summary: pickText(content.summary, lang),
      profiles: c.profiles, countries: c.countries, mandatory: c.mandatory, validity_months: c.validity_months, due_days: c.due_days, pass_percent: c.pass_percent,
      enforcement: c.enforcement, requires_signature: c.requires_signature, minutes: c.minutes, active: c.active, lessons: content.lessons.length, questions: content.quiz.length,
      assigned: n?.n ?? 0, completed: n?.done ?? 0,
    };
  });
}
