import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, ApiError } from "../../api";
import { Field, Modal, NumPad, StatusBadge, useToast } from "../../components/ui";
import { useApi, useRealtime } from "../../hooks";
import { date, money, time, weekdayShort } from "../../format";
import { t } from "../../i18n";
import { LanguagePicker } from "../../components/LanguagePicker";
import { useSession } from "../../session";
import { ChecklistSheet, shrinkImage } from "./Checklist";
import { HygienePrompt } from "./Hygiene";
import { MyTraining } from "../training/Learn";

type Tab = "today" | "shifts" | "tasks" | "learn" | "requests" | "team";
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const weekday = (iso: string) => weekdayShort(iso);
const span = (s: { starts_at: string; ends_at: string }) => `${time(s.starts_at)}–${time(s.ends_at)}`;
const hm = (minutes: number) => `${Math.floor(minutes / 60)}:${String(Math.round(minutes % 60)).padStart(2, "0")}`;

/**
 * Team app for smartphones and tablets: check-in with checklist, breaks, check-out with
 * handover checklist, own shifts, open shifts and swaps, leave and availability, tasks and
 * hygiene reminders, waste entry, and for shift leaders the live labour cost and approvals.
 */
export function TeamApp() {
  const { employee, ready } = useSession();
  if (!ready) return null;
  if (!employee) return <TeamLogin />;
  return <TeamHome />;
}

function TeamLogin() {
  const { login, device, setDevice } = useSession();
  const { fail } = useToast();
  const { data: locations } = useApi<{ id: string; name: string }[]>("/api/public/locations");
  const [locationId, setLocationId] = useState(device.locationId ?? "");
  const [pin, setPin] = useState("");
  useEffect(() => {
    if (!locationId && locations?.length === 1) setLocationId(locations[0].id);
  }, [locations, locationId]);
  const submit = async (value: string) => {
    try {
      const r = await api.post("/api/auth/pin", { pin: value, locationId: locationId || undefined });
      if (!device.registerId && locationId) setDevice({ ...device, locationId });
      login(r.token, r.employee);
    } catch (e) {
      setPin("");
      fail(e);
    }
  };
  useEffect(() => {
    if (pin.length === 4) void submit(pin);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin]);
  return (
    <div className="login-screen">
      <div className="login-card">
        <div style={{ textAlign: "center", fontWeight: 800, fontSize: "1.6rem" }}>Pay<span style={{ color: "var(--accent)" }}>rio</span> Team</div>
        {(locations?.length ?? 0) > 1 && (
          <select value={locationId} onChange={(e) => setLocationId(e.target.value)} style={{ width: "100%", margin: "0.8rem 0" }}>
            <option value="">{t("Choose location")}</option>
            {locations!.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        )}
        <p className="muted" style={{ textAlign: "center" }}>{t("Enter your PIN")}</p>
        <div className="pin-dots">{[0, 1, 2, 3].map((i) => <span key={i} className={pin.length > i ? "on" : ""} />)}</div>
        <NumPad onKey={(k) => (k === "⌫" ? setPin(pin.slice(0, -1)) : k === "C" ? setPin("") : pin.length < 8 && setPin(pin + k))} extra="C" />
        {pin.length > 4 && <button className="btn primary block" style={{ marginTop: "0.5rem" }} onClick={() => submit(pin)}>{t("Login")}</button>}
        <div className="row" style={{ justifyContent: "center", marginTop: "1rem" }}><LanguagePicker variant="buttons" /></div>
      </div>
    </div>
  );
}

function TeamHome() {
  const { employee, logout, can } = useSession();
  const nav = useNavigate();
  const [tab, setTab] = useState<Tab>("today");
  const { data, reload } = useApi<any>("/api/me/overview");
  useRealtime((e) => {
    if (e.type === "schedule.updated" || e.type === "task.due" || (e.type === "training.due" && e.employeeId === employee?.id)) void reload();
  });
  const tasks: any[] = (data?.tasks ?? []).filter((x: any) => x.run_on !== "interval");
  const incoming = (data?.swaps ?? []).filter((w: any) => w.from_employee_id !== employee?.id && w.status === "offered").length + (data?.openShifts?.length ?? 0);
  const manager = can("timeclock.manage");
  return (
    <div className="team">
      <HygienePrompt />
      <div className="team-header">
        <div>
          <div className="small muted">{t("Hello")}</div>
          <h1 style={{ margin: 0 }}>{employee?.first_name}</h1>
        </div>
        <div className="row">
          {can("pos.sell") && <button className="btn" onClick={() => nav("/pos")}>🧾</button>}
          <button className="btn" aria-label={t("Home")} onClick={() => nav("/home")}>🏠</button>
          <LanguagePicker variant="buttons" />
          <button className="btn ghost small" onClick={() => logout()}>⎋</button>
        </div>
      </div>
      {!data ? <p className="muted">{t("Loading…")}</p> : (
        <>
          {tab === "today" && <TodayTab data={data} reload={reload} openTasks={() => setTab("tasks")} openLearn={() => setTab("learn")} />}
          {tab === "learn" && <MyTraining embedded />}
          {tab === "shifts" && <ShiftsTab data={data} reload={reload} />}
          {tab === "tasks" && <TasksTab tasks={tasks} reload={reload} />}
          {tab === "requests" && <RequestsTab data={data} reload={reload} />}
          {tab === "team" && manager && <TeamTab />}
        </>
      )}
      <nav className="team-tabs">
        {([
          ["today", "🏠", "Today", 0],
          ["shifts", "📅", "Shifts", incoming],
          ["tasks", "✅", "Tasks", tasks.length],
          ["learn", "🎓", "Learn", data?.training?.open ?? 0],
          ["requests", "🌴", "Requests", 0],
          ...(manager ? [["team", "👥", "Team", 0]] : []),
        ] as [Tab, string, string, number][]).map(([key, ico, label, badge]) => (
          <button key={key} className={tab === key ? "on" : ""} onClick={() => setTab(key)}>
            <span className="ico">{ico}</span>
            {t(label)}
            {badge > 0 && <span className="dot">{badge}</span>}
          </button>
        ))}
      </nav>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Today: check-in, break, check-out, next shift, quick actions
// ---------------------------------------------------------------------------

function TodayTab({ data, reload, openTasks, openLearn }: { data: any; reload: () => void; openTasks: () => void; openLearn: () => void }) {
  const { notify, fail } = useToast();
  const nav = useNavigate();
  const [sheet, setSheet] = useState<{ runId: string; then?: "out" } | null>(null);
  const [queue, setQueue] = useState<string[]>([]);
  const [waste, setWaste] = useState(false);
  const [tips, setTips] = useState("");
  const [blocked, setBlocked] = useState<{ courseId: string; title: string; state: string }[] | null>(null);
  const entry = data.entry;
  const onBreak = entry?.breaks?.some((b: any) => !b.end);
  const next = data.nextShift;

  const clock = async (action: string) => {
    try {
      const r = await api.post<any>("/api/timeclock", { action, declaredTips: action === "out" && tips ? Math.round(Number(tips.replace(",", ".")) * 100) : undefined });
      if (action === "in") {
        notify(t("Checked in. Have a good shift!"));
        if (r.training?.length) notify(t("Training due: {list}", { list: r.training.map((x: any) => x.title).join(", ") }));
        if (r.checklists?.length) {
          setSheet({ runId: r.checklists[0] });
          setQueue(r.checklists.slice(1));
        }
      }
      if (action === "out") notify(t("Checked out. Thank you!"));
      reload();
    } catch (e) {
      const list = e instanceof ApiError ? (e.details as { checklists?: { runId: string }[] } | undefined)?.checklists : undefined;
      const training = e instanceof ApiError ? (e.details as { training?: { courseId: string; title: string; state: string }[] } | undefined)?.training : undefined;
      if (training?.length) setBlocked(training);
      else if (list?.length) setSheet({ runId: list[0].runId, then: "out" });
      else fail(e);
    }
  };
  const closeSheet = () => {
    const after = sheet?.then;
    if (queue.length) {
      setSheet({ runId: queue[0] });
      setQueue(queue.slice(1));
    } else setSheet(null);
    reload();
    return after;
  };
  const worked = entry ? Math.max(0, (Date.now() - Date.parse(entry.clock_in)) / 60_000 - (entry.breaks ?? []).reduce((a: number, b: any) => a + ((b.end ? Date.parse(b.end) : Date.now()) - Date.parse(b.start)) / 60_000, 0)) : 0;
  const tasks = (data.tasks ?? []).filter((x: any) => x.run_on !== "interval");
  return (
    <>
      <div className="team-card">
        {entry ? (
          <>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <div>
                <div className="small muted">{onBreak ? t("On break") : t("Checked in since {time}", { time: time(entry.clock_in) })}</div>
                <div style={{ fontSize: "2rem", fontWeight: 800 }}>{hm(worked)} h</div>
              </div>
              <span className={`badge ${onBreak ? "amber" : "green"}`}>{onBreak ? t("Break") : t("Working")}</span>
            </div>
            <div className="grid cols-2" style={{ marginTop: "0.8rem", gridTemplateColumns: "1fr 1fr" }}>
              {onBreak ? <button className="btn primary big-action" onClick={() => clock("break_end")}>▶ {t("End break")}</button> : <button className="btn big-action" onClick={() => clock("break_start")}>☕ {t("Start break")}</button>}
              <button className="btn danger big-action" onClick={() => clock("out")}>⏹ {t("Check out")}</button>
            </div>
            <Field label={t("Declared tips (optional)")}><input inputMode="decimal" value={tips} onChange={(e) => setTips(e.target.value)} placeholder="0,00" /></Field>
          </>
        ) : (
          <>
            <div className="small muted">{t("Not checked in")}</div>
            {next && <p style={{ margin: "0.3rem 0 0.8rem" }}>{t("Next shift")}: <strong>{weekday(next.starts_at)} {span(next)}</strong> {next.position && `· ${next.position}`}</p>}
            <button className="btn success big-action" onClick={() => clock("in")}>▶ {t("Check in")}</button>
          </>
        )}
      </div>
      {data.training?.open > 0 && (
        <div className={`team-card ${data.training.blocked ? "learn-alert" : ""}`} onClick={openLearn} style={{ cursor: "pointer" }}>
          <h2>🎓 {t("{n} trainings open", { n: data.training.open })}</h2>
          <div className="small">{data.training.blocked ? t("Check-in is blocked until your mandatory training is done.") : t("Please complete them by the due date.")}</div>
        </div>
      )}
      {tasks.length > 0 && (
        <div className="team-card" onClick={openTasks} style={{ cursor: "pointer" }}>
          <h2>✅ {t("{n} open checklists", { n: tasks.length })}</h2>
          {tasks.slice(0, 3).map((x: any) => <div key={x.id} className="small">{x.status === "overdue" ? "⚠ " : "• "}{x.name}</div>)}
        </div>
      )}
      <div className="team-card">
        <h2>{t("My next shifts")}</h2>
        {data.shifts.length ? data.shifts.slice(0, 4).map((s: any) => (
          <div key={s.id} className="shift-pill"><span><strong>{weekday(s.starts_at)}</strong> {span(s)}</span><span className="small muted">{s.position}</span></div>
        )) : <p className="muted small">{t("No shifts planned")}</p>}
        <div className="small muted" style={{ marginTop: "0.5rem" }}>{t("Worked in the last 7 days")}: {hm(data.workedMinutesLast7Days)} h{data.employee.contractHoursWeek ? ` / ${data.employee.contractHoursWeek} h` : ""}</div>
      </div>
      <div className="grid cols-2" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <button className="btn big-action" onClick={() => setWaste(true)}>🗑 {t("Log waste")}</button>
        <button className="btn big-action" onClick={() => nav("/prep")}>🔪 {t("Prep list")}</button>
      </div>
      {sheet && (
        <ChecklistSheet
          runId={sheet.runId}
          onClose={() => closeSheet()}
          onDone={() => {
            if (sheet.then === "out") {
              setSheet(null);
              void clock("out");
            }
          }}
        />
      )}
      {waste && <WasteDialog onClose={() => setWaste(false)} />}
      {blocked && (
        <Modal title={`🔒 ${t("Training required")}`} onClose={() => setBlocked(null)}>
          <p>{t("Before you can check in, please complete this mandatory training. It only takes a few minutes. If you cannot do it now, ask your manager.")}</p>
          <div className="stack">
            {blocked.map((b) => (
              <button key={b.courseId} className="btn primary big-action" onClick={() => nav(`/learn/${b.courseId}`)}>▶ {b.title}</button>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}

export const WASTE_REASONS: [string, string][] = [
  ["spoiled", "🤢 Spoiled"], ["expired", "📅 Expired"], ["breakage", "💥 Breakage"], ["preparation", "🔪 Preparation error"],
  ["overproduction", "🍲 Overproduction"], ["returned", "↩️ Guest return"], ["staff_meal", "🍽 Staff meal"], ["other", "❓ Other"],
];

/** Quick waste entry: product, quantity, reason, optional photo. */
export function WasteDialog({ onClose, onSaved }: { onClose: () => void; onSaved?: () => void }) {
  const { notify, fail } = useToast();
  const { data: products } = useApi<{ id: string; name: string; unit: string; kind: string }[]>("/api/waste/products");
  const [q, setQ] = useState("");
  const [productId, setProductId] = useState("");
  const [qty, setQty] = useState("1");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const list = useMemo(() => (products ?? []).filter((p) => p.name.toLowerCase().includes(q.toLowerCase())).slice(0, 30), [products, q]);
  const chosen = products?.find((p) => p.id === productId);
  const save = () =>
    api.post<any>("/api/waste", { productId, quantity: Number(qty.replace(",", ".")), reason, note: note || null, photo })
      .then((r) => { notify(t("Waste booked: {value}", { value: money(r.value) })); onSaved?.(); onClose(); })
      .catch(fail);
  return (
    <Modal title={t("Log waste")} onClose={onClose} footer={<button className="btn primary" disabled={!productId || !reason || !(Number(qty.replace(",", ".")) > 0)} onClick={save}>{t("Save")}</button>}>
      <div className="stack">
        {!chosen ? (
          <>
            <input placeholder={t("Search product or dish")} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
            <div className="stack" style={{ maxHeight: 260, overflow: "auto" }}>
              {list.map((p) => <button key={p.id} className="btn" style={{ justifyContent: "space-between" }} onClick={() => setProductId(p.id)}><span>{p.name}</span><span className="small muted">{p.kind === "ingredient" ? p.unit : t("Dish")}</span></button>)}
            </div>
          </>
        ) : (
          <div className="row" style={{ justifyContent: "space-between" }}><strong>{chosen.name}</strong><button className="btn ghost small" onClick={() => setProductId("")}>{t("Change")}</button></div>
        )}
        <Field label={`${t("Quantity")}${chosen ? ` (${chosen.kind === "ingredient" ? chosen.unit : t("portions")})` : ""}`}><input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
        <div className="grid cols-2" style={{ gridTemplateColumns: "1fr 1fr" }}>
          {WASTE_REASONS.map(([key, label]) => <button key={key} className={`btn ${reason === key ? "primary" : ""}`} onClick={() => setReason(key)}>{t(label)}</button>)}
        </div>
        <input placeholder={t("Note (optional)")} value={note} onChange={(e) => setNote(e.target.value)} />
        <label className="btn">📷 {photo ? t("Photo added") : t("Add photo")}<input type="file" accept="image/*" capture="environment" hidden onChange={(e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const r = new FileReader();
          r.onload = () => void shrinkImage(String(r.result), 800).then(setPhoto);
          r.readAsDataURL(f);
        }} /></label>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Shifts: own shifts, offer, open shifts, swaps
// ---------------------------------------------------------------------------

function ShiftsTab({ data, reload }: { data: any; reload: () => void }) {
  const { employee } = useSession();
  const { notify, fail } = useToast();
  const [offer, setOffer] = useState<any | null>(null);
  const run = (p: Promise<unknown>, msg: string) => p.then(() => { notify(t(msg)); reload(); }).catch(fail);
  const offered = new Map<string, any>((data.swaps ?? []).filter((w: any) => w.from_employee_id === employee?.id).map((w: any) => [w.shift_id, w]));
  const forMe = (data.swaps ?? []).filter((w: any) => w.from_employee_id !== employee?.id);
  return (
    <>
      {(forMe.length > 0 || data.openShifts.length > 0) && (
        <div className="team-card">
          <h2>🙋 {t("Shifts to take over")}</h2>
          {forMe.map((w: any) => (
            <div key={w.id} className="shift-pill">
              <span><strong>{weekday(w.starts_at)}</strong> {span(w)} · {w.position}<div className="small muted">{t("from {name}", { name: w.from_name })}{w.note ? ` – ${w.note}` : ""}</div></span>
              {w.status === "offered" ? <button className="btn primary" onClick={() => run(api.post(`/api/shift-swaps/${w.id}/accept`), "Request sent")}>{t("Take over")}</button> : <StatusBadge status={w.status} />}
            </div>
          ))}
          {data.openShifts.map((s: any) => (
            <div key={s.id} className="shift-pill">
              <span><strong>{weekday(s.starts_at)}</strong> {span(s)} · {s.position}<div className="small muted">{t("Open shift")} · {s.location_name}</div></span>
              <button className="btn primary" onClick={() => run(api.post(`/api/shifts/${s.id}/claim`), "Shift is yours")}>{t("Take")}</button>
            </div>
          ))}
        </div>
      )}
      <div className="team-card">
        <h2>📅 {t("My shifts")}</h2>
        {data.shifts.length ? data.shifts.map((s: any) => {
          const w = offered.get(s.id);
          return (
            <div key={s.id} className="shift-pill">
              <span><strong>{weekday(s.starts_at)}</strong> {span(s)}<div className="small muted">{s.position} · {s.location_name}{s.break_minutes ? ` · ${s.break_minutes} min ${t("break")}` : ""}</div></span>
              {w ? (
                <span className="stack" style={{ alignItems: "flex-end" }}>
                  <span className="badge amber">{w.status === "accepted" ? t("{name} takes over (awaiting approval)", { name: w.to_name }) : t("Offered")}</span>
                  <button className="btn ghost small" onClick={() => run(api.post(`/api/shift-swaps/${w.id}/cancel`), "Offer withdrawn")}>{t("Withdraw")}</button>
                </span>
              ) : (
                <button className="btn" onClick={() => setOffer(s)}>{t("Give away")}</button>
              )}
            </div>
          );
        }) : <p className="muted small">{t("No shifts planned")}</p>}
      </div>
      {offer && <OfferDialog shift={offer} onClose={() => setOffer(null)} onDone={() => { setOffer(null); reload(); }} />}
    </>
  );
}

function OfferDialog({ shift, onClose, onDone }: { shift: any; onClose: () => void; onDone: () => void }) {
  const { fail, notify } = useToast();
  const { data: team } = useApi<{ id: string; name: string; positions: string[] }[]>("/api/me/team");
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const fits = (team ?? []).filter((m) => !shift.position || !m.positions.length || m.positions.includes(shift.position));
  return (
    <Modal title={`${t("Give away shift")}: ${weekday(shift.starts_at)} ${span(shift)}`} onClose={onClose}
      footer={<button className="btn primary" onClick={() => api.post(`/api/shifts/${shift.id}/offer`, { toEmployeeId: to || null, note: note || null }).then(() => { notify(t("Shift offered")); onDone(); }).catch(fail)}>{t("Offer")}</button>}>
      <Field label={t("To")}>
        <select value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">{t("Anyone who fits")}</option>
          {fits.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </Field>
      <Field label={t("Note")}><input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("e.g. doctor's appointment")} /></Field>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

function TasksTab({ tasks, reload }: { tasks: any[]; reload: () => void }) {
  const { device } = useSession();
  const { fail } = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const { data: lists } = useApi<any[]>(`/api/task-lists?active=true&run_on=manual${device.locationId ? `&location_id=${device.locationId}` : ""}`);
  const { data: scheduled } = useApi<any[]>(`/api/task-lists?active=true&run_on=schedule${device.locationId ? `&location_id=${device.locationId}` : ""}`);
  const start = (id: string) => api.post<any>(`/api/task-lists/${id}/start`, {}).then((r) => setOpen(r.id)).catch(fail);
  return (
    <>
      <div className="team-card">
        <h2>✅ {t("Open checklists")}</h2>
        {tasks.length ? tasks.map((x) => {
          const done = (x.results ?? []).length;
          return (
            <button key={x.id} className="btn block" style={{ justifyContent: "space-between", marginBottom: "0.4rem", padding: "0.9rem" }} onClick={() => setOpen(x.id)}>
              <span>{x.status === "overdue" ? "⚠ " : ""}{x.name}</span>
              <span className="small muted">{done}/{x.items.length} · {time(x.due_at)}</span>
            </button>
          );
        }) : <p className="muted">{t("Nothing due right now")}</p>}
      </div>
      <div className="team-card">
        <h2>▶ {t("Start a checklist")}</h2>
        <div className="stack">
          {[...(lists ?? []), ...(scheduled ?? [])].map((l) => <button key={l.id} className="btn" style={{ justifyContent: "flex-start" }} onClick={() => start(l.id)}>{l.name}</button>)}
        </div>
      </div>
      {open && <ChecklistSheet runId={open} onClose={() => { setOpen(null); reload(); }} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Requests: leave and availability
// ---------------------------------------------------------------------------

function RequestsTab({ data, reload }: { data: any; reload: () => void }) {
  const { notify, fail } = useToast();
  const [leave, setLeave] = useState<{ kind: string; startsOn: string; endsOn: string; note: string } | null>(null);
  const [avail, setAvail] = useState<{ mode: "weekday" | "date"; weekday: number; date: string; kind: string; start_time: string; end_time: string } | null>(null);
  const v = data.vacation;
  return (
    <>
      <div className="team-card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 style={{ margin: 0 }}>🌴 {t("Leave")}</h2>
          <button className="btn primary" onClick={() => setLeave({ kind: "vacation", startsOn: "", endsOn: "", note: "" })}>+ {t("Request")}</button>
        </div>
        {v.perYear > 0 && (
          <>
            <p className="small" style={{ marginBottom: 4 }}>{t("{left} of {total} vacation days left", { left: v.left, total: v.perYear })}</p>
            <div className="progress"><span style={{ width: `${Math.min(100, (v.used / v.perYear) * 100)}%` }} /></div>
          </>
        )}
        {data.leave.map((l: any) => (
          <div key={l.id} className="shift-pill">
            <span>{t(l.kind)} · {date(l.starts_on)}–{date(l.ends_on)}<div className="small muted">{l.days} {t("days")}{l.note ? ` · ${l.note}` : ""}</div></span>
            <span className="stack" style={{ alignItems: "flex-end" }}>
              <StatusBadge status={l.status} />
              {l.status === "requested" && <button className="btn ghost small" onClick={() => api.post(`/api/me/leave/${l.id}/cancel`).then(reload).catch(fail)}>{t("Withdraw")}</button>}
            </span>
          </div>
        ))}
        <button className="btn block" style={{ marginTop: "0.6rem" }} onClick={() => { const d = new Date().toISOString().slice(0, 10); setLeave({ kind: "sick", startsOn: d, endsOn: d, note: "" }); }}>🤒 {t("Report sick")}</button>
      </div>
      <div className="team-card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2 style={{ margin: 0 }}>🕒 {t("My availability")}</h2>
          <button className="btn" onClick={() => setAvail({ mode: "weekday", weekday: 1, date: "", kind: "unavailable", start_time: "", end_time: "" })}>+ {t("Add")}</button>
        </div>
        <p className="small muted">{t("The planner only schedules you when you are available.")}</p>
        {data.availability.map((a: any) => (
          <div key={a.id} className="shift-pill">
            <span>{a.date ? date(a.date) : t(WEEKDAYS[a.weekday])}{a.start_time ? ` ${a.start_time}–${a.end_time}` : ` · ${t("all day")}`}</span>
            <span className="row"><span className={`badge ${a.kind === "available" ? "green" : "red"}`}>{t(a.kind)}</span><button className="btn ghost small" onClick={() => api.del(`/api/me/availability/${a.id}`).then(reload).catch(fail)}>🗑</button></span>
          </div>
        ))}
      </div>
      {leave && (
        <Modal title={leave.kind === "sick" ? t("Report sick") : t("Request leave")} onClose={() => setLeave(null)}
          footer={<button className="btn primary" disabled={!leave.startsOn || !leave.endsOn} onClick={() => api.post("/api/me/leave", { ...leave, note: leave.note || null }).then(() => { notify(leave.kind === "sick" ? t("Get well soon! Your shifts were released.") : t("Request sent")); setLeave(null); reload(); }).catch(fail)}>{t("Send")}</button>}>
          <div className="stack">
            <Field label={t("Type")}>
              <select value={leave.kind} onChange={(e) => setLeave({ ...leave, kind: e.target.value })}>
                {["vacation", "sick", "unpaid", "training", "other"].map((k) => <option key={k} value={k}>{t(k)}</option>)}
              </select>
            </Field>
            <div className="grid cols-2" style={{ gridTemplateColumns: "1fr 1fr" }}>
              <Field label={t("From")}><input type="date" value={leave.startsOn} onChange={(e) => setLeave({ ...leave, startsOn: e.target.value, endsOn: leave.endsOn || e.target.value })} /></Field>
              <Field label={t("To")}><input type="date" value={leave.endsOn} onChange={(e) => setLeave({ ...leave, endsOn: e.target.value })} /></Field>
            </div>
            <Field label={t("Note")}><input value={leave.note} onChange={(e) => setLeave({ ...leave, note: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
      {avail && (
        <Modal title={t("Availability")} onClose={() => setAvail(null)}
          footer={<button className="btn primary" onClick={() => api.post("/api/me/availability", { weekday: avail.mode === "weekday" ? avail.weekday : null, date: avail.mode === "date" ? avail.date : null, kind: avail.kind, start_time: avail.start_time || null, end_time: avail.end_time || null }).then(() => { setAvail(null); reload(); }).catch(fail)}>{t("Save")}</button>}>
          <div className="stack">
            <div className="row">
              <button className={`btn ${avail.mode === "weekday" ? "primary" : ""}`} onClick={() => setAvail({ ...avail, mode: "weekday" })}>{t("Every week")}</button>
              <button className={`btn ${avail.mode === "date" ? "primary" : ""}`} onClick={() => setAvail({ ...avail, mode: "date" })}>{t("Single day")}</button>
            </div>
            {avail.mode === "weekday" ? (
              <div className="row">{[1, 2, 3, 4, 5, 6, 0].map((d) => <button key={d} className={`btn ${avail.weekday === d ? "primary" : ""}`} onClick={() => setAvail({ ...avail, weekday: d })}>{t(WEEKDAYS[d])}</button>)}</div>
            ) : (
              <input type="date" value={avail.date} onChange={(e) => setAvail({ ...avail, date: e.target.value })} />
            )}
            <div className="row">
              <button className={`btn ${avail.kind === "unavailable" ? "danger" : ""}`} onClick={() => setAvail({ ...avail, kind: "unavailable" })}>{t("Not available")}</button>
              <button className={`btn ${avail.kind === "available" ? "success" : ""}`} onClick={() => setAvail({ ...avail, kind: "available" })}>{t("Available only")}</button>
            </div>
            <div className="grid cols-2" style={{ gridTemplateColumns: "1fr 1fr" }}>
              <Field label={t("From (empty = all day)")}><input type="time" value={avail.start_time} onChange={(e) => setAvail({ ...avail, start_time: e.target.value })} /></Field>
              <Field label={t("To")}><input type="time" value={avail.end_time} onChange={(e) => setAvail({ ...avail, end_time: e.target.value })} /></Field>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Team (shift leaders): live labour cost and approvals
// ---------------------------------------------------------------------------

export function TeamTab() {
  const { device, employee } = useSession();
  const { fail } = useToast();
  const locationId = device.locationId ?? employee?.location_id;
  const { data: live, reload: reloadLive } = useApi<any>(locationId ? `/api/staff/live?location_id=${locationId}` : null);
  const { data: leave, reload: reloadLeave } = useApi<any[]>("/api/leave-requests?status=requested");
  const { data: swaps, reload: reloadSwaps } = useApi<any[]>("/api/shift-swaps?status=accepted");
  useEffect(() => {
    const timer = setInterval(() => void reloadLive(), 60_000);
    return () => clearInterval(timer);
  }, [reloadLive]);
  const decide = (url: string, approve: boolean, after: () => void) => api.post(url, { approve }).then(after).catch(fail);
  return (
    <>
      {!locationId && <p className="muted">{t("Choose a location to see live figures.")}</p>}
      {live && <LiveLabourCard live={live} />}
      <div className="team-card">
        <h2>📝 {t("Approvals")}</h2>
        {!leave?.length && !swaps?.length && <p className="muted small">{t("Nothing to approve")}</p>}
        {leave?.map((l) => (
          <div key={l.id} className="shift-pill">
            <span>{l.first_name}: {t(l.kind)}<div className="small muted">{date(l.starts_on)}–{date(l.ends_on)} · {l.days} {t("days")}</div></span>
            <span className="row"><button className="btn success" onClick={() => decide(`/api/leave-requests/${l.id}/decide`, true, reloadLeave)}>✓</button><button className="btn danger" onClick={() => decide(`/api/leave-requests/${l.id}/decide`, false, reloadLeave)}>✕</button></span>
          </div>
        ))}
        {swaps?.map((w) => (
          <div key={w.id} className="shift-pill">
            <span>{w.from_name} → {w.to_name}<div className="small muted">{weekday(w.starts_at)} {span(w)} · {w.position}</div></span>
            <span className="row"><button className="btn success" onClick={() => decide(`/api/shift-swaps/${w.id}/decide`, true, reloadSwaps)}>✓</button><button className="btn danger" onClick={() => decide(`/api/shift-swaps/${w.id}/decide`, false, reloadSwaps)}>✕</button></span>
          </div>
        ))}
      </div>
    </>
  );
}

/** Labour cost ratio today with the people on shift and who is missing. */
export function LiveLabourCard({ live }: { live: any }) {
  const pct = live.labourPercent;
  const cls = pct <= live.targetPercent ? "" : pct <= live.targetPercent + 5 ? "warn" : "bad";
  return (
    <div className="team-card">
      <h2>📊 {t("Labour cost today")}</h2>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-end" }}>
        <div>
          <div style={{ fontSize: "2.2rem", fontWeight: 800 }} className={cls === "bad" ? "error" : cls === "" ? "ok" : ""}>{pct.toFixed(1)} %</div>
          <div className="small muted">{t("Target")} {live.targetPercent} % · {t("forecast for the day")} {live.projectedPercent.toFixed(1)} %</div>
        </div>
        <div className="right small">
          <div>{t("Net revenue")}: <strong>{money(live.revenue)}</strong></div>
          <div>{t("Labour cost")}: <strong>{money(live.labourCost)}</strong></div>
          <div className="muted">{t("Forecast so far")}: {money(live.forecastSoFar)}</div>
        </div>
      </div>
      <div className={`progress ${cls}`} style={{ margin: "0.6rem 0" }}><span style={{ width: `${Math.min(100, (pct / Math.max(1, live.targetPercent * 1.5)) * 100)}%` }} /></div>
      {live.needNow?.length > 0 && <div className="small">{t("Needed now")}: {live.needNow.map((n: any) => `${n.position} ${n.required}`).join(" · ")} · {t("working now")}: {live.staffNow}</div>}
      <h3 style={{ marginTop: "0.8rem" }}>{t("On shift")}</h3>
      {live.onShift.length ? live.onShift.map((p: any) => (
        <div key={p.employeeId} className="shift-pill">
          <span>{p.name}<div className="small muted">{p.position ?? t("no shift planned")} · {t("since {time}", { time: time(p.clockIn) })}</div></span>
          <span className="row">
            {p.onBreak && <span className="badge amber">{t("Break")}</span>}
            {p.minutesLate > 0 && <span className="badge red">{t("{n} min late", { n: p.minutesLate })}</span>}
            {p.overtime > 15 && <span className="badge amber">{t("{n} min over shift", { n: p.overtime })}</span>}
          </span>
        </div>
      )) : <p className="muted small">{t("Nobody checked in")}</p>}
      {live.missing.length > 0 && (
        <>
          <h3 style={{ marginTop: "0.8rem" }} className="error">{t("Not checked in")}</h3>
          {live.missing.map((m: any) => <div key={m.shiftId} className="small">⚠ {m.name} · {m.position} · {t("since {time}", { time: time(m.startsAt) })}</div>)}
        </>
      )}
    </div>
  );
}
