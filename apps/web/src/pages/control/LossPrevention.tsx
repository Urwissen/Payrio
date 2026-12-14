import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, download } from "../../api";
import { Empty, Field, Kpi, Modal, MoneyInput, StatusBadge, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { date, dateTime, money, num, today } from "../../format";
import { t } from "../../i18n";
import { useLocationChoice } from "../backoffice/CostControl";
import { CHECK_KINDS } from "./Checks";

/**
 * Loss prevention for managers: risk score per employee, alerts to review, control checks,
 * bar reconciliation (poured vs. sold), cash counts and drawer openings, the tamper-evident
 * audit trail and the limits.
 */

export const ALERT_LABEL: Record<string, string> = {
  high_risk: "High risk score",
  no_sales: "Drawer opened often without sale",
  cash_shortage: "Cash shortage",
  self_refund: "Refund of own sale without manager",
  cash_refund: "Large cash refund",
  late_voids: "Voids long after sending",
  pour_variance: "Bar: poured but not sold",
  control_deviation: "Difference in control check",
  receipt_recheck: "Difference in delivery re-check",
  temperature: "Temperature out of range on delivery",
  delivery_shortage: "Short delivery",
  count_loss: "Unexplained stock loss",
};
const FACTOR_LABEL: Record<string, string> = {
  voids: "Voids", discounts: "Discounts", refunds: "Refunds", no_sales: "No-sale openings", cash: "Cash shortage", self_refunds: "Own refunds", late_voids: "Late voids",
};
const LEVEL_COLOR: Record<string, string> = { low: "green", medium: "amber", high: "red" };
const pct = (v: number) => `${num(v, 1)} %`;

const TABS = [
  ["overview", "Overview"], ["alerts", "Alerts"], ["checks", "Control checks"], ["bar", "Bar reconciliation"], ["cash", "Cash & drawer"], ["audit", "Audit trail"], ["settings", "Limits"],
] as const;

function useRange(): [{ from: string; to: string; qs: string }, React.ReactNode] {
  const [from, setFrom] = useState(new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(today());
  return [
    { from, to, qs: `from=${from}&to=${to}` },
    <span className="row" key="range">
      <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
      <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
    </span>,
  ];
}

export function LossPrevention() {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("overview");
  const [loc, , select] = useLocationChoice();
  const [range, rangeInputs] = useRange();
  const { data: o, reload } = useApi<any>(loc ? `/api/loss/overview?location_id=${loc}&${range.qs}` : null, [loc, range.qs]);
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Loss prevention")}</h1>
        {select}
        {rangeInputs}
      </div>
      <div className="tabs">
        {TABS.map(([k, l]) => (
          <button key={k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>
            {t(l)}{k === "alerts" && o?.openAlerts ? ` (${o.openAlerts})` : ""}{k === "checks" && o?.openChecks ? ` (${o.openChecks})` : ""}
          </button>
        ))}
      </div>
      {tab === "overview" && o && <Overview o={o} qs={`location_id=${loc}&${range.qs}`} onScan={reload} />}
      {tab === "alerts" && <Alerts loc={loc} onChange={reload} />}
      {tab === "checks" && <ChecksAdmin loc={loc} />}
      {tab === "bar" && <BarReconciliation loc={loc} />}
      {tab === "cash" && <CashAndDrawer qs={`location_id=${loc}&${range.qs}`} />}
      {tab === "audit" && <AuditTrail qs={range.qs} />}
      {tab === "settings" && <LossSettingsForm />}
    </div>
  );
}

function Overview({ o, qs, onScan }: { o: any; qs: string; onScan: () => void }) {
  const { notify, fail } = useToast();
  const [open, setOpen] = useState<any | null>(null);
  const tt = o.totals;
  return (
    <>
      <div className="grid cols-4" style={{ marginBottom: "1rem" }}>
        <Kpi label={t("Voids after sending")} value={money(tt.voidAmount)} hint={`${tt.voids} · ${pct(tt.revenue ? (tt.voidAmount / tt.revenue) * 100 : 0)}`} />
        <Kpi label={t("Discounts")} value={money(tt.discountAmount)} hint={`${tt.discounts} · ${pct(tt.revenue ? (tt.discountAmount / tt.revenue) * 100 : 0)}`} />
        <Kpi label={t("Refunds")} value={money(tt.refundAmount)} hint={String(tt.refunds)} />
        <Kpi label={t("Cash differences")} value={money(tt.cashDifference)} hint={t("{n} shortages", { n: tt.shortages })} />
        <Kpi label={t("No-sale openings")} value={tt.noSales} />
        <Kpi label={t("Waste")} value={money(tt.wasteValue)} hint={tt.theftValue ? `${t("theft")}: ${money(tt.theftValue)}` : undefined} />
        <Kpi label={t("Open supplier claims")} value={money(tt.openClaimAmount)} hint={String(tt.openClaims)} />
        <Kpi label={t("Open alerts")} value={o.openAlerts} hint={t("{n} open control checks", { n: o.openChecks })} />
      </div>
      <div className="row" style={{ justifyContent: "space-between", marginBottom: "0.5rem" }}>
        <h2 style={{ margin: 0 }}>{t("Risk score per employee")}</h2>
        <span className="row">
          <button className="btn" onClick={() => api.post<any>("/api/loss/scan").then((r) => { notify(t("{n} new alerts", { n: r.created })); onScan(); }).catch(fail)}>🔎 {t("Check now")}</button>
          <button className="btn" onClick={() => download(`/api/loss/export/employees?${qs}`, "loss-employees.csv").catch(fail)}>⬇ CSV</button>
        </span>
      </div>
      <p className="small muted">{t("The score compares each person with the team and with your limits. It shows where to look, it is not proof.")}</p>
      {!o.employees.length && <Empty text={t("No activity in this period")} />}
      {o.employees.length > 0 && <div className="table-scroll">
        <table className="data">
          <thead><tr><th>{t("Employee")}</th><th className="right">{t("Score")}</th><th>{t("Main reasons")}</th><th className="right">{t("Revenue")}</th><th className="right">{t("Voids")}</th><th className="right">{t("Discounts")}</th><th className="right">{t("Refunds")}</th><th className="right">{t("No sale")}</th><th className="right">{t("Cash")}</th></tr></thead>
          <tbody>
            {o.employees.map((e: any) => (
              <tr key={e.employeeId} onClick={() => setOpen(e)} style={{ cursor: "pointer" }}>
                <td>{e.name}</td>
                <td className="right"><span className={`badge ${LEVEL_COLOR[e.level]}`}>{e.score}</span></td>
                <td className="small">{e.factors.slice(0, 3).map((f: any) => t(FACTOR_LABEL[f.key])).join(", ") || "–"}</td>
                <td className="right">{money(e.stats.revenue)}</td>
                <td className="right">{e.stats.voids} · {money(e.stats.voidAmount)}</td>
                <td className="right">{e.stats.discounts} · {money(e.stats.discountAmount)}</td>
                <td className="right">{e.stats.refunds} · {money(e.stats.refundAmount)}</td>
                <td className="right">{e.stats.noSales}</td>
                <td className={`right ${e.stats.cashDifference < 0 ? "error" : ""}`}>{money(e.stats.cashDifference)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>}
      {open && (
        <Modal title={`${open.name} · ${t("Score")} ${open.score}`} onClose={() => setOpen(null)}>
          <table className="data">
            <thead><tr><th>{t("Factor")}</th><th className="right">{t("Value")}</th><th className="right">{t("Team")}</th><th className="right">{t("Points")}</th></tr></thead>
            <tbody>
              {open.factors.map((f: any) => (
                <tr key={f.key}><td>{t(FACTOR_LABEL[f.key])}</td><td className="right">{f.key === "cash" ? money(f.value) : num(f.value, 1)}</td><td className="right">{f.key === "cash" ? money(f.team) : num(f.team, 1)}</td><td className="right">{f.points}</td></tr>
              ))}
            </tbody>
          </table>
          <p className="small muted">{t("Voids, discounts and refunds in % of revenue, no-sale openings per 100 orders, cash as total shortage.")}</p>
          <div className="grid cols-2 small">
            <span>{t("Orders")}: {open.stats.orders}</span><span>{t("Corrections before sending")}: {open.stats.corrections}</span>
            <span>{t("Cancelled orders")}: {open.stats.cancellations}</span><span>{t("Price overrides")}: {open.stats.priceOverrides}</span>
            <span>{t("Cash refunds")}: {money(open.stats.cashRefundAmount)}</span><span>{t("Late voids")}: {open.stats.lateVoids}</span>
            <span>{t("Own refunds")}: {open.stats.selfRefunds}</span><span>{t("Cash counts")}: {open.stats.cashCounts}</span>
          </div>
        </Modal>
      )}
    </>
  );
}

function Alerts({ loc, onChange }: { loc: string; onChange: () => void }) {
  const [status, setStatus] = useState("open");
  const { data, reload } = useApi<any[]>(loc ? `/api/loss/alerts?location_id=${loc}${status ? `&status=${status}` : ""}` : null, [loc, status]);
  const [review, setReview] = useState<any | null>(null);
  return (
    <>
      <div className="row" style={{ marginBottom: "0.5rem" }}>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          {[["open", "Open"], ["", "All"], ["confirmed", "confirmed"], ["dismissed", "dismissed"]].map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
        </select>
      </div>
      {data && !data.length && <Empty text={t("No alerts")} />}
      <div className="stack">
        {data?.map((a) => (
          <div key={a.id} className={`list-card alert-${a.severity}`} onClick={() => setReview(a)}>
            <span className="stack" style={{ gap: 2, alignItems: "flex-start" }}>
              <strong>{a.severity === "high" ? "🔴" : a.severity === "medium" ? "🟠" : "🟡"} {t(ALERT_LABEL[a.rule] ?? a.rule)}</strong>
              <span className="small muted">{dateTime(a.created_at)}{a.employee ? ` · ${a.employee}` : ""}{a.amount ? ` · ${money(a.amount)}` : ""} · {alertDetail(a)}</span>
            </span>
            <StatusBadge status={a.status} />
          </div>
        ))}
      </div>
      {review && <ReviewDialog alert={review} onClose={() => setReview(null)} onDone={() => { setReview(null); void reload(); onChange(); }} />}
    </>
  );
}

function alertDetail(a: any): string {
  const d = a.data ?? {};
  if (a.rule === "no_sales" || a.rule === "late_voids") return t("{n} times", { n: d.count });
  if (a.rule === "high_risk") return `${t("Score")} ${d.score}`;
  if (a.rule === "pour_variance") return `${d.name}: ${num(d.variance)} (${num(d.variancePercent, 1)} %)${d.missingPours ? ` ≈ ${d.missingPours} ${t("pours")}` : ""}`;
  if (a.rule === "temperature") return `${d.name}: ${num(d.temperature, 1)} °C`;
  if (a.rule === "cash_shortage") return d.kind ? t(d.kind) : "";
  return "";
}

function ReviewDialog({ alert, onClose, onDone }: { alert: any; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState(alert.review_note ?? "");
  const { fail } = useToast();
  const nav = useNavigate();
  const send = (status: string) => api.post(`/api/loss/alerts/${alert.id}/review`, { status, note: note || null }).then(onDone).catch(fail);
  return (
    <Modal title={t(ALERT_LABEL[alert.rule] ?? alert.rule)} onClose={onClose}>
      <div className="stack">
        <p className="small">{dateTime(alert.created_at)}{alert.employee ? ` · ${alert.employee}` : ""}{alert.amount ? ` · ${money(alert.amount)}` : ""}</p>
        <p>{alertDetail(alert)}</p>
        {alert.data?.orderId && <button className="btn" onClick={() => nav(`/pos/orders/${alert.data.orderId}`)}>🧾 {t("Open order")}</button>}
        {alert.data?.receiptId && <button className="btn" onClick={() => nav(`/admin/receiving/${alert.data.receiptId}`)}>🚚 {t("Open delivery")}</button>}
        {alert.data?.checkId && <button className="btn" onClick={() => nav(`/admin/checks/${alert.data.checkId}`)}>🔍 {t("Open check")}</button>}
        {alert.reviewer && <p className="small muted">{t("Reviewed by {name}", { name: alert.reviewer })}: {alert.review_note}</p>}
        <Field label={t("What did you find? (talk with the employee, footage, count)")}><textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <button className="btn" onClick={() => send("reviewed")}>👁 {t("Reviewed, keep an eye on it")}</button>
          <button className="btn danger" onClick={() => send("confirmed")}>⚠ {t("Confirmed")}</button>
          <button className="btn ghost" onClick={() => send("dismissed")}>{t("Explained / no issue")}</button>
        </div>
        {alert.employee_id && alert.location_id && (
          <button className="btn" onClick={() => api.post<any>("/api/control-checks", { locationId: alert.location_id, kind: "cash_audit", excludedEmployeeId: alert.employee_id }).then((c) => nav(`/admin/checks/${c.id}`)).catch(fail)}>
            💶 {t("Start a cash audit now")}
          </button>
        )}
      </div>
    </Modal>
  );
}

function ChecksAdmin({ loc }: { loc: string }) {
  const nav = useNavigate();
  const { notify, fail } = useToast();
  const [status, setStatus] = useState("open");
  const { data, reload } = useApi<any[]>(loc ? `/api/control-checks?location_id=${loc}${status ? `&status=${status}` : ""}` : null, [loc, status]);
  const [create, setCreate] = useState(false);
  return (
    <>
      <div className="row" style={{ marginBottom: "0.5rem", flexWrap: "wrap" }}>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          {[["open", "Open"], ["done", "done"], ["", "All"]].map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
        </select>
        <div className="spacer" />
        <button className="btn" onClick={() => api.post<any>("/api/control-checks/generate").then((r) => { notify(t("{n} checks created", { n: r.created })); void reload(); }).catch(fail)}>🎲 {t("Random checks for today")}</button>
        <button className="btn primary" onClick={() => setCreate(true)}>＋ {t("New check")}</button>
      </div>
      <p className="small muted">{t("Four-eyes principle: every check is done by someone else than the person who counted, received or ran the drawer, and the counter does not see the expected quantity.")}</p>
      {data && !data.length && <Empty text={t("No control checks")} />}
      <div className="table-scroll">
        <table className="data">
          <thead><tr><th>#</th><th>{t("Check")}</th><th>{t("Assigned to")}</th><th>{t("Not by")}</th><th>{t("Due")}</th><th>{t("Result")}</th></tr></thead>
          <tbody>
            {data?.map((c) => (
              <tr key={c.id} onClick={() => nav(`/admin/checks/${c.id}`)} style={{ cursor: "pointer" }}>
                <td>{c.number}</td>
                <td>{CHECK_KINDS[c.kind as keyof typeof CHECK_KINDS]?.icon} {t(CHECK_KINDS[c.kind as keyof typeof CHECK_KINDS]?.label ?? c.kind)}<div className="small muted">{t(c.origin)}</div></td>
                <td>{c.assigned_name ?? t("anyone")}</td>
                <td>{c.excluded_name ?? "–"}</td>
                <td>{date(c.due_at)}</td>
                <td>{c.status === "open" ? <StatusBadge status="open" /> : <>{c.result === "ok" ? <span className="badge green">{t("OK")}</span> : <span className="badge red">{t("Deviation")}</span>} {c.deviation_value ? money(c.deviation_value) : ""} <span className="small muted">{c.completed_name}</span></>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {create && <CreateCheckDialog loc={loc} onClose={() => setCreate(false)} onCreated={(c) => { setCreate(false); notify(t("Check #{n} created", { n: c.number })); void reload(); }} />}
    </>
  );
}

function CreateCheckDialog({ loc, onClose, onCreated }: { loc: string; onClose: () => void; onCreated: (c: any) => void }) {
  const { fail } = useToast();
  const [kind, setKind] = useState<keyof typeof CHECK_KINDS>("stock_sample");
  const [assignedTo, setAssignedTo] = useState("");
  const [excluded, setExcluded] = useState("");
  const [referenceId, setReferenceId] = useState("");
  const { data: staff } = useApi<any[]>(`/api/control-checks/staff?location_id=${loc}`, [loc]);
  const { data: registers } = useApi<any[]>(kind === "cash_audit" ? "/api/registers" : null, [kind]);
  const { data: receipts } = useApi<any[]>(kind === "receipt_recheck" ? `/api/goods-receipts?status=completed&location_id=${loc}` : null, [kind]);
  return (
    <Modal title={t("New check")} onClose={onClose} footer={<button className="btn primary" disabled={(kind === "receipt_recheck" && !referenceId) || (!!assignedTo && assignedTo === excluded)} onClick={() => api.post<any>("/api/control-checks", { locationId: loc, kind, assignedTo: assignedTo || null, excludedEmployeeId: excluded || null, referenceId: referenceId || null }).then(onCreated).catch(fail)}>{t("Create")}</button>}>
      <div className="stack">
        <div className="grid cols-2">
          {(Object.keys(CHECK_KINDS) as (keyof typeof CHECK_KINDS)[]).map((k) => <button key={k} className={`btn ${kind === k ? "primary" : ""}`} onClick={() => { setKind(k); setReferenceId(""); }}>{CHECK_KINDS[k].icon} {t(CHECK_KINDS[k].label)}</button>)}
        </div>
        <p className="small muted">{t(CHECK_KINDS[kind].hint)}</p>
        {kind === "cash_audit" && (
          <Field label={t("Register")}><select value={referenceId} onChange={(e) => setReferenceId(e.target.value)}><option value="">{t("Random")}</option>{registers?.filter((r) => r.location_id === loc).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
        )}
        {kind === "receipt_recheck" && (
          <Field label={t("Delivery")}><select value={referenceId} onChange={(e) => setReferenceId(e.target.value)}><option value="">–</option>{receipts?.map((g) => <option key={g.id} value={g.id}>{date(g.completed_at)} · {g.supplier_name} · {g.number}</option>)}</select></Field>
        )}
        <Field label={t("Who does the check?")}><select value={assignedTo} onChange={(e) => setAssignedTo(e.target.value)}><option value="">{t("Pick at random")}</option>{staff?.filter((s) => s.permissions.length).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label={t("Who may not do it? (responsible person)")}><select value={excluded} onChange={(e) => setExcluded(e.target.value)}><option value="">{t("Automatic")}</option>{staff?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        {assignedTo && assignedTo === excluded && <p className="error small">{t("Four-eyes principle: a different employee must do this check")}</p>}
      </div>
    </Modal>
  );
}

function BarReconciliation({ loc }: { loc: string }) {
  const [countId, setCountId] = useState("");
  const [barOnly, setBarOnly] = useState(true);
  const { data } = useApi<any>(loc ? `/api/loss/bar-reconciliation?location_id=${loc}&bar_only=${barOnly ? 1 : 0}${countId ? `&count_id=${countId}` : ""}` : null, [loc, countId, barOnly]);
  const r = data?.result;
  return (
    <>
      <div className="row" style={{ marginBottom: "0.5rem", flexWrap: "wrap" }}>
        <select value={countId || r?.countId || ""} onChange={(e) => setCountId(e.target.value)}>
          {data?.counts.map((c: any) => <option key={c.id} value={c.id}>{dateTime(c.completed_at)} {c.name ?? ""}</option>)}
        </select>
        <label className="row small"><input type="checkbox" checked={barOnly} onChange={(e) => setBarOnly(e.target.checked)} /> {t("Only bottles (bar)")}</label>
      </div>
      <p className="small muted">{t("Between two stock counts: what left the stock (counted) compared with what was sold through the POS and booked as waste. Count open bottles by weight for exact results.")}</p>
      {data && !r && <Empty text={t("Complete two stock counts to compare poured and sold.")} />}
      {r && (
        <>
          <div className="grid cols-3" style={{ marginBottom: "1rem" }}>
            <Kpi label={t("Period")} value={`${r.since ? date(r.since) : "–"} – ${date(r.until)}`} />
            <Kpi label={t("Sold and waste (cost)")} value={money(r.soldValue)} />
            <Kpi label={t("Missing (cost)")} value={money(r.missingValue)} hint={`${pct(r.variancePercent)} · ${t("tolerance")} ${r.tolerancePercent} %`} />
          </div>
          <div className="table-scroll">
            <table className="data">
              <thead><tr><th>{t("Item")}</th><th className="right">{t("Start")}</th><th className="right">{t("Received")}</th><th className="right">{t("End")}</th><th className="right">{t("Used")}</th><th className="right">{t("Sold")}</th><th className="right">{t("Waste")}</th><th className="right">{t("Gap")}</th><th className="right">{t("Value")}</th></tr></thead>
              <tbody>
                {r.lines.map((l: any) => (
                  <tr key={l.productId}>
                    <td>{l.name} <span className="small muted">{l.unit}</span></td>
                    <td className="right">{num(l.opening)}</td><td className="right">{num(l.received + l.transfers)}</td><td className="right">{num(l.closing)}</td>
                    <td className="right">{num(l.used)}</td><td className="right">{num(l.sold)}</td><td className="right">{num(l.waste)}</td>
                    <td className="right"><span className={`badge ${l.status === "critical" ? "red" : l.status === "warning" ? "amber" : "green"}`}>{num(l.variance)}{l.variancePercent != null ? ` · ${num(l.variancePercent, 1)} %` : ""}</span>{l.missingPours ? <div className="small muted">≈ {l.missingPours} {t("pours")}</div> : null}</td>
                    <td className="right">{money(l.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

function CashAndDrawer({ qs }: { qs: string }) {
  const { data: counts } = useApi<any[]>(`/api/loss/cash-counts?${qs}`, [qs]);
  const { data: openings } = useApi<any[]>(`/api/loss/drawer-openings?${qs}`, [qs]);
  return (
    <div className="grid cols-2">
      <div className="panel">
        <h3>{t("Cash counts")}</h3>
        {counts && !counts.length && <Empty text={t("No cash counts")} />}
        <table className="data">
          <tbody>
            {counts?.map((c) => (
              <tr key={c.id}>
                <td className="nowrap">{dateTime(c.created_at)}<div className="small muted">{c.register_name} · {t(c.kind)}{c.blind ? ` · ${t("blind")}` : ""}</div></td>
                <td>{c.employee}{c.responsible && c.responsible !== c.employee ? <div className="small muted">{t("Drawer")}: {c.responsible}</div> : null}</td>
                <td className="right">{money(c.counted)}<div className="small muted">{t("Expected")} {money(c.expected)}</div></td>
                <td className={`right ${c.difference < 0 ? "error" : c.difference > 0 ? "" : "ok"}`}>{money(c.difference)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="panel">
        <h3>{t("Drawer opened without sale")}</h3>
        {openings && !openings.length && <Empty text={t("No openings")} />}
        <table className="data">
          <tbody>
            {openings?.map((d) => (
              <tr key={d.id}><td className="nowrap">{dateTime(d.created_at)}</td><td>{d.employee}{d.approver ? <div className="small muted">✓ {d.approver}</div> : null}</td><td>{d.register_name}</td><td className="small">{d.reason}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const AUDIT_ACTIONS = ["void_line", "cancel_order", "order_discount", "line_discount", "refund", "price_override", "no_sale", "cash_movement", "cash_count", "z_report", "control_check", "goods_receipt", "supplier_claim", "loss_alert_review", "price_change"];

function AuditTrail({ qs }: { qs: string }) {
  const [action, setAction] = useState("");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const { data } = useApi<any[]>(`/api/loss/audit-trail?${qs}${action ? `&action=${action}` : ""}${search ? `&q=${encodeURIComponent(search)}` : ""}`, [qs, action, search]);
  const { data: chain, reload } = useApi<any>("/api/loss/audit-trail/verify");
  useEffect(() => {
    const i = setTimeout(() => setSearch(q), 400);
    return () => clearTimeout(i);
  }, [q]);
  return (
    <>
      <div className={`status-card ${chain && !chain.ok ? "warn" : ""}`} style={{ marginBottom: "0.75rem" }}>
        <span className="ico">{chain?.ok ? "🔒" : "⚠"}</span>
        <span>
          <strong>{chain ? (chain.ok ? t("Audit trail intact") : t("Audit trail was changed")) : "…"}</strong>
          <span className="small muted">{chain && (chain.ok ? t("{n} entries checked. Entries cannot be changed or deleted.", { n: chain.checked }) : t("First broken entry: {time}", { time: dateTime(chain.createdAt) }))}</span>
        </span>
        <button className="btn small" onClick={reload}>{t("Check again")}</button>
      </div>
      <div className="row" style={{ marginBottom: "0.5rem", flexWrap: "wrap" }}>
        <select value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">{t("All actions")}</option>
          {AUDIT_ACTIONS.map((a) => <option key={a} value={a}>{t(a)}</option>)}
        </select>
        <input placeholder={t("Search (reason, order, amount)")} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="table-scroll">
        <table className="data">
          <thead><tr><th>{t("Time")}</th><th>{t("Employee")}</th><th>{t("Action")}</th><th>{t("Details")}</th></tr></thead>
          <tbody>
            {data?.map((a) => (
              <tr key={a.id}>
                <td className="nowrap">{dateTime(a.created_at)}</td>
                <td>{a.employee ?? "–"}</td>
                <td>{t(a.action)}</td>
                <td className="small mono" style={{ maxWidth: 420, overflow: "hidden", textOverflow: "ellipsis" }}>{a.data ? JSON.stringify(a.data) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function LossSettingsForm() {
  const { data, setData } = useApi<any>("/api/loss/settings");
  const { notify, fail } = useToast();
  if (!data) return null;
  const set = (k: string, v: unknown) => setData({ ...data, [k]: v });
  const numField = (k: string, label: string, step = 1) => (
    <Field label={t(label)}><input type="number" step={step} min={0} value={data[k]} onChange={(e) => set(k, Number(e.target.value))} /></Field>
  );
  const toggle = (k: string, label: string) => (
    <label className="row"><input type="checkbox" checked={!!data[k]} onChange={(e) => set(k, e.target.checked)} /> {t(label)}</label>
  );
  return (
    <div className="stack">
      <div className="grid cols-2">
        <div className="panel stack">
          <h3>{t("Cash")}</h3>
          {toggle("blindCashCounts", "Blind cash counts (staff do not see the expected amount)")}
          <Field label={t("Tolerated cash difference")}><MoneyInput value={data.cashTolerance} onChange={(v) => set("cashTolerance", v)} /></Field>
          {numField("maxNoSalesPerDay", "Drawer openings without sale per person and day")}
          <Field label={t("Alert from cash refunds of")}><MoneyInput value={data.cashRefundAlert} onChange={(v) => set("cashRefundAlert", v)} /></Field>
          {numField("cashAuditsPerWeek", "Unannounced cash audits per week and location", 0.5)}
        </div>
        <div className="panel stack">
          <h3>{t("Risk score limits")}</h3>
          {numField("voidPercentAlert", "Voids in % of revenue", 0.5)}
          {numField("discountPercentAlert", "Discounts in % of revenue", 0.5)}
          {numField("refundPercentAlert", "Refunds in % of revenue", 0.5)}
          {numField("noSalePer100Alert", "No-sale openings per 100 orders", 0.5)}
          {numField("lateVoidMinutes", "Void counts as late after minutes")}
          {numField("lateVoidsPerDay", "Late voids per day before an alert")}
        </div>
        <div className="panel stack">
          <h3>{t("Stock and bar")}</h3>
          {numField("pourTolerancePercent", "Tolerated gap poured vs. sold in %", 0.5)}
          {numField("stockSamplesPerDay", "Random stock samples per day and location")}
          {numField("stockSampleSize", "Items per stock sample")}
          {numField("managementAuditsPerMonth", "Management audits per month and location", 0.5)}
        </div>
        <div className="panel stack">
          <h3>{t("Goods receiving")}</h3>
          {toggle("blindReceiving", "Blind receiving (count without seeing the ordered quantity)")}
          {toggle("autoClaim", "Create a claim to the supplier automatically")}
          {toggle("receivingFourEyes", "Whoever ordered may not receive the same delivery")}
          {numField("receiptRecheckPercent", "Deliveries re-checked by a second person in %", 5)}
        </div>
      </div>
      <div className="panel stack">
        <h3>{t("Management audit checklist")}</h3>
        <textarea rows={8} value={data.auditChecklist.map((x: string) => t(x)).join("\n")} onChange={(e) => set("auditChecklist", e.target.value.split("\n").map((x) => x.trim()).filter(Boolean))} />
      </div>
      <button className="btn primary" onClick={() => api.put<any>("/api/loss/settings", data).then((r) => { setData(r); notify(t("Saved")); }).catch(fail)}>{t("Save")}</button>
    </div>
  );
}
