import { useEffect, useState } from "react";
import { api } from "../../api";
import { Empty, Field, Kpi, Modal, MoneyInput, StatusBadge, useToast } from "../../components/ui";
import { useApi, useRealtime } from "../../hooks";
import { date, dateTime, money, time, today } from "../../format";
import { lang, t } from "../../i18n";
import { LiveLabourCard } from "../team/TeamApp";
import { useLocationChoice } from "./CostControl";

const DAY = 86_400_000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const localDate = (iso: string) => new Date(iso).toLocaleDateString("sv-SE");
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const monday = (d: string) => {
  const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
  return addDays(d, wd === 0 ? -6 : 1 - wd);
};
const pct = (v: number) => `${v.toLocaleString(undefined, { maximumFractionDigits: 1 })} %`;
const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(lang() === "de" ? "de-DE" : "en-GB", { weekday: "short", day: "2-digit", month: "2-digit" });

// ---------------------------------------------------------------------------
// Staff planner
// ---------------------------------------------------------------------------

interface EditShift {
  id?: string;
  employee_id: string | null;
  location_id: string;
  day: string;
  start: string;
  end: string;
  position: string;
  break_minutes: number;
  note: string;
  published: boolean;
}

/**
 * Week planner: forecast revenue and staff need per day, shifts per employee, labour cost
 * ratio, plan generated from the forecast, checks for availability, leave and rest periods.
 */
export function StaffPlanner() {
  const [loc, , select] = useLocationChoice();
  const [week, setWeek] = useState(monday(today()));
  const { data, reload } = useApi<any>(loc ? `/api/staff/week?location_id=${loc}&week=${week}` : null, [loc, week]);
  const [edit, setEdit] = useState<EditShift | null>(null);
  const [settings, setSettings] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const { notify, fail } = useToast();
  useRealtime((e) => {
    if (e.type === "schedule.updated") void reload();
  });
  const act = async (fn: () => Promise<any>, msg: (r: any) => string) => {
    setBusy(true);
    try {
      const r = await fn();
      notify(msg(r));
      void reload();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const days: string[] = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const positions: string[] = data?.settings.rules.map((r: any) => r.position) ?? [];
  const shiftsOf = (empId: string | null, d: string) => (data?.shifts ?? []).filter((s: any) => s.employee_id === empId && localDate(s.starts_at) === d);
  const onLeave = (e: any, d: string) => e.leave.some((l: any) => d >= l.from && d <= l.to);
  const newShift = (employeeId: string | null, d: string, position?: string): EditShift => ({ employee_id: employeeId, location_id: loc, day: d, start: "11:00", end: "17:00", position: position ?? positions[0] ?? "", break_minutes: 30, note: "", published: false });
  const open = (s: any) => setEdit({ id: s.id, employee_id: s.employee_id, location_id: s.location_id, day: localDate(s.starts_at), start: time(s.starts_at), end: time(s.ends_at), position: s.position ?? "", break_minutes: s.break_minutes ?? 0, note: s.note ?? "", published: s.published });
  const chip = (s: any) => (
    <span key={s.id} className={`shift-chip ${!s.employee_id ? "open" : !s.published ? "draft" : ""} ${s.issues?.some((i: any) => i.severity === "error") ? "issue" : ""}`} onClick={(e) => { e.stopPropagation(); open(s); }} title={s.issues?.map((i: any) => t(i.message)).join("\n")}>
      <strong>{time(s.starts_at)}–{time(s.ends_at)}</strong> {s.position}
      {s.swap && " 🔁"}
      {s.issues?.length > 0 && " ⚠"}
    </span>
  );
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Staff planner")}</h1>
        {select}
        <button className="btn" onClick={() => setWeek(addDays(week, -7))}>◀</button>
        <strong>{date(week)} – {date(addDays(week, 6))}</strong>
        <button className="btn" onClick={() => setWeek(addDays(week, 7))}>▶</button>
        <button className="btn ghost" onClick={() => setWeek(monday(today()))}>{t("Today")}</button>
        <div className="spacer" />
        <button className="btn" onClick={() => setSettings(data?.settings)}>⚙ {t("Rules")}</button>
        <button className="btn" disabled={busy} onClick={() => act(() => api.post("/api/staff/week/copy", { locationId: loc, fromWeek: addDays(week, -7), toWeek: week }), () => t("Previous week copied"))}>{t("Copy last week")}</button>
        <button className="btn" disabled={busy} onClick={() => act(() => api.post<any>("/api/staff/week/generate", { locationId: loc, weekStart: week }), (r) => t("{n} shifts planned, {open} open", { n: r.created, open: r.open }))}>✨ {t("Plan from forecast")}</button>
        <button className="btn primary" disabled={busy || !data?.totals.unpublished} onClick={() => act(() => api.post<any>("/api/staff/week/publish", { locationId: loc, weekStart: week }), (r) => t("{n} shifts published, the team was notified", { n: r.published }))}>📣 {t("Publish")} {data?.totals.unpublished ? `(${data.totals.unpublished})` : ""}</button>
      </div>
      {data && (
        <>
          <div className="grid cols-4" style={{ marginBottom: "1rem" }}>
            <Kpi label={t("Forecast net revenue")} value={money(data.totals.forecastRevenue)} />
            <Kpi label={t("Planned labour cost")} value={money(data.totals.plannedCost)} />
            <Kpi label={t("Labour cost ratio")} value={<span className={data.totals.labourPercent > data.settings.targetLabourPercent ? "error" : "ok"}>{pct(data.totals.labourPercent)}</span>} hint={`${t("Target")} ${data.settings.targetLabourPercent} %`} />
            <Kpi label={t("Open shifts")} value={data.totals.openShifts} hint={t("visible to the team in the app")} />
          </div>
          <div className="panel planner" style={{ padding: 0 }}>
            <table>
              <thead>
                <tr>
                  <th>{t("Employee")}</th>
                  {data.days.map((d: any) => (
                    <th key={d.date}>
                      <div>{dayLabel(d.date)}</div>
                      <div className="small muted">{money(d.forecastRevenue)} · <span className={d.labourPercent > data.settings.targetLabourPercent ? "error" : "ok"}>{pct(d.labourPercent)}</span></div>
                      <NeedBar need={d.need} />
                      {d.understaffedHours > 0 && <div className="small error">{t("{n} h understaffed", { n: d.understaffedHours })}</div>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="emp"><strong>{t("Open shifts")}</strong></td>
                  {days.map((d) => <td key={d} onClick={() => setEdit(newShift(null, d))} style={{ cursor: "pointer" }}>{shiftsOf(null, d).map(chip)}</td>)}
                </tr>
                {data.employees.map((e: any) => {
                  const over = e.maxHoursWeek && e.plannedHours > e.maxHoursWeek;
                  return (
                    <tr key={e.id}>
                      <td className="emp">
                        <strong>{e.name}</strong>
                        <div className="small muted">{e.positions.join(", ") || e.role}</div>
                        <div className={`small ${over ? "error" : "muted"}`}>{e.plannedHours} h{e.contractHoursWeek ? ` / ${e.contractHoursWeek} h` : ""}</div>
                      </td>
                      {days.map((d) => (
                        <td key={d} className={onLeave(e, d) ? "cell-leave" : ""} onClick={() => !onLeave(e, d) && setEdit(newShift(e.id, d, e.positions[0]))} style={{ cursor: "pointer" }}>
                          {onLeave(e, d) && <span className="small muted">{t("Leave")}</span>}
                          {shiftsOf(e.id, d).map(chip)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="small muted">{t("Yellow = draft, red = open shift, ⚠ = conflict (availability, leave, rest period, hours). Bars show staff needed per hour: red understaffed, green fits, orange more than needed.")}</p>
        </>
      )}
      {edit && data && <ShiftDialog shift={edit} employees={data.employees} positions={positions} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void reload(); }} />}
      {settings && <StaffingSettingsDialog locationId={loc} value={settings} onClose={() => setSettings(null)} onSaved={() => { setSettings(null); void reload(); }} />}
    </div>
  );
}

function NeedBar({ need }: { need: { hour: number; position: string; required: number; planned: number }[] }) {
  const hours = [...new Set(need.map((n) => n.hour))];
  return (
    <div className="need-bar" title={hours.map((h) => `${h}:00 ${need.filter((n) => n.hour === h).map((n) => `${n.position} ${n.planned}/${n.required}`).join(", ")}`).join("\n")}>
      {hours.map((h) => {
        const rows = need.filter((n) => n.hour === h);
        const req = rows.reduce((a, n) => a + n.required, 0);
        const gap = rows.reduce((a, n) => a + Math.min(0, n.planned - n.required), 0);
        const over = rows.reduce((a, n) => a + Math.max(0, n.planned - n.required), 0);
        return <span key={h} className={gap < 0 ? "under" : over > 0 ? "over" : "okay"} style={{ height: `${Math.min(100, 20 + req * 12)}%` }} />;
      })}
    </div>
  );
}

function ShiftDialog({ shift, employees, positions, onClose, onSaved }: { shift: EditShift; employees: any[]; positions: string[]; onClose: () => void; onSaved: () => void }) {
  const [s, setS] = useState(shift);
  const [issues, setIssues] = useState<any[]>([]);
  const { fail } = useToast();
  const iso = (d: string, hhmm: string) => new Date(`${d}T${hhmm}:00`).toISOString();
  const endDay = s.end <= s.start ? addDays(s.day, 1) : s.day;
  const payload = { employee_id: s.employee_id, location_id: s.location_id, starts_at: iso(s.day, s.start), ends_at: iso(endDay, s.end), position: s.position || null, break_minutes: s.break_minutes, note: s.note || null, published: s.published };
  useEffect(() => {
    if (!s.employee_id) return setIssues([]);
    const timer = setTimeout(() => api.post<any[]>("/api/staff/shifts/check", { id: s.id, ...payload }).then(setIssues).catch(() => setIssues([])), 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s]);
  const hours = (Date.parse(payload.ends_at) - Date.parse(payload.starts_at)) / 3_600_000;
  const save = () => (s.id ? api.patch(`/api/shifts/${s.id}`, payload) : api.post("/api/shifts", payload)).then(onSaved).catch(fail);
  return (
    <Modal title={s.id ? t("Edit shift") : t("New shift")} onClose={onClose}
      footer={<>
        {s.id && <button className="btn danger" onClick={() => api.del(`/api/shifts/${s.id}`).then(onSaved).catch(fail)}>{t("Delete")}</button>}
        <button className="btn primary" disabled={issues.some((i) => i.severity === "error")} onClick={save}>{t("Save")}</button>
      </>}>
      <div className="grid cols-2">
        <Field label={t("Employee")}>
          <select value={s.employee_id ?? ""} onChange={(e) => setS({ ...s, employee_id: e.target.value || null })}>
            <option value="">{t("Open shift (anyone can take it)")}</option>
            {employees.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.plannedHours} h)</option>)}
          </select>
        </Field>
        <Field label={t("Position")}>
          <select value={s.position} onChange={(e) => setS({ ...s, position: e.target.value })}>
            <option value="">–</option>
            {positions.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </Field>
        <Field label={t("Date")}><input type="date" value={s.day} onChange={(e) => setS({ ...s, day: e.target.value })} /></Field>
        <div className="row">
          <Field label={t("Start")}><input type="time" value={s.start} onChange={(e) => setS({ ...s, start: e.target.value })} /></Field>
          <Field label={t("End")}><input type="time" value={s.end} onChange={(e) => setS({ ...s, end: e.target.value })} /></Field>
        </div>
        <Field label={t("Break (minutes)")}><input type="number" value={s.break_minutes} onChange={(e) => setS({ ...s, break_minutes: Number(e.target.value) })} /></Field>
        <Field label={t("Note")}><input value={s.note} onChange={(e) => setS({ ...s, note: e.target.value })} /></Field>
        <label className="check"><input type="checkbox" checked={s.published} onChange={(e) => setS({ ...s, published: e.target.checked })} /> {t("Published")}</label>
      </div>
      <p className="small muted">{hours.toFixed(1)} h · {t("statutory break")}: {hours > 9 ? 45 : hours > 6 ? 30 : 0} min</p>
      {issues.map((i) => <div key={i.code} className={`small ${i.severity === "error" ? "error" : ""}`}>⚠ {t(i.message)}</div>)}
    </Modal>
  );
}

function StaffingSettingsDialog({ locationId, value, onClose, onSaved }: { locationId: string; value: any; onClose: () => void; onSaved: () => void }) {
  const [s, setS] = useState(value);
  const { fail } = useToast();
  const setRule = (i: number, patch: any) => setS({ ...s, rules: s.rules.map((r: any, j: number) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <Modal wide title={t("Staffing rules")} onClose={onClose} footer={<button className="btn primary" onClick={() => api.put(`/api/staff/settings?location_id=${locationId}`, s).then(onSaved).catch(fail)}>{t("Save")}</button>}>
      <p className="small muted">{t("One person per position handles this net revenue per hour. The planner adds staff when the forecast is higher and keeps the minimum during opening hours.")}</p>
      <table className="data">
        <thead><tr><th>{t("Position")}</th><th>{t("Net revenue per staff hour")}</th><th>{t("Min")}</th><th>{t("Max")}</th><th /></tr></thead>
        <tbody>
          {s.rules.map((r: any, i: number) => (
            <tr key={i}>
              <td><input value={r.position} onChange={(e) => setRule(i, { position: e.target.value })} /></td>
              <td><MoneyInput value={r.revenuePerStaffHour} onChange={(v) => setRule(i, { revenuePerStaffHour: v })} /></td>
              <td><input type="number" style={{ width: 70 }} value={r.min} onChange={(e) => setRule(i, { min: Number(e.target.value) })} /></td>
              <td><input type="number" style={{ width: 70 }} value={r.max ?? ""} onChange={(e) => setRule(i, { max: e.target.value === "" ? undefined : Number(e.target.value) })} /></td>
              <td><button className="btn ghost" onClick={() => setS({ ...s, rules: s.rules.filter((_: any, j: number) => j !== i) })}>🗑</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="btn" onClick={() => setS({ ...s, rules: [...s.rules, { position: "", revenuePerStaffHour: 10000, min: 0 }] })}>+ {t("Position")}</button>
      <div className="grid cols-3" style={{ marginTop: "1rem" }}>
        <Field label={t("Open from (hour)")}><input type="number" value={s.openFrom} onChange={(e) => setS({ ...s, openFrom: Number(e.target.value) })} /></Field>
        <Field label={t("Open until (hour, 25 = 1 am)")}><input type="number" value={s.openTo} onChange={(e) => setS({ ...s, openTo: Number(e.target.value) })} /></Field>
        <Field label={t("Target labour cost (%)")}><input type="number" value={s.targetLabourPercent} onChange={(e) => setS({ ...s, targetLabourPercent: Number(e.target.value) })} /></Field>
        <Field label={t("Shortest shift (h)")}><input type="number" value={s.minShiftHours} onChange={(e) => setS({ ...s, minShiftHours: Number(e.target.value) })} /></Field>
        <Field label={t("Longest shift (h)")}><input type="number" value={s.maxShiftHours} onChange={(e) => setS({ ...s, maxShiftHours: Number(e.target.value) })} /></Field>
        <Field label={t("Late after (minutes)")}><input type="number" value={s.lateGraceMinutes} onChange={(e) => setS({ ...s, lateGraceMinutes: Number(e.target.value) })} /></Field>
      </div>
      <label className="check"><input type="checkbox" checked={s.swapsNeedApproval} onChange={(e) => setS({ ...s, swapsNeedApproval: e.target.checked })} /> {t("Shift swaps need a manager's approval")}</label>
      <h3 style={{ marginTop: "1rem" }}>{t("Expected net revenue per weekday (used while there is little history)")}</h3>
      <div className="grid cols-4">
        {[1, 2, 3, 4, 5, 6, 0].map((d) => (
          <Field key={d} label={t(WEEKDAYS[d])}><MoneyInput value={s.baselineDailyRevenue[d]} onChange={(v) => setS({ ...s, baselineDailyRevenue: s.baselineDailyRevenue.map((x: number, j: number) => (j === d ? v : x)) })} /></Field>
        ))}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Live labour cost, leave and swaps, HACCP, team quality
// ---------------------------------------------------------------------------

export function LiveLabour() {
  const [loc, , select] = useLocationChoice();
  const { data, reload } = useApi<any>(loc ? `/api/staff/live?location_id=${loc}` : null, [loc]);
  useEffect(() => {
    const timer = setInterval(() => void reload(), 60_000);
    return () => clearInterval(timer);
  }, [reload]);
  return (
    <div>
      <div className="topbar"><h1 style={{ margin: 0 }}>{t("Live labour cost")}</h1>{select}</div>
      {data && <div style={{ maxWidth: 720 }}><LiveLabourCard live={data} /></div>}
    </div>
  );
}

export function Absences() {
  const { data: leave, reload } = useApi<any[]>(`/api/leave-requests?from=${addDays(today(), -30)}`);
  const { data: swaps, reload: reloadSwaps } = useApi<any[]>("/api/shift-swaps");
  const { data: employees } = useApi<any[]>("/api/employees");
  const { data: availability } = useApi<any[]>("/api/availability");
  const [add, setAdd] = useState<any | null>(null);
  const { notify, fail } = useToast();
  const decide = (url: string, approve: boolean, after: () => void) => api.post<any>(url, { approve }).then((r) => { if (r.reopenedShifts) notify(t("{n} shifts are now open shifts", { n: r.reopenedShifts })); after(); }).catch(fail);
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Leave & swaps")}</h1>
        <div className="spacer" />
        <button className="btn primary" onClick={() => setAdd({ employeeId: "", kind: "vacation", startsOn: today(), endsOn: today(), note: "", approve: true })}>+ {t("Enter absence")}</button>
      </div>
      <div className="grid cols-2">
        <div className="panel" style={{ padding: 0 }}>
          <h3 style={{ padding: "0.7rem 0.8rem 0" }}>{t("Leave requests")}</h3>
          <table className="data">
            <tbody>
              {leave?.map((l) => (
                <tr key={l.id}>
                  <td>{l.first_name} {l.last_name}<div className="small muted">{t(l.kind)} · {l.note}</div></td>
                  <td>{date(l.starts_on)}–{date(l.ends_on)}<div className="small muted">{l.days} {t("days")}</div></td>
                  <td><StatusBadge status={l.status} /></td>
                  <td className="right nowrap">{l.status === "requested" && <><button className="btn success small" onClick={() => decide(`/api/leave-requests/${l.id}/decide`, true, reload)}>✓</button> <button className="btn danger small" onClick={() => decide(`/api/leave-requests/${l.id}/decide`, false, reload)}>✕</button></>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!leave?.length && <Empty text={t("No leave requests")} />}
        </div>
        <div className="panel" style={{ padding: 0 }}>
          <h3 style={{ padding: "0.7rem 0.8rem 0" }}>{t("Shift swaps")}</h3>
          <table className="data">
            <tbody>
              {swaps?.map((w) => (
                <tr key={w.id}>
                  <td>{w.from_name} → {w.to_name ?? t("anyone")}<div className="small muted">{dateTime(w.starts_at)} · {w.position}</div></td>
                  <td><StatusBadge status={w.status} /></td>
                  <td className="right nowrap">{w.status === "accepted" && <><button className="btn success small" onClick={() => decide(`/api/shift-swaps/${w.id}/decide`, true, reloadSwaps)}>✓</button> <button className="btn danger small" onClick={() => decide(`/api/shift-swaps/${w.id}/decide`, false, reloadSwaps)}>✕</button></>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!swaps?.length && <Empty text={t("No shift swaps")} />}
        </div>
      </div>
      <div className="panel" style={{ padding: 0, marginTop: "1rem" }}>
        <h3 style={{ padding: "0.7rem 0.8rem 0" }}>{t("Availability of the team")}</h3>
        <table className="data">
          <tbody>
            {availability?.map((a) => (
              <tr key={a.id}><td>{a.first_name}</td><td>{a.date ? date(a.date) : t(WEEKDAYS[a.weekday])}</td><td>{a.start_time ? `${a.start_time}–${a.end_time}` : t("all day")}</td><td><span className={`badge ${a.kind === "available" ? "green" : "red"}`}>{t(a.kind)}</span></td><td className="small muted">{a.note}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {add && (
        <Modal title={t("Enter absence")} onClose={() => setAdd(null)} footer={<button className="btn primary" disabled={!add.employeeId} onClick={() => api.post<any>("/api/leave-requests", add).then((r) => { if (r.reopenedShifts) notify(t("{n} shifts are now open shifts", { n: r.reopenedShifts })); setAdd(null); void reload(); }).catch(fail)}>{t("Save")}</button>}>
          <div className="grid cols-2">
            <Field label={t("Employee")}><select value={add.employeeId} onChange={(e) => setAdd({ ...add, employeeId: e.target.value })}><option value="">–</option>{employees?.map((e) => <option key={e.id} value={e.id}>{e.first_name} {e.last_name}</option>)}</select></Field>
            <Field label={t("Type")}><select value={add.kind} onChange={(e) => setAdd({ ...add, kind: e.target.value })}>{["vacation", "sick", "unpaid", "training", "other"].map((k) => <option key={k} value={k}>{t(k)}</option>)}</select></Field>
            <Field label={t("From")}><input type="date" value={add.startsOn} onChange={(e) => setAdd({ ...add, startsOn: e.target.value })} /></Field>
            <Field label={t("To")}><input type="date" value={add.endsOn} onChange={(e) => setAdd({ ...add, endsOn: e.target.value })} /></Field>
            <Field label={t("Note")}><input value={add.note} onChange={(e) => setAdd({ ...add, note: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function HaccpLog() {
  const [loc, , select] = useLocationChoice();
  const [from, setFrom] = useState(addDays(today(), -6));
  const [to, setTo] = useState(today());
  const [category, setCategory] = useState("");
  const { data } = useApi<any>(loc ? `/api/haccp?from=${from}&to=${to}&location_id=${loc}${category ? `&category=${category}` : ""}` : null, [loc, from, to, category]);
  const statusBadge = (s: string) => <span className={`badge ${s === "ok" ? "green" : s === "open" ? "" : "red"}`}>{t(s === "high" ? "too high" : s === "low" ? "too low" : s)}</span>;
  return (
    <div>
      <div className="topbar no-print">
        <h1 style={{ margin: 0 }}>{t("HACCP log")}</h1>
        {select}
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">{t("All checklists")}</option>
          {["haccp", "hygiene", "opening", "closing", "cleaning", "shift", "general"].map((c) => <option key={c} value={c}>{t(c)}</option>)}
        </select>
        <div className="spacer" />
        <button className="btn" onClick={() => window.print()}>🖨 {t("Print")}</button>
      </div>
      <h1 className="print-only" style={{ display: "none" }}>{t("HACCP log")} {date(from)}–{date(to)}</h1>
      {data && (
        <>
          <div className="grid cols-4" style={{ marginBottom: "1rem" }}>
            <Kpi label={t("Checks")} value={data.summary.checks} />
            <Kpi label={t("Done")} value={data.summary.done} hint={data.summary.checks ? pct((data.summary.done / data.summary.checks) * 100) : undefined} />
            <Kpi label={t("Deviations")} value={<span className={data.summary.deviations ? "error" : ""}>{data.summary.deviations}</span>} />
            <Kpi label={t("Missed")} value={<span className={data.summary.missed ? "error" : ""}>{data.summary.missed}</span>} />
          </div>
          <div className="panel" style={{ padding: 0 }}>
            <table className="data">
              <thead><tr><th>{t("Due")}</th><th>{t("Checklist")}</th><th>{t("Check")}</th><th className="right">{t("Value")}</th><th>{t("Limits")}</th><th>{t("Status")}</th><th>{t("Corrective action")}</th><th>{t("By")}</th></tr></thead>
              <tbody>
                {data.rows.map((r: any, i: number) => (
                  <tr key={i}>
                    <td className="nowrap">{dateTime(r.dueAt)}</td><td>{r.checklist}{r.assignee && <div className="small muted">{r.assignee}</div>}</td><td>{r.item}</td>
                    <td className="right">{r.value != null ? `${r.value} ${r.unit ?? ""}` : r.hasPhoto ? "📷" : ""}</td>
                    <td className="small">{r.min != null || r.max != null ? `${r.min ?? "…"} – ${r.max ?? "…"} ${r.unit ?? ""}` : ""}</td>
                    <td>{statusBadge(r.status)}</td><td className="small">{r.correctiveAction}</td>
                    <td className="small">{r.doneBy}{r.doneAt && <div className="muted">{time(r.doneAt)}</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!data.rows.length && <Empty text={t("No checks in this period.")} />}
          </div>
        </>
      )}
    </div>
  );
}

export function TeamQuality() {
  const [loc, , select] = useLocationChoice();
  const [from, setFrom] = useState(addDays(today(), -29));
  const [to, setTo] = useState(today());
  const { data } = useApi<any>(loc ? `/api/team-quality?from=${from}&to=${to}&location_id=${loc}` : null, [loc, from, to]);
  const rate = (a: number, b: number) => (b ? pct((a / b) * 100) : "–");
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Team quality")}</h1>
        {select}
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <p className="small muted">{t("Score: 40 % checklists done, 30 % hygiene reminders confirmed, 30 % punctual shifts, minus 5 points per deviation without corrective action.")}</p>
      {data && (
        <>
          <div className="grid cols-4" style={{ marginBottom: "1rem" }}><Kpi label={t("Average score")} value={data.averageScore ?? "–"} /></div>
          <div className="panel" style={{ padding: 0 }}>
            <table className="data">
              <thead><tr><th>{t("Employee")}</th><th className="right">{t("Score")}</th><th className="right">{t("Hours")}</th><th className="right">{t("Checklists")}</th><th className="right">{t("Hygiene")}</th><th className="right">{t("Late")}</th><th className="right">{t("Shared tasks")}</th><th className="right">{t("Sales / hour")}</th></tr></thead>
              <tbody>
                {data.employees.map((e: any) => (
                  <tr key={e.employeeId}>
                    <td>{e.name}</td>
                    <td className="right"><span className={`badge ${e.score >= 85 ? "green" : e.score >= 70 ? "amber" : "red"}`}>{e.score}</span></td>
                    <td className="right">{e.hours}</td>
                    <td className="right">{e.checklistsDone}/{e.checklistsAssigned} <span className="small muted">{rate(e.checklistsDone, e.checklistsAssigned)}</span></td>
                    <td className="right">{e.hygieneConfirmed}/{e.hygieneDue} <span className="small muted">{rate(e.hygieneConfirmed, e.hygieneDue)}</span></td>
                    <td className="right">{e.lateShifts}/{e.shifts}{e.lateMinutes ? <div className="small muted">{e.lateMinutes} min</div> : null}</td>
                    <td className="right">{e.sharedItems}</td>
                    <td className="right">{money(e.salesPerHour)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!data.employees.length && <Empty text={t("No shifts in this period.")} />}
          </div>
        </>
      )}
    </div>
  );
}
