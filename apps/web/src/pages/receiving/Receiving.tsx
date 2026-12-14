import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, ApiError } from "../../api";
import { PhotoList, ScanBar, SignaturePad } from "../../components/capture";
import { Empty, Field, Kpi, Modal, MoneyInput, StatusBadge, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { date, dateTime, money, num, today } from "../../format";
import { t, tError } from "../../i18n";
import { useSession } from "../../session";
import { useLocationChoice } from "../backoffice/CostControl";

/**
 * Goods receiving on a phone or tablet: the deliveries expected today, then per delivery
 * 1. delivery (note number, vehicle, packaging, photos), 2. items (scan, count, quality,
 * temperature, best-before), 3. signatures and booking. Differences become a claim.
 */

const ISSUES: [string, string][] = [
  ["damaged", "💥 Damaged"], ["temperature", "🌡 Too warm / cold"], ["expired", "📅 Best-before too short"],
  ["wrong_item", "🔀 Wrong item"], ["quality", "👎 Poor quality"], ["missing", "❓ Missing"],
];
const CHECKS: [string, string][] = [
  ["vehicleClean", "Vehicle clean"], ["coldChain", "Cold chain kept"], ["packagingIntact", "Packaging intact"], ["labelsOk", "Labels and best-before dates readable"], ["driverHygiene", "Driver hygiene ok"],
];
const DISCREPANCY: Record<string, string> = { short: "Short delivery", over: "Over-delivery", rejected: "Rejected", price: "Price difference", unordered: "Not ordered" };
const n = (v: string) => Number(v.replace(",", "."));
const isNum = (v: string) => v.trim() !== "" && Number.isFinite(n(v));

export function Receiving() {
  const [loc, , select] = useLocationChoice();
  const nav = useNavigate();
  const { can } = useSession();
  const { fail } = useToast();
  const { data, reload } = useApi<any>(loc ? `/api/receiving/expected?location_id=${loc}` : null, [loc]);
  const from = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10);
  const { data: recent } = useApi<any[]>(loc ? `/api/goods-receipts?status=completed&location_id=${loc}&from=${from}&to=${today()}` : null, [loc]);
  const [noOrder, setNoOrder] = useState(false);
  const start = (body: Record<string, unknown>) => api.post<any>("/api/goods-receipts", { locationId: loc, ...body }).then((g) => nav(`/admin/receiving/${g.id}`)).catch(fail);
  useEffect(() => {
    const i = setInterval(() => void reload(), 60_000);
    return () => clearInterval(i);
  }, [reload]);
  const late = (d: string | null) => d && d < today();
  return (
    <div className="receiving">
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Goods receiving")}</h1>
        {select}
        <div className="spacer" />
        <button className="btn" onClick={() => setNoOrder(true)}>＋ {t("Delivery without order")}</button>
        {can("purchasing.manage") && <Link className="btn" to="/admin/supplier-claims">📮 {t("Supplier claims")}</Link>}
      </div>

      {data?.open?.length > 0 && (
        <>
          <h2>{t("In progress")}</h2>
          <div className="stack">
            {data.open.map((g: any) => (
              <button key={g.id} className="list-card" onClick={() => nav(`/admin/receiving/${g.id}`)}>
                <span className="stack" style={{ gap: 2, alignItems: "flex-start" }}>
                  <strong>{g.supplier_name}</strong>
                  <span className="small muted">{g.number}{g.po_number ? ` · ${g.po_number}` : ""} · {t("started {time}", { time: dateTime(g.started_at) })}</span>
                </span>
                <span className="btn primary">{t("Continue")} →</span>
              </button>
            ))}
          </div>
        </>
      )}

      <h2>{t("Expected deliveries")}</h2>
      {data && !data.orders.length && <Empty text={t("No open purchase orders for this location")} />}
      <div className="stack">
        {data?.orders.map((o: any) => (
          <div key={o.id} className="list-card" onClick={() => (o.receipt_id ? nav(`/admin/receiving/${o.receipt_id}`) : void start({ purchaseOrderId: o.id }))}>
            <span className="stack" style={{ gap: 2, alignItems: "flex-start" }}>
              <strong>🚚 {o.supplier_name}</strong>
              <span className="small muted">
                {o.number} · {t("{n} items", { n: o.open_lines })} · {money(o.open_value)}
                {o.expected_at && <> · <span className={late(o.expected_at) ? "error" : ""}>{t("expected {date}", { date: date(o.expected_at) })}</span></>}
              </span>
            </span>
            <span className="btn primary">{o.receipt_id ? t("Continue") : t("Check delivery")} →</span>
          </div>
        ))}
      </div>

      <h2 style={{ marginTop: "1.5rem" }}>{t("Last 14 days")}</h2>
      {recent && !recent.length && <Empty text={t("No deliveries checked yet")} />}
      {recent && recent.length > 0 && (
        <div className="table-scroll">
          <table className="data">
            <thead><tr><th>{t("Date")}</th><th>{t("Supplier")}</th><th>{t("Delivery note")}</th><th className="right">{t("Value")}</th><th>{t("Checks")}</th><th>{t("Received by")}</th></tr></thead>
            <tbody>
              {recent.map((g) => (
                <tr key={g.id} onClick={() => nav(`/admin/receiving/${g.id}`)} style={{ cursor: "pointer" }}>
                  <td className="nowrap">{dateTime(g.completed_at)}</td>
                  <td>{g.supplier_name}<div className="small muted">{g.number}{g.po_number ? ` · ${g.po_number}` : ""}</div></td>
                  <td>{g.delivery_note_number ?? "–"}</td>
                  <td className="right">{money(g.accepted_value)}</td>
                  <td>
                    {g.discrepancy_count > 0 ? <span className="badge amber">{t("{n} differences", { n: g.discrepancy_count })}</span> : <span className="badge green">{t("OK")}</span>}{" "}
                    {g.temperature_issues > 0 && <span className="badge red">🌡 {g.temperature_issues}</span>}{" "}
                    {g.claim_number && <span className="badge blue">{g.claim_number} · {t(g.claim_status)}</span>}
                  </td>
                  <td>{g.received_by_name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {can("purchasing.manage") && <SupplierScorecard />}
      {noOrder && <NoOrderDialog onClose={() => setNoOrder(false)} onStart={(supplierId) => start({ supplierId })} />}
    </div>
  );
}

function SupplierScorecard() {
  const from = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
  const { data } = useApi<any[]>(`/api/receiving/scorecard?from=${from}&to=${today()}`);
  if (!data?.length) return null;
  return (
    <>
      <h2 style={{ marginTop: "1.5rem" }}>{t("Supplier reliability (90 days)")}</h2>
      <div className="table-scroll">
        <table className="data">
          <thead><tr><th>{t("Supplier")}</th><th className="right">{t("Deliveries")}</th><th className="right">{t("With differences")}</th><th className="right">🌡</th><th className="right">{t("Claimed")}</th><th className="right">{t("Credited")}</th><th className="right">{t("Open claims")}</th></tr></thead>
          <tbody>
            {data.map((s) => (
              <tr key={s.id}>
                <td>{s.name}</td>
                <td className="right">{s.deliveries}</td>
                <td className="right">{s.with_differences} ({num((s.with_differences / Math.max(1, s.deliveries)) * 100, 0)} %)</td>
                <td className="right">{s.temperature_issues}</td>
                <td className="right">{money(s.claimed)}</td>
                <td className="right">{money(s.credited)}</td>
                <td className="right">{money(s.open_claims)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function NoOrderDialog({ onClose, onStart }: { onClose: () => void; onStart: (supplierId: string) => void }) {
  const { data } = useApi<any[]>("/api/receiving/suppliers");
  const [q, setQ] = useState("");
  return (
    <Modal title={t("Delivery without order")} onClose={onClose}>
      <div className="stack">
        <input placeholder={t("Search supplier")} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        {data?.filter((s) => s.name.toLowerCase().includes(q.toLowerCase())).map((s) => (
          <button key={s.id} className="btn" style={{ justifyContent: "flex-start" }} onClick={() => onStart(s.id)}>🏭 {s.name}</button>
        ))}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// One delivery
// ---------------------------------------------------------------------------

export function ReceiptFlow() {
  const { id } = useParams();
  const nav = useNavigate();
  const { notify, fail } = useToast();
  const { can } = useSession();
  const { data: g, setData, reload } = useApi<any>(`/api/goods-receipts/${id}`, [id]);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [focus, setFocus] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  if (!g) return null;
  if (g.status !== "open") return <ReceiptSummary g={g} />;

  const patch = (body: Record<string, unknown>) => api.patch<any>(`/api/goods-receipts/${id}`, body).then(setData).catch(fail);
  const patchLine = (lineId: string, body: Record<string, unknown>) => api.patch<any>(`/api/goods-receipts/${id}/lines/${lineId}`, body).then(setData).catch(fail);
  const scan = (code: string) =>
    api.post<any>(`/api/goods-receipts/${id}/scan`, { code })
      .then((r) => {
        setData(r.receipt);
        setFocus(r.lineId);
        navigator.vibrate?.(40);
        const line = r.receipt.lines.find((l: any) => l.id === r.lineId);
        notify(r.added ? t("{name} added (not ordered)", { name: line?.name ?? "" }) : `${line?.name}: ${num(line?.delivered)}`);
        setTimeout(() => document.getElementById(`line-${r.lineId}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 50);
      })
      .catch((e) => (e instanceof ApiError && e.status === 404 ? notify(t("No product found for {code}", { code })) : fail(e)));
  const allAsOrdered = () => Promise.all(g.lines.filter((l: any) => !l.checked && l.ordered != null).map((l: any) => api.patch<any>(`/api/goods-receipts/${id}/lines/${l.id}`, { delivered: l.ordered, checked: true }))).then(() => reload()).catch(fail);
  const cancel = () => api.post(`/api/goods-receipts/${id}/cancel`, {}).then(() => nav("/admin/receiving")).catch(fail);
  const done = g.lines.filter((l: any) => l.checked).length;

  return (
    <div className="receiving">
      <div className="topbar">
        <button className="btn" onClick={() => nav("/admin/receiving")}>←</button>
        <div className="stack" style={{ gap: 0 }}>
          <h1 style={{ margin: 0, fontSize: "1.2rem" }}>{g.supplier_name}</h1>
          <span className="small muted">{g.number}{g.po_number ? ` · ${g.po_number}` : ""} · {g.location_name}</span>
        </div>
        <div className="spacer" />
        <button className="btn ghost small" onClick={cancel}>{t("Cancel")}</button>
      </div>
      <div className="steps">
        {[[1, "Delivery"], [2, "Items"], [3, "Sign & book"]].map(([s, l]) => (
          <button key={s} className={step === s ? "active" : ""} onClick={() => setStep(s as 1 | 2 | 3)}>
            <span>{s}</span> {t(l as string)}{s === 2 ? ` (${done}/${g.lines.length})` : ""}
          </button>
        ))}
      </div>

      {step === 1 && (
        <div className="stack panel">
          <div className="grid cols-2">
            <Field label={t("Delivery note number")}><input defaultValue={g.delivery_note_number ?? ""} onBlur={(e) => patch({ deliveryNoteNumber: e.target.value || null })} /></Field>
            <Field label={t("Invoice number (optional)")}><input defaultValue={g.invoice_number ?? ""} onBlur={(e) => patch({ invoiceNumber: e.target.value || null })} /></Field>
            <Field label={t("Driver")}><input defaultValue={g.driver_name ?? ""} onBlur={(e) => patch({ driverName: e.target.value || null })} /></Field>
            <Field label={t("Temperature in the vehicle (°C)")}><input inputMode="decimal" defaultValue={g.vehicle_temperature ?? ""} onBlur={(e) => patch({ vehicleTemperature: isNum(e.target.value) ? n(e.target.value) : null })} /></Field>
          </div>
          <h3 style={{ margin: "0.5rem 0 0" }}>{t("Checks on arrival")}</h3>
          {CHECKS.map(([k, label]) => (
            <div key={k} className="row check-row">
              <span style={{ flex: 1 }}>{t(label)}</span>
              <button className={`btn ${g.checks?.[k] === true ? "success" : ""}`} onClick={() => patch({ checks: { ...g.checks, [k]: true } })}>✓ {t("Yes")}</button>
              <button className={`btn ${g.checks?.[k] === false ? "danger" : ""}`} onClick={() => patch({ checks: { ...g.checks, [k]: false } })}>✗ {t("No")}</button>
            </div>
          ))}
          <Field label={t("Photos (delivery note, damage)")}><PhotoList photos={g.photos ?? []} onChange={(photos) => patch({ photos })} /></Field>
          <Field label={t("Note")}><textarea rows={2} defaultValue={g.notes ?? ""} onBlur={(e) => patch({ notes: e.target.value || null })} /></Field>
          <button className="btn primary big" onClick={() => setStep(2)}>{t("Next: check items")} →</button>
        </div>
      )}

      {step === 2 && (
        <div className="stack">
          <div className="panel stack" style={{ position: "sticky", top: 0, zIndex: 2 }}>
            <ScanBar onCode={scan} />
            <div className="row">
              {!g.blind && g.lines.some((l: any) => !l.checked && l.ordered != null) && <button className="btn" onClick={allAsOrdered}>✓ {t("Everything else as ordered")}</button>}
              <button className="btn" onClick={() => setAdding(true)}>＋ {t("Add item")}</button>
              {g.blind && <span className="badge blue">{t("Blind receiving: count what you see")}</span>}
            </div>
          </div>
          {g.lines.map((l: any) => <LineCard key={l.id} line={l} blind={g.blind} open={focus === l.id} onOpen={() => setFocus(focus === l.id ? null : l.id)} onPatch={(b) => patchLine(l.id, b)} onRemove={() => api.del<any>(`/api/goods-receipts/${id}/lines/${l.id}`).then(setData).catch(fail)} />)}
          {!g.lines.length && <Empty text={t("Scan the first item")} />}
          <button className="btn primary big" onClick={() => setStep(3)}>{t("Next: sign and book")} →</button>
        </div>
      )}

      {step === 3 && <CompleteStep g={g} canClaim={can("purchasing.manage")} onDone={setData} onBack={() => setStep(2)} />}
      {adding && <AddItemDialog onClose={() => setAdding(false)} onPick={(productId) => api.post<any>(`/api/goods-receipts/${id}/lines`, { productId, delivered: 1 }).then((r) => { setData(r); setAdding(false); }).catch(fail)} />}
    </div>
  );
}

function LineCard({ line: l, blind, open, onOpen, onPatch, onRemove }: { line: any; blind: boolean; open: boolean; onOpen: () => void; onPatch: (b: Record<string, unknown>) => void; onRemove: () => void }) {
  const [qty, setQty] = useState(String(l.delivered));
  useEffect(() => setQty(String(l.delivered)), [l.delivered]);
  const needsTemp = l.storage_temp_min != null || l.storage_temp_max != null;
  const accepted = l.delivered - l.rejected;
  const tempBad = l.temperature_status === "low" || l.temperature_status === "high";
  const missing = (needsTemp && l.temperature == null && accepted > 0) || (l.track_lots && !l.best_before && accepted > 0) || (tempBad && accepted > 0 && !l.note);
  const diff = l.ordered != null ? Math.round((l.delivered - l.ordered) * 1000) / 1000 : null;
  const setDelivered = (v: number) => onPatch({ delivered: Math.max(0, Math.round(v * 1000) / 1000) });
  const limits = [l.storage_temp_min != null ? `${num(l.storage_temp_min)}` : "", l.storage_temp_max != null ? `${num(l.storage_temp_max)} °C` : ""].filter(Boolean).join(" … ");
  return (
    <div id={`line-${l.id}`} className={`receive-line ${l.checked ? "checked" : ""} ${missing ? "warn" : ""} ${open ? "open" : ""}`}>
      <div className="row" style={{ alignItems: "center" }}>
        <button className="receive-name" onClick={onOpen}>
          <strong>{l.checked ? "✅" : "⬜"} {l.name}</strong>
          <span className="small muted">
            {l.ordered != null ? (blind ? t("ordered") : `${t("Ordered")}: ${num(l.ordered)} ${l.unit ?? ""}`) : <span className="badge amber">{t("Not ordered")}</span>}
            {diff != null && !blind && diff !== 0 && <span className={diff < 0 ? "error" : "ok"}> ({diff > 0 ? "+" : ""}{num(diff)})</span>}
            {l.rejected > 0 && <span className="error"> · ↩ {num(l.rejected)}</span>}
            {needsTemp && <> · 🌡 {l.temperature != null ? <span className={tempBad ? "error" : "ok"}>{num(l.temperature, 1)} °C</span> : limits}</>}
            {l.best_before && <> · MHD {date(l.best_before)}</>}
          </span>
        </button>
        <div className="qty-stepper">
          <button onClick={() => setDelivered(l.delivered - 1)} aria-label="−1">−</button>
          <input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} onBlur={() => isNum(qty) && n(qty) !== l.delivered && setDelivered(n(qty))} onFocus={(e) => e.target.select()} />
          <button onClick={() => setDelivered(l.delivered + 1)} aria-label="+1">+</button>
        </div>
      </div>
      {!l.checked && !open && (
        <div className="row" style={{ marginTop: "0.4rem" }}>
          <button className="btn success" onClick={() => onPatch({ checked: true })}>✓ {t("OK")}</button>
          <button className="btn" onClick={onOpen}>⚠ {t("Problem / details")}</button>
        </div>
      )}
      {open && (
        <div className="stack" style={{ marginTop: "0.6rem" }}>
          {needsTemp && (
            <Field label={`${t("Core temperature (°C)")} · ${t("limit")} ${limits}`}>
              <input inputMode="decimal" defaultValue={l.temperature ?? ""} onBlur={(e) => onPatch({ temperature: isNum(e.target.value) ? n(e.target.value) : null })} />
            </Field>
          )}
          {tempBad && <div className="error small">{t("Temperature out of range: reject the goods or note the corrective action")}</div>}
          {(l.track_lots || l.best_before || l.lot_number) && (
            <div className="grid cols-2">
              <Field label={t("Best-before date")}><input type="date" defaultValue={l.best_before ?? ""} onBlur={(e) => onPatch({ bestBefore: e.target.value || null })} /></Field>
              <Field label={t("Lot number")}><input defaultValue={l.lot_number ?? ""} onBlur={(e) => onPatch({ lotNumber: e.target.value || null })} /></Field>
            </div>
          )}
          <div className="small muted">{t("What is wrong?")}</div>
          <div className="grid cols-3 issue-grid">
            {ISSUES.map(([k, label]) => <button key={k} className={`btn ${l.issue === k ? "danger" : ""}`} onClick={() => onPatch({ issue: l.issue === k ? null : k })}>{t(label)}</button>)}
          </div>
          <div className="grid cols-2">
            <Field label={t("Rejected (sent back with the driver)")}><input inputMode="decimal" defaultValue={l.rejected || ""} onBlur={(e) => onPatch({ rejected: isNum(e.target.value) ? n(e.target.value) : 0 })} /></Field>
            <Field label={`${t("Price on delivery note")} (${t("ordered")} ${money(l.unit_cost)})`}><MoneyInput value={l.invoiced_unit_cost} onChange={(v) => onPatch({ invoicedUnitCost: v || null })} /></Field>
          </div>
          {l.serial_tracking && (
            <Field label={t("Serial numbers (one per line)")}><textarea rows={3} defaultValue={(l.serials ?? []).join("\n")} onBlur={(e) => onPatch({ serials: e.target.value.split(/\s+/).filter(Boolean) })} /></Field>
          )}
          <Field label={t("Note / corrective action")}><input defaultValue={l.note ?? ""} onBlur={(e) => onPatch({ note: e.target.value || null })} /></Field>
          <PhotoList photos={l.photos ?? []} onChange={(photos) => onPatch({ photos })} />
          <div className="row">
            <button className="btn success" onClick={() => { onPatch({ checked: true }); onOpen(); }}>✓ {t("Done")}</button>
            {l.ordered == null && <button className="btn ghost" onClick={onRemove}>🗑 {t("Remove")}</button>}
          </div>
        </div>
      )}
    </div>
  );
}

function AddItemDialog({ onClose, onPick }: { onClose: () => void; onPick: (productId: string) => void }) {
  const [q, setQ] = useState("");
  const { data } = useApi<any[]>(q.length >= 2 ? `/api/receiving/products?q=${encodeURIComponent(q)}` : null, [q]);
  return (
    <Modal title={t("Add item")} onClose={onClose}>
      <div className="stack">
        <input placeholder={t("Search product or scan")} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        {data?.map((p) => <button key={p.id} className="btn" style={{ justifyContent: "space-between" }} onClick={() => onPick(p.id)}><span>{p.name}</span><span className="small muted">{p.unit}</span></button>)}
      </div>
    </Modal>
  );
}

function CompleteStep({ g, canClaim, onDone, onBack }: { g: any; canClaim: boolean; onDone: (g: any) => void; onBack: () => void }) {
  const { notify, fail } = useToast();
  const [receiver, setReceiver] = useState<string | null>(null);
  const [driver, setDriver] = useState<string | null>(null);
  const [driverName, setDriverName] = useState(g.driver_name ?? "");
  const [closePo, setClosePo] = useState(false);
  const [problem, setProblem] = useState<{ message: string; lines?: string[] } | null>(null);
  const claimTotal = g.discrepancies.reduce((a: number, d: any) => a + d.amount, 0);
  const accepted = g.lines.reduce((a: number, l: any) => a + Math.round(Math.max(0, l.delivered - l.rejected) * (l.invoiced_unit_cost ?? l.unit_cost)), 0);
  const short = g.discrepancies.some((d: any) => d.kind === "short");
  const unchecked = g.lines.filter((l: any) => !l.checked).length;
  const complete = () =>
    api.post<any>(`/api/goods-receipts/${g.id}/complete`, { receiverSignature: receiver, driverSignature: driver, driverName: driverName || null, closePurchaseOrder: closePo })
      .then((r) => { notify(t("Delivery booked into stock")); onDone(r); })
      .catch((e) => (e instanceof ApiError && e.status === 400 ? setProblem({ message: tError(e.message), lines: (e.details as { lines?: string[] })?.lines }) : fail(e)));
  return (
    <div className="stack">
      <div className="grid cols-3">
        <Kpi label={t("Goods accepted")} value={money(accepted)} />
        <Kpi label={t("Differences")} value={g.blind ? "–" : g.discrepancies.length} />
        <Kpi label={t("To claim")} value={g.blind ? "–" : money(claimTotal)} hint={claimTotal > 0 ? t("A claim to the supplier is created") : undefined} />
      </div>
      {unchecked > 0 && <div className="status-card warn"><span className="ico">⚠</span><span>{t("{n} items not checked yet", { n: unchecked })}<button className="btn small" onClick={onBack}>{t("Back to items")}</button></span></div>}
      {!g.blind && g.discrepancies.length > 0 && (
        <div className="panel">
          <table className="data">
            <tbody>
              {g.discrepancies.map((d: any, i: number) => (
                <tr key={i}><td>{d.name}</td><td><span className={`badge ${d.amount > 0 ? "red" : "amber"}`}>{t(DISCREPANCY[d.kind] ?? d.kind)}</span></td><td className="right">{num(d.quantity)}</td><td className="right">{d.amount ? money(d.amount) : ""}</td></tr>
              ))}
            </tbody>
          </table>
          {short && g.purchase_order_id && (
            <label className="row small" style={{ marginTop: "0.5rem" }}>
              <input type="checkbox" checked={closePo} onChange={(e) => setClosePo(e.target.checked)} /> {t("Close the purchase order (missing goods will not come)")}
            </label>
          )}
        </div>
      )}
      <div className="panel stack">
        <Field label={t("Driver name")}><input value={driverName} onChange={(e) => setDriverName(e.target.value)} /></Field>
        <SignaturePad value={driver} onChange={setDriver} label={t("Signature driver (confirms differences)")} />
        <SignaturePad value={receiver} onChange={setReceiver} label={t("Signature receiver")} />
      </div>
      {problem && (
        <div className="error panel">
          <strong>{problem.message}</strong>
          {problem.lines && <ul>{problem.lines.map((x) => <li key={x}>{x}</li>)}</ul>}
        </div>
      )}
      <button className="btn success big" disabled={!receiver} onClick={complete}>✓ {t("Complete and book into stock")}</button>
      {!canClaim && claimTotal > 0 && <p className="small muted">{t("Purchasing is informed about the claim.")}</p>}
    </div>
  );
}

/** A completed delivery: what was booked, temperatures, differences, signatures and the claim. */
function ReceiptSummary({ g }: { g: any }) {
  const nav = useNavigate();
  return (
    <div className="receiving">
      <div className="topbar no-print">
        <button className="btn" onClick={() => nav("/admin/receiving")}>←</button>
        <h1 style={{ margin: 0 }}>{t("Goods receipt")} {g.number}</h1>
        <StatusBadge status={g.status} />
        <div className="spacer" />
        <button className="btn" onClick={() => window.print()}>🖨 {t("Print")}</button>
      </div>
      <div className="panel">
        <div className="grid cols-3">
          <div><div className="small muted">{t("Supplier")}</div><strong>{g.supplier_name}</strong></div>
          <div><div className="small muted">{t("Delivery note")}</div>{g.delivery_note_number ?? "–"}{g.po_number ? ` · ${g.po_number}` : ""}</div>
          <div><div className="small muted">{t("Received")}</div>{dateTime(g.completed_at)} · {g.received_by_name}</div>
          <div><div className="small muted">{t("Temperature in the vehicle (°C)")}</div>{g.vehicle_temperature ?? "–"}</div>
          <div><div className="small muted">{t("Goods accepted")}</div>{money(g.accepted_value)}</div>
          <div><div className="small muted">{t("Driver")}</div>{g.driver_name ?? "–"}</div>
        </div>
        <div className="row small" style={{ marginTop: "0.5rem", flexWrap: "wrap" }}>
          {CHECKS.filter(([k]) => g.checks?.[k] != null).map(([k, label]) => <span key={k} className={`badge ${g.checks[k] ? "green" : "red"}`}>{g.checks[k] ? "✓" : "✗"} {t(label)}</span>)}
        </div>
      </div>
      <div className="table-scroll" style={{ marginTop: "1rem" }}>
        <table className="data">
          <thead><tr><th>{t("Item")}</th><th className="right">{t("Ordered")}</th><th className="right">{t("Delivered")}</th><th className="right">{t("Rejected")}</th><th>🌡</th><th>{t("Best-before date")}</th><th>{t("Note")}</th></tr></thead>
          <tbody>
            {g.lines.map((l: any) => (
              <tr key={l.id}>
                <td>{l.name}{l.issue && <div><span className="badge red">{t(ISSUES.find(([k]) => k === l.issue)?.[1] ?? l.issue)}</span></div>}</td>
                <td className="right">{l.ordered != null ? num(l.ordered) : "–"}</td>
                <td className="right">{num(l.delivered)}</td>
                <td className="right">{l.rejected ? num(l.rejected) : ""}</td>
                <td className={l.temperature_status === "ok" ? "ok" : l.temperature_status ? "error" : ""}>{l.temperature != null ? `${num(l.temperature, 1)} °C` : ""}</td>
                <td>{l.best_before ? date(l.best_before) : ""} {l.lot_number ?? ""}</td>
                <td className="small">{l.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {g.discrepancies.length > 0 && (
        <div className="panel" style={{ marginTop: "1rem" }}>
          <h3>{t("Differences")}</h3>
          <table className="data"><tbody>{g.discrepancies.map((d: any, i: number) => <tr key={i}><td>{d.name}</td><td>{t(DISCREPANCY[d.kind] ?? d.kind)}</td><td className="right">{num(d.quantity)}</td><td className="right">{d.amount ? money(d.amount) : ""}</td></tr>)}</tbody></table>
          {g.claim && <p><Link to={`/admin/supplier-claims?id=${g.claim.id}`}>📮 {t("Claim")} {g.claim.number}</Link> · <StatusBadge status={g.claim.status} /> · {money(g.claim.amount)}</p>}
        </div>
      )}
      {g.rechecks?.length > 0 && <p className="small muted">{t("Re-check by a second person")}: {g.rechecks.map((c: any) => `#${c.number} ${t(c.result ?? c.status)}`).join(", ")}</p>}
      {(g.photos?.length > 0 || g.lines.some((l: any) => l.photos?.length)) && (
        <div className="row" style={{ flexWrap: "wrap", marginTop: "1rem" }}>
          {[...(g.photos ?? []), ...g.lines.flatMap((l: any) => l.photos ?? [])].map((p: string, i: number) => <img key={i} src={p} alt="" className="photo-large" />)}
        </div>
      )}
      <div className="grid cols-2" style={{ marginTop: "1rem" }}>
        {g.driver_signature && <div className="panel"><div className="small muted">{t("Signature driver (confirms differences)")}</div><img src={g.driver_signature} alt="" className="signature-img" /></div>}
        {g.receiver_signature && <div className="panel"><div className="small muted">{t("Signature receiver")}</div><img src={g.receiver_signature} alt="" className="signature-img" /></div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Supplier claims
// ---------------------------------------------------------------------------

export function SupplierClaims() {
  const [status, setStatus] = useState("open");
  const { data, reload } = useApi<any[]>(status === "all" || status === "open" ? "/api/supplier-claims" : `/api/supplier-claims?status=${status}`, [status]);
  const initial = new URLSearchParams(location.search).get("id");
  const [open, setOpen] = useState<string | null>(initial);
  const rows = (data ?? []).filter((c) => status !== "open" || ["draft", "sent"].includes(c.status));
  const openAmount = (data ?? []).filter((c) => ["draft", "sent"].includes(c.status)).reduce((a, c) => a + c.amount, 0);
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Supplier claims")}</h1>
        <div className="spacer" />
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          {[["open", "Open"], ["all", "All"], ["credited", "credited"], ["rejected", "rejected"], ["closed", "closed"]].map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}
        </select>
      </div>
      <div className="grid cols-3" style={{ marginBottom: "1rem" }}>
        <Kpi label={t("Open claims")} value={money(openAmount)} />
      </div>
      {data && !rows.length && <Empty text={t("No claims")} />}
      <div className="table-scroll">
        <table className="data">
          <thead><tr><th>{t("Number")}</th><th>{t("Supplier")}</th><th>{t("Delivery note")}</th><th>{t("Date")}</th><th className="right">{t("Amount")}</th><th>{t("Status")}</th></tr></thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id} onClick={() => setOpen(c.id)} style={{ cursor: "pointer" }}>
                <td>{c.number}</td><td>{c.supplier_name}</td><td>{c.delivery_note_number ?? c.receipt_number ?? "–"}</td><td>{date(c.created_at)}</td>
                <td className="right">{money(c.amount)}{c.credited_amount != null && <div className="small ok">{money(c.credited_amount)}</div>}</td>
                <td><StatusBadge status={c.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && <ClaimDialog id={open} onClose={() => { setOpen(null); void reload(); }} />}
    </div>
  );
}

const KIND_LABEL: Record<string, string> = { ...DISCREPANCY, other: "Other" };

function ClaimDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: c, setData } = useApi<any>(`/api/supplier-claims/${id}`, [id]);
  const { notify, fail } = useToast();
  const { can } = useSession();
  const [credit, setCredit] = useState<{ number: string; amount: number } | null>(null);
  if (!c) return null;
  const openClaim = ["draft", "sent"].includes(c.status);
  const resolve = (status: string, extra: Record<string, unknown> = {}) => api.post<any>(`/api/supplier-claims/${id}/resolve`, { status, ...extra }).then((r) => { setData({ ...c, ...r }); setCredit(null); notify(t("Saved")); }).catch(fail);
  return (
    <Modal title={`${t("Claim")} ${c.number}`} onClose={onClose} wide>
      <div className="stack">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <span><strong>{c.supplier_name}</strong> · {c.delivery_note_number ?? c.receipt_number ?? ""}{c.po_number ? ` · ${c.po_number}` : ""}</span>
          <StatusBadge status={c.status} />
        </div>
        <table className="data">
          <tbody>
            {c.lines.map((l: any, i: number) => <tr key={i}><td>{l.name}</td><td>{t(KIND_LABEL[l.kind] ?? l.kind)}{l.issue ? ` · ${t(ISSUES.find(([k]) => k === l.issue)?.[1] ?? l.issue)}` : ""}</td><td className="right">{num(l.quantity)} × {money(l.unitCost)}</td><td className="right">{money(l.amount)}</td></tr>)}
            <tr><td colSpan={3}><strong>{t("Total")}</strong></td><td className="right"><strong>{money(c.amount)}</strong></td></tr>
          </tbody>
        </table>
        {c.photos?.length > 0 && <div className="row" style={{ flexWrap: "wrap" }}>{c.photos.flatMap((p: any) => p.photos).map((src: string, i: number) => <img key={i} src={src} alt="" className="photo-large" />)}</div>}
        <details>
          <summary className="small">{t("Text to the supplier")}</summary>
          <pre className="receipt-text" style={{ whiteSpace: "pre-wrap" }}>{c.text.subject}{"\n\n"}{c.text.body}</pre>
        </details>
        {c.sent_at && <p className="small muted">{t("Sent {time}", { time: dateTime(c.sent_at) })}</p>}
        {c.credit_note_number && <p className="small">{t("Credit note")} {c.credit_note_number}: {money(c.credited_amount)}</p>}
        {openClaim && can("purchasing.manage") && (
          <div className="row" style={{ flexWrap: "wrap" }}>
            <button className="btn primary" onClick={() => api.post<any>(`/api/supplier-claims/${id}/send`, {}).then((r) => { setData({ ...c, ...r }); notify(c.supplier_email ? t("Claim sent to {email}", { email: c.supplier_email }) : t("Marked as handed over")); }).catch(fail)}>
              ✉ {c.status === "sent" ? t("Send again") : c.supplier_email ? t("Send by e-mail") : t("Mark as handed over")}
            </button>
            <button className="btn success" onClick={() => setCredit({ number: "", amount: c.amount })}>✓ {t("Credit note received")}</button>
            <button className="btn" onClick={() => resolve("rejected")}>{t("Supplier rejected")}</button>
            <button className="btn ghost" onClick={() => resolve("closed")}>{t("Close")}</button>
          </div>
        )}
        {credit && (
          <div className="panel row" style={{ flexWrap: "wrap", alignItems: "flex-end" }}>
            <Field label={t("Credit note number")}><input value={credit.number} onChange={(e) => setCredit({ ...credit, number: e.target.value })} /></Field>
            <Field label={t("Amount")}><MoneyInput value={credit.amount} onChange={(v) => setCredit({ ...credit, amount: v })} /></Field>
            <button className="btn success" onClick={() => resolve("credited", { creditNoteNumber: credit.number || null, creditedAmount: credit.amount })}>{t("Save")}</button>
          </div>
        )}
        <button className="btn ghost no-print" onClick={() => window.print()}>🖨 {t("Print")}</button>
      </div>
    </Modal>
  );
}
