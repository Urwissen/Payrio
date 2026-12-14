/**
 * Staff training: onboarding rules per area, interactive app tutorials per role, HACCP and the
 * German instruction under § 43 Infektionsschutzgesetz (IfSG), with quizzes, certificates,
 * due dates and refreshers.
 *
 * Course texts are stored in all three UI languages (`LText`); merchant-written courses may use
 * one plain string for every language. This module holds the pure rules (who needs which
 * course, quiz grading, status and expiry); the built-in courses are in training-content.ts.
 */
import type { Lang } from "./i18n.js";
import type { ProfileId } from "./workspaces.js";

/** A text in German, English and Georgian. */
export type LText = Record<Lang, string>;
/** Built-in courses use LText, merchant courses may use a plain string for all languages. */
export type AnyText = LText | Partial<LText> | string;

export const TRAINING_KINDS = ["rules", "haccp", "ifsg", "tutorial", "document", "custom"] as const;
export type TrainingKind = (typeof TRAINING_KINDS)[number];

export const TRAINING_AREAS = ["general", "service", "bar", "kitchen", "retail", "stock", "management", "hygiene", "app"] as const;
export type TrainingArea = (typeof TRAINING_AREAS)[number];

/** What happens when a mandatory course is overdue or expired. */
export const ENFORCEMENTS = ["none", "warn", "block"] as const;
export type Enforcement = (typeof ENFORCEMENTS)[number];

export interface TrainingLesson {
  id: string;
  title: AnyText;
  intro?: AnyText;
  /** The rules of the lesson, one per line. */
  points?: AnyText[];
  dos?: AnyText[];
  donts?: AnyText[];
  tip?: AnyText;
  /** Interactive tutorial step: the screen to open … */
  to?: string;
  /** … and what to try there. */
  tryIt?: AnyText;
}

export interface TrainingQuestion {
  id: string;
  q: AnyText;
  options: AnyText[];
  /** Indexes of the correct options; more than one = multiple choice. */
  correct: number[];
  explain?: AnyText;
}

export interface CourseDef {
  key: string;
  kind: TrainingKind;
  area: TrainingArea;
  icon: string;
  title: LText;
  summary: LText;
  /** Role workspaces the course is for ("*" = everyone). */
  profiles: (ProfileId | "*")[];
  /** Only in these countries (ISO alpha-2); empty = everywhere. */
  countries?: string[];
  mandatory: boolean;
  /** Months until a refresher is due; null = never expires. */
  validityMonths: number | null;
  /** Days after assignment (start of employment) until the course must be done. */
  dueDays: number;
  passPercent: number;
  enforcement: Enforcement;
  /** The employee confirms with a signature (documented instruction). */
  requiresSignature?: boolean;
  /** Minutes the course takes, shown on the card. */
  minutes: number;
  lessons: TrainingLesson[];
  quiz: TrainingQuestion[];
}

/** The text in a language, falling back to English, then German, then any. */
export function pickText(text: AnyText | null | undefined, lang: Lang): string {
  if (text == null) return "";
  if (typeof text === "string") return text;
  return text[lang] ?? text.en ?? text.de ?? Object.values(text).find(Boolean) ?? "";
}

/** A lesson with every text in one language. */
export function localizeLesson(l: TrainingLesson, lang: Lang) {
  return {
    id: l.id,
    title: pickText(l.title, lang),
    intro: l.intro ? pickText(l.intro, lang) : null,
    points: (l.points ?? []).map((p) => pickText(p, lang)),
    dos: (l.dos ?? []).map((p) => pickText(p, lang)),
    donts: (l.donts ?? []).map((p) => pickText(p, lang)),
    tip: l.tip ? pickText(l.tip, lang) : null,
    to: l.to ?? null,
    tryIt: l.tryIt ? pickText(l.tryIt, lang) : null,
  };
}

/** A question for the employee: without the answers. */
export function localizeQuestion(q: TrainingQuestion, lang: Lang) {
  return { id: q.id, q: pickText(q.q, lang), options: q.options.map((o) => pickText(o, lang)), multiple: q.correct.length > 1 };
}

// ---------------------------------------------------------------------------
// Who needs which course
// ---------------------------------------------------------------------------

export function courseApplies(course: { profiles: string[]; countries?: string[] | null; active?: boolean }, profile: string, country?: string | null): boolean {
  if (course.active === false) return false;
  const countries = course.countries ?? [];
  if (countries.length && !countries.includes((country ?? "").toUpperCase().slice(0, 2))) return false;
  return course.profiles.includes("*") || course.profiles.includes(profile);
}

// ---------------------------------------------------------------------------
// Quiz
// ---------------------------------------------------------------------------

export interface QuizResult {
  correct: number;
  total: number;
  percent: number;
  passed: boolean;
  /** Per question: answered right? */
  results: { id: string; ok: boolean }[];
}

const sameSet = (a: number[], b: number[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

/**
 * Grades a quiz. `answers` maps question id to the chosen option indexes. A multiple-choice
 * question counts only if exactly the right options are chosen. A course without questions
 * is passed.
 */
export function gradeQuiz(quiz: TrainingQuestion[], answers: Record<string, number[]>, passPercent: number): QuizResult {
  const results = quiz.map((q) => ({ id: q.id, ok: sameSet(answers[q.id] ?? [], q.correct) }));
  const correct = results.filter((r) => r.ok).length;
  const percent = quiz.length ? Math.round((correct / quiz.length) * 100) : 100;
  return { correct, total: quiz.length, percent, passed: percent >= passPercent, results };
}

// ---------------------------------------------------------------------------
// Status, due dates and expiry
// ---------------------------------------------------------------------------

export const ASSIGNMENT_STATES = ["open", "in_progress", "overdue", "done", "expiring", "expired", "exempt"] as const;
export type AssignmentState = (typeof ASSIGNMENT_STATES)[number];

export interface AssignmentLike {
  due_at: string | null;
  started_at?: string | null;
  completed_at: string | null;
  expires_at: string | null;
  exempt_until?: string | null;
}

/** Adds calendar months; the 31st becomes the last day of a shorter month. */
export function addMonths(iso: string, months: number): string {
  const d = new Date(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString();
}

export const addDaysIso = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86_400_000).toISOString();

/** When a certificate from `completedAt` runs out (null = never). */
export const expiryFor = (completedAt: string, validityMonths: number | null | undefined) => (validityMonths ? addMonths(completedAt, validityMonths) : null);

/**
 * The state of an assignment at `now`:
 *  - done / expiring (refresher due within `expiringDays`) / expired
 *  - open / in_progress before the due date, overdue after it
 *  - exempt while a manager's exemption runs (only for missing or expired training)
 */
export function assignmentState(a: AssignmentLike, now: Date = new Date(), expiringDays = 30): AssignmentState {
  const t = now.getTime();
  if (a.completed_at) {
    if (!a.expires_at) return "done";
    const exp = Date.parse(a.expires_at);
    if (exp <= t) return a.exempt_until && Date.parse(a.exempt_until) > t ? "exempt" : "expired";
    return exp - t <= expiringDays * 86_400_000 ? "expiring" : "done";
  }
  if (a.exempt_until && Date.parse(a.exempt_until) > t) return "exempt";
  if (a.due_at && Date.parse(a.due_at) <= t) return "overdue";
  return a.started_at ? "in_progress" : "open";
}

/** A valid certificate: done or not yet expired. */
export const isCompliant = (s: AssignmentState) => s === "done" || s === "expiring";
/** Missing or run out: the course needs to be done (again). */
export const isLapsed = (s: AssignmentState) => s === "overdue" || s === "expired";

/** Share of compliant assignments in percent (100 when nothing is required). */
export function compliancePercent(states: AssignmentState[]): number {
  if (!states.length) return 100;
  return Math.floor((states.filter(isCompliant).length / states.length) * 1000) / 10;
}

/** Whether a reminder is due: first one `daysBefore` the due date, then every `intervalDays`. */
export function trainingReminderDue(a: AssignmentLike & { last_reminder_at?: string | null }, now: Date, daysBefore: number, intervalDays: number): boolean {
  const s = assignmentState(a, now, daysBefore);
  const target = a.completed_at ? a.expires_at : a.due_at;
  if (s === "done" || s === "exempt" || !target) return false;
  if ((s === "open" || s === "in_progress") && Date.parse(target) - now.getTime() > daysBefore * 86_400_000) return false;
  if (!a.last_reminder_at) return true;
  return now.getTime() - Date.parse(a.last_reminder_at) >= intervalDays * 86_400_000 - 60_000;
}

/** Certificate number like TR-2026-00042. */
export const certificateNumber = (seq: number, issuedAt: string) => `TR-${issuedAt.slice(0, 4)}-${String(seq).padStart(5, "0")}`;

/** Lesson progress in percent. */
export const lessonProgress = (done: string[], lessons: { id: string }[]) => (lessons.length ? Math.round((lessons.filter((l) => done.includes(l.id)).length / lessons.length) * 100) : 100);
