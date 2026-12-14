import { useState } from "react";
import { api, download } from "../../api";
import { CrudPage } from "../../components/CrudPage";
import { BarChart, Kpi, Modal, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { dateTime, money, today } from "../../format";
import { t } from "../../i18n";

function useRange() {
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [loc, setLoc] = useState("");
  const qs = `from=${from}&to=${to}${loc ? `&location_id=${loc}` : ""}`;
  return { from, to, loc, setFrom, setTo, setLoc, qs };
}

function RangeBar({ r, title }: { r: ReturnType<typeof useRange>; title: string }) {
  const { data: locations } = useApi<any[]>("/api/locations");
  const preset = (days: number) => {
    r.setFrom(new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10));
    r.setTo(today());
  };
  return (
    <div className="topbar">
      <h1 style={{ margin: 0 }}>{title}</h1>
      <select value={r.loc} onChange={(e) => r.setLoc(e.target.value)} style={{ width: "auto" }}>
        <option value="">{t("All locations")}</option>
        {locations?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
      </select>
      <input type="date" value={r.from} onChange={(e) => r.setFrom(e.target.value)} />
      <input type="date" value={r.to} onChange={(e) => r.setTo(e.target.value)} />
      <button className="btn" onClick={() => preset(0)}>{t("Today")}</button>
      <button className="btn" onClick={() => preset(6)}>{t("7 days")}</button>
      <button className="btn" onClick={() => preset(29)}>{t("30 days")}</button>
    </div>
  );
}

export function Dashboard() {
  const r = useRange();
  const { data: s } = useApi<any>(`/api/reports/summary?${r.qs}`, [r.qs]);
  const { data: hours } = useApi<any[]>(`/api/reports/period?granularity=${r.from === r.to ? "hour" : "day"}&${r.qs}`, [r.qs]);
  const { data: products } = useApi<any[]>(`/api/reports/products?${r.qs}`, [r.qs]);
  const { data: payments } = useApi<any[]>(`/api/reports/payments?${r.qs}`, [r.qs]);
  const { data: employees } = useApi<any[]>(`/api/reports/employees?${r.qs}`, [r.qs]);
  const { data: low } = useApi<any[]>("/api/inventory?low=true");
  return (
    <div>
      <RangeBar r={r} title={t("Dashboard")} />
      {s && (
        <div className="grid cols-4">
          <Kpi label={t("Revenue (gross)")} value={money(s.gross)} hint={`${t("Net")} ${money(s.net)} · ${t("VAT")} ${money(s.tax)}`} />
          <Kpi label={t("Orders")} value={s.orders} hint={`${t("Avg. ticket")} ${money(s.average_ticket)}`} />
          <Kpi label={t("Guests")} value={s.guests} hint={`${t("per guest")} ${money(s.average_per_guest)}`} />
          <Kpi label={t("Gross profit")} value={money(s.gross_profit)} hint={`${t("Cost of goods")} ${money(s.cost_of_goods)}`} />
          <Kpi label={t("Tips")} value={money(s.tips)} />
          <Kpi label={t("Discounts")} value={money(s.discounts)} />
          <Kpi label={t("Refunds")} value={money(s.refunds)} />
          <Kpi label={t("Low stock items")} value={low?.length ?? "…"} />
        </div>
      )}
      <div className="grid cols-2" style={{ marginTop: "1rem" }}>
        <div className="panel">
          <h3>{r.from === r.to ? t("Revenue by hour") : t("Revenue by day")}</h3>
          <BarChart data={(hours ?? []).map((h) => ({ label: h.period, value: h.gross, display: money(h.gross) }))} />
        </div>
        <div className="panel">
          <h3>{t("Payment methods")}</h3>
          <table className="data"><tbody>{payments?.map((p) => <tr key={p.method}><td>{t(p.method)}</td><td className="right">{p.count}</td><td className="right">{money(p.amount)}</td></tr>)}</tbody></table>
        </div>
        <div className="panel">
          <h3>{t("Top products")}</h3>
          <table className="data"><tbody>{products?.slice(0, 10).map((p) => <tr key={p.name}><td>{p.name}</td><td className="right">{p.quantity}</td><td className="right">{money(p.gross)}</td></tr>)}</tbody></table>
        </div>
        <div className="panel">
          <h3>{t("Employees")}</h3>
          <table className="data"><tbody>{employees?.map((e) => <tr key={e.employee_id ?? "online"}><td>{e.employee}</td><td className="right">{e.orders}</td><td className="right">{money(e.gross)}</td><td className="right muted">{money(e.tips)}</td></tr>)}</tbody></table>
        </div>
      </div>
    </div>
  );
}

const REPORTS: { key: string; title: string; columns: [string, string, ("money" | "percent" | "time" | "date")?][]; extra?: string }[] = [
  { key: "products", title: "Product mix", columns: [["name", "Product"], ["category", "Category"], ["quantity", "Quantity"], ["gross", "Revenue", "money"], ["cost", "Cost", "money"]] },
  { key: "categories", title: "Categories", columns: [["category", "Category"], ["quantity", "Quantity"], ["gross", "Revenue", "money"]] },
  { key: "abc", title: "ABC analysis", columns: [["class", "Class"], ["name", "Product"], ["gross", "Revenue", "money"], ["cumulative_share", "Cumulative %", "percent"]] },
  { key: "employees", title: "Employees", columns: [["employee", "Employee"], ["orders", "Orders"], ["guests", "Guests"], ["gross", "Revenue", "money"], ["discounts", "Discounts", "money"], ["tips", "Tips", "money"]] },
  { key: "payments", title: "Payment methods", columns: [["method", "Method"], ["count", "Count"], ["amount", "Amount", "money"], ["tips", "Tips", "money"]] },
  { key: "types", title: "Order types & channels", columns: [["type", "Type"], ["source", "Channel"], ["orders", "Orders"], ["gross", "Revenue", "money"]] },
  { key: "period", title: "Revenue by weekday", extra: "&granularity=weekday", columns: [["period", "Weekday"], ["orders", "Orders"], ["guests", "Guests"], ["gross", "Revenue", "money"]] },
  { key: "customers", title: "Top customers", columns: [["customer_number", "No."], ["name", "Name"], ["company", "Company"], ["orders", "Orders"], ["gross", "Revenue", "money"]] },
  { key: "kitchen", title: "Kitchen times", columns: [["station", "Station"], ["tickets", "Tickets"], ["avg_seconds", "Avg. seconds"], ["max_seconds", "Max. seconds"]] },
  { key: "exceptions", title: "Voids, discounts & refunds", columns: [["created_at", "Date", "date"], ["action", "Action"], ["employee", "Employee"], ["data", "Details"]] },
  { key: "reservations", title: "Reservations", columns: [["status", "Status"], ["source", "Channel"], ["count", "Count"], ["covers", "Covers"]] },
  { key: "inventory", title: "Inventory value", columns: [["location", "Location"], ["products", "Products"], ["units", "Units"], ["value", "Value", "money"]] },
];

export function Reports() {
  const r = useRange();
  const [key, setKey] = useState("products");
  const def = REPORTS.find((x) => x.key === key)!;
  const { data } = useApi<any[]>(`/api/reports/${key}?${r.qs}${def.extra ?? ""}`, [key, r.qs]);
  const { data: summary } = useApi<any>(`/api/reports/summary?${r.qs}`, [r.qs]);
  const { data: labour } = useApi<any>(`/api/reports/labour?${r.qs}`, [r.qs]);
  const { fail } = useToast();
  const [drill, setDrill] = useState<{ dimension: string; value: string; label: string } | null>(null);
  const fmt = (v: any, type?: string) => (type === "money" ? money(v) : type === "percent" ? `${v} %` : type === "date" ? dateTime(v) : typeof v === "object" && v ? JSON.stringify(v) : (t(String(v ?? "")) as string));
  return (
    <div>
      <RangeBar r={r} title={t("Reports")} />
      {summary && labour && (
        <div className="grid cols-4" style={{ marginBottom: "1rem" }}>
          <Kpi label={t("Net revenue")} value={money(summary.net)} />
          <Kpi label={t("VAT")} value={summary.taxes.map((x: any) => `${[0, 19, 7, 10.7, 5.5, 0, 0][x.vat_id]}%: ${money(x.tax)}`).join(" · ") || "—"} />
          <Kpi label={t("Labour cost")} value={money(labour.labour_cost)} hint={`${labour.labour_percent} % ${t("of net revenue")}`} />
          <Kpi label={t("Service charge")} value={money(summary.service_charge)} />
        </div>
      )}
      <div className="tabs">
        {REPORTS.map((x) => <button key={x.key + (x.extra ?? "")} className={key === x.key ? "active" : ""} onClick={() => setKey(x.key)}>{t(x.title)}</button>)}
      </div>
      <div className="row" style={{ justifyContent: "flex-end", marginBottom: "0.5rem" }}>
        <button className="btn" onClick={() => download(`/api/reports/${key}?${r.qs}${def.extra ?? ""}&format=csv`, `${key}_${r.from}_${r.to}.csv`).catch(fail)}>⬇ CSV</button>
        <button className="btn" onClick={() => download(`/api/reports/${key}/export?${r.qs}${def.extra ?? ""}&format=xlsx`, `${key}_${r.from}_${r.to}.xlsx`).catch(fail)}>⬇ Excel</button>
      </div>
      <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
        <table className="data">
          <thead><tr>{def.columns.map(([k, label, type]) => <th key={k} className={type === "money" ? "right" : ""}>{t(label)}</th>)}</tr></thead>
          <tbody>{data?.map((row, i) => <tr key={i} className={DRILL[key] ? "clickable" : ""} onClick={() => DRILL[key] && setDrill({ dimension: DRILL[key][0], value: String(row[DRILL[key][1]] ?? ""), label: String(row[def.columns[0][0]] ?? "") })}>{def.columns.map(([k, , type]) => <td key={k} className={type === "money" ? "right" : ""}>{fmt(row[k], type)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <AskPanel qs={r.qs} from={r.from} to={r.to} />
      {drill && <DrillDialog qs={r.qs} drill={drill} onClose={() => setDrill(null)} />}
    </div>
  );
}

/** Report rows that can be opened to the underlying orders: report key → [dimension, row field]. */
const DRILL: Record<string, [string, string]> = {
  products: ["product", "name"],
  categories: ["category", "category"],
  employees: ["employee", "employee_id"],
  payments: ["payment", "method"],
  types: ["type", "type"],
};

function DrillDialog({ qs, drill, onClose }: { qs: string; drill: { dimension: string; value: string; label: string }; onClose: () => void }) {
  const { data } = useApi<any[]>(`/api/reports/drilldown?${qs}&dimension=${drill.dimension}&value=${encodeURIComponent(drill.value)}`);
  return (
    <Modal title={`${t(drill.label)} · ${t("Orders")}`} wide onClose={onClose}>
      <table className="data">
        <thead><tr><th>{t("Receipt")}</th><th>{t("Date")}</th><th>{t("Type")}</th><th>{t("Employee")}</th><th>{t("Table")}</th><th className="right">{t("Total")}</th></tr></thead>
        <tbody>
          {data?.map((o) => (
            <tr key={o.id} className="clickable" onClick={() => window.open(`/pos/orders/${o.id}`, "_blank")}>
              <td>{o.receipt_number ?? o.number}</td><td>{dateTime(o.closed_at)}</td><td>{t(o.type)}</td><td>{o.employee}</td><td>{o.table_name}</td><td className="right">{money(o.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {data && data.length >= 500 && <p className="small muted">{t("Showing the latest 500 orders.")}</p>}
    </Modal>
  );
}

/** Ask Claude a question about the figures of the selected period. */
function AskPanel({ from, to }: { qs: string; from: string; to: string }) {
  const [q, setQ] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { fail } = useToast();
  const ask = () => {
    setBusy(true);
    setAnswer(null);
    api.post<{ answer: string }>("/api/reports/ask", { question: q, from, to }).then((r) => setAnswer(r.answer)).catch(fail).finally(() => setBusy(false));
  };
  return (
    <div className="panel stack" style={{ marginTop: "1rem" }}>
      <h3>✨ {t("Ask about your figures")}</h3>
      <div className="row">
        <input style={{ flex: 1 }} placeholder={t("e.g. Which products sell worse on Mondays than on other days?")} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && q.length > 2 && ask()} />
        <button className="btn primary" disabled={busy || q.length < 3} onClick={ask}>{busy ? t("Thinking…") : t("Ask")}</button>
      </div>
      {answer && <div className="ai-answer">{answer}</div>}
    </div>
  );
}

/** Saved report views, optionally e-mailed on a schedule. */
export function SavedReports() {
  const { fail } = useToast();
  return (
    <CrudPage
      title={t("Saved & scheduled reports")}
      path="saved-reports"
      search={false}
      fields={[
        { key: "name", label: t("Name"), required: true, list: true },
        { key: "report", label: t("Report"), type: "select", required: true, list: true, options: REPORTS.map((x) => ({ value: x.key, label: t(x.title) })) },
        { key: "schedule", label: t("Send"), type: "select", required: true, list: true, options: [{ value: "none", label: t("never") }, { value: "daily", label: t("daily") }, { value: "weekly", label: t("weekly") }, { value: "monthly", label: t("monthly") }] },
        { key: "format", label: t("Format"), type: "select", required: true, options: [{ value: "xlsx", label: "Excel" }, { value: "csv", label: "CSV" }] },
        { key: "recipients", label: t("Recipients (e-mail)"), type: "tags", list: true },
      ]}
      defaults={{ schedule: "weekly", format: "xlsx", recipients: [], params: { range: "last_7_days" } }}
      extraKeys={["params"]}
      extraForm={(row, setRow) => (
        <label className="stack" style={{ marginTop: "0.6rem" }}>
          <span className="small muted">{t("Period")}</span>
          <select value={row.params?.range ?? "last_7_days"} onChange={(e) => setRow({ ...row, params: { ...(row.params ?? {}), range: e.target.value } })}>
            {["yesterday", "last_7_days", "last_30_days", "this_month", "last_month"].map((p) => <option key={p} value={p}>{t(p)}</option>)}
          </select>
        </label>
      )}
      rowActions={(row) => <button className="btn ghost" onClick={() => api.get<any>(`/api/saved-reports/${row.id}`).then((r) => download(`/api/reports/${r.report}/export?range=${r.params?.range ?? "last_7_days"}&format=${r.format}`, `${r.name}.${r.format}`)).catch(fail)}>⬇</button>}
    />
  );
}
