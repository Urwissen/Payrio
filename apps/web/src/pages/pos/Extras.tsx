import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import QRCode from "qrcode";
import { api } from "../../api";
import { Empty, Field, Modal, StatusBadge, useToast } from "../../components/ui";
import { useApi, useRealtime } from "../../hooks";
import { dateTime, money, time } from "../../format";
import { t } from "../../i18n";
import { useSession } from "../../session";

export function QrImage({ value, size = 260 }: { value: string; size?: number }) {
  const [src, setSrc] = useState("");
  useEffect(() => void QRCode.toDataURL(value, { width: size, margin: 1 }).then(setSrc), [value, size]);
  return src ? <img src={src} width={size} height={size} alt="QR" /> : null;
}

interface OnlinePayment {
  id: string;
  status: string;
  amount: number;
  tip: number;
  checkout_url: string | null;
  provider: string;
}

/**
 * Card or crypto payment through a QR code: the guest scans and pays on their phone.
 * The dialog waits for the provider webhook (realtime event) and then closes the sale.
 */
export function QrPaymentDialog({ order, amount, tip, method, onPaid, onClose }: { order: any; amount: number; tip: number; method: "online" | "crypto"; onPaid: (order: any) => void; onClose: () => void }) {
  const { device } = useSession();
  const { fail, notify } = useToast();
  const [payment, setPayment] = useState<OnlinePayment | null>(null);
  useEffect(() => {
    api
      .post<OnlinePayment>(`/api/orders/${order.id}/online-payments`, { method, amount: amount < order.due ? amount : undefined, tip })
      .then((p) => {
        setPayment(p);
        if (device.registerId && p.checkout_url) void api.post(`/api/registers/${device.registerId}/display`, { state: "pay", url: p.checkout_url, total: p.amount + p.tip, method }).catch(() => undefined);
      })
      .catch((e) => {
        fail(e);
        onClose();
      });
  }, []);
  const finish = async () => {
    const o = await api.get<any>(`/api/orders/${order.id}`);
    if (o.status === "paid") onPaid(o);
    else {
      notify(t("Partial payment recorded. Remaining: {amount}", { amount: money(o.due) }));
      onClose();
    }
  };
  useRealtime((e) => {
    if (e.type === "payment.online" && e.orderId === order.id && e.status === "paid") void finish();
  });
  const cancel = async () => {
    if (payment && payment.status === "pending") await api.post(`/api/online-payments/${payment.id}/cancel`, {}).catch(() => undefined);
    onClose();
  };
  const confirmByHand = () =>
    payment && api.post(`/api/online-payments/${payment.id}/confirm`, {}).then(finish).catch(fail);
  return (
    <Modal title={`${method === "crypto" ? "₿ " + t("Crypto") : "💳 " + t("Pay by QR code")} · ${money(amount + tip)}`} onClose={cancel}>
      <div className="stack" style={{ alignItems: "center", textAlign: "center" }}>
        {payment?.checkout_url ? <QrImage value={payment.checkout_url} /> : <p>{t("Loading…")}</p>}
        <p className="muted">{t("Let the guest scan the code. The sale closes automatically once the payment is confirmed.")}</p>
        {payment?.provider === "simulator" && <p className="small muted">{t("Test mode: payments are simulated.")}</p>}
        <div className="row">
          <button className="btn" onClick={cancel}>{t("Cancel")}</button>
          {payment?.provider === "simulator" && <button className="btn" onClick={confirmByHand}>{t("Mark as paid")}</button>}
          {payment?.checkout_url && <button className="btn ghost" onClick={() => navigator.clipboard?.writeText(payment.checkout_url!).then(() => notify(t("Link copied")))}>🔗 {t("Copy link")}</button>}
        </div>
      </div>
    </Modal>
  );
}

/** Sends a payment link by e-mail or SMS (e.g. for phone orders or invoices). */
export function PaymentLinkDialog({ order, onClose }: { order: any; onClose: () => void }) {
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [method, setMethod] = useState<"online" | "crypto">("online");
  const [link, setLink] = useState<string | null>(null);
  const { fail, notify } = useToast();
  const send = () =>
    api
      .post<OnlinePayment>(`/api/orders/${order.id}/payment-link`, { method, email: email || undefined, phone: phone || undefined })
      .then((p) => {
        setLink(p.checkout_url);
        notify(email || phone ? t("Payment link sent") : t("Payment link created"));
      })
      .catch(fail);
  return (
    <Modal title={`${t("Payment link")} · ${money(order.due)}`} onClose={onClose} footer={!link && <button className="btn primary" onClick={send}>{t("Create link")}</button>}>
      {link ? (
        <div className="stack" style={{ alignItems: "center" }}>
          <QrImage value={link} size={200} />
          <input readOnly value={link} onFocus={(e) => e.target.select()} />
        </div>
      ) : (
        <div className="grid cols-2">
          <Field label={t("E-mail")}><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label={t("Mobile number")}><input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
          <Field label={t("Method")}>
            <select value={method} onChange={(e) => setMethod(e.target.value as "online" | "crypto")}>
              <option value="online">{t("Card / wallet")}</option>
              <option value="crypto">{t("Crypto")}</option>
            </select>
          </Field>
        </div>
      )}
    </Modal>
  );
}

/** Digital receipt by e-mail (optionally as a gift receipt without prices) or SMS. */
export function SendReceiptDialog({ order, onClose }: { order: any; onClose: () => void }) {
  const [email, setEmail] = useState(order.customer_email ?? "");
  const [phone, setPhone] = useState("");
  const [gift, setGift] = useState(false);
  const { fail, notify } = useToast();
  const send = () =>
    api
      .post(`/api/orders/${order.id}/send-receipt`, { email: email || undefined, phone: phone || undefined, gift })
      .then(() => {
        notify(t("Receipt sent"));
        onClose();
      })
      .catch(fail);
  return (
    <Modal title={t("Send receipt")} onClose={onClose} footer={<button className="btn primary" disabled={!email && phone.length < 5} onClick={send}>{t("Send")}</button>}>
      <div className="grid cols-2">
        <Field label={t("E-mail")}><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label={t("Mobile number")}><input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
      </div>
      <label className="check"><input type="checkbox" checked={gift} onChange={(e) => setGift(e.target.checked)} /> {t("Gift receipt (without prices)")}</label>
    </Modal>
  );
}

type DisplayState = { state: "idle" } | { state: "sale"; lines: { name: string; quantity: number; total: number }[]; total: number; due: number } | { state: "pay"; url: string; total: number; method: string } | { state: "thanks" };

/** Customer-facing display for a second screen: current sale, QR code for payment, thank-you screen. */
export function CustomerDisplay() {
  const { registerId } = useParams();
  const [s, setS] = useState<DisplayState>({ state: "idle" });
  const { data: company } = useApi<any>("/api/settings");
  useRealtime((e) => {
    if (e.type === "display.update" && e.registerId === registerId) setS((e.payload as DisplayState) ?? { state: "idle" });
    if (e.type === "payment.online" && e.status === "paid") {
      setS({ state: "thanks" });
      setTimeout(() => setS({ state: "idle" }), 6000);
    }
  });
  return (
    <div className="customer-display">
      {s.state === "idle" && (
        <div className="cd-center">
          <h1>{company?.company?.name ?? "Payrio"}</h1>
          <p className="muted">{t("Welcome!")}</p>
        </div>
      )}
      {s.state === "sale" && (
        <div className="cd-sale">
          <table className="data">
            <tbody>{s.lines.map((l, i) => <tr key={i}><td>{l.quantity} × {l.name}</td><td className="right">{money(l.total)}</td></tr>)}</tbody>
          </table>
          <div className="cd-total"><span>{t("Total")}</span><strong>{money(s.total)}</strong></div>
        </div>
      )}
      {s.state === "pay" && (
        <div className="cd-center">
          <h2>{t("Scan to pay")} · {money(s.total)}</h2>
          <QrImage value={s.url} size={340} />
        </div>
      )}
      {s.state === "thanks" && (
        <div className="cd-center"><h1>✅ {t("Thank you!")}</h1></div>
      )}
    </div>
  );
}

/** Inbox for Wolt, Glovo, Bolt Food, Uber Eats and Lieferando orders. */
export function DeliveryInbox() {
  const nav = useNavigate();
  const { data, reload } = useApi<any[]>("/api/delivery/orders");
  const { fail, notify } = useToast();
  const [rejecting, setRejecting] = useState<any | null>(null);
  const [reason, setReason] = useState("");
  useRealtime((e) => {
    if (e.type === "delivery.order" || e.type === "order.updated") void reload();
  });
  const accept = (id: string, prepMinutes: number) => api.post(`/api/delivery/orders/${id}/accept`, { prepMinutes }).then(() => { notify(t("Order accepted")); void reload(); }).catch(fail);
  const reject = () =>
    api.post(`/api/delivery/orders/${rejecting.id}/reject`, { reason }).then(() => { setRejecting(null); setReason(""); void reload(); }).catch(fail);
  return (
    <div className="main">
      <div className="topbar">
        <button className="btn" onClick={() => nav("/pos")}>← {t("Back")}</button>
        <h1 style={{ margin: 0 }}>{t("Delivery platforms")}</h1>
      </div>
      {data && !data.length ? (
        <Empty text={t("No delivery orders yet")} />
      ) : (
        <div className="panel" style={{ padding: 0 }}>
          <table className="data">
            <thead><tr><th>{t("Time")}</th><th>{t("Platform")}</th><th>{t("Order")}</th><th>{t("Name")}</th><th className="right">{t("Total")}</th><th>{t("Status")}</th><th /></tr></thead>
            <tbody>
              {data?.map((d) => (
                <tr key={d.id}>
                  <td>{time(d.created_at)}</td>
                  <td><span className={`badge platform-${d.platform}`}>{d.platform}</span></td>
                  <td>{d.number ?? d.external_id}</td>
                  <td>{d.name}</td>
                  <td className="right">{d.total != null ? money(d.total) : ""}</td>
                  <td><StatusBadge status={d.status} />{d.error && <div className="small error">{d.error}</div>}</td>
                  <td className="right nowrap">
                    {d.status === "received" && (
                      <>
                        {[15, 25, 40].map((m) => <button key={m} className="btn success" onClick={() => accept(d.id, m)}>✓ {m}′</button>)}
                        <button className="btn danger" onClick={() => setRejecting(d)}>✕</button>
                      </>
                    )}
                    {d.order_id && <button className="btn ghost" onClick={() => nav(`/pos/orders/${d.order_id}`)}>→</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rejecting && (
        <Modal title={t("Reject order")} onClose={() => setRejecting(null)} footer={<button className="btn danger" disabled={!reason} onClick={reject}>{t("Reject")}</button>}>
          <div className="row">
            {[t("Too busy"), t("Item sold out"), t("Closing soon")].map((r) => <button key={r} className={`btn ${reason === r ? "primary" : ""}`} onClick={() => setReason(r)}>{r}</button>)}
          </div>
          <Field label={t("Reason")}><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </Modal>
      )}
    </div>
  );
}

/** Opening, closing and HACCP checklists with proof (photo, signature or measured value). */
export function TaskRuns() {
  const nav = useNavigate();
  const { device } = useSession();
  const { fail } = useToast();
  const { data: lists } = useApi<any[]>(`/api/task-lists?active=1${device.locationId ? `&location_id=${device.locationId}` : ""}`);
  const { data: runs, reload } = useApi<any[]>(`/api/task-runs?status=open`);
  const { data: overdue } = useApi<any[]>(`/api/task-runs?status=overdue`, [runs]);
  const [open, setOpen] = useState<any | null>(null);
  useRealtime((e) => {
    if (e.type === "task.due") void reload();
  });
  const start = (id: string) => api.post<any>(`/api/task-lists/${id}/start`, {}).then((r) => { void reload(); setOpen(r); }).catch(fail);
  return (
    <div className="main">
      <div className="topbar">
        <button className="btn" onClick={() => nav("/pos")}>← {t("Back")}</button>
        <h1 style={{ margin: 0 }}>{t("Checklists")}</h1>
      </div>
      <div className="grid cols-2">
        <div className="panel stack">
          <h2>{t("Open checklists")}</h2>
          {[...(overdue ?? []), ...(runs ?? [])].length ? [...(overdue ?? []), ...(runs ?? [])].map((r) => (
            <button key={r.id} className="btn" style={{ justifyContent: "space-between" }} onClick={() => setOpen(r)}>
              <span>{r.status === "overdue" ? "⚠ " : ""}{r.name}</span><span className="muted small">{dateTime(r.due_at)}</span>
            </button>
          )) : <p className="muted">{t("Nothing due right now")}</p>}
        </div>
        <div className="panel stack">
          <h2>{t("Start a checklist")}</h2>
          {lists?.map((l) => <button key={l.id} className="btn" onClick={() => start(l.id)}>▶ {l.name}</button>)}
        </div>
      </div>
      {open && <TaskRunDialog runId={open.id} onClose={() => { setOpen(null); void reload(); }} />}
    </div>
  );
}

function TaskRunDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const { fail } = useToast();
  const [run, setRun] = useState<any | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const load = () => api.get<any[]>(`/api/task-runs?status=`).then((rows) => setRun(rows.find((r) => r.id === runId) ?? null));
  useEffect(() => void load(), [runId]);
  if (!run) return null;
  const items: { id: string; text: string; proof: string }[] = run.items ?? [];
  const results: Record<string, unknown> = Object.fromEntries(((run.results ?? []) as { itemId: string; doneAt: string }[]).map((r) => [r.itemId, r.doneAt]));
  const complete = (itemId: string, proof?: string | number | null) => api.post(`/api/task-runs/${runId}/items/${itemId}`, { proof: proof ?? null }).then(load).catch(fail);
  const photo = (itemId: string, file: File) => {
    const reader = new FileReader();
    reader.onload = () => void complete(itemId, String(reader.result));
    reader.readAsDataURL(file);
  };
  return (
    <Modal title={run.name} onClose={onClose}>
      <div className="stack">
        {items.map((i) => {
          const done = results[i.id] != null;
          return (
            <div key={i.id} className="row" style={{ justifyContent: "space-between", opacity: done ? 0.6 : 1 }}>
              <span>{done ? "✅" : "⬜"} {i.text}</span>
              {!done && i.proof === "none" && <button className="btn" onClick={() => complete(i.id)}>{t("Done")}</button>}
              {!done && i.proof === "number" && (
                <span className="row">
                  <input style={{ width: 90 }} inputMode="decimal" value={values[i.id] ?? ""} onChange={(e) => setValues({ ...values, [i.id]: e.target.value })} />
                  <button className="btn" disabled={!values[i.id]} onClick={() => complete(i.id, Number(values[i.id].replace(",", ".")))}>{t("Save")}</button>
                </span>
              )}
              {!done && i.proof === "signature" && (
                <span className="row">
                  <input style={{ width: 120 }} placeholder={t("Initials")} value={values[i.id] ?? ""} onChange={(e) => setValues({ ...values, [i.id]: e.target.value })} />
                  <button className="btn" disabled={!values[i.id]} onClick={() => complete(i.id, values[i.id])}>{t("Sign")}</button>
                </span>
              )}
              {!done && i.proof === "photo" && (
                <label className="btn">📷 {t("Photo")}<input type="file" accept="image/*" capture="environment" hidden onChange={(e) => e.target.files?.[0] && photo(i.id, e.target.files[0])} /></label>
              )}
            </div>
          );
        })}
        {run.status === "done" && <p className="success-text">✅ {t("Checklist completed")}</p>}
      </div>
    </Modal>
  );
}
