import { useState } from "react";
import { api } from "../../api";
import { CrudPage } from "../../components/CrudPage";
import { Empty, Field, Modal, MoneyInput, StatusBadge, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { dateTime } from "../../format";
import { t } from "../../i18n";

type Rules = { tags?: string[]; minSpend?: number; maxSpend?: number; minVisits?: number; lastVisitBeforeDays?: number; lastVisitWithinDays?: number; birthdayInDays?: number; tier?: string; locationId?: string };

function RulesEditor({ rules, onChange }: { rules: Rules; onChange: (r: Rules) => void }) {
  const [preview, setPreview] = useState<{ count: number; optedIn: number } | null>(null);
  const { fail } = useToast();
  const num = (k: keyof Rules) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...rules, [k]: e.target.value === "" ? undefined : Number(e.target.value) });
  return (
    <div className="stack" style={{ marginTop: "0.8rem" }}>
      <h3>{t("Rules")}</h3>
      <div className="grid cols-3">
        <Field label={t("Tags (comma separated)")}><input value={(rules.tags ?? []).join(", ")} onChange={(e) => onChange({ ...rules, tags: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} /></Field>
        <Field label={t("Spent at least")}><MoneyInput value={rules.minSpend ?? null} onChange={(c) => onChange({ ...rules, minSpend: c || undefined })} /></Field>
        <Field label={t("Spent at most")}><MoneyInput value={rules.maxSpend ?? null} onChange={(c) => onChange({ ...rules, maxSpend: c || undefined })} /></Field>
        <Field label={t("Visits at least")}><input type="number" value={rules.minVisits ?? ""} onChange={num("minVisits")} /></Field>
        <Field label={t("No visit for (days)")}><input type="number" value={rules.lastVisitBeforeDays ?? ""} onChange={num("lastVisitBeforeDays")} /></Field>
        <Field label={t("Visited within (days)")}><input type="number" value={rules.lastVisitWithinDays ?? ""} onChange={num("lastVisitWithinDays")} /></Field>
        <Field label={t("Birthday within (days)")}><input type="number" value={rules.birthdayInDays ?? ""} onChange={num("birthdayInDays")} /></Field>
        <Field label={t("Loyalty tier")}><input value={rules.tier ?? ""} onChange={(e) => onChange({ ...rules, tier: e.target.value || undefined })} /></Field>
      </div>
      <div className="row">
        <button className="btn" onClick={() => api.post<{ count: number; optedIn: number }>("/api/segments/preview", rules).then(setPreview).catch(fail)}>{t("Preview")}</button>
        {preview && <span>{t("{n} customers, {m} with marketing consent", { n: preview.count, m: preview.optedIn })}</span>}
      </div>
    </div>
  );
}

export function Segments() {
  return (
    <CrudPage
      title={t("Customer segments")}
      path="segments"
      search={false}
      fields={[{ key: "name", label: t("Name"), required: true, list: true }]}
      defaults={{ rules: {} }}
      extraKeys={["rules"]}
      extraForm={(row, setRow) => <RulesEditor rules={row.rules ?? {}} onChange={(rules) => setRow({ ...row, rules })} />}
    />
  );
}

export function Campaigns() {
  const { fail, notify } = useToast();
  return (
    <div className="stack">
      <CrudPage
        title={t("Campaigns")}
        path="campaigns"
        search={false}
        fields={[
          { key: "name", label: t("Name"), required: true, list: true },
          { key: "channel", label: t("Channel"), type: "select", required: true, list: true, options: [{ value: "email", label: t("E-mail") }, { value: "sms", label: "SMS" }] },
          { key: "segment_id", label: t("Segment"), type: "select", source: ["/api/segments", "name"], list: true },
          {
            key: "trigger", label: t("Trigger"), type: "select", required: true, list: true,
            options: [
              { value: "manual", label: t("Send once") }, { value: "birthday", label: t("Birthday") }, { value: "win_back", label: t("Win back (no visit for N days)") },
              { value: "welcome", label: t("Welcome (new customer)") }, { value: "after_visit", label: t("N days after a visit") },
            ],
          },
          { key: "trigger_days", label: t("Days (for automations)"), type: "number" },
          { key: "subject", label: t("Subject (e-mail)") },
          { key: "body", label: t("Message ({first_name}, {points}, {company})"), type: "textarea", required: true },
          { key: "status", label: t("Status"), type: "select", required: true, list: true, options: ["draft", "scheduled", "active", "paused"].map((s) => ({ value: s, label: t(s) })) },
          { key: "scheduled_at", label: t("Send at"), type: "datetime" },
          { key: "sent_count", label: t("Sent"), list: true, hideInForm: true },
        ]}
        defaults={{ channel: "email", trigger: "manual", status: "draft" }}
        rowActions={(row, reload) =>
          row.trigger === "manual" && row.status !== "sent" ? (
            <button className="btn" onClick={() => confirm(t("Send this campaign now?")) && api.post<{ sent: number }>(`/api/campaigns/${row.id}/send`, {}).then((r) => { notify(t("{n} messages queued", { n: r.sent })); reload(); }).catch(fail)}>✉ {t("Send")}</button>
          ) : null
        }
      />
      <p className="small muted">{t("Only customers with marketing consent receive campaigns. Every e-mail contains an unsubscribe link.")}</p>
    </div>
  );
}

export function Reviews() {
  const { data, reload } = useApi<any[]>("/api/reviews");
  const [reply, setReply] = useState<{ id: string; text: string } | null>(null);
  const { fail } = useToast();
  const avg = data?.length ? data.reduce((s, r) => s + r.rating, 0) / data.length : 0;
  return (
    <div>
      <div className="topbar"><h1 style={{ margin: 0 }}>{t("Reviews")}</h1><div className="spacer" />{data?.length ? <strong>★ {avg.toFixed(1)} · {data.length}</strong> : null}</div>
      {data && !data.length ? <Empty text={t("No reviews yet. Turn on review requests under Integrations.")} /> : (
        <div className="stack">
          {data?.map((r) => (
            <div key={r.id} className="panel">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <strong>{"★".repeat(r.rating)}{"☆".repeat(5 - r.rating)} {r.customer_name}</strong>
                <span className="small muted">{dateTime(r.received_at)}</span>
              </div>
              {r.comment && <p>{r.comment}</p>}
              {r.reply ? <p className="small muted">↳ {r.reply}</p> : <button className="btn ghost" onClick={() => setReply({ id: r.id, text: "" })}>{t("Reply")}</button>}
            </div>
          ))}
        </div>
      )}
      {reply && (
        <Modal title={t("Reply")} onClose={() => setReply(null)} footer={<button className="btn primary" disabled={!reply.text} onClick={() => api.post(`/api/reviews/${reply.id}/reply`, { reply: reply.text }).then(() => { setReply(null); void reload(); }).catch(fail)}>{t("Send")}</button>}>
          <textarea rows={5} value={reply.text} onChange={(e) => setReply({ ...reply, text: e.target.value })} />
        </Modal>
      )}
    </div>
  );
}

export function Outbox() {
  const { data } = useApi<any[]>("/api/outbox");
  return (
    <div>
      <div className="topbar"><h1 style={{ margin: 0 }}>{t("Sent messages")}</h1></div>
      <div className="panel" style={{ padding: 0 }}>
        {data && !data.length ? <Empty text={t("No entries yet")} /> : (
          <table className="data">
            <thead><tr><th>{t("Date")}</th><th>{t("Channel")}</th><th>{t("Recipient")}</th><th>{t("Subject")}</th><th>{t("Purpose")}</th><th>{t("Status")}</th></tr></thead>
            <tbody>
              {data?.map((m) => (
                <tr key={m.id}><td>{dateTime(m.created_at)}</td><td>{m.channel}</td><td>{m.recipient}</td><td>{m.subject}</td><td className="small">{t(m.purpose ?? "")}</td><td><StatusBadge status={m.status} />{m.error && <div className="small error">{m.error}</div>}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Opening, closing and HACCP checklists with schedule and required proof. */
export function TaskLists() {
  const { data: runs } = useApi<any[]>("/api/task-runs");
  return (
    <div className="stack">
      <CrudPage
        title={t("Checklists")}
        path="task-lists"
        search={false}
        fields={[
          { key: "name", label: t("Name"), required: true, list: true },
          { key: "category", label: t("Category"), type: "select", list: true, options: ["general", "opening", "closing", "haccp", "hygiene", "shift", "cleaning"].map((c) => ({ value: c, label: t(c) })) },
          { key: "location_id", label: t("Location"), type: "select", source: ["/api/locations", "name"], list: true },
          { key: "role_id", label: t("Role (empty = everyone)"), type: "select", source: ["/api/roles", "name"] },
          { key: "active", label: t("Active"), type: "bool", list: true },
        ]}
        defaults={{ active: true, items: [], schedule: null, run_on: "schedule", category: "general", blocking: false, interval_minutes: null }}
        extraKeys={["items", "schedule", "run_on", "interval_minutes", "blocking"]}
        extraForm={(row, setRow) => {
          const items = (row.items ?? []) as { id: string; text: string; proof: string; min?: number | null; max?: number | null; unit?: string | null; hint?: string | null }[];
          const setItems = (next: typeof items) => setRow({ ...row, items: next });
          const sched = row.schedule as { days: number[]; time: string } | null;
          const runOn = row.run_on ?? "schedule";
          const num = (v: string) => (v === "" ? null : Number(v.replace(",", ".")));
          return (
            <div className="stack" style={{ marginTop: "0.8rem" }}>
              <h3>{t("When")}</h3>
              <div className="row">
                {[["schedule", "On a schedule"], ["manual", "On demand"], ["clock_in", "At check-in"], ["clock_out", "At check-out"], ["interval", "Reminder during the shift"]].map(([v, l]) => (
                  <button key={v} type="button" className={`btn ${runOn === v ? "primary" : ""}`} onClick={() => setRow({ ...row, run_on: v, schedule: v === "schedule" ? (sched ?? { days: [1, 2, 3, 4, 5, 6, 0], time: "09:00" }) : null, interval_minutes: v === "interval" ? (row.interval_minutes ?? 60) : null })}>{t(l)}</button>
                ))}
              </div>
              {runOn === "schedule" && sched && (
                <div className="row">
                  {WEEKDAYS.map((d, i) => (
                    <label key={d} className="check"><input type="checkbox" checked={sched.days.includes(i)} onChange={(e) => setRow({ ...row, schedule: { ...sched, days: e.target.checked ? [...sched.days, i] : sched.days.filter((x) => x !== i) } })} /> {t(d)}</label>
                  ))}
                  <input type="time" value={sched.time} onChange={(e) => setRow({ ...row, schedule: { ...sched, time: e.target.value } })} />
                </div>
              )}
              {runOn === "interval" && <label className="row">{t("Every")} <input type="number" style={{ width: 80 }} value={row.interval_minutes ?? 60} onChange={(e) => setRow({ ...row, interval_minutes: Number(e.target.value) })} /> {t("minutes for everyone on shift")}</label>}
              {runOn === "clock_out" && <label className="check"><input type="checkbox" checked={!!row.blocking} onChange={(e) => setRow({ ...row, blocking: e.target.checked })} /> {t("Check-out only possible when done")}</label>}
              <h3>{t("Tasks")}</h3>
              {items.map((it, i) => (
                <div key={it.id} className="stack" style={{ borderBottom: "1px solid var(--line)", paddingBottom: 6 }}>
                  <div className="row">
                    <input style={{ flex: 1 }} value={it.text} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
                    <select value={it.proof} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, proof: e.target.value } : x)))}>
                      {[["none", "Tick"], ["number", "Measured value"], ["signature", "Initials"], ["photo", "Photo"]].map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
                    </select>
                    <button type="button" className="btn ghost" onClick={() => setItems(items.filter((_, j) => j !== i))}>🗑</button>
                  </div>
                  {it.proof === "number" && (
                    <div className="row small">
                      {t("Min")} <input style={{ width: 70 }} value={it.min ?? ""} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, min: num(e.target.value) } : x)))} />
                      {t("Max")} <input style={{ width: 70 }} value={it.max ?? ""} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, max: num(e.target.value) } : x)))} />
                      {t("Unit")} <input style={{ width: 60 }} value={it.unit ?? ""} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, unit: e.target.value || null } : x)))} />
                    </div>
                  )}
                  <input className="small" placeholder={t("Instruction for the team (optional)")} value={it.hint ?? ""} onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, hint: e.target.value || null } : x)))} />
                </div>
              ))}
              <button type="button" className="btn" onClick={() => setItems([...items, { id: crypto.randomUUID().slice(0, 8), text: "", proof: "none" }])}>+ {t("Task")}</button>
            </div>
          );
        }}
      />
      <div className="panel" style={{ padding: 0 }}>
        <h3 style={{ padding: "0.6rem 0.8rem 0" }}>{t("Recent runs")}</h3>
        <table className="data">
          <tbody>
            {runs?.slice(0, 50).map((r) => (
              <tr key={r.id}><td>{r.name}</td><td>{dateTime(r.due_at)}</td><td><StatusBadge status={r.status} /></td><td className="small muted">{(r.results ?? []).length}/{(r.items ?? []).length}</td><td>{dateTime(r.completed_at)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

