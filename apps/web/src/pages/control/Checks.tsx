import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../../api";
import { PhotoList } from "../../components/capture";
import { AmountPad, Empty, Field, Kpi, StatusBadge, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { date, dateTime, money, num } from "../../format";
import { t } from "../../i18n";
import { useSession } from "../../session";

/**
 * Control checks on a phone: my open checks, then the check itself. Stock samples and delivery
 * re-checks are counted blind (the expected quantity is shown only after saving), cash audits
 * with the denomination count, management audits as a checklist with notes and photos.
 */

export const CHECK_KINDS = {
  stock_sample: { icon: "🔢", label: "Stock sample", hint: "A few items, picked at random (valuable and theft-prone items more often), counted blind by someone who did not count them last." },
  receipt_recheck: { icon: "🚚", label: "Delivery re-check", hint: "A second person counts part of a delivery again, without seeing what was booked." },
  cash_audit: { icon: "💶", label: "Cash audit", hint: "Unannounced count of a cash drawer by a manager, compared with what the system expects." },
  management_audit: { icon: "🧭", label: "Management audit", hint: "Walk-through with a checklist: drawer, storage, deliveries, waste log, bar, cameras." },
} as const;

const DENOMINATIONS = [50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1];

export function MyChecks() {
  const nav = useNavigate();
  const { data } = useApi<any[]>("/api/control-checks?status=open&mine=1");
  const { data: done } = useApi<any[]>("/api/control-checks?status=done&mine=1");
  return (
    <div>
      <div className="topbar"><h1 style={{ margin: 0 }}>{t("Control checks")}</h1></div>
      <p className="small muted">{t("Spot checks after the four-eyes principle. You never check your own work.")}</p>
      {data && !data.length && <Empty text={t("No open checks for you")} />}
      <div className="stack">
        {data?.map((c) => {
          const k = CHECK_KINDS[c.kind as keyof typeof CHECK_KINDS];
          return (
            <button key={c.id} className="list-card" onClick={() => nav(`/admin/checks/${c.id}`)}>
              <span className="stack" style={{ gap: 2, alignItems: "flex-start" }}>
                <strong>{k.icon} {t(k.label)} #{c.number}</strong>
                <span className="small muted">{c.location_name}{c.item_count ? ` · ${t("{n} items", { n: c.item_count })}` : ""} · {t("due {date}", { date: date(c.due_at) })}</span>
              </span>
              <span className="btn primary">{t("Start")} →</span>
            </button>
          );
        })}
      </div>
      {done && done.length > 0 && (
        <>
          <h2 style={{ marginTop: "1.5rem" }}>{t("Done")}</h2>
          <div className="stack">
            {done.slice(0, 10).map((c) => (
              <button key={c.id} className="list-card" onClick={() => nav(`/admin/checks/${c.id}`)}>
                <span>{CHECK_KINDS[c.kind as keyof typeof CHECK_KINDS].icon} {t(CHECK_KINDS[c.kind as keyof typeof CHECK_KINDS].label)} #{c.number} · {dateTime(c.completed_at)}</span>
                <span className={`badge ${c.result === "ok" ? "green" : "red"}`}>{c.result === "ok" ? t("OK") : t("Deviation")}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export function CheckPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { employee, can, canAny } = useSession();
  const { notify, fail } = useToast();
  const manager = canAny(["loss.view", "employees.manage"]);
  const { data: c, setData } = useApi<any>(`/api/control-checks/${id}`, [id]);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [answers, setAnswers] = useState<Record<string, { ok?: boolean; note?: string; photo?: string | null }>>({});
  const [cash, setCash] = useState<Record<string, number>>({});
  const [cashTotal, setCashTotal] = useState(0);
  const [byNotes, setByNotes] = useState(true);
  const [findings, setFindings] = useState("");
  const [photos, setPhotos] = useState<string[]>([]);
  if (!c) return null;
  const kind = CHECK_KINDS[c.kind as keyof typeof CHECK_KINDS];
  const key = (i: any) => i.lineId ?? i.productId;
  const mine = c.excluded_employee_id === employee?.id;
  const counted = byNotes ? DENOMINATIONS.reduce((a, d) => a + d * (cash[d] ?? 0), 0) : cashTotal;
  const ready =
    c.kind === "stock_sample" || c.kind === "receipt_recheck"
      ? c.items.every((i: any) => (counts[key(i)] ?? "").trim() !== "")
      : c.kind === "management_audit"
        ? c.checklist.every((i: any) => answers[i.id]?.ok === true || (answers[i.id]?.ok === false && answers[i.id]?.note?.trim()))
        : true;
  const complete = () =>
    api.post<any>(`/api/control-checks/${id}/complete`, {
      counts: c.items.map((i: any) => ({ productId: i.productId, lineId: i.lineId, counted: Number((counts[key(i)] ?? "0").replace(",", ".")) })),
      checklist: c.checklist.map((i: any) => ({ id: i.id, ok: !!answers[i.id]?.ok, note: answers[i.id]?.note ?? null, photo: answers[i.id]?.photo ?? null })),
      cashCounted: c.kind === "cash_audit" ? counted : undefined,
      denominations: c.kind === "cash_audit" && byNotes ? cash : undefined,
      findings: findings || null,
      photos,
    })
      .then((r) => { setData(r); notify(r.result === "ok" ? t("Check completed: no deviation") : t("Check completed: deviation reported to the manager")); })
      .catch(fail);

  return (
    <div className="receiving">
      <div className="topbar">
        <button className="btn" onClick={() => nav(-1)}>←</button>
        <h1 style={{ margin: 0, fontSize: "1.2rem" }}>{kind.icon} {t(kind.label)} #{c.number}</h1>
        <StatusBadge status={c.status} />
      </div>
      <p className="small muted">
        {c.location_name}
        {c.register_name ? ` · ${c.register_name}` : ""}
        {c.receipt_number ? ` · ${c.supplier_name} ${c.receipt_number}` : ""}
        {c.excluded_name ? ` · ${t("Not by {name}", { name: c.excluded_name })}` : ""}
        {c.assigned_name ? ` · ${t("Assigned to {name}", { name: c.assigned_name })}` : ""}
      </p>

      {c.status === "open" && mine && <div className="error panel">{t("Four-eyes principle: a different employee must do this check")}</div>}

      {c.status === "open" && !mine && (
        <div className="stack">
          <p className="small">{t(kind.hint)}</p>
          {(c.kind === "stock_sample" || c.kind === "receipt_recheck") &&
            c.items.map((i: any) => (
              <div key={key(i)} className="receive-line">
                <div className="row" style={{ alignItems: "center" }}>
                  <span style={{ flex: 1 }}><strong>{i.name}</strong> <span className="small muted">{i.unit}</span></span>
                  <input className="count-input" inputMode="decimal" placeholder={t("Counted")} value={counts[key(i)] ?? ""} onChange={(e) => setCounts({ ...counts, [key(i)]: e.target.value })} />
                </div>
              </div>
            ))}
          {c.kind === "cash_audit" && (
            <div className="panel stack">
              <div className="row">
                <button className={`btn ${byNotes ? "primary" : ""}`} onClick={() => setByNotes(true)}>{t("Count by denomination")}</button>
                <button className={`btn ${!byNotes ? "primary" : ""}`} onClick={() => setByNotes(false)}>{t("Enter total")}</button>
              </div>
              {byNotes ? (
                <div className="grid cols-3">
                  {DENOMINATIONS.map((d) => <Field key={d} label={money(d)}><input type="number" min={0} inputMode="numeric" value={cash[d] ?? ""} onChange={(e) => setCash({ ...cash, [d]: Number(e.target.value) })} /></Field>)}
                </div>
              ) : (
                <AmountPad value={cashTotal} onChange={setCashTotal} />
              )}
              <strong>{t("Counted")}: {money(counted)}</strong>
            </div>
          )}
          {c.kind === "management_audit" &&
            c.checklist.map((i: any) => {
              const a = answers[i.id] ?? {};
              return (
                <div key={i.id} className={`receive-line ${a.ok === false ? "warn" : a.ok ? "checked" : ""}`}>
                  <div>{t(i.text)}</div>
                  <div className="row" style={{ marginTop: "0.4rem" }}>
                    <button className={`btn ${a.ok === true ? "success" : ""}`} onClick={() => setAnswers({ ...answers, [i.id]: { ...a, ok: true } })}>✓ {t("OK")}</button>
                    <button className={`btn ${a.ok === false ? "danger" : ""}`} onClick={() => setAnswers({ ...answers, [i.id]: { ...a, ok: false } })}>✗ {t("Not ok")}</button>
                  </div>
                  {a.ok === false && (
                    <div className="stack" style={{ marginTop: "0.4rem" }}>
                      <input placeholder={t("What is wrong, what was done?")} value={a.note ?? ""} onChange={(e) => setAnswers({ ...answers, [i.id]: { ...a, note: e.target.value } })} />
                      <PhotoList photos={a.photo ? [a.photo] : []} max={1} onChange={(p) => setAnswers({ ...answers, [i.id]: { ...a, photo: p[0] ?? null } })} />
                    </div>
                  )}
                </div>
              );
            })}
          <Field label={t("Findings (optional)")}><textarea rows={2} value={findings} onChange={(e) => setFindings(e.target.value)} /></Field>
          <PhotoList photos={photos} onChange={setPhotos} />
          <button className="btn success big" disabled={!ready} onClick={complete}>✓ {t("Save check")}</button>
          {manager && can("loss.view") && c.assigned_to !== employee?.id && <p className="small muted">{t("The person doing the check does not see the expected quantities.")}</p>}
        </div>
      )}

      {c.status !== "open" && <CheckResult c={c} canBook={can("inventory.manage")} onBooked={setData} />}
    </div>
  );
}

function CheckResult({ c, canBook, onBooked }: { c: any; canBook: boolean; onBooked: (c: any) => void }) {
  const { notify, fail } = useToast();
  return (
    <div className="stack">
      <div className="grid cols-3">
        <Kpi label={t("Result")} value={c.result === "ok" ? `✅ ${t("OK")}` : `⚠ ${t("Deviation")}`} />
        {c.deviation_value != null && <Kpi label={t("Difference")} value={money(c.deviation_value)} />}
        <Kpi label={t("Done by")} value={c.completed_name ?? "–"} hint={dateTime(c.completed_at)} />
      </div>
      {c.items.length > 0 && (
        <table className="data">
          <thead><tr><th>{t("Item")}</th><th className="right">{t("Expected")}</th><th className="right">{t("Counted")}</th><th className="right">{t("Difference")}</th><th className="right">{t("Value")}</th></tr></thead>
          <tbody>
            {c.items.map((i: any) => (
              <tr key={i.lineId ?? i.productId}>
                <td>{i.name}</td><td className="right">{num(i.expected)}</td><td className="right">{num(i.counted)}</td>
                <td className={`right ${i.difference < 0 ? "error" : i.difference > 0 ? "" : "ok"}`}>{num(i.difference)}</td><td className="right">{money(i.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {c.checklist.length > 0 && (
        <table className="data">
          <tbody>
            {c.checklist.map((i: any) => (
              <tr key={i.id}><td>{i.ok ? "✅" : "❌"}</td><td>{t(i.text)}{i.note && <div className="small error">{i.note}</div>}</td><td>{i.photo && <img src={i.photo} alt="" className="photo-thumb-img" />}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {c.findings && <p>{c.findings}</p>}
      {c.photos?.length > 0 && <div className="row" style={{ flexWrap: "wrap" }}>{c.photos.map((p: string, i: number) => <img key={i} src={p} alt="" className="photo-large" />)}</div>}
      {c.kind === "stock_sample" && c.result === "deviation" && canBook && !c.booked && (
        <button className="btn" onClick={() => api.post<any>(`/api/control-checks/${c.id}/book`).then((r) => { onBooked(r); notify(t("Stock corrected")); }).catch(fail)}>📦 {t("Correct the stock to the counted quantity")}</button>
      )}
      {c.booked && <p className="small muted">✓ {t("Stock corrected")}</p>}
    </div>
  );
}
