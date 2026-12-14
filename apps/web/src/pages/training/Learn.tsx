import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { api, openHtml } from "../../api";
import { SignaturePad } from "../../components/capture";
import { Empty, useToast } from "../../components/ui";
import { date } from "../../format";
import { useApi, useRealtime } from "../../hooks";
import { t } from "../../i18n";
import { useSession } from "../../session";

/**
 * Learning in the team app (mobile first): my courses with due dates, the course player
 * (lessons as cards, then the quiz one question per screen, signature, result and certificate)
 * and the interactive tutorial coach that walks through the real screens of the app.
 */

export type TrainingState = "open" | "in_progress" | "overdue" | "done" | "expiring" | "expired" | "exempt";

export const STATE_LABEL: Record<TrainingState, [string, string]> = {
  open: ["Open", ""],
  in_progress: ["In progress", "blue"],
  overdue: ["Overdue", "red"],
  done: ["Valid", "green"],
  expiring: ["Expiring soon", "amber"],
  expired: ["Expired", "red"],
  exempt: ["Exempt", "blue"],
};

export function StateBadge({ state }: { state: TrainingState }) {
  const [label, color] = STATE_LABEL[state] ?? [state, ""];
  return <span className={`badge ${color}`}>{t(label)}</span>;
}

interface MyItem {
  assignmentId: string;
  courseId: string;
  key: string | null;
  kind: string;
  icon: string | null;
  title: string;
  summary: string;
  mandatory: boolean;
  enforcement: string;
  minutes: number;
  state: TrainingState;
  dueAt: string | null;
  completedAt: string | null;
  expiresAt: string | null;
  progress: number;
  certificateId: string | null;
}

interface MyTrainingData {
  items: MyItem[];
  summary: { open: number; lapsed: number; blocked: boolean; compliance: number; haccp: { state: TrainingState; expiresAt: string | null; dueAt: string | null } | null };
  certificates: { id: string; number: string; course_title: string; issued_at: string; expires_at: string | null; source: string; revoked_at: string | null }[];
}

const when = (i: MyItem) =>
  i.state === "done" || i.state === "expiring" || i.state === "expired"
    ? i.expiresAt ? t("valid until {date}", { date: date(i.expiresAt) }) : t("no expiry")
    : i.dueAt ? t("due {date}", { date: date(i.dueAt) }) : "";

/** My courses: what is due, tutorials, and completed courses with certificates. */
export function MyTraining({ embedded }: { embedded?: boolean }) {
  const nav = useNavigate();
  const { employee } = useSession();
  const { fail } = useToast();
  const { data, reload } = useApi<MyTrainingData>("/api/training/me");
  useRealtime((e) => {
    if (e.type === "training.due" && e.employeeId === employee?.id) void reload();
  });
  if (!data) return <p className="muted">{t("Loading…")}</p>;
  const due = data.items.filter((i) => i.kind !== "tutorial" && !["done", "expiring"].includes(i.state));
  const expiring = data.items.filter((i) => i.state === "expiring");
  const tutorials = data.items.filter((i) => i.kind === "tutorial" && !i.completedAt);
  const done = data.items.filter((i) => (i.state === "done" || i.state === "expiring") && i.kind !== "tutorial");
  const card = (i: MyItem) => (
    <button key={i.courseId} className="list-card learn-card" onClick={() => nav(`/learn/${i.courseId}`)}>
      <span className="learn-ico" aria-hidden>{i.icon ?? "📘"}</span>
      <span className="stack" style={{ gap: 3, flex: 1, alignItems: "flex-start", textAlign: "left" }}>
        <strong>{i.title}</strong>
        <span className="small muted">{i.summary}</span>
        <span className="row small">
          <StateBadge state={i.state} />
          {i.mandatory && <span className="badge">{t("Mandatory")}</span>}
          {i.enforcement === "block" && i.mandatory && <span className="badge red">{t("Required to work")}</span>}
          <span className="muted">{when(i)}{i.minutes ? ` · ${t("{n} min", { n: i.minutes })}` : ""}</span>
        </span>
        {i.progress > 0 && i.progress < 100 && <span className="progress" style={{ width: "100%" }}><span style={{ width: `${i.progress}%` }} /></span>}
      </span>
      <span aria-hidden>›</span>
    </button>
  );
  return (
    <div className={embedded ? "" : "learn-page"}>
      {!embedded && <div className="topbar"><h1 style={{ margin: 0 }}>🎓 {t("My training")}</h1></div>}
      {data.summary.blocked && (
        <div className="team-card learn-alert">
          <strong>🔒 {t("Check-in is blocked until your mandatory training is done.")}</strong>
          <div className="small">{t("It only takes a few minutes. Start with the course marked red.")}</div>
        </div>
      )}
      <div className="team-card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div>
            <div className="small muted">{t("Mandatory training")}</div>
            <div style={{ fontSize: "1.8rem", fontWeight: 800 }}>{Math.round(data.summary.compliance)} %</div>
          </div>
          {data.summary.haccp && (
            <div style={{ textAlign: "right" }}>
              <div className="small muted">HACCP</div>
              <StateBadge state={data.summary.haccp.state} />
              <div className="small muted">{data.summary.haccp.expiresAt ? t("valid until {date}", { date: date(data.summary.haccp.expiresAt) }) : data.summary.haccp.dueAt ? t("due {date}", { date: date(data.summary.haccp.dueAt) }) : ""}</div>
            </div>
          )}
        </div>
        <div className={`progress ${data.summary.compliance < 100 ? "warn" : ""}`} style={{ marginTop: "0.5rem" }}><span style={{ width: `${data.summary.compliance}%` }} /></div>
      </div>
      {due.length > 0 && <><h2>{t("To do")}</h2><div className="stack">{due.map(card)}</div></>}
      {expiring.length > 0 && <><h2>{t("Refresh soon")}</h2><div className="stack">{expiring.map(card)}</div></>}
      {tutorials.length > 0 && <><h2>{t("App tutorials")}</h2><p className="small muted">{t("Interactive tours through the screens you use. Try things out in training mode.")}</p><div className="stack">{tutorials.map(card)}</div></>}
      {!due.length && !tutorials.length && !expiring.length && <Empty text={t("All done. Great job!")} />}
      {done.length > 0 && (
        <>
          <h2>{t("Completed")}</h2>
          <div className="stack">{done.map(card)}</div>
        </>
      )}
      {data.certificates.length > 0 && (
        <>
          <h2>{t("My certificates")}</h2>
          <div className="stack">
            {data.certificates.map((c) => (
              <button key={c.id} className="list-card" onClick={() => openHtml(`/api/training/certificates/${c.id}/html`).catch(fail)}>
                <span className="stack" style={{ gap: 2, alignItems: "flex-start", textAlign: "left" }}>
                  <strong>📜 {c.course_title}</strong>
                  <span className="small muted">{c.number} · {date(c.issued_at)}{c.expires_at ? ` – ${date(c.expires_at)}` : ""}</span>
                </span>
                {c.revoked_at ? <span className="badge red">{t("Revoked")}</span> : <span className="btn small">{t("Show")}</span>}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Course player
// ---------------------------------------------------------------------------

interface Lesson { id: string; title: string; intro: string | null; points: string[]; dos: string[]; donts: string[]; tip: string | null; to: string | null; tryIt: string | null }
interface Question { id: string; q: string; options: string[]; multiple: boolean }
interface CourseData {
  id: string; key: string | null; kind: string; icon: string | null; title: string; summary: string; minutes: number; mandatory: boolean; passPercent: number; requiresSignature: boolean; validityMonths: number | null;
  lessons: Lesson[]; quiz: Question[];
  assignment: { id: string; state: TrainingState; progress: string[]; dueAt: string | null; completedAt: string | null; expiresAt: string | null; certificateId: string | null; attempts: number; bestPercent: number | null } | null;
}
interface QuizResultData { correct: number; total: number; percent: number; passed: boolean; passPercent: number; feedback: { id: string; ok: boolean; explain: string | null; correct?: number[] }[]; certificate: { id: string; number: string } | null }

type Phase = { kind: "intro" } | { kind: "lesson"; index: number } | { kind: "quiz"; index: number } | { kind: "sign" } | { kind: "result"; result: QuizResultData } | { kind: "finished" };

/** Random order of the answers per attempt (the server grades by the original index). */
const shuffled = (n: number) => {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

export function CoursePlayer() {
  const { id } = useParams();
  const nav = useNavigate();
  const { notify, fail } = useToast();
  const { data: course, reload } = useApi<CourseData>(`/api/training/courses/${id}/learn`, [id]);
  const [phase, setPhase] = useState<Phase>({ kind: "intro" });
  const [answers, setAnswers] = useState<Record<string, number[]>>({});
  const [order, setOrder] = useState<Record<string, number[]>>({});
  const [signature, setSignature] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (course) setOrder(Object.fromEntries(course.quiz.map((q) => [q.id, shuffled(q.options.length)])));
  }, [course?.id]);
  // every lesson, the quiz and the result start at the top of the page
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [phase]);
  if (!course) return <div className="learn-page"><p className="muted">{t("Loading…")}</p></div>;
  const done = new Set(course.assignment?.progress ?? []);
  const isTutorial = course.kind === "tutorial";
  const isDocument = course.kind === "document";

  const markRead = async (lesson: Lesson) => {
    if (done.has(lesson.id)) return null;
    const r = await api.post<{ completed: boolean }>(`/api/training/courses/${course.id}/lessons/${lesson.id}/done`);
    done.add(lesson.id);
    return r;
  };
  const next = async (index: number) => {
    try {
      setBusy(true);
      const r = await markRead(course.lessons[index]);
      if (index + 1 < course.lessons.length) setPhase({ kind: "lesson", index: index + 1 });
      else if (course.quiz.length) setPhase({ kind: "quiz", index: 0 });
      else if (course.requiresSignature) setPhase({ kind: "sign" });
      else {
        if (r?.completed) notify(t("Course completed"));
        reload();
        setPhase({ kind: "finished" });
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const submit = async () => {
    try {
      setBusy(true);
      const result = await api.post<QuizResultData>(`/api/training/courses/${course.id}/quiz`, { answers, signature });
      setPhase({ kind: "result", result });
      reload();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const restart = () => {
    setAnswers({});
    setOrder(Object.fromEntries(course.quiz.map((q) => [q.id, shuffled(q.options.length)])));
    setPhase({ kind: "quiz", index: 0 });
  };
  const steps = course.lessons.length + (course.quiz.length ? 1 : 0);
  const at = phase.kind === "lesson" ? phase.index : phase.kind === "quiz" || phase.kind === "sign" ? course.lessons.length : phase.kind === "intro" ? -1 : steps;

  return (
    <div className="learn-page">
      <div className="row" style={{ justifyContent: "space-between", marginBottom: "0.5rem" }}>
        <button className="btn ghost" onClick={() => (phase.kind === "intro" || phase.kind === "finished" || phase.kind === "result" ? nav(-1) : setPhase({ kind: "intro" }))}>‹ {t("Back")}</button>
        {phase.kind !== "intro" && steps > 0 && <span className="small muted">{Math.min(at + 1, steps)} / {steps}</span>}
      </div>
      {phase.kind !== "intro" && steps > 0 && <div className="progress" style={{ marginBottom: "0.8rem" }}><span style={{ width: `${(Math.min(at, steps) / steps) * 100}%` }} /></div>}

      {phase.kind === "intro" && (
        <div className="team-card learn-lesson">
          <div className="learn-hero" aria-hidden>{course.icon ?? "📘"}</div>
          <h1 style={{ marginTop: 0 }}>{course.title}</h1>
          <p>{course.summary}</p>
          <div className="row small muted">
            {course.minutes > 0 && <span>⏱ {t("{n} min", { n: course.minutes })}</span>}
            {course.lessons.length > 0 && <span>📖 {t("{n} lessons", { n: course.lessons.length })}</span>}
            {course.quiz.length > 0 && <span>❓ {t("{n} questions, pass from {p} %", { n: course.quiz.length, p: course.passPercent })}</span>}
            {course.validityMonths && <span>🔁 {t("Refresh every {n} months", { n: course.validityMonths })}</span>}
          </div>
          {course.assignment && <div className="row" style={{ marginTop: "0.6rem" }}><StateBadge state={course.assignment.state} />{course.assignment.expiresAt && <span className="small muted">{t("valid until {date}", { date: date(course.assignment.expiresAt) })}</span>}{!course.assignment.completedAt && course.assignment.dueAt && <span className="small muted">{t("due {date}", { date: date(course.assignment.dueAt) })}</span>}</div>}
          {isDocument ? (
            <p className="learn-tip">📄 {t("This proof is recorded by your manager. Bring your certificate from the health authority (not older than three months) to your manager.")}</p>
          ) : (
            <div className="stack" style={{ marginTop: "1rem" }}>
              {isTutorial && <button className="btn primary big-action" onClick={() => startTour(course, nav)}>▶ {t("Start interactive tour")}</button>}
              <button className={`btn ${isTutorial ? "" : "primary"} big-action`} onClick={() => {
                const unread = course.lessons.findIndex((l) => !done.has(l.id));
                setPhase(unread >= 0 ? { kind: "lesson", index: unread } : course.quiz.length && !isTutorial ? { kind: "quiz", index: 0 } : { kind: "lesson", index: 0 });
              }}>
                {isTutorial ? `📖 ${t("Read the steps")}` : done.size ? `▶ ${t("Continue")}` : `▶ ${t("Start course")}`}
              </button>
              {course.assignment?.certificateId && <button className="btn" onClick={() => openHtml(`/api/training/certificates/${course.assignment!.certificateId}/html`).catch(fail)}>📜 {t("Show certificate")}</button>}
            </div>
          )}
        </div>
      )}

      {phase.kind === "lesson" && (() => {
        const l = course.lessons[phase.index];
        return (
          <div className="team-card learn-lesson">
            <h2 style={{ marginTop: 0 }}>{l.title}</h2>
            {l.intro && <p>{l.intro}</p>}
            {l.points.length > 0 && <ul className="learn-points">{l.points.map((p, i) => <li key={i}>{p}</li>)}</ul>}
            {l.dos.length > 0 && <ul className="learn-dos">{l.dos.map((p, i) => <li key={i}>✅ {p}</li>)}</ul>}
            {l.donts.length > 0 && <ul className="learn-donts">{l.donts.map((p, i) => <li key={i}>⛔ {p}</li>)}</ul>}
            {l.tip && <p className="learn-tip">💡 {l.tip}</p>}
            {l.to && (
              <div className="learn-try">
                <div className="small"><strong>👉 {t("Try it")}:</strong> {l.tryIt}</div>
                <button className="btn" onClick={() => startTour({ ...course, lessons: course.lessons.slice(phase.index) }, nav)}>{t("Open the screen")} →</button>
              </div>
            )}
            <div className="row" style={{ marginTop: "1rem", justifyContent: "space-between" }}>
              <button className="btn" disabled={phase.index === 0} onClick={() => setPhase({ kind: "lesson", index: phase.index - 1 })}>‹ {t("Previous")}</button>
              <button className="btn primary big" disabled={busy} onClick={() => next(phase.index)}>{phase.index + 1 < course.lessons.length ? `${t("Understood, next")} ›` : course.quiz.length ? `${t("To the quiz")} ›` : `${t("Finish")} ✓`}</button>
            </div>
          </div>
        );
      })()}

      {phase.kind === "quiz" && (() => {
        const q = course.quiz[phase.index];
        const chosen = answers[q.id] ?? [];
        const toggle = (i: number) => setAnswers({ ...answers, [q.id]: q.multiple ? (chosen.includes(i) ? chosen.filter((x) => x !== i) : [...chosen, i]) : [i] });
        const last = phase.index + 1 === course.quiz.length;
        return (
          <div className="team-card learn-lesson">
            <div className="small muted">{t("Question {n} of {total}", { n: phase.index + 1, total: course.quiz.length })}{q.multiple ? ` · ${t("several answers")}` : ""}</div>
            <h2>{q.q}</h2>
            <div className="stack">
              {(order[q.id] ?? q.options.map((_, i) => i)).map((i) => (
                <button key={i} className={`btn quiz-option ${chosen.includes(i) ? "primary" : ""}`} onClick={() => toggle(i)}>
                  <span aria-hidden>{q.multiple ? (chosen.includes(i) ? "☑" : "☐") : chosen.includes(i) ? "◉" : "○"}</span> {q.options[i]}
                </button>
              ))}
            </div>
            <div className="row" style={{ marginTop: "1rem", justifyContent: "space-between" }}>
              <button className="btn" disabled={phase.index === 0} onClick={() => setPhase({ kind: "quiz", index: phase.index - 1 })}>‹ {t("Previous")}</button>
              <button className="btn primary big" disabled={!chosen.length || busy} onClick={() => (last ? (course.requiresSignature ? setPhase({ kind: "sign" }) : submit()) : setPhase({ kind: "quiz", index: phase.index + 1 }))}>
                {last ? (course.requiresSignature ? `${t("Next")} ›` : t("Submit answers")) : `${t("Next")} ›`}
              </button>
            </div>
          </div>
        );
      })()}

      {phase.kind === "sign" && (
        <div className="team-card learn-lesson">
          <h2 style={{ marginTop: 0 }}>✍️ {t("Confirm the instruction")}</h2>
          <p className="small">{t("With your signature you confirm that you were instructed about the bans on working with food and your duty to report, that you understood it, and that you know of no reasons that prevent you from working with food.")}</p>
          <SignaturePad value={signature} onChange={setSignature} label={t("Your signature")} />
          <button className="btn primary big-action" style={{ marginTop: "1rem" }} disabled={!signature || busy} onClick={() => (course.quiz.length ? submit() : next(course.lessons.length - 1))}>{t("Sign and submit")}</button>
        </div>
      )}

      {phase.kind === "result" && (
        <div className="team-card learn-lesson">
          <div className="learn-hero" aria-hidden>{phase.result.passed ? "🎉" : "📚"}</div>
          <h1 style={{ marginTop: 0 }}>{phase.result.passed ? t("Passed!") : t("Not passed yet")}</h1>
          <p>{t("{correct} of {total} correct ({percent} %). Needed: {pass} %.", { correct: phase.result.correct, total: phase.result.total, percent: phase.result.percent, pass: phase.result.passPercent })}</p>
          <div className="stack">
            {phase.result.feedback.map((f, i) => (
              <div key={f.id} className={`quiz-feedback ${f.ok ? "ok" : "wrong"}`}>
                <div><strong>{f.ok ? "✓" : "✗"} {course.quiz[i]?.q}</strong></div>
                {f.correct && !f.ok && <div className="small">{t("Correct")}: {f.correct.map((c) => course.quiz[i].options[c]).join(", ")}</div>}
                {f.explain && !f.ok && <div className="small muted">{f.explain}</div>}
              </div>
            ))}
          </div>
          <div className="stack" style={{ marginTop: "1rem" }}>
            {phase.result.certificate && <button className="btn primary big-action" onClick={() => openHtml(`/api/training/certificates/${phase.result.certificate!.id}/html`).catch(fail)}>📜 {t("Show certificate")}</button>}
            {!phase.result.passed && <button className="btn primary big-action" onClick={() => setPhase({ kind: "lesson", index: 0 })}>📖 {t("Read again")}</button>}
            {!phase.result.passed && <button className="btn big-action" onClick={restart}>🔁 {t("Try again")}</button>}
            <Link className="btn" to="/learn">{t("Back to my training")}</Link>
          </div>
        </div>
      )}

      {phase.kind === "finished" && (
        <div className="team-card learn-lesson">
          <div className="learn-hero" aria-hidden>✅</div>
          <h1 style={{ marginTop: 0 }}>{t("Course completed")}</h1>
          {course.assignment?.certificateId && <button className="btn primary big-action" onClick={() => openHtml(`/api/training/certificates/${course.assignment!.certificateId}/html`).catch(fail)}>📜 {t("Show certificate")}</button>}
          <Link className="btn big-action" style={{ marginTop: "0.5rem" }} to="/learn">{t("Back to my training")}</Link>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Interactive tutorial coach
// ---------------------------------------------------------------------------

const COACH_KEY = "payrio.coach";
interface CoachState { courseId: string; title: string; steps: { id: string; title: string; intro: string | null; tryIt: string | null; to: string }[]; index: number }
const readCoach = (): CoachState | null => {
  try {
    return JSON.parse(localStorage.getItem(COACH_KEY) ?? "null");
  } catch {
    return null;
  }
};
const writeCoach = (s: CoachState | null) => {
  if (s) localStorage.setItem(COACH_KEY, JSON.stringify(s));
  else localStorage.removeItem(COACH_KEY);
  window.dispatchEvent(new Event("payrio:coach"));
};

/** Starts a guided tour through the screens of a tutorial (or the steps of a lesson that has a screen). */
export function startTour(course: { id: string; title: string; lessons: Lesson[] }, nav: (to: string) => void) {
  const steps = course.lessons.filter((l) => l.to).map((l) => ({ id: l.id, title: l.title, intro: l.intro, tryIt: l.tryIt, to: l.to! }));
  if (!steps.length) return;
  writeCoach({ courseId: course.id, title: course.title, steps, index: 0 });
  nav(steps[0].to);
}

/**
 * Floating coach card shown on top of every screen while a tour runs: what this screen is for,
 * what to try, and "Next" (marks the step as done and opens the next screen).
 */
export function TutorialCoach() {
  const nav = useNavigate();
  const loc = useLocation();
  const { employee } = useSession();
  const { notify, fail } = useToast();
  const [state, setState] = useState<CoachState | null>(readCoach);
  const [small, setSmall] = useState(false);
  useEffect(() => {
    const on = () => setState(readCoach());
    window.addEventListener("payrio:coach", on);
    return () => window.removeEventListener("payrio:coach", on);
  }, []);
  if (!state || !employee) return null;
  const s = state.steps[state.index];
  if (!s) return null;
  const here = loc.pathname === s.to || loc.pathname.startsWith(`${s.to}/`);
  const advance = async () => {
    try {
      await api.post(`/api/training/courses/${state.courseId}/lessons/${s.id}/done`);
      if (state.index + 1 < state.steps.length) {
        const nextState = { ...state, index: state.index + 1 };
        writeCoach(nextState);
        nav(nextState.steps[nextState.index].to);
      } else {
        writeCoach(null);
        notify(t("Tour finished. Well done!"));
        nav(`/learn/${state.courseId}`);
      }
    } catch (e) {
      fail(e);
    }
  };
  return (
    <div className={`coach ${small ? "small" : ""}`} role="dialog" aria-label={state.title}>
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "nowrap" }}>
        <button className="btn ghost small" onClick={() => setSmall(!small)} aria-label={t("Minimise")}>{small ? "🎓" : "▾"}</button>
        <span className="small muted" style={{ flex: 1 }}>{state.title} · {t("Step {n} of {total}", { n: state.index + 1, total: state.steps.length })}</span>
        <button className="btn ghost small" onClick={() => writeCoach(null)} aria-label={t("End tour")}>✕</button>
      </div>
      {!small && (
        <>
          <strong>{s.title}</strong>
          {s.intro && <div className="small">{s.intro}</div>}
          {s.tryIt && <div className="small coach-try">👉 {s.tryIt}</div>}
          <div className="row" style={{ justifyContent: "flex-end", marginTop: "0.4rem" }}>
            {!here && <button className="btn" onClick={() => nav(s.to)}>{t("Go to the screen")}</button>}
            <button className="btn primary" onClick={advance}>{state.index + 1 < state.steps.length ? `${t("Done, next")} ›` : `${t("Finish")} ✓`}</button>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Public certificate check
// ---------------------------------------------------------------------------

export function VerifyCertificate() {
  const { code } = useParams();
  const { data, error } = useApi<any>(`/api/public/training/verify/${code}`, [code]);
  return (
    <div className="login-screen">
      <div className="login-card" style={{ textAlign: "center" }}>
        <div style={{ fontWeight: 800, fontSize: "1.4rem" }}>Pay<span style={{ color: "var(--accent)" }}>rio</span> · {t("Certificate check")}</div>
        {error && <p>❌ {t("Certificate not found")}</p>}
        {data && (
          <>
            <div style={{ fontSize: "3rem" }}>{data.valid ? "✅" : "⚠️"}</div>
            <h2>{data.valid ? t("Valid certificate") : data.revoked ? t("Certificate revoked") : t("Certificate expired")}</h2>
            <p><strong>{data.employee}</strong><br />{data.course}</p>
            <p className="small muted">{data.number} · {date(data.issuedAt)}{data.expiresAt ? ` – ${date(data.expiresAt)}` : ""}</p>
          </>
        )}
      </div>
    </div>
  );
}
