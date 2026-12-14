import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../../api";
import { Field, Modal, MoneyInput, useToast } from "../../components/ui";
import { money } from "../../format";
import { useApi } from "../../hooks";
import { t } from "../../i18n";
import { dayLabel, num, usePlanningLocation, weatherIcon } from "./shared";

const KINDS = ["own_event", "private_party", "catering", "local_event", "sports", "festival", "fair", "promotion", "closure"] as const;
const KIND_ICON: Record<string, string> = { own_event: "🎤", private_party: "🥂", catering: "🍱", local_event: "📍", sports: "⚽", festival: "🎪", fair: "🏛️", promotion: "🏷️", closure: "🔒" };
const STATUS_COLOR: Record<string, string> = { idea: "", planned: "blue", confirmed: "green", done: "green", cancelled: "red" };
/** kinds that bring their own guests; the others change normal demand */
const OWN_GUESTS = new Set(["own_event", "private_party", "catering"]);

interface EventRow {
  id: string;
  name: string;
  kind: string;
  status: string;
  starts_at: string;
  ends_at: string;
  expected_guests: number | null;
  impact_percent: number | null;
  ticket_price: number;
  budget: number;
  menu: { productId: string; perGuest: number }[];
  notes: string | null;
  location_id: string | null;
}

const timeOf = (s: string) => s.slice(11, 16);

/** Events list: own events and local events that change demand. */
export function EventsPage() {
  const { locationId, picker } = usePlanningLocation();
  const { data, reload } = useApi<EventRow[]>(locationId ? `/api/events?location_id=${locationId}&limit=300` : null);
  const [creating, setCreating] = useState(false);
  const [showPast, setShowPast] = useState(false);
  const nav = useNavigate();
  const today = new Date().toISOString().slice(0, 10);
  const list = (data ?? []).filter((e) => (showPast ? e.ends_at.slice(0, 10) < today : e.ends_at.slice(0, 10) >= today));
  if (showPast) list.reverse();
  return (
    <div className="stack" style={{ gap: "0.8rem", maxWidth: 880 }}>
      <div className="topbar" style={{ marginBottom: 0 }}>
        <h1 style={{ margin: 0 }}>🎉 {t("Events")}</h1>
        <div className="spacer" />
        {picker}
        <button className="btn primary" onClick={() => setCreating(true)}>＋ {t("Event")}</button>
      </div>
      <p className="small muted" style={{ margin: 0 }}>{t("Plan your own events with staff, purchasing and margin, and record local events (matches, festivals, fairs) so the forecast accounts for them.")}</p>
      <div className="tabs" style={{ marginBottom: 0 }}>
        <button className={!showPast ? "active" : ""} onClick={() => setShowPast(false)}>{t("Upcoming")}</button>
        <button className={showPast ? "active" : ""} onClick={() => setShowPast(true)}>{t("Past")}</button>
      </div>
      {!list.length && <p className="muted">{t("No events yet. Create one or ask the assistant to plan one.")}</p>}
      {list.map((e) => (
        <div key={e.id} className="list-card" onClick={() => nav(`/admin/events/${e.id}`)}>
          <div>
            <div><strong>{KIND_ICON[e.kind]} {e.name}</strong></div>
            <div className="small muted">{dayLabel(e.starts_at, { weekday: "short", day: "numeric", month: "short" })}, {timeOf(e.starts_at)}–{timeOf(e.ends_at)} · {t(`event_${e.kind}`)}</div>
          </div>
          <div className="stack" style={{ alignItems: "flex-end", gap: "0.2rem" }}>
            <span className={`badge ${STATUS_COLOR[e.status]}`}>{t(`status_${e.status}`)}</span>
            <span className="small muted nowrap">{e.expected_guests ? `${e.expected_guests} ${t("guests")}` : e.impact_percent != null ? `${e.impact_percent > 0 ? "+" : ""}${e.impact_percent} %` : ""}</span>
          </div>
        </div>
      ))}
      {creating && <EventForm locationId={locationId} onClose={() => setCreating(false)} onSaved={(e) => { setCreating(false); void reload(); nav(`/admin/events/${e.id}`); }} />}
    </div>
  );
}

function EventForm({ event, locationId, onClose, onSaved }: { event?: EventRow; locationId: string; onClose: () => void; onSaved: (e: EventRow) => void }) {
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const [f, setF] = useState({
    name: event?.name ?? "",
    kind: event?.kind ?? "own_event",
    status: event?.status ?? "idea",
    date: event?.starts_at.slice(0, 10) ?? tomorrow,
    from: event ? timeOf(event.starts_at) : "18:00",
    to: event ? timeOf(event.ends_at) : "23:00",
    endDate: event?.ends_at.slice(0, 10) ?? "",
    expected_guests: event?.expected_guests ?? null,
    impact_percent: event?.impact_percent ?? null,
    ticket_price: event?.ticket_price ?? 0,
    budget: event?.budget ?? 0,
    notes: event?.notes ?? "",
  });
  const { fail } = useToast();
  const own = OWN_GUESTS.has(f.kind);
  const save = () => {
    const endDate = f.endDate || (f.to < f.from ? new Date(new Date(`${f.date}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10) : f.date);
    const payload = {
      location_id: event?.location_id ?? locationId, name: f.name, kind: f.kind, status: f.status, starts_at: `${f.date}T${f.from}`, ends_at: `${endDate}T${f.to}`,
      expected_guests: own ? f.expected_guests : null, impact_percent: own || f.kind === "closure" ? null : f.impact_percent, ticket_price: own ? f.ticket_price : 0, budget: f.budget, notes: f.notes || null,
    };
    (event ? api.put<EventRow>(`/api/events/${event.id}`, payload) : api.post<EventRow>("/api/events", payload)).then(onSaved).catch(fail);
  };
  const num = (v: string) => (v === "" ? null : Number(v));
  return (
    <Modal title={event ? t("Edit event") : t("New event")} onClose={onClose} footer={<><button className="btn" onClick={onClose}>{t("Cancel")}</button><button className="btn primary" disabled={f.name.length < 2} onClick={save}>{t("Save")}</button></>}>
      <div className="stack">
        <Field label={t("Name")}><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={t("e.g. Live jazz evening")} /></Field>
        <div className="grid cols-2">
          <Field label={t("Type")}>
            <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{KINDS.map((k) => <option key={k} value={k}>{KIND_ICON[k]} {t(`event_${k}`)}</option>)}</select>
          </Field>
          <Field label={t("Status")}>
            <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{["idea", "planned", "confirmed", "done", "cancelled"].map((s) => <option key={s} value={s}>{t(`status_${s}`)}</option>)}</select>
          </Field>
        </div>
        <div className="grid cols-3">
          <Field label={t("Date")}><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label={t("From")}><input type="time" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          <Field label={t("To")}><input type="time" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        </div>
        <Field label={t("Ends on (multi-day events)")}><input type="date" value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></Field>
        {own ? (
          <div className="grid cols-3">
            <Field label={t("Expected guests")}><input inputMode="numeric" value={f.expected_guests ?? ""} onChange={(e) => setF({ ...f, expected_guests: num(e.target.value) })} /></Field>
            <Field label={t("Ticket / price per guest")}><MoneyInput value={f.ticket_price} onChange={(v) => setF({ ...f, ticket_price: v })} /></Field>
            <Field label={t("Other costs (artist, decoration)")}><MoneyInput value={f.budget} onChange={(v) => setF({ ...f, budget: v })} /></Field>
          </div>
        ) : f.kind !== "closure" ? (
          <Field label={t("Expected effect on business in % (empty = learn from history)")}><input inputMode="numeric" value={f.impact_percent ?? ""} onChange={(e) => setF({ ...f, impact_percent: num(e.target.value) })} placeholder="+20" /></Field>
        ) : null}
        <Field label={t("Notes")}><textarea rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

interface Plan {
  event: EventRow;
  duration_hours: number;
  forecast: { date: string; revenue: number; low: number; high: number; guests: number; weather: { weather_code: number; temp_max: number; text: string } | null; calendar: string[] }[];
  staffing: { service: number; bar: number; kitchen: number; total: number; staff_hours: number; labour_cost: number; note: string };
  menu: { product_id: string; name: string; unit: string; quantity: number; price: number; revenue: number; cost: number }[];
  purchasing: { event_only: { product_id: string; name: string; unit: string; quantity: number; on_hand: number; shortfall: number; supplier: string | null }[]; including_normal_demand: { product_id: string; name: string; unit: string; quantity: number; on_hand: number; shortfall: number }[] };
  economics: { ticket_revenue: number; menu_revenue: number; revenue: number; menu_cost: number; labour_cost: number; other_costs: number; costs: number; margin: number; margin_percent: number | null; break_even_guests: number | null };
  tasks: { id: string; text: string; due_date: string; state: string; done?: boolean }[];
  actual: { orders: number; revenue: number; guests: number } | null;
}

/** Event detail: plan, tasks, menu, purchasing, margin. */
export function EventDetail() {
  const { id } = useParams();
  const { data: plan, reload } = useApi<Plan>(`/api/events/${id}/plan`, [id]);
  const { data: products } = useApi<{ id: string; name: string; kind: string; price: number }[]>("/api/products?active=true&limit=2000");
  const [editing, setEditing] = useState(false);
  const [addProduct, setAddProduct] = useState("");
  const { fail, notify } = useToast();
  const nav = useNavigate();
  if (!plan) return <p className="muted">{t("Loading…")}</p>;
  const e = plan.event;
  const own = OWN_GUESTS.has(e.kind);

  const toggle = (taskId: string, done: boolean) => api.post(`/api/events/${e.id}/tasks/${taskId}`, { done }).then(reload).catch(fail);
  const saveMenu = (menu: EventRow["menu"]) => api.patch(`/api/events/${e.id}`, { menu }).then(reload).catch(fail);
  const remove = () => api.del(`/api/events/${e.id}`).then(() => (notify(t("Deleted")), nav("/admin/events"))).catch(fail);
  const ask = `/admin/assistant?q=${encodeURIComponent(t("Review the plan for the event \"{name}\" on {date} and give me concrete recommendations (staff, purchasing, marketing, pricing).", { name: e.name, date: dayLabel(e.starts_at, { day: "numeric", month: "numeric", year: "numeric" }) }))}`;

  return (
    <div className="stack" style={{ gap: "0.9rem", maxWidth: 980 }}>
      <div className="topbar" style={{ marginBottom: 0 }}>
        <Link to="/admin/events" className="btn ghost">←</Link>
        <h1 style={{ margin: 0, flex: 1 }}>{KIND_ICON[e.kind]} {e.name}</h1>
        <span className={`badge ${STATUS_COLOR[e.status]}`}>{t(`status_${e.status}`)}</span>
        <button className="btn" onClick={() => setEditing(true)}>{t("Edit")}</button>
      </div>
      <div className="small muted">{dayLabel(e.starts_at, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}, {timeOf(e.starts_at)}–{timeOf(e.ends_at)} · {t(`event_${e.kind}`)}{e.notes ? ` · ${e.notes}` : ""}</div>
      <Link to={ask} className="btn accent" style={{ alignSelf: "flex-start" }}>✨ {t("Ask the assistant about this event")}</Link>

      <div className="kpi-row">
        {own ? (
          <>
            <div className="panel kpi"><span className="label">{t("Expected revenue")}</span><span className="value">{money(plan.economics.revenue)}</span><span className="small muted">{e.expected_guests ?? 0} {t("guests")}</span></div>
            <div className="panel kpi"><span className="label">{t("Costs")}</span><span className="value">{money(plan.economics.costs)}</span><span className="small muted">{t("Goods")} {money(plan.economics.menu_cost)} · {t("Staff")} {money(plan.economics.labour_cost)}</span></div>
            <div className="panel kpi"><span className="label">{t("Margin")}</span><span className="value" style={{ color: plan.economics.margin < 0 ? "var(--danger)" : undefined }}>{money(plan.economics.margin)}</span><span className="small muted">{plan.economics.margin_percent != null ? `${num(plan.economics.margin_percent)} %` : ""}{plan.economics.break_even_guests ? ` · ${t("break-even at {n} guests", { n: plan.economics.break_even_guests })}` : ""}</span></div>
            <div className="panel kpi"><span className="label">{t("Extra staff")}</span><span className="value">{plan.staffing.total}</span><span className="small muted">{t("{s} service · {b} bar · {k} kitchen", { s: plan.staffing.service, b: plan.staffing.bar, k: plan.staffing.kitchen })}</span></div>
          </>
        ) : (
          plan.forecast.slice(0, 4).map((d) => (
            <div key={d.date} className="panel kpi"><span className="label">{dayLabel(d.date)} {weatherIcon(d.weather?.weather_code)}</span><span className="value">{money(d.revenue)}</span><span className="small muted">{money(d.low)} – {money(d.high)} · {Math.round(d.guests)} {t("guests")}</span></div>
          ))
        )}
      </div>
      {plan.actual && <div className="insight info"><div className="title">{t("Result")}</div><div className="detail">{t("{orders} orders, {guests} guests, revenue {revenue}", { orders: plan.actual.orders, guests: plan.actual.guests, revenue: money(plan.actual.revenue) })}</div></div>}

      <div className="grid cols-2">
        <div className="panel">
          <h3>{t("To-do")}</h3>
          {plan.tasks.map((x) => (
            <label key={x.id} className={`task ${x.done ? "done" : ""}`}>
              <input type="checkbox" checked={!!x.done} onChange={(ev) => void toggle(x.id, ev.target.checked)} />
              <span className="text">{x.text}<div className={`small ${x.state === "overdue" ? "error" : "muted"}`}>{t("due")} {dayLabel(x.due_date)}{x.state === "overdue" ? ` · ${t("overdue")}` : ""}</div></span>
            </label>
          ))}
        </div>
        <div className="stack">
          {own && (
            <div className="panel stack">
              <h3>{t("Menu per guest")}</h3>
              <table className="data">
                <tbody>
                  {plan.menu.map((m) => {
                    const per = e.menu.find((x) => x.productId === m.product_id)?.perGuest ?? 0;
                    return (
                      <tr key={m.product_id}>
                        <td>{m.name}<div className="small muted">{num(m.quantity)} {m.unit} · {money(m.revenue)}</div></td>
                        <td className="right nowrap">
                          <input style={{ width: 64 }} inputMode="decimal" defaultValue={per} onBlur={(ev) => void saveMenu(e.menu.map((x) => (x.productId === m.product_id ? { ...x, perGuest: Number(ev.target.value.replace(",", ".")) || 0 } : x)))} /> / {t("guest")}
                          <button className="btn ghost" onClick={() => void saveMenu(e.menu.filter((x) => x.productId !== m.product_id))}>✕</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="row">
                <select style={{ flex: 1 }} value={addProduct} onChange={(ev) => setAddProduct(ev.target.value)}>
                  <option value="">{t("Add product…")}</option>
                  {products?.filter((p) => p.kind !== "ingredient" && p.kind !== "gift_card" && !e.menu.some((m) => m.productId === p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <button className="btn" disabled={!addProduct} onClick={() => { void saveMenu([...e.menu, { productId: addProduct, perGuest: 1 }]); setAddProduct(""); }}>＋</button>
              </div>
            </div>
          )}
          <div className="panel">
            <h3>{t("Purchase list")}</h3>
            {!plan.purchasing.event_only.length && !plan.purchasing.including_normal_demand.length ? <p className="small muted">{own ? t("Add menu items with recipes to get the purchase list.") : t("No shortfalls expected.")}</p> : (
              <table className="data">
                <thead><tr><th>{t("Item")}</th><th className="right">{t("Need")}</th><th className="right">{t("Stock")}</th></tr></thead>
                <tbody>
                  {(own ? plan.purchasing.event_only : plan.purchasing.including_normal_demand).map((i) => (
                    <tr key={i.product_id}><td>{i.name}</td><td className="right">{num(i.quantity)} {i.unit}</td><td className={`right ${i.shortfall > 0 ? "gap-neg" : ""}`}>{num(i.on_hand)}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
            {own && <p className="small muted">{plan.staffing.note}</p>}
          </div>
        </div>
      </div>
      <button className="btn danger" style={{ alignSelf: "flex-start" }} onClick={remove}>{t("Delete event")}</button>
      {editing && <EventForm event={e} locationId={e.location_id ?? ""} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void reload(); }} />}
    </div>
  );
}
