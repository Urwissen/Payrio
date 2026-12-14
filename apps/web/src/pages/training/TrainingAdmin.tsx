import { useMemo, useState } from "react";
import { api, download, openHtml } from "../../api";
import { Empty, Field, Kpi, Modal, useToast } from "../../components/ui";
import { shrinkImage } from "../team/Checklist";
import { date, today } from "../../format";
import { useApi } from "../../hooks";
import { t } from "../../i18n";
import { StateBadge, TrainingState } from "./Learn";

/**
 * Training dashboard for managers: HACCP and IfSG quota towards 100 % of the staff, who is missing
 * which mandatory course, overdue/expiring certificates, blocked staff, reminders, exemptions,
 * external proof (health authority certificate), course settings and custom courses.
 */

const PROFILES = ["owner", "manager", "server", "bartender", "kitchen", "cashier", "stock", "accountant"] as const;
const PROFILE_LABEL: Record<string, string> = { owner: "Owner", manager: "Manager", server: "Service", bartender: "Bar", kitchen: "Kitchen", cashier: "Cashier", stock: "Stock & purchasing", accountant: "Accountant" };
const AREAS = ["general", "service", "bar", "kitchen", "retail", "stock", "management", "hygiene", "app"] as const;
const AREA_LABEL: Record<string, string> = { general: "General", service: "Service", bar: "Bar", kitchen: "Kitchen", retail: "Shop & till", stock: "Stock", management: "Management", hygiene: "Hygiene", app: "App" };
const ENFORCEMENT_LABEL: Record<string, string> = { none: "No consequence", warn: "Flag only", block: "Block check-in" };

const CELL: Record<TrainingState, [string, string]> = {
  done: ["✓", "green"], expiring: ["⏳", "amber"], expired: ["✗", "red"], overdue: ["!", "red"], open: ["•", ""], in_progress: ["◐", "blue"], exempt: ["⏸", "blue"],
};

type Tab = "overview" | "courses" | "settings";

export function TrainingAdmin() {
  const [tab, setTab] = useState<Tab>("overview");
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>🎓 {t("Training & HACCP")}</h1>
        <div className="row">
          {(["overview", "courses", "settings"] as Tab[]).map((k) => (
            <button key={k} className={`btn ${tab === k ? "primary" : ""}`} onClick={() => setTab(k)}>{t(k === "overview" ? "Overview" : k === "courses" ? "Courses" : "Settings")}</button>
          ))}
        </div>
      </div>
      {tab === "overview" && <Overview />}
      {tab === "courses" && <Courses />}
      {tab === "settings" && <SettingsTab />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

function Quota({ label, q, hint }: { label: string; q: { required: number; compliant: number; percent: number }; hint: string }) {
  return (
    <div className="panel kpi">
      <span className="label">{label}</span>
      <span className="value" style={{ color: q.percent >= 100 ? "var(--success)" : q.percent >= 80 ? "var(--warning)" : "var(--danger)" }}>{q.percent} %</span>
      <div className={`progress ${q.percent < 100 ? "warn" : ""}`}><span style={{ width: `${q.percent}%` }} /></div>
      <span className="small muted">{t("{n} of {total} employees", { n: q.compliant, total: q.required })} · {hint}</span>
    </div>
  );
}

function Overview() {
  const { notify, fail } = useToast();
  const { data: locations } = useApi<{ id: string; name: string }[]>("/api/locations");
  const [locationId, setLocationId] = useState("");
  const [problems, setProblems] = useState(false);
  const { data, reload } = useApi<any>(`/api/training/overview${locationId ? `?location_id=${locationId}` : ""}`, [locationId]);
  const [cell, setCell] = useState<{ employee: any; course: any; cell: any } | null>(null);
  const [person, setPerson] = useState<string | null>(null);
  if (!data) return <p className="muted">{t("Loading…")}</p>;
  const rows = (data.employees as any[]).filter((e) => !problems || e.flagged || Object.values(e.cells).some((c: any) => c.state !== "done"));
  const remindAll = () => api.post<{ sent: number }>("/api/training/remind", {}).then((r) => notify(t("{n} reminders sent", { n: r.sent }))).then(reload).catch(fail);
  return (
    <>
      <section className="grid cols-4">
        <Quota label={t("HACCP basic training")} q={data.kpis.haccp} hint={t("Goal: 100 %")} />
        {data.country === "DE" && <Quota label={t("§ 43 IfSG (certificate + instruction)")} q={data.kpis.ifsg} hint={t("Refresh every {n} months", { n: data.courses.find((c: any) => c.key === "ifsg-43")?.validityMonths ?? 6 })} />}
        <Kpi label={t("All mandatory training")} value={`${data.kpis.overall} %`} hint={t("{n} employees", { n: data.kpis.employees })} />
        <Kpi label={t("Blocked at check-in")} value={<span style={{ color: data.kpis.blocked ? "var(--danger)" : undefined }}>🔒 {data.kpis.blocked}</span>} hint={t("{n} flagged", { n: data.kpis.flagged })} />
        <Kpi label={t("Overdue")} value={data.kpis.overdue} hint={t("{n} expired", { n: data.kpis.expired })} />
        <Kpi label={t("Expiring within 30 days")} value={data.kpis.expiring} hint={t("{n} exempt", { n: data.kpis.exempt })} />
      </section>
      <div className="row" style={{ margin: "1rem 0" }}>
        {(locations?.length ?? 0) > 1 && (
          <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            <option value="">{t("All locations")}</option>
            {locations!.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        )}
        <label className="row small"><input type="checkbox" checked={problems} onChange={(e) => setProblems(e.target.checked)} /> {t("Only employees with open training")}</label>
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={remindAll}>🔔 {t("Remind everyone with open training")}</button>
        <button className="btn" onClick={() => download("/api/training/export.csv", "training-records.csv").catch(fail)}>⬇ {t("Evidence (CSV)")}</button>
      </div>
      <div className="panel" style={{ overflowX: "auto" }}>
        <table className="data training-matrix">
          <thead>
            <tr>
              <th className="sticky">{t("Employee")}</th>
              {data.courses.map((c: any) => <th key={c.id} title={c.title}><span aria-hidden>{c.icon}</span><div className="small">{c.title}</div><div className="small muted">{c.percent} %</div></th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((e: any) => (
              <tr key={e.id}>
                <td className="sticky">
                  <button className="btn ghost small" style={{ padding: 0, justifyContent: "flex-start" }} onClick={() => setPerson(e.id)}>
                    {e.blocked ? "🔒 " : e.flagged ? "⚠️ " : ""}<strong>{e.name}</strong>
                  </button>
                  <div className="small muted">{e.role} · {e.compliance} %</div>
                </td>
                {data.courses.map((c: any) => {
                  const x = e.cells[c.id];
                  if (!x) return <td key={c.id} className="muted">–</td>;
                  const [sym, color] = CELL[x.state as TrainingState];
                  return (
                    <td key={c.id}>
                      <button className={`badge ${color} matrix-cell`} onClick={() => setCell({ employee: e, course: c, cell: x })} title={t(x.state)}>
                        {sym} {x.state === "done" || x.state === "expiring" || x.state === "expired" ? (x.expiresAt ? date(x.expiresAt) : t("no expiry")) : x.dueAt ? date(x.dueAt) : ""}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <Empty text={t("Everyone is up to date.")} />}
      </div>
      <p className="small muted">✓ {t("valid")} · ⏳ {t("expiring soon")} · ! {t("overdue")} · ✗ {t("expired")} · ◐ {t("in progress")} · • {t("open")} · ⏸ {t("exempt")} · 🔒 {t("check-in blocked")}</p>
      {cell && <CellDialog {...cell} onClose={() => setCell(null)} onChanged={() => { setCell(null); reload(); }} />}
      {person && <EmployeeDialog id={person} onClose={() => { setPerson(null); reload(); }} />}
    </>
  );
}

function PhotoInput({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  return (
    <label className="btn">
      📷 {value ? t("Photo added") : t("Photo of the certificate")}
      <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        const r = new FileReader();
        r.onload = () => void shrinkImage(String(r.result), 1400).then(onChange);
        r.readAsDataURL(f);
      }} />
    </label>
  );
}

function CellDialog({ employee, course, cell, onClose, onChanged }: { employee: any; course: any; cell: any; onClose: () => void; onChanged: () => void }) {
  const { notify, fail } = useToast();
  const [mode, setMode] = useState<"" | "record" | "exempt">(course.kind === "document" && !cell.completedAt ? "record" : "");
  const [issuedAt, setIssuedAt] = useState(today());
  const [issuer, setIssuer] = useState(course.kind === "document" ? "Gesundheitsamt " : "");
  const [note, setNote] = useState("");
  const [doc, setDoc] = useState<string | null>(null);
  const [until, setUntil] = useState(new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10));
  const [reason, setReason] = useState("");
  const act = (p: Promise<any>, msg: string) => p.then((r) => {
    notify(t(msg));
    if (r?.warnings?.includes("older_than_3_months")) notify(t("Note: the certificate was older than three months when the employee started."));
    onChanged();
  }).catch(fail);
  return (
    <Modal title={`${course.icon ?? ""} ${course.title}`} onClose={onClose}>
      <div className="stack">
        <div className="row" style={{ justifyContent: "space-between" }}><strong>{employee.name}</strong><StateBadge state={cell.state} /></div>
        <div className="small muted">
          {cell.completedAt && <>{t("Completed")}: {date(cell.completedAt)} · </>}
          {cell.expiresAt ? <>{t("Valid until")}: {date(cell.expiresAt)}</> : cell.completedAt ? t("no expiry") : cell.dueAt ? <>{t("Due")}: {date(cell.dueAt)}</> : null}
          {cell.exemptUntil && <> · {t("Exempt until {date}", { date: date(cell.exemptUntil) })}</>}
          {cell.progress > 0 && !cell.completedAt && <> · {t("{n} % read", { n: cell.progress })}</>}
        </div>
        {course.enforcement === "block" && <div className="small">🔒 {t("Overdue or expired blocks the check-in.")}</div>}
        <div className="row">
          {cell.certificateId && <button className="btn" onClick={() => openHtml(`/api/training/certificates/${cell.certificateId}/html`).catch(fail)}>📜 {t("Certificate")}</button>}
          {course.kind !== "document" && cell.state !== "done" && <button className="btn" onClick={() => act(api.post("/api/training/remind", { assignmentIds: [cell.assignmentId] }), "Reminder sent")}>🔔 {t("Remind")}</button>}
          <button className={`btn ${mode === "record" ? "primary" : ""}`} onClick={() => setMode("record")}>📄 {t("Record proof")}</button>
          <button className={`btn ${mode === "exempt" ? "primary" : ""}`} onClick={() => setMode("exempt")}>⏸ {t("Exemption")}</button>
          {course.kind !== "document" && cell.completedAt && <button className="btn" onClick={() => act(api.post("/api/training/assign", { courseId: course.id, employeeIds: [employee.id], refresh: true }), "Refresher assigned")}>🔁 {t("Assign refresher")}</button>}
        </div>
        {mode === "record" && (
          <div className="panel stack">
            <p className="small muted">{course.kind === "document" ? t("Certificate of the health authority (§ 43 (1) IfSG). It must not be older than three months when the employee starts.") : t("External course or paper instruction, e.g. from a training provider.")}</p>
            <Field label={t("Date of the certificate")}><input type="date" value={issuedAt} max={today()} onChange={(e) => setIssuedAt(e.target.value)} /></Field>
            <Field label={t("Issued by")}><input value={issuer} onChange={(e) => setIssuer(e.target.value)} /></Field>
            <Field label={t("Note")}><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            <PhotoInput value={doc} onChange={setDoc} />
            <button className="btn primary" disabled={!issuedAt} onClick={() => act(api.post("/api/training/records", { employeeId: employee.id, courseId: course.id, issuedAt, issuer: issuer.trim() || null, note: note || null, document: doc }), "Proof recorded")}>{t("Save")}</button>
          </div>
        )}
        {mode === "exempt" && (
          <div className="panel stack">
            <p className="small muted">{t("While exempt, the employee is not blocked at check-in. At most 31 days, e.g. until the course date.")}</p>
            <Field label={t("Until")}><input type="date" value={until} min={today()} onChange={(e) => setUntil(e.target.value)} /></Field>
            <Field label={t("Reason")}><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("e.g. appointment at the health authority on …")} /></Field>
            <div className="row">
              <button className="btn primary" disabled={!reason.trim()} onClick={() => act(api.post(`/api/training/assignments/${cell.assignmentId}/exempt`, { until: `${until}T23:59:00.000Z`, reason }), "Exemption saved")}>{t("Save")}</button>
              {cell.exemptUntil && <button className="btn" onClick={() => act(api.post(`/api/training/assignments/${cell.assignmentId}/exempt`, { until: null }), "Exemption ended")}>{t("End exemption")}</button>}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

function EmployeeDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { notify, fail } = useToast();
  const { data, reload } = useApi<any>(`/api/training/employees/${id}`, [id]);
  const revoke = (certId: string) => {
    const reason = window.prompt(t("Reason for revoking"));
    if (!reason) return;
    api.post(`/api/training/certificates/${certId}/revoke`, { reason }).then(() => { notify(t("Certificate revoked")); reload(); }).catch(fail);
  };
  return (
    <Modal title={data ? `🎓 ${data.employee.name}` : t("Loading…")} onClose={onClose} wide>
      {data && (
        <div className="stack">
          <div className="small muted">{data.employee.personnelNumber ? `#${data.employee.personnelNumber} · ` : ""}{t("Mandatory training")}: {Math.round(data.summary.compliance)} %{data.summary.blocked ? ` · 🔒 ${t("check-in blocked")}` : ""}</div>
          <table className="data">
            <thead><tr><th>{t("Course")}</th><th>{t("Status")}</th><th>{t("Due")}</th><th>{t("Valid until")}</th><th>{t("Progress")}</th></tr></thead>
            <tbody>
              {data.items.map((i: any) => (
                <tr key={i.courseId}><td>{i.icon} {i.title}{i.mandatory ? "" : <span className="small muted"> · {t("optional")}</span>}</td><td><StateBadge state={i.state} /></td><td>{date(i.dueAt)}</td><td>{i.expiresAt ? date(i.expiresAt) : i.completedAt ? t("no expiry") : ""}</td><td>{i.progress} %{i.attempts ? ` · ${t("{n} attempts", { n: i.attempts })}` : ""}</td></tr>
              ))}
            </tbody>
          </table>
          <h3>{t("Certificates")}</h3>
          {!data.certificates.length && <p className="muted small">{t("No certificates yet")}</p>}
          {data.certificates.map((c: any) => (
            <div key={c.id} className="list-card" style={{ cursor: "default" }}>
              <span className="stack" style={{ gap: 2 }}>
                <strong>{c.source === "external" ? "📄" : "📜"} {c.course_title}</strong>
                <span className="small muted">{c.number} · {date(c.issued_at)}{c.expires_at ? ` – ${date(c.expires_at)}` : ""}{c.issuer ? ` · ${c.issuer}` : ""}{c.percent != null ? ` · ${c.percent} %` : ""}{c.has_signature ? ` · ✍️` : ""}</span>
                {c.revoked_at && <span className="small" style={{ color: "var(--danger)" }}>{t("Revoked")}: {c.revoked_reason}</span>}
              </span>
              <span className="row">
                <button className="btn small" onClick={() => openHtml(`/api/training/certificates/${c.id}/html`).catch(fail)}>{t("Show")}</button>
                {c.has_document && <button className="btn small" onClick={() => api.get<any>(`/api/training/certificates/${c.id}/document`).then((d) => { const w = window.open(""); w?.document.write(`<img src="${d.document}" style="max-width:100%">`); }).catch(fail)}>📷</button>}
                {!c.revoked_at && <button className="btn small ghost" onClick={() => revoke(c.id)}>{t("Revoke")}</button>}
              </span>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Courses
// ---------------------------------------------------------------------------

function Courses() {
  const { notify, fail } = useToast();
  const { data, reload } = useApi<any[]>("/api/training/courses");
  const [edit, setEdit] = useState<any | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [assign, setAssign] = useState<any | null>(null);
  const [editor, setEditor] = useState<string | "new" | null>(null);
  const save = (c: any, patch: any) => api.put(`/api/training/courses/${c.id}`, patch).then(() => { notify(t("Saved")); setEdit(null); reload(); }).catch(fail);
  if (!data) return <p className="muted">{t("Loading…")}</p>;
  return (
    <>
      <div className="row" style={{ margin: "0.5rem 0 1rem" }}>
        <p className="small muted" style={{ flex: 1, margin: 0 }}>{t("Built-in courses are kept up to date by Payrio in German, English and Georgian. You decide who needs them, how often and what happens when they are missing.")}</p>
        <button className="btn primary" onClick={() => setEditor("new")}>+ {t("New course")}</button>
      </div>
      <div className="stack">
        {data.map((c) => (
          <div key={c.id} className="list-card" style={{ cursor: "default", opacity: c.active ? 1 : 0.55 }}>
            <span className="stack" style={{ gap: 3, flex: 1 }}>
              <strong>{c.icon} {c.title}</strong>
              <span className="small muted">{c.summary}</span>
              <span className="row small">
                {c.mandatory ? <span className="badge blue">{t("Mandatory")}</span> : <span className="badge">{t("optional")}</span>}
                <span className={`badge ${c.enforcement === "block" ? "red" : c.enforcement === "warn" ? "amber" : ""}`}>{t(ENFORCEMENT_LABEL[c.enforcement])}</span>
                <span className="muted">{c.validity_months ? t("Refresh every {n} months", { n: c.validity_months }) : t("no expiry")} · {t("due after {n} days", { n: c.due_days })}</span>
                <span className="muted">{c.profiles.includes("*") ? t("Everyone") : c.profiles.map((p: string) => t(PROFILE_LABEL[p] ?? p)).join(", ")}{c.countries.length ? ` · ${c.countries.join(", ")}` : ""}</span>
                <span className="muted">{t("{done} of {n} completed", { done: c.completed, n: c.assigned })}</span>
              </span>
            </span>
            <span className="stack" style={{ alignItems: "stretch" }}>
              <button className="btn small" onClick={() => setPreview(c.id)}>👁 {t("Preview")}</button>
              <button className="btn small" onClick={() => setEdit(c)}>⚙️ {t("Settings")}</button>
              <button className="btn small" onClick={() => setAssign(c)}>➕ {t("Assign")}</button>
              {!c.builtin && <button className="btn small" onClick={() => setEditor(c.id)}>✏️ {t("Edit")}</button>}
            </span>
          </div>
        ))}
      </div>
      {edit && <CourseSettings course={edit} onClose={() => setEdit(null)} onSave={(p) => save(edit, p)} onDelete={!edit.builtin ? () => api.del(`/api/training/courses/${edit.id}`).then(() => { setEdit(null); reload(); }).catch(fail) : undefined} />}
      {preview && <CoursePreview id={preview} onClose={() => setPreview(null)} />}
      {assign && <AssignDialog course={assign} onClose={() => { setAssign(null); reload(); }} />}
      {editor && <CourseEditor id={editor === "new" ? null : editor} onClose={() => setEditor(null)} onSaved={() => { setEditor(null); reload(); }} />}
    </>
  );
}

function ProfilePicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const all = value.includes("*");
  return (
    <div className="row">
      <button type="button" className={`btn small ${all ? "primary" : ""}`} onClick={() => onChange(all ? [] : ["*"])}>{t("Everyone")}</button>
      {PROFILES.map((p) => (
        <button type="button" key={p} disabled={all} className={`btn small ${!all && value.includes(p) ? "primary" : ""}`} onClick={() => onChange(value.includes(p) ? value.filter((x) => x !== p) : [...value, p])}>{t(PROFILE_LABEL[p])}</button>
      ))}
    </div>
  );
}

function CourseSettings({ course, onClose, onSave, onDelete }: { course: any; onClose: () => void; onSave: (p: any) => void; onDelete?: () => void }) {
  const [s, setS] = useState({ mandatory: course.mandatory, validity_months: course.validity_months, due_days: course.due_days, pass_percent: course.pass_percent, enforcement: course.enforcement, profiles: course.profiles, countries: course.countries, requires_signature: course.requires_signature, active: course.active });
  return (
    <Modal title={`${course.icon ?? ""} ${course.title}`} onClose={onClose} footer={<>{onDelete && <button className="btn danger" onClick={onDelete}>{t("Delete")}</button>}<button className="btn primary" disabled={!s.profiles.length} onClick={() => onSave(s)}>{t("Save")}</button></>}>
      <div className="stack">
        <label className="row"><input type="checkbox" checked={s.active} onChange={(e) => setS({ ...s, active: e.target.checked })} /> {t("Active")}</label>
        <label className="row"><input type="checkbox" checked={s.mandatory} onChange={(e) => setS({ ...s, mandatory: e.target.checked })} /> {t("Mandatory (assigned automatically and counted in the quota)")}</label>
        <Field label={t("For")}><ProfilePicker value={s.profiles} onChange={(profiles) => setS({ ...s, profiles })} /></Field>
        <div className="grid cols-3">
          <Field label={t("Refresh every … months (empty = never)")}><input inputMode="numeric" value={s.validity_months ?? ""} onChange={(e) => setS({ ...s, validity_months: e.target.value ? Number(e.target.value) : null })} /></Field>
          <Field label={t("Due … days after start")}><input inputMode="numeric" value={s.due_days} onChange={(e) => setS({ ...s, due_days: Number(e.target.value) || 0 })} /></Field>
          <Field label={t("Pass mark (%)")}><input inputMode="numeric" value={s.pass_percent} onChange={(e) => setS({ ...s, pass_percent: Math.min(100, Number(e.target.value) || 0) })} /></Field>
        </div>
        <Field label={t("When overdue or expired")}>
          <select value={s.enforcement} onChange={(e) => setS({ ...s, enforcement: e.target.value })}>
            {Object.entries(ENFORCEMENT_LABEL).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}
          </select>
        </Field>
        <label className="row"><input type="checkbox" checked={s.requires_signature} onChange={(e) => setS({ ...s, requires_signature: e.target.checked })} /> {t("Employee confirms with a signature")}</label>
        {course.key === "ifsg-43" && <p className="small muted">{t("§ 43 (4) IfSG: instruction after the start of work and then every two years, documented. Many food authorities recommend once a year.")}</p>}
      </div>
    </Modal>
  );
}

function CoursePreview({ id, onClose }: { id: string; onClose: () => void }) {
  const { data } = useApi<any>(`/api/training/courses/${id}`, [id]);
  return (
    <Modal title={data ? `${data.icon ?? ""} ${data.titleText}` : t("Loading…")} onClose={onClose} wide>
      {data && (
        <div className="stack">
          <p className="muted">{data.summaryText}</p>
          {data.lessonsText.map((l: any, i: number) => (
            <div key={l.id} className="panel">
              <strong>{i + 1}. {l.title}</strong>
              {l.intro && <p className="small">{l.intro}</p>}
              <ul className="small">{[...l.points, ...l.dos.map((x: string) => `✅ ${x}`), ...l.donts.map((x: string) => `⛔ ${x}`)].map((p: string, j: number) => <li key={j}>{p}</li>)}</ul>
              {l.tip && <div className="small">💡 {l.tip}</div>}
              {l.to && <div className="small muted">→ {l.to} · {l.tryIt}</div>}
            </div>
          ))}
          {data.quizText.length > 0 && <h3>{t("Quiz")} ({t("pass from {p} %", { p: data.pass_percent })})</h3>}
          {data.quizText.map((q: any, i: number) => (
            <div key={q.id} className="panel small">
              <strong>{i + 1}. {q.q}</strong>
              <ul>{q.options.map((o: string, j: number) => <li key={j} style={{ fontWeight: q.correct.includes(j) ? 700 : 400 }}>{q.correct.includes(j) ? "✓ " : ""}{o}</li>)}</ul>
              {q.explain && <div className="muted">{q.explain}</div>}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

function AssignDialog({ course, onClose }: { course: any; onClose: () => void }) {
  const { notify, fail } = useToast();
  const { data: employees } = useApi<any[]>("/api/employees");
  const [chosen, setChosen] = useState<string[]>([]);
  const [due, setDue] = useState(new Date(Date.now() + course.due_days * 86_400_000).toISOString().slice(0, 10));
  const active = (employees ?? []).filter((e) => e.active);
  return (
    <Modal title={`➕ ${course.title}`} onClose={onClose} footer={<button className="btn primary" disabled={!chosen.length} onClick={() => api.post<{ assigned: number }>("/api/training/assign", { courseId: course.id, employeeIds: chosen, dueAt: `${due}T23:59:00.000Z` }).then((r) => { notify(t("{n} assigned", { n: r.assigned })); onClose(); }).catch(fail)}>{t("Assign")}</button>}>
      <div className="stack">
        <Field label={t("Due on")}><input type="date" value={due} min={today()} onChange={(e) => setDue(e.target.value)} /></Field>
        <div className="row">
          <button className="btn small" onClick={() => setChosen(active.map((e) => e.id))}>{t("All")}</button>
          <button className="btn small" onClick={() => setChosen([])}>{t("None")}</button>
        </div>
        <div className="stack" style={{ maxHeight: 320, overflow: "auto" }}>
          {active.map((e) => (
            <label key={e.id} className="row"><input type="checkbox" checked={chosen.includes(e.id)} onChange={() => setChosen(chosen.includes(e.id) ? chosen.filter((x) => x !== e.id) : [...chosen, e.id])} /> {e.first_name} {e.last_name}</label>
          ))}
        </div>
      </div>
    </Modal>
  );
}

/**
 * Editor for the merchant's own courses. Lessons: a title and one rule per line. Quiz: the
 * question, then one answer per line; mark correct answers with a leading "*".
 */
function CourseEditor({ id, onClose, onSaved }: { id: string | null; onClose: () => void; onSaved: () => void }) {
  const { fail } = useToast();
  const { data } = useApi<any>(id ? `/api/training/courses/${id}` : null, [id]);
  const [form, setForm] = useState<any | null>(id ? null : { title: "", summary: "", icon: "📘", area: "general", profiles: ["*"], countries: [], mandatory: false, validity_months: 12, due_days: 14, pass_percent: 80, enforcement: "warn", requires_signature: false, minutes: 10, active: true, lessons: [{ title: "", text: "" }], quiz: [] });
  const loaded = useMemo(() => {
    if (!data || form) return null;
    const str = (x: any) => (typeof x === "string" ? x : x?.de ?? x?.en ?? x?.ka ?? "");
    return {
      ...data, title: str(data.title), summary: str(data.summary),
      lessons: (data.lessons ?? []).map((l: any) => ({ title: str(l.title), text: (l.points ?? []).map(str).join("\n") })),
      quiz: (data.quiz ?? []).map((q: any) => ({ q: str(q.q), text: q.options.map((o: any, i: number) => `${q.correct.includes(i) ? "*" : ""}${str(o)}`).join("\n") })),
    };
  }, [data, form]);
  const f = form ?? loaded;
  if (!f) return null;
  const set = (patch: any) => setForm({ ...f, ...patch });
  const payload = () => ({
    title: f.title, summary: f.summary, icon: f.icon || null, area: f.area, profiles: f.profiles, countries: f.countries, mandatory: f.mandatory, validity_months: f.validity_months, due_days: f.due_days,
    pass_percent: f.pass_percent, enforcement: f.enforcement, requires_signature: f.requires_signature, minutes: f.minutes, active: f.active,
    lessons: f.lessons.filter((l: any) => l.title.trim()).map((l: any, i: number) => ({ id: `l${i + 1}`, title: l.title, points: l.text.split("\n").map((x: string) => x.trim()).filter(Boolean) })),
    quiz: f.quiz.filter((q: any) => q.q.trim()).map((q: any, i: number) => {
      const lines = q.text.split("\n").map((x: string) => x.trim()).filter(Boolean);
      return { id: `q${i + 1}`, q: q.q, options: lines.map((x: string) => x.replace(/^\*\s*/, "")), correct: lines.map((x: string, j: number) => (x.startsWith("*") ? j : -1)).filter((j: number) => j >= 0) };
    }),
  });
  const save = () => (id ? api.put(`/api/training/courses/${id}`, payload()) : api.post("/api/training/courses", payload())).then(onSaved).catch(fail);
  return (
    <Modal title={id ? t("Edit course") : t("New course")} onClose={onClose} wide footer={<button className="btn primary" disabled={!f.title.trim() || !f.profiles.length} onClick={save}>{t("Save")}</button>}>
      <div className="stack">
        <p className="small muted">{t("Own courses use the same text for all languages. Write in the language your team understands best.")}</p>
        <div className="grid cols-3">
          <Field label={t("Title")}><input value={f.title} onChange={(e) => set({ title: e.target.value })} /></Field>
          <Field label={t("Icon")}><input value={f.icon ?? ""} maxLength={4} onChange={(e) => set({ icon: e.target.value })} /></Field>
          <Field label={t("Area")}><select value={f.area} onChange={(e) => set({ area: e.target.value })}>{AREAS.map((a) => <option key={a} value={a}>{t(AREA_LABEL[a])}</option>)}</select></Field>
        </div>
        <Field label={t("Summary")}><input value={f.summary} onChange={(e) => set({ summary: e.target.value })} /></Field>
        <Field label={t("For")}><ProfilePicker value={f.profiles} onChange={(profiles) => set({ profiles })} /></Field>
        <div className="grid cols-4">
          <label className="row"><input type="checkbox" checked={f.mandatory} onChange={(e) => set({ mandatory: e.target.checked })} /> {t("Mandatory")}</label>
          <Field label={t("Refresh every … months (empty = never)")}><input inputMode="numeric" value={f.validity_months ?? ""} onChange={(e) => set({ validity_months: e.target.value ? Number(e.target.value) : null })} /></Field>
          <Field label={t("Due … days after start")}><input inputMode="numeric" value={f.due_days} onChange={(e) => set({ due_days: Number(e.target.value) || 0 })} /></Field>
          <Field label={t("Pass mark (%)")}><input inputMode="numeric" value={f.pass_percent} onChange={(e) => set({ pass_percent: Number(e.target.value) || 0 })} /></Field>
        </div>
        <h3>{t("Lessons")}</h3>
        {f.lessons.map((l: any, i: number) => (
          <div key={i} className="panel stack">
            <input placeholder={t("Lesson title")} value={l.title} onChange={(e) => set({ lessons: f.lessons.map((x: any, j: number) => (j === i ? { ...x, title: e.target.value } : x)) })} />
            <textarea rows={4} placeholder={t("One rule per line")} value={l.text} onChange={(e) => set({ lessons: f.lessons.map((x: any, j: number) => (j === i ? { ...x, text: e.target.value } : x)) })} />
            <button className="btn ghost small" onClick={() => set({ lessons: f.lessons.filter((_: any, j: number) => j !== i) })}>{t("Remove")}</button>
          </div>
        ))}
        <button className="btn" onClick={() => set({ lessons: [...f.lessons, { title: "", text: "" }] })}>+ {t("Lesson")}</button>
        <h3>{t("Quiz")}</h3>
        <p className="small muted">{t("One answer per line. Mark correct answers with * at the start.")}</p>
        {f.quiz.map((q: any, i: number) => (
          <div key={i} className="panel stack">
            <input placeholder={t("Question")} value={q.q} onChange={(e) => set({ quiz: f.quiz.map((x: any, j: number) => (j === i ? { ...x, q: e.target.value } : x)) })} />
            <textarea rows={3} placeholder={"*Richtig\nFalsch"} value={q.text} onChange={(e) => set({ quiz: f.quiz.map((x: any, j: number) => (j === i ? { ...x, text: e.target.value } : x)) })} />
            <button className="btn ghost small" onClick={() => set({ quiz: f.quiz.filter((_: any, j: number) => j !== i) })}>{t("Remove")}</button>
          </div>
        ))}
        <button className="btn" onClick={() => set({ quiz: [...f.quiz, { q: "", text: "" }] })}>+ {t("Question")}</button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function SettingsTab() {
  const { notify, fail } = useToast();
  const { data, setData } = useApi<any>("/api/training/settings");
  if (!data) return null;
  const save = () => api.put("/api/training/settings", data).then(() => notify(t("Saved"))).catch(fail);
  const num = (k: string, label: string) => <Field label={t(label)}><input inputMode="numeric" value={data[k]} onChange={(e) => setData({ ...data, [k]: Number(e.target.value) || 0 })} /></Field>;
  return (
    <div className="panel stack" style={{ maxWidth: 640 }}>
      <label className="row"><input type="checkbox" checked={data.autoAssign} onChange={(e) => setData({ ...data, autoAssign: e.target.checked })} /> {t("Assign mandatory courses and tutorials by role automatically (onboarding)")}</label>
      <label className="row"><input type="checkbox" checked={data.blockClockIn} onChange={(e) => setData({ ...data, blockClockIn: e.target.checked })} /> {t("Block check-in when a course marked 'Block check-in' is overdue or expired")}</label>
      <label className="row"><input type="checkbox" checked={data.escalateToManagers} onChange={(e) => setData({ ...data, escalateToManagers: e.target.checked })} /> {t("Daily e-mail to managers with overdue and expired training")}</label>
      <div className="grid cols-3">
        {num("reminderDaysBefore", "First reminder … days before")}
        {num("reminderIntervalDays", "Then every … days")}
        {num("expiringDays", "'Expiring soon' … days before")}
      </div>
      <button className="btn primary" onClick={save}>{t("Save")}</button>
    </div>
  );
}
