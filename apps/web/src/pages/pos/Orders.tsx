import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../../api";
import { Field, Modal, StatusBadge, useToast } from "../../components/ui";
import { SendReceiptDialog } from "./Extras";
import { EntertainmentDialog, InvoiceDialog } from "./BarTools";
import { useApi } from "../../hooks";
import { dateTime, money, today } from "../../format";
import { t } from "../../i18n";
import { useSession } from "../../session";

/** Order history: open, parked, online and closed orders; reprint and refunds. */
export function OrdersList() {
  const { device } = useSession();
  const nav = useNavigate();
  const [status, setStatus] = useState("open,parked");
  const [q, setQ] = useState("");
  const [day, setDay] = useState(today());
  const closed = !status.includes("open");
  const { data } = useApi<any[]>(`/api/orders?location_id=${device.locationId}&status=${status}${closed ? `&from=${day}T00:00:00Z&to=${day}T23:59:59Z` : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}`, [status, q, day]);
  return (
    <div className="main">
      <div className="topbar">
        <button className="btn" onClick={() => nav("/pos")}>← {t("Back")}</button>
        <h1 style={{ margin: 0 }}>{t("Orders")}</h1>
        <div className="spacer" />
        <div className="tabs" style={{ margin: 0, border: "none" }}>
          {[
            ["open,parked", t("Open")],
            ["paid,refunded,partially_refunded", t("Closed")],
            ["cancelled", t("Cancelled")],
          ].map(([v, l]) => (
            <button key={v} className={status === v ? "active" : ""} onClick={() => setStatus(v)}>{l}</button>
          ))}
        </div>
        {closed && <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />}
        <input placeholder={t("Number or receipt")} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="panel" style={{ padding: 0 }}>
        <table className="data">
          <thead>
            <tr><th>#</th><th>{t("Table")}</th><th>{t("Type")}</th><th>{t("Opened")}</th><th>{t("Employee")}</th><th>{t("Status")}</th><th className="right">{t("Total")}</th></tr>
          </thead>
          <tbody>
            {data?.map((o) => (
              <tr key={o.id} className="clickable" onClick={() => nav(o.status === "open" || o.status === "parked" ? `/pos/order/${o.id}` : `/pos/orders/${o.id}`)}>
                <td>{o.number}{o.receipt_number && <div className="small muted">{t("Receipt")} {o.receipt_number}</div>}</td>
                <td>{o.table_name ?? o.name ?? "—"}</td>
                <td>{t(o.type)} {o.source !== "pos" && <span className="badge blue">{o.source}</span>}</td>
                <td>{dateTime(o.opened_at)}</td>
                <td>{o.employee_name ?? "—"}</td>
                <td><StatusBadge status={o.status} />{o.refund_of && <span className="badge red">{t("Refund")}</span>}</td>
                <td className="right">{money(o.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function OrderDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { data: order, reload } = useApi<any>(`/api/orders/${id}`);
  const { data: receipt } = useApi<string>(`/api/orders/${id}/receipt?format=text`, [order?.status]);
  const { data: receiptData } = useApi<{ tse?: { qrCodeData: string } | null }>(`/api/orders/${id}/receipt`, [order?.status]);
  const [qr, setQr] = useState("");
  // Fiscal QR code (KassenSichV "V0" format) for the digital receipt.
  useEffect(() => {
    if (receiptData?.tse?.qrCodeData) void QRCode.toDataURL(receiptData.tse.qrCodeData, { width: 180, margin: 1 }).then(setQr);
  }, [receiptData]);
  const [refund, setRefund] = useState(false);
  const [sendReceipt, setSendReceipt] = useState(false);
  const [invoice, setInvoice] = useState(false);
  const [entertainment, setEntertainment] = useState(false);
  const { notify, fail } = useToast();
  if (!order) return null;
  return (
    <div className="main">
      <div className="topbar">
        <button className="btn" onClick={() => nav(-1)}>← {t("Back")}</button>
        <h1 style={{ margin: 0 }}>{t("Order")} #{order.number}</h1>
        <StatusBadge status={order.status} />
        <div className="spacer" />
        <button className="btn" onClick={() => api.post(`/api/orders/${id}/print`, { kind: "receipt" }).then(() => notify(t("Receipt printed"))).catch(fail)}>🖨 {t("Reprint")}</button>
        {order.status !== "open" && <button className="btn" onClick={() => setSendReceipt(true)}>✉ {t("Send receipt")}</button>}
        {order.status === "paid" && !order.refund_of && <button className="btn" onClick={() => setEntertainment(true)}>🍽 {t("Entertainment receipt")}</button>}
        {["paid", "partially_refunded"].includes(order.status) && !order.refund_of && <button className="btn" onClick={() => setInvoice(true)}>📄 {t("Invoice")}</button>}
        {["paid", "partially_refunded"].includes(order.status) && !order.refund_of && <button className="btn danger" onClick={() => setRefund(true)}>↩ {t("Refund")}</button>}
      </div>
      <div className="grid cols-2">
        <div className="panel">
          <pre style={{ fontFamily: "ui-monospace, monospace", fontSize: 12, whiteSpace: "pre-wrap" }}>{receipt}</pre>
          {qr && <img src={qr} alt="TSE QR" style={{ display: "block", margin: "0 auto" }} />}
        </div>
        <div className="panel stack">
          <h3>{t("Payments")}</h3>
          {order.payments.map((p: any) => (
            <div key={p.id} className="row" style={{ justifyContent: "space-between" }}>
              <span>{t(p.method)} {p.card_last4 && `•••• ${p.card_last4}`}</span>
              <span>{money(p.amount)} {p.tip > 0 && <span className="muted">+ {money(p.tip)} {t("Tip")}</span>}</span>
            </div>
          ))}
          <h3>{t("Fiscal")}</h3>
          {order.fiscal.map((f: any) => (
            <div key={f.id} className="small">
              <strong>{f.process_type}</strong> · TA {f.transaction_number} · {t("Signature counter")} {f.signature_counter ?? "—"} {f.error && <span className="error">⚠ {f.error}</span>}
            </div>
          ))}
        </div>
      </div>
      {sendReceipt && <SendReceiptDialog order={order} onClose={() => setSendReceipt(false)} />}
      {invoice && <InvoiceDialog order={order} onClose={() => setInvoice(false)} />}
      {entertainment && <EntertainmentDialog orderId={order.id} onClose={() => setEntertainment(false)} />}
      {refund && <RefundDialog order={order} onClose={() => setRefund(false)} onDone={(r) => { setRefund(false); notify(t("Refund completed")); void reload(); nav(`/pos/orders/${r.id}`); }} />}
    </div>
  );
}

function RefundDialog({ order, onDone, onClose }: { order: any; onDone: (r: any) => void; onClose: () => void }) {
  const lines = order.lines.filter((l: any) => l.status !== "voided");
  const [qty, setQty] = useState<Record<string, number>>(Object.fromEntries(lines.map((l: any) => [l.id, l.quantity])));
  const [method, setMethod] = useState(order.payments[0]?.method === "card" ? "card" : "cash");
  const [reason, setReason] = useState("");
  const [restock, setRestock] = useState(true);
  const [pin, setPin] = useState("");
  const { can } = useSession();
  const { fail } = useToast();
  const total = lines.reduce((a: number, l: any) => a + Math.round((l.total * (qty[l.id] ?? 0)) / l.quantity), 0);
  return (
    <Modal
      title={t("Refund")}
      onClose={onClose}
      wide
      footer={
        <button
          className="btn danger"
          disabled={!reason || total <= 0}
          onClick={() =>
            api
              .post(`/api/orders/${order.id}/refund`, { lines: Object.entries(qty).filter(([, q]) => q > 0).map(([lineId, quantity]) => ({ lineId, quantity })), method, reason, restock, managerPin: pin || undefined })
              .then(onDone)
              .catch(fail)
          }
        >
          {t("Refund")} {money(total)}
        </button>
      }
    >
      <table className="data">
        <tbody>
          {lines.map((l: any) => (
            <tr key={l.id}>
              <td>{l.name}</td>
              <td className="right">{money(l.total)}</td>
              <td className="right">
                <input type="number" min={0} max={l.quantity} step="any" style={{ width: 80 }} value={qty[l.id] ?? 0} onChange={(e) => setQty({ ...qty, [l.id]: Math.min(l.quantity, Math.max(0, Number(e.target.value))) })} /> / {l.quantity}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="grid cols-2" style={{ marginTop: "1rem" }}>
        <Field label={t("Refund method")}>
          <select value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="cash">{t("cash")}</option>
            <option value="card">{t("card")}</option>
            <option value="gift_card">{t("Store credit (gift card)")}</option>
            {order.customer_id && <option value="house_account">{t("house_account")}</option>}
          </select>
        </Field>
        <Field label={t("Reason")}><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <label className="check"><input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} /> {t("Return items to stock")}</label>
        {!can("pos.refund") && <Field label={t("Manager PIN")}><input type="password" value={pin} onChange={(e) => setPin(e.target.value)} /></Field>}
      </div>
    </Modal>
  );
}
