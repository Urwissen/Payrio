import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, ApiError, clearConflicts, flushQueue, getConflicts, getQueue } from "../../api";
import { ChecklistSheet } from "../team/Checklist";
import { WasteDialog } from "../team/TeamApp";
import { AmountPad, Field, Kpi, Modal, ReasonDialog, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { dateTime, money } from "../../format";
import { t } from "../../i18n";
import { LanguagePicker } from "../../components/LanguagePicker";
import { useSession } from "../../session";

const DENOMINATIONS = [50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1];

/** Register functions: time clock, cash in/out, X report, Z report (closing), sync status. */
export function PosMore() {
  const { device, can } = useSession();
  const nav = useNavigate();
  const { notify, fail } = useToast();
  const regId = device.registerId;
  const { data: entry, reload: reloadEntry } = useApi<any>("/api/timeclock/current");
  const { data: x, reload: reloadX } = useApi<any>(regId && can("pos.cash_management") ? `/api/registers/${regId}/x-report` : null);
  const [cashDialog, setCashDialog] = useState<null | string>(null);
  const [closing, setClosing] = useState(false);
  const [noSale, setNoSale] = useState(false);
  const [blindCount, setBlindCount] = useState(false);
  const queue = getQueue();
  const conflicts = getConflicts();

  const [sheet, setSheet] = useState<{ runId: string; then?: string } | null>(null);
  const [waste, setWaste] = useState(false);
  const clock = (action: string) =>
    api.post<any>("/api/timeclock", { action })
      .then((r) => { notify(t("Saved")); void reloadEntry(); if (action === "in" && r.checklists?.length) setSheet({ runId: r.checklists[0] }); })
      .catch((e) => {
        // check-out checklist (handover) must be done first
        const list = e instanceof ApiError ? (e.details as { checklists?: { runId: string }[] } | undefined)?.checklists : undefined;
        if (list?.length) setSheet({ runId: list[0].runId, then: action });
        else fail(e);
      });
  const current = entry?.entry;
  const onBreak = current?.breaks?.some((b: any) => !b.end);

  return (
    <div className="main">
      <div className="topbar">
        <button className="btn" onClick={() => nav("/pos")}>← {t("Back")}</button>
        <h1 style={{ margin: 0 }}>{t("Register")}</h1>
      </div>
      <div className="grid cols-3">
        <div className="panel stack">
          <h2>{t("Time clock")}</h2>
          {current ? <p>{t("Clocked in since {time}", { time: dateTime(current.clock_in) })}</p> : <p className="muted">{t("Not clocked in")}</p>}
          <div className="row">
            {!current && <button className="btn success" onClick={() => clock("in")}>{t("Check in")}</button>}
            {current && !onBreak && <button className="btn" onClick={() => clock("break_start")}>{t("Start break")}</button>}
            {current && onBreak && <button className="btn" onClick={() => clock("break_end")}>{t("End break")}</button>}
            {current && <button className="btn danger" onClick={() => clock("out")}>{t("Check out")}</button>}
          </div>
        </div>
        <div className="panel stack">
          <h2>{t("Sync")}</h2>
          <p>{queue.length ? t("{n} operations waiting for sync", { n: queue.length }) : t("Everything is synced")}</p>
          {conflicts.length > 0 && (
            <div className="error small">
              {t("{n} operations were rejected by the server", { n: conflicts.length })}
              <ul>{conflicts.map((c) => <li key={c.id}>{c.method} {c.path}: {c.lastError}</li>)}</ul>
              <button className="btn" onClick={() => { clearConflicts(); nav(0); }}>{t("Dismiss")}</button>
            </div>
          )}
          <button className="btn" onClick={() => flushQueue().then(() => nav(0))}>{t("Sync now")}</button>
        </div>
        <div className="panel stack">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2 style={{ margin: 0 }}>{t("Shortcuts")}</h2>
            <LanguagePicker variant="buttons" />
          </div>
          <div className="row">
            <button className="btn" onClick={() => nav("/kds")}>{t("Kitchen display")}</button>
            <button className="btn" onClick={() => nav("/reservations")}>{t("Reservations")}</button>
            <button className="btn" onClick={() => nav("/pos/delivery")}>🛵 {t("Delivery platforms")}</button>
            <button className="btn" onClick={() => nav("/pos/tasks")}>☑ {t("Checklists")}</button>
            <button className="btn" onClick={() => setWaste(true)}>🗑 {t("Log waste")}</button>
            <button className="btn" onClick={() => nav("/team")}>📱 {t("Team app")}</button>
            <button className="btn" onClick={() => nav("/home")}>🏠 {t("Home")}</button>
            {regId && <button className="btn" onClick={() => setNoSale(true)}>🔓 {t("Open drawer (no sale)")}</button>}
            {regId && <button className="btn" onClick={() => nav("/kiosk")}>🙋 {t("Kiosk mode")}</button>}
            {regId && <button className="btn" onClick={() => window.open(`/display/${regId}`, "payrio-display", "popup")}>🖥 {t("Customer display")}</button>}
            {can("reports.view") && <button className="btn" onClick={() => nav("/admin")}>{t("Back office")}</button>}
            <button className="btn" onClick={() => nav("/setup")}>{t("Device setup")}</button>
          </div>
        </div>
      </div>

      {x && (
        <>
          <h2 style={{ marginTop: "1.5rem" }}>{t("X report (current shift)")}</h2>
          <div className="grid cols-4">
            <Kpi label={t("Sales")} value={money(x.grossSales)} hint={`${x.orderCount} ${t("orders")}`} />
            <Kpi label={t("Refunds")} value={money(x.refunds)} />
            <Kpi label={t("Tips")} value={money(x.tips)} />
            {x.expectedCash != null ? <Kpi label={t("Expected cash")} value={money(x.expectedCash)} /> : <Kpi label={t("Expected cash")} value="🔒" hint={t("Blind count: count first, the manager sees the difference")} />}
          </div>
          <div className="grid cols-2" style={{ marginTop: "1rem" }}>
            <div className="panel">
              <h3>{t("Payments")}</h3>
              <table className="data"><tbody>{x.payments.map((p: any) => <tr key={p.method}><td>{t(p.method)}</td><td className="right">{p.count}</td><td className="right">{money(p.amount)}</td></tr>)}</tbody></table>
              <h3 style={{ marginTop: "1rem" }}>{t("VAT")}</h3>
              <table className="data"><tbody>{x.taxes.map((v: any) => <tr key={v.vatId}><td>{t("VAT")} {[0, 19, 7, 10.7, 5.5, 0, 0, 0][v.vatId]} %</td><td className="right">{money(v.net)}</td><td className="right">{money(v.tax)}</td><td className="right">{money(v.gross)}</td></tr>)}</tbody></table>
            </div>
            <div className="panel stack">
              <h3>{t("Cash management")}</h3>
              <div className="row">
                {["opening", "deposit", "withdrawal", "tip_payout", "transit"].map((type) => <button key={type} className="btn" onClick={() => setCashDialog(type)}>{t(type)}</button>)}
              </div>
              <button className="btn" onClick={() => setBlindCount(true)}>🔢 {t("Count cash (handover / spot check)")}</button>
              {x.cashMovements.length > 0 && <table className="data"><tbody>{x.cashMovements.map((m: any, i: number) => <tr key={i}><td>{t(m.type)}</td><td className="right">{money(m.amount)}</td></tr>)}</tbody></table>}
              {can("pos.close_day") && <button className="btn danger big" onClick={() => setClosing(true)}>{t("Close register (Z report)")}</button>}
            </div>
          </div>
        </>
      )}
      {sheet && <ChecklistSheet runId={sheet.runId} onClose={() => setSheet(null)} onDone={() => { const then = sheet.then; setSheet(null); if (then) void clock(then); }} />}
      {waste && <WasteDialog onClose={() => setWaste(false)} />}
      {cashDialog && <CashDialog type={cashDialog} onClose={() => setCashDialog(null)} onSubmit={(amount, reason) => api.post(`/api/registers/${regId}/cash`, { type: cashDialog, amount, reason }).then(() => { setCashDialog(null); notify(t("Saved")); void reloadX(); }).catch(fail)} />}
      {noSale && regId && (
        <ReasonDialog
          title={t("Open drawer (no sale)")}
          askPin={!can("pos.open_drawer")}
          onClose={() => setNoSale(false)}
          onSubmit={(reason, managerPin) => api.post(`/api/registers/${regId}/no-sale`, { reason, managerPin }).then(() => { setNoSale(false); notify(t("Drawer opened. The reason is logged.")); }).catch(fail)}
        />
      )}
      {blindCount && regId && (
        <ClosingDialog
          expected={x?.expectedCash ?? null}
          title={t("Count cash (handover / spot check)")}
          action={t("Save count")}
          onClose={() => setBlindCount(false)}
          onSubmit={(counted, denominations) =>
            api.post<any>(`/api/registers/${regId}/cash-counts`, { counted, denominations, kind: "shift_end" })
              .then((r) => { setBlindCount(false); notify(r.difference != null ? t("Count saved. Difference: {d}", { d: money(r.difference) }) : t("Count saved")); })
              .catch(fail)
          }
        />
      )}
      {closing && x && <ClosingDialog expected={x.expectedCash} onClose={() => setClosing(false)} onSubmit={(countedCash, cashCount) => api.post(`/api/registers/${regId}/close`, { countedCash, cashCount }).then((z) => { setClosing(false); notify(t("Z report #{n} created. Difference: {d}", { n: z.z_number, d: money(z.difference) })); void reloadX(); }).catch(fail)} />}
    </div>
  );
}

function CashDialog({ type, onSubmit, onClose }: { type: string; onSubmit: (amount: number, reason: string) => void; onClose: () => void }) {
  const [amount, setAmount] = useState(0);
  const [reason, setReason] = useState("");
  return (
    <Modal title={t(type)} onClose={onClose} footer={<button className="btn primary" disabled={!amount} onClick={() => onSubmit(amount, reason)}>{t("Save")}</button>}>
      <AmountPad value={amount} onChange={setAmount} />
      <Field label={t("Reason")}><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Modal>
  );
}

function ClosingDialog({ expected, onSubmit, onClose, title, action }: { expected: number | null; onSubmit: (counted: number, count: Record<string, number>) => void; onClose: () => void; title?: string; action?: string }) {
  const [count, setCount] = useState<Record<string, number>>({});
  const counted = DENOMINATIONS.reduce((a, d) => a + d * (count[d] ?? 0), 0);
  return (
    <Modal title={title ?? t("Count cash")} onClose={onClose} wide footer={<button className="btn danger" onClick={() => onSubmit(counted, count)}>{action ?? t("Close register")}</button>}>
      <div className="grid cols-3">
        {DENOMINATIONS.map((d) => (
          <Field key={d} label={money(d)}>
            <input type="number" min={0} value={count[d] ?? ""} onChange={(e) => setCount({ ...count, [d]: Number(e.target.value) })} />
          </Field>
        ))}
      </div>
      <div className="row" style={{ marginTop: "1rem", justifyContent: "space-between" }}>
        <span>{t("Counted")}: <strong>{money(counted)}</strong></span>
        {expected != null ? (
          <>
            <span>{t("Expected")}: <strong>{money(expected)}</strong></span>
            <span className={counted - expected === 0 ? "ok" : "error"}>{t("Difference")}: <strong>{money(counted - expected)}</strong></span>
          </>
        ) : (
          <span className="muted">🔒 {t("Blind count: count first, the manager sees the difference")}</span>
        )}
      </div>
    </Modal>
  );
}
