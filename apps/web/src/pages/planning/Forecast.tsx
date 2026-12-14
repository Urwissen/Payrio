import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api";
import { Field, useToast } from "../../components/ui";
import { money } from "../../format";
import { useApi } from "../../hooks";
import { t } from "../../i18n";
import { dayLabel, num, usePlanningLocation, weatherIcon } from "./shared";

interface Factor {
  tag: string;
  label: string;
  factor: number;
  samples: number;
}
interface Day {
  date: string;
  weekday: number;
  closed: boolean;
  revenue: number;
  low: number;
  high: number;
  orders: number;
  guests: number;
  confidence: "low" | "medium" | "high";
  baseline: { revenue: number; samples: number };
  factors: Factor[];
  extra: { label: string; revenue: number; guests: number }[];
  weather: { weather_code: number | null; temp_max: number | null; temp_min: number | null; precipitation_mm: number | null; text: string } | null;
  calendar: string[];
  events: { id: string; name: string; kind: string }[];
  reservations: { count: number; covers: number };
}
interface Forecast {
  location: { name: string };
  history_days: number;
  days: Day[];
  learned: Factor[];
  notes: string[];
}
interface StaffDay {
  date: string;
  hours: { hour: number; guests: number; service: number; bar: number; kitchen: number; total: number; scheduled: number; gap: number }[];
  staff_hours_needed: number;
  staff_hours_scheduled: number;
  estimated_labour_cost: number;
  labour_percent: number | null;
}
interface Demand {
  from: string;
  to: string;
  products: { product_id: string; name: string; unit: string; quantity: number }[];
  ingredients: { product_id: string; name: string; unit: string; quantity: number; on_hand: number; shortfall: number; supplier: string | null; lead_time_days: number | null }[];
}

const CONF = { low: "amber", medium: "blue", high: "green" } as const;

/** Demand forecast with explanations, staff per hour, purchasing needs and accuracy. */
export function ForecastPage() {
  const { locationId, picker } = usePlanningLocation();
  const [tab, setTab] = useState<"days" | "purchasing" | "accuracy" | "settings">("days");
  const { data: f, loading } = useApi<Forecast>(locationId ? `/api/planning/forecast?location_id=${locationId}&days=14` : null);
  const [selected, setSelected] = useState(0);
  const day = f?.days[selected];

  return (
    <div className="stack" style={{ gap: "0.9rem" }}>
      <div className="topbar" style={{ marginBottom: 0 }}>
        <h1 style={{ margin: 0 }}>📈 {t("Forecast")}</h1>
        <div className="spacer" />
        {picker}
      </div>
      <div className="tabs" style={{ marginBottom: 0 }}>
        {(["days", "purchasing", "accuracy", "settings"] as const).map((k) => (
          <button key={k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>
            {t({ days: "Days & staff", purchasing: "Purchasing", accuracy: "Accuracy", settings: "Settings" }[k])}
          </button>
        ))}
      </div>

      {tab === "days" && (
        <>
          {loading && !f && <p className="muted">{t("Calculating forecast…")}</p>}
          {f?.notes.map((n) => <div key={n} className="insight info"><div className="detail">{n}</div></div>)}
          {f && (
            <div className="panel">
              <ForecastChart days={f.days} selected={selected} onSelect={setSelected} />
            </div>
          )}
          {f && (
            <div className="scroll-x">
              {f.days.map((d, i) => (
                <button key={d.date} className={`day-card ${i === selected ? "active" : ""} ${d.closed ? "closed" : ""}`} onClick={() => setSelected(i)}>
                  <span className="small"><strong>{dayLabel(d.date)}</strong> {weatherIcon(d.weather?.weather_code)}{d.weather?.temp_max != null ? ` ${Math.round(d.weather.temp_max)}°` : ""}</span>
                  {d.closed && !d.extra.length ? <span className="rev muted">{t("Closed")}</span> : <span className="rev">{money(d.revenue)}</span>}
                  {!d.closed && <span className="range">{money(d.low)} – {money(d.high)}</span>}
                  <span className="small muted">{Math.round(d.guests)} {t("guests")}{d.reservations.covers ? ` · ${d.reservations.covers} ${t("reserved")}` : ""}</span>
                  {(d.calendar.length > 0 || d.events.length > 0) && <span className="small" style={{ color: "var(--warning)" }}>★ {[...d.calendar, ...d.events.map((e) => e.name)].join(", ")}</span>}
                </button>
              ))}
            </div>
          )}
          {day && <DayDetail locationId={locationId} day={day} />}
          {f && f.learned.length > 0 && (
            <div className="panel">
              <h3>{t("What the forecast has learned")}</h3>
              <p className="small muted">{t("Effect compared to a normal day, learned from {n} days of sales.", { n: f.history_days })}</p>
              <div className="row">
                {f.learned.slice(0, 16).map((l) => (
                  <span key={l.tag} className={`badge ${l.factor >= 1 ? "green" : "red"}`}>{l.label} {l.factor >= 1 ? "+" : ""}{Math.round((l.factor - 1) * 100)} % ({l.samples})</span>
                ))}
              </div>
            </div>
          )}
        </>
      )}
      {tab === "purchasing" && locationId && <Purchasing locationId={locationId} />}
      {tab === "accuracy" && locationId && <Accuracy locationId={locationId} />}
      {tab === "settings" && locationId && <ProfileSettings locationId={locationId} />}
    </div>
  );
}

function ForecastChart({ days, selected, onSelect }: { days: Day[]; selected: number; onSelect: (i: number) => void }) {
  const max = Math.max(1, ...days.map((d) => d.high));
  return (
    <div>
      <div className="fc-chart" role="img" aria-label={t("Expected revenue per day with range")}>
        {days.map((d, i) => (
          <div key={d.date} className={`fc-col ${i === selected ? "active" : ""}`} onClick={() => onSelect(i)} data-label={`${dayLabel(d.date)}: ${money(d.revenue)} (${money(d.low)} – ${money(d.high)})`}>
            <div className="fc-range" style={{ bottom: `${(d.low / max) * 100}%`, height: `${((d.high - d.low) / max) * 100}%` }} />
            <div className="fc-bar" style={{ height: `${(d.revenue / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="fc-labels">{days.map((d) => <span key={d.date}>{dayLabel(d.date, { weekday: "narrow" })}</span>)}</div>
    </div>
  );
}

function DayDetail({ locationId, day }: { locationId: string; day: Day }) {
  const { data: staff } = useApi<{ days: StaffDay[] }>(`/api/planning/staffing?location_id=${locationId}&from=${day.date}&days=1`, [day.date]);
  const s = staff?.days[0];
  return (
    <div className="grid cols-2">
      <div className="panel stack">
        <h3>{dayLabel(day.date, { weekday: "long", day: "numeric", month: "long" })} {!day.closed && <span className={`badge ${CONF[day.confidence]}`}>{t(`confidence_${day.confidence}`)}</span>}</h3>
        {day.weather && <div className="small">{weatherIcon(day.weather.weather_code)} {day.weather.text}, {day.weather.temp_min != null ? Math.round(day.weather.temp_min) : "?"}–{day.weather.temp_max != null ? Math.round(day.weather.temp_max) : "?"} °C, {day.weather.precipitation_mm ?? 0} mm</div>}
        <table className="data">
          <tbody>
            {day.closed ? <tr><td>{t("Closed")}</td><td /></tr> : <tr><td>{t("Normal {weekday}", { weekday: dayLabel(day.date, { weekday: "long" }) })}</td><td className="right">{money(day.baseline.revenue)}</td></tr>}
            {!day.closed && day.factors.map((x) => (
              <tr key={x.tag + x.label}><td>{x.label}{x.samples ? <span className="small muted"> · {t("learned from {n} days", { n: x.samples })}</span> : null}</td><td className="right">{x.factor >= 1 ? "+" : ""}{Math.round((x.factor - 1) * 100)} %</td></tr>
            ))}
            {day.extra.map((x) => <tr key={x.label}><td>{x.label} ({Math.round(x.guests)} {t("guests")})</td><td className="right">+{money(x.revenue)}</td></tr>)}
            <tr><th>{t("Forecast")}</th><th className="right">{money(day.revenue)}</th></tr>
          </tbody>
        </table>
        <div className="small muted">{t("{orders} orders · {guests} guests · {res} reservations", { orders: Math.round(day.orders), guests: Math.round(day.guests), res: day.reservations.count })}</div>
      </div>
      <div className="panel stack">
        <h3>{t("Staff per hour")}</h3>
        {!s?.hours.length ? <p className="muted">{t("No staff needed (closed).")}</p> : (
          <>
            <div className="hour-grid">
              <span className="head">{t("Hour")}</span><span className="head">{t("Service")}</span><span className="head">{t("Bar")}</span><span className="head">{t("Kitchen")}</span><span className="head">{t("Planned")}</span>
              {s.hours.map((h) => (
                <FragmentRow key={h.hour} h={h} />
              ))}
            </div>
            <div className="small muted">{t("{need} staff hours needed, {planned} planned · approx. {cost} labour cost", { need: s.staff_hours_needed, planned: s.staff_hours_scheduled, cost: money(s.estimated_labour_cost) })}{s.labour_percent != null ? ` (${num(s.labour_percent)} %)` : ""}</div>
            <Link className="small" to="/admin/shifts">{t("Plan shifts")} →</Link>
          </>
        )}
      </div>
    </div>
  );
}

function FragmentRow({ h }: { h: StaffDay["hours"][number] }) {
  return (
    <>
      <span>{String(h.hour).padStart(2, "0")}:00</span>
      <span>{h.service}</span>
      <span>{h.bar}</span>
      <span>{h.kitchen}</span>
      <span className={h.gap < 0 ? "gap-neg" : h.gap >= 2 ? "gap-pos" : ""}>{h.scheduled}{h.gap !== 0 ? ` (${h.gap > 0 ? "+" : ""}${h.gap})` : ""}</span>
    </>
  );
}

function Purchasing({ locationId }: { locationId: string }) {
  const [days, setDays] = useState(3);
  const { data } = useApi<Demand>(`/api/planning/demand?location_id=${locationId}&days=${days}`, [days]);
  return (
    <div className="stack">
      <div className="row">
        <span className="muted">{t("Need for the next")}</span>
        {[1, 3, 7].map((d) => <button key={d} className={`btn ${d === days ? "primary" : ""}`} onClick={() => setDays(d)}>{d} {t(d === 1 ? "day" : "days")}</button>)}
      </div>
      <div className="grid cols-2">
        <div className="panel">
          <h3>{t("Ingredients & stock")}</h3>
          {!data?.ingredients.length ? <p className="muted small">{t("No stock-tracked ingredients. Add recipes to products to get ingredient needs.")}</p> : (
            <table className="data">
              <thead><tr><th>{t("Item")}</th><th className="right">{t("Need")}</th><th className="right">{t("Stock")}</th><th className="right">{t("Missing")}</th></tr></thead>
              <tbody>
                {data.ingredients.map((i) => (
                  <tr key={i.product_id}>
                    <td>{i.name}{i.supplier && <div className="small muted">{i.supplier}{i.lead_time_days ? ` · ${i.lead_time_days} ${t("days")}` : ""}</div>}</td>
                    <td className="right">{num(i.quantity)} {i.unit}</td>
                    <td className="right">{num(i.on_hand)}</td>
                    <td className={`right ${i.shortfall > 0 ? "gap-neg" : ""}`}>{i.shortfall > 0 ? `${num(i.shortfall)} ${i.unit}` : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <Link className="small" to="/admin/purchase-orders">{t("Purchase orders")} →</Link>
        </div>
        <div className="panel">
          <h3>{t("Expected sales per product (prep list)")}</h3>
          <table className="data">
            <tbody>
              {data?.products.slice(0, 40).map((p) => <tr key={p.product_id}><td>{p.name}</td><td className="right">{num(p.quantity)} {p.unit}</td></tr>)}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function Accuracy({ locationId }: { locationId: string }) {
  const { data } = useApi<{ days: { date: string; forecast: number; actual: number; error_percent: number | null }[]; mape: number | null; bias: number | null }>(`/api/planning/accuracy?location_id=${locationId}&days=28`);
  if (!data) return null;
  return (
    <div className="stack">
      <div className="kpi-row">
        <div className="panel kpi"><span className="label">{t("Average deviation")}</span><span className="value">{data.mape != null ? `${num(data.mape)} %` : "–"}</span></div>
        <div className="panel kpi"><span className="label">{t("Tendency")}</span><span className="value">{data.bias != null ? `${data.bias > 0 ? "+" : ""}${data.bias} %` : "–"}</span><span className="small muted">{t("positive = forecast too high")}</span></div>
      </div>
      <div className="panel">
        {!data.days.length ? <p className="muted">{t("Forecasts are saved every day. Accuracy appears here after the first days.")}</p> : (
          <table className="data">
            <thead><tr><th>{t("Date")}</th><th className="right">{t("Forecast")}</th><th className="right">{t("Actual")}</th><th className="right">{t("Deviation")}</th></tr></thead>
            <tbody>{data.days.map((d) => <tr key={d.date}><td>{dayLabel(d.date)}</td><td className="right">{money(d.forecast)}</td><td className="right">{money(d.actual)}</td><td className="right">{d.error_percent != null ? `${num(d.error_percent)} %` : "–"}</td></tr>)}</tbody>
          </table>
        )}
      </div>
    </div>
  );
}

const STATES: [string, string][] = [
  ["", "—"], ["DE-BW", "Baden-Württemberg"], ["DE-BY", "Bayern"], ["DE-BE", "Berlin"], ["DE-BB", "Brandenburg"], ["DE-HB", "Bremen"], ["DE-HH", "Hamburg"], ["DE-HE", "Hessen"],
  ["DE-MV", "Mecklenburg-Vorpommern"], ["DE-NI", "Niedersachsen"], ["DE-NW", "Nordrhein-Westfalen"], ["DE-RP", "Rheinland-Pfalz"], ["DE-SL", "Saarland"], ["DE-SN", "Sachsen"],
  ["DE-ST", "Sachsen-Anhalt"], ["DE-SH", "Schleswig-Holstein"], ["DE-TH", "Thüringen"],
];

function ProfileSettings({ locationId }: { locationId: string }) {
  const { data, setData } = useApi<{ region: string | null; latitude: number | null; longitude: number | null; seats: number | null; staffing: Record<string, number> }>(`/api/planning/profile?location_id=${locationId}`);
  const [form, setForm] = useState(data);
  const { notify, fail } = useToast();
  useEffect(() => setForm(data), [data]);
  if (!form) return null;
  const num = (v: string) => (v === "" ? null : Number(v.replace(",", ".")));
  const save = () =>
    api.put(`/api/planning/profile?location_id=${locationId}`, { region: form.region || null, latitude: form.latitude, longitude: form.longitude, seats: form.seats, staffing: form.staffing }).then((p) => (setData(p), notify(t("Saved")))).catch(fail);
  const staffField = (k: string, label: string) => (
    <Field label={t(label)}>
      <input inputMode="decimal" value={form.staffing[k] ?? ""} onChange={(e) => setForm({ ...form, staffing: { ...form.staffing, [k]: Number(e.target.value) } })} />
    </Field>
  );
  return (
    <div className="grid cols-2">
      <div className="panel stack">
        <h3>{t("Location")}</h3>
        <Field label={t("Federal state (regional holidays)")}>
          <select value={form.region ?? ""} onChange={(e) => setForm({ ...form, region: e.target.value || null })}>
            {STATES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <div className="row">
          <Field label={t("Latitude")}><input inputMode="decimal" value={form.latitude ?? ""} onChange={(e) => setForm({ ...form, latitude: num(e.target.value) })} /></Field>
          <Field label={t("Longitude")}><input inputMode="decimal" value={form.longitude ?? ""} onChange={(e) => setForm({ ...form, longitude: num(e.target.value) })} /></Field>
        </div>
        <p className="small muted">{t("Empty: looked up from the city of the location.")}</p>
        <Field label={t("Seats")}><input inputMode="numeric" value={form.seats ?? ""} onChange={(e) => setForm({ ...form, seats: num(e.target.value) })} /></Field>
      </div>
      <div className="panel stack">
        <h3>{t("Staffing ratios per hour")}</h3>
        {staffField("guestsPerServer", "Guests per service employee")}
        {staffField("ordersPerBartender", "Orders per bar employee")}
        {staffField("ordersPerCook", "Orders per cook")}
        <div className="row">
          {staffField("minService", "Min. service")}
          {staffField("minBar", "Min. bar")}
          {staffField("minKitchen", "Min. kitchen")}
        </div>
        <button className="btn primary" onClick={save}>{t("Save")}</button>
      </div>
    </div>
  );
}
