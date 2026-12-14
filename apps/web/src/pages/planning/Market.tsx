import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../../api";
import { useToast } from "../../components/ui";
import { money } from "../../format";
import { useApi } from "../../hooks";
import { t } from "../../i18n";
import { dayLabel, usePlanningLocation } from "./shared";

interface Rec {
  key: string;
  date: string | null;
  category: "staff" | "purchasing" | "menu" | "marketing" | "operations";
  priority: "high" | "medium" | "low";
  title: string;
  detail: string;
  steps: string[];
  reasons: { kind: string; label: string; simulated?: boolean }[];
  link: string;
  revenue_effect: number | null;
  status: "open" | "done" | "dismissed";
}
interface Signal {
  id: string;
  kind: string;
  title: string;
  category: string;
  keyword: string | null;
  starts_on: string | null;
  ends_on: string | null;
  attendance: number | null;
  distance_km: number | null;
  impact_percent: number | null;
  score: number | null;
  change_percent: number | null;
  simulated: boolean;
  status: "active" | "ignored" | "imported";
  description: string | null;
  url: string | null;
}
interface Signals {
  sources: { demoData: boolean; events: string | null; schoolHolidays: string | null; searchTrends: string | null; aiTrends: string | null };
  signals: Signal[];
  product_trends: { product_id: string; name: string; factor: number; signal: { title: string } }[];
}

const CAT_ICON: Record<Rec["category"], string> = { staff: "👥", purchasing: "🚚", menu: "🍽️", marketing: "📣", operations: "🛠️" };
const CAT_LABEL: Record<Rec["category"], string> = { staff: "Staff", purchasing: "Purchasing", menu: "Menu", marketing: "Marketing", operations: "Operations" };
const PRIO = { high: "red", medium: "amber", low: "blue" } as const;
const KIND_ICON: Record<string, string> = { local_event: "🎟️", calendar: "📅", event: "⭐", school_holiday: "🎒", weather: "🌦️", forecast: "📈", search_trend: "🔎", food_trend: "🍔", drink_trend: "🍹", social_trend: "📱" };

/** Market signals (events nearby, school holidays, trends) and the actions that follow from them. */
export function MarketPage() {
  const { locationId, picker } = usePlanningLocation();
  const [tab, setTab] = useState<"actions" | "events" | "trends">("actions");
  const { data: sig, reload: reloadSig } = useApi<Signals>(locationId ? `/api/market/signals?location_id=${locationId}` : null);
  const { data: rec, reload: reloadRec, loading } = useApi<{ recommendations: Rec[] }>(locationId ? `/api/market/recommendations?location_id=${locationId}` : null);
  const { fail, notify } = useToast();
  const [busy, setBusy] = useState(false);
  const refresh = () => {
    setBusy(true);
    api.post<{ errors: string[] }>(`/api/market/refresh?location_id=${locationId}`).then((r) => (r.errors.length ? notify(r.errors[0]) : notify(t("Updated")), reloadSig(), reloadRec())).catch(fail).finally(() => setBusy(false));
  };

  return (
    <div className="stack" style={{ gap: "0.9rem" }}>
      <div className="topbar" style={{ marginBottom: 0 }}>
        <h1 style={{ margin: 0 }}>🧭 {t("Market & actions")}</h1>
        <div className="spacer" />
        {picker}
        <button className="btn" disabled={busy || !locationId} onClick={refresh}>{busy ? t("Updating…") : t("Update now")}</button>
      </div>
      {sig?.sources.demoData && (
        <div className="insight info">
          <div className="detail">{t("Demo data: events and trends are simulated until API keys are set under Integrations → Market signals.")}</div>
        </div>
      )}
      <div className="tabs" style={{ marginBottom: 0 }}>
        {(["actions", "events", "trends"] as const).map((k) => (
          <button key={k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>
            {t({ actions: "Recommended actions", events: "Events & holidays", trends: "Trends" }[k])}
          </button>
        ))}
      </div>
      {tab === "actions" && <Actions recs={rec?.recommendations ?? []} loading={loading && !rec} locationId={locationId} reload={reloadRec} />}
      {tab === "events" && sig && <EventsTab signals={sig.signals} reload={reloadSig} />}
      {tab === "trends" && sig && <TrendsTab data={sig} reload={reloadSig} />}
    </div>
  );
}

function Actions({ recs, loading, locationId, reload }: { recs: Rec[]; loading: boolean; locationId: string; reload: () => void }) {
  const { fail } = useToast();
  const [cat, setCat] = useState<"all" | Rec["category"]>("all");
  const [showClosed, setShowClosed] = useState(false);
  const set = (key: string, status: "done" | "dismissed" | null) => api.put(`/api/market/recommendations/state?location_id=${locationId}`, { key, status }).then(reload).catch(fail);
  const open = recs.filter((r) => r.status === "open" && (cat === "all" || r.category === cat));
  const closed = recs.filter((r) => r.status !== "open");
  const effect = open.reduce((a, r) => a + (r.priority !== "low" ? (r.revenue_effect ?? 0) : 0), 0);
  return (
    <div className="stack">
      <div className="row">
        {(["all", "staff", "purchasing", "menu", "marketing", "operations"] as const).map((c) => (
          <button key={c} className={`btn ${cat === c ? "primary" : ""}`} onClick={() => setCat(c)}>{c === "all" ? t("All") : `${CAT_ICON[c]} ${t(CAT_LABEL[c])}`}</button>
        ))}
      </div>
      {effect > 0 && <div className="small muted">{t("Revenue at stake in the next days: about {amount}", { amount: money(effect) })}</div>}
      {loading && <p className="muted">{t("Calculating…")}</p>}
      {!loading && !open.length && <p className="muted">{t("Nothing to do right now. New actions appear when events, trends or the forecast change.")}</p>}
      {open.map((r) => (
        <div key={r.key} className={`insight ${r.priority === "high" ? "warning" : r.priority === "medium" ? "opportunity" : "info"}`}>
          <div className="row" style={{ alignItems: "center" }}>
            <div className="title">{CAT_ICON[r.category]} {r.title}</div>
            <div className="spacer" />
            <span className={`badge ${PRIO[r.priority]}`}>{t({ high: "High", medium: "Medium", low: "Low" }[r.priority])}</span>
            {r.date && <span className="small muted">{dayLabel(r.date)}</span>}
          </div>
          <div className="detail">{r.detail}</div>
          <ol className="small" style={{ margin: "0.4rem 0 0.4rem 1.1rem", padding: 0 }}>{r.steps.map((s) => <li key={s}>{s}</li>)}</ol>
          <div className="row" style={{ alignItems: "center", flexWrap: "wrap" }}>
            {r.reasons.map((x, i) => <span key={i} className="badge">{KIND_ICON[x.kind] ?? "•"} {x.label}{x.simulated ? ` · ${t("demo")}` : ""}</span>)}
            <div className="spacer" />
            {r.revenue_effect ? <span className="small muted">≈ {money(r.revenue_effect)}</span> : null}
            <Link className="btn" to={r.link}>{t("Open")}</Link>
            <button className="btn primary" onClick={() => set(r.key, "done")}>✓ {t("Done")}</button>
            <button className="btn" onClick={() => set(r.key, "dismissed")}>{t("Dismiss")}</button>
          </div>
        </div>
      ))}
      {closed.length > 0 && (
        <>
          <button className="btn" onClick={() => setShowClosed(!showClosed)}>{showClosed ? t("Hide completed") : t("Show completed ({n})", { n: closed.length })}</button>
          {showClosed && closed.map((r) => (
            <div key={r.key} className="row small muted" style={{ alignItems: "center" }}>
              <span>{r.status === "done" ? "✓" : "✕"} {r.title}</span>
              <div className="spacer" />
              <button className="btn" onClick={() => set(r.key, null)}>{t("Reopen")}</button>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function EventsTab({ signals, reload }: { signals: Signal[]; reload: () => void }) {
  const { fail, notify } = useToast();
  const events = signals.filter((s) => s.kind === "local_event");
  const holidays = signals.filter((s) => s.kind === "school_holiday" && (s.ends_on ?? "") >= new Date().toISOString().slice(0, 10)).slice(0, 4);
  const toggle = (s: Signal) => api.put(`/api/market/signals/${s.id}`, { status: s.status === "ignored" ? "active" : "ignored" }).then(reload).catch(fail);
  const adopt = (s: Signal) => api.post(`/api/market/signals/${s.id}/event`).then(() => (notify(t("Added to events")), reload())).catch(fail);
  const range = (s: Signal) => (s.starts_on ? (s.ends_on && s.ends_on !== s.starts_on ? `${dayLabel(s.starts_on)} – ${dayLabel(s.ends_on)}` : dayLabel(s.starts_on)) : "");
  return (
    <div className="stack">
      <div className="panel">
        <h3>{t("Events nearby")}</h3>
        <p className="small muted">{t("The expected effect is already included in the forecast. Ignore an event that does not matter for you.")}</p>
        {!events.length && <p className="muted">{t("No events found for the next weeks.")}</p>}
        <table className="data">
          <tbody>
            {events.map((s) => (
              <tr key={s.id} style={{ opacity: s.status === "ignored" ? 0.5 : 1 }}>
                <td>{range(s)}</td>
                <td><strong>{s.title}</strong>{s.simulated && <span className="badge"> {t("demo")}</span>}<div className="small muted">{[s.attendance ? `${s.attendance.toLocaleString()} ${t("visitors")}` : null, s.distance_km != null ? `${s.distance_km} km` : null].filter(Boolean).join(" · ")}</div></td>
                <td className="right">{s.status === "ignored" ? <span className="muted">–</span> : <span className="badge green">+{Math.round(s.impact_percent ?? 0)} %</span>}</td>
                <td className="right">
                  <button className="btn" onClick={() => toggle(s)}>{s.status === "ignored" ? t("Use") : t("Ignore")}</button>{" "}
                  {s.status !== "imported" ? <button className="btn" onClick={() => adopt(s)}>{t("Plan as event")}</button> : <span className="badge">{t("Planned")}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {holidays.length > 0 && (
        <div className="panel">
          <h3>🎒 {t("School holidays")}</h3>
          {holidays.map((h) => <div key={h.id} className="small">{h.title}: {range(h)}</div>)}
        </div>
      )}
    </div>
  );
}

function TrendsTab({ data, reload }: { data: Signals; reload: () => void }) {
  const { fail } = useToast();
  const groups: [string, string, string][] = [["food_trend", "Food trends", "🍔"], ["drink_trend", "Drink trends", "🍹"], ["search_trend", "Google search interest", "🔎"], ["social_trend", "Social media trends", "📱"]];
  const toggle = (s: Signal) => api.put(`/api/market/signals/${s.id}`, { status: s.status === "ignored" ? "active" : "ignored" }).then(reload).catch(fail);
  const linked = new Map(data.product_trends.map((p) => [p.signal.title, p]));
  return (
    <div className="grid cols-2">
      {groups.map(([kind, label, icon]) => {
        const rows = data.signals.filter((s) => s.kind === kind);
        return (
          <div key={kind} className="panel stack">
            <h3>{icon} {t(label)}</h3>
            {!rows.length && <p className="muted small">{t("No data yet.")}</p>}
            {rows.slice(0, 8).map((s) => (
              <div key={s.id} style={{ opacity: s.status === "ignored" ? 0.5 : 1 }}>
                <div className="row" style={{ alignItems: "center" }}>
                  <strong>{s.title}</strong>
                  {s.simulated && <span className="badge">{t("demo")}</span>}
                  <div className="spacer" />
                  {s.change_percent != null && <span className={`badge ${s.change_percent >= 0 ? "green" : "red"}`}>{s.change_percent >= 0 ? "+" : ""}{Math.round(s.change_percent)} %</span>}
                  <button className="btn" onClick={() => toggle(s)}>{s.status === "ignored" ? t("Use") : t("Ignore")}</button>
                </div>
                {s.description && <div className="small muted">{s.description}</div>}
                {linked.has(s.title) && <div className="small">🍽️ {t("On your menu: {name}", { name: linked.get(s.title)!.name })}</div>}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
