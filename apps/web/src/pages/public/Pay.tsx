import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { api } from "../../api";
import { Field, Modal, useToast } from "../../components/ui";
import { centsFromInput, money } from "../../format";
import { t } from "../../i18n";

export interface GuestBill {
  orderId: string;
  number: string;
  status: string;
  total: number;
  paid: number;
  pending: number;
  due: number;
  lines: { id: string; name: string; quantity: number; total: number; unitPrice: number; open: number; modifiers: string[] }[];
  shares: { amount: number; tip: number; status: string; payerName: string | null; method: string }[];
}

interface BillResponse {
  order: GuestBill | null;
  methods: { online: boolean; crypto: boolean; simulated: { online: boolean; crypto: boolean } };
  tipPresets?: number[];
}

type Mode = "full" | "items" | "equal" | "amount";

/**
 * Split Pay at the table: the guest pays the whole bill, chosen items, an equal share or a custom amount,
 * adds a tip and is sent to the card or crypto checkout of the configured provider.
 */
export function SplitPayModal({ token, onClose }: { token: string; onClose: () => void }) {
  const [data, setData] = useState<BillResponse | null>(null);
  const [mode, setMode] = useState<Mode>("full");
  const [items, setItems] = useState<Record<string, number>>({});
  const [parts, setParts] = useState(2);
  const [count, setCount] = useState(1);
  const [custom, setCustom] = useState("");
  const [tipPercent, setTipPercent] = useState(0);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const { fail } = useToast();

  useEffect(() => void api.get<BillResponse>(`/api/public/table/${token}/bill`).then(setData).catch(fail), [token]);
  if (!data) return <Modal title={t("Pay now")} onClose={onClose}>{t("Loading…")}</Modal>;
  const bill = data.order;
  if (!bill || bill.due <= 0) return <Modal title={t("Pay now")} onClose={onClose}><p>{bill ? t("This bill is already paid. Thank you!") : t("There is no open bill for this table.")}</p></Modal>;

  // Preview only: the server computes the binding amount with the same rules
  const itemsAmount = bill.lines.reduce((s, l) => s + Math.round(l.unitPrice * (items[l.id] ?? 0)), 0);
  const equalAmount = Math.min(bill.due, Math.round((bill.total * count) / parts));
  const amount = Math.min(bill.due, mode === "full" ? bill.due : mode === "items" ? itemsAmount : mode === "equal" ? equalAmount : centsFromInput(custom));
  const tip = Math.round((amount * tipPercent) / 100);
  const presets = data.tipPresets ?? [0, 5, 10, 15];

  const pay = async (method: "online" | "crypto") => {
    const split =
      mode === "items"
        ? { mode, items: Object.entries(items).filter(([, q]) => q > 0).map(([lineId, quantity]) => ({ lineId, quantity })) }
        : mode === "equal"
          ? { mode, parts, count }
          : mode === "amount"
            ? { mode, amount }
            : { mode };
    setBusy(true);
    try {
      const r = await api.post<{ checkoutUrl: string }>(`/api/public/table/${token}/pay`, { split, tip, method, payerName: name || undefined });
      location.href = r.checkoutUrl;
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`${t("Pay now")} · ${t("Open")}: ${money(bill.due)}`}
      onClose={onClose}
      footer={
        <>
          {data.methods.crypto && <button className="btn" disabled={busy || amount <= 0} onClick={() => pay("crypto")}>₿ {t("Pay with crypto")}</button>}
          {data.methods.online && <button className="btn primary" disabled={busy || amount <= 0} onClick={() => pay("online")}>💳 {t("Pay {amount}", { amount: money(amount + tip) })}</button>}
        </>
      }
    >
      <div className="tabs">
        {(["full", "items", "equal", "amount"] as Mode[]).map((m) => (
          <button key={m} className={mode === m ? "active" : ""} onClick={() => setMode(m)}>
            {t({ full: "Whole bill", items: "My items", equal: "Equal shares", amount: "Custom amount" }[m])}
          </button>
        ))}
      </div>
      {mode === "items" && (
        <table className="data">
          <tbody>
            {bill.lines.filter((l) => l.open > 0).map((l) => (
              <tr key={l.id}>
                <td>{l.name}{l.modifiers.length > 0 && <div className="small muted">{l.modifiers.join(", ")}</div>}</td>
                <td className="right small muted">{money(l.unitPrice)}</td>
                <td className="right nowrap">
                  <button className="btn ghost" onClick={() => setItems({ ...items, [l.id]: Math.max(0, (items[l.id] ?? 0) - 1) })}>−</button>
                  <strong>{items[l.id] ?? 0}</strong> / {l.open}
                  <button className="btn ghost" onClick={() => setItems({ ...items, [l.id]: Math.min(l.open, (items[l.id] ?? 0) + 1) })}>+</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {mode === "equal" && (
        <div className="row">
          <Field label={t("Split between")}>
            <select value={parts} onChange={(e) => setParts(Number(e.target.value))}>{Array.from({ length: 11 }, (_, i) => i + 2).map((n) => <option key={n} value={n}>{n} {t("people")}</option>)}</select>
          </Field>
          <Field label={t("I pay for")}>
            <select value={count} onChange={(e) => setCount(Number(e.target.value))}>{Array.from({ length: parts }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}</select>
          </Field>
        </div>
      )}
      {mode === "amount" && (
        <Field label={t("Amount")}>
          <input inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={(bill.due / 100).toFixed(2)} />
        </Field>
      )}
      <h3>{t("Tip")}</h3>
      <div className="row">
        {presets.map((p) => (
          <button key={p} className={`btn ${tipPercent === p ? "primary" : ""}`} onClick={() => setTipPercent(p)}>{p === 0 ? t("No tip") : `${p} %`}</button>
        ))}
      </div>
      <Field label={t("Your name (optional)")}>
        <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div className="row" style={{ justifyContent: "space-between", marginTop: "0.5rem" }}>
        <span className="muted">{t("Your share")} {tip > 0 && `+ ${t("Tip")} ${money(tip)}`}</span>
        <strong style={{ fontSize: "1.3rem" }}>{money(amount + tip)}</strong>
      </div>
      {bill.shares.length > 0 && (
        <p className="small muted">
          {t("Already paid by others")}: {bill.shares.filter((s) => s.status === "paid").map((s) => `${s.payerName ?? t("Guest")} ${money(s.amount)}`).join(", ") || "—"}
        </p>
      )}
      {(data.methods.simulated.online || data.methods.simulated.crypto) && <p className="small muted">{t("Test mode: payments are simulated.")}</p>}
    </Modal>
  );
}

/** Shows the result of a checkout when the provider sends the guest back with ?payment=&result=. */
export function PaymentResult({ onDone }: { onDone?: () => void }) {
  const [params, setParams] = useSearchParams();
  const id = params.get("payment");
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let tries = 0;
    const poll = () =>
      api.get<{ status: string }>(`/api/public/payments/${id}`).then((p) => {
        setStatus(p.status);
        // provider webhooks can arrive a moment after the redirect
        if (p.status === "pending" && params.get("result") === "success" && tries++ < 10) setTimeout(poll, 1500);
        else onDone?.();
      });
    void poll().catch(() => setStatus("failed"));
  }, [id]);
  if (!id) return null;
  const close = () => {
    params.delete("payment");
    params.delete("result");
    setParams(params, { replace: true });
  };
  const text = status === "paid" ? t("Thank you! Your payment was successful.") : status === "pending" ? t("Waiting for payment confirmation…") : status ? t("The payment was not completed.") : t("Loading…");
  return (
    <div className={status === "paid" ? "panel success-banner" : "panel"} style={{ marginBottom: "1rem" }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <strong>{status === "paid" ? "✅ " : ""}{text}</strong>
        <button className="btn ghost" onClick={close}>✕</button>
      </div>
    </div>
  );
}

/** Development checkout used when no payment provider is configured. */
export function PaySimulator() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const { fail } = useToast();
  const amount = Number(params.get("amount") ?? 0);
  const method = params.get("method") ?? "online";
  const finish = async (result: "success" | "cancel") => {
    setBusy(true);
    try {
      await api.post(`/api/public/payments/${id}/simulate`, { result });
      location.href = params.get(result) ?? "/paid";
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };
  return (
    <div className="guest" style={{ maxWidth: 420 }}>
      <div className="panel stack" style={{ textAlign: "center" }}>
        <div className="badge">{t("Test checkout")}</div>
        <h1>{method === "crypto" ? "₿" : "💳"} {money(amount)}</h1>
        <p className="muted">{params.get("desc")}</p>
        <p className="small muted">{t("No real money is moved. Configure Stripe, BTCPay or Coinbase in the back office for live payments.")}</p>
        <button className="btn primary big" disabled={busy} onClick={() => finish("success")}>{t("Pay")}</button>
        <button className="btn" disabled={busy} onClick={() => finish("cancel")}>{t("Cancel")}</button>
      </div>
    </div>
  );
}

/** Landing page after a payment link was paid. */
export function PaidPage() {
  const [params] = useSearchParams();
  const ok = params.get("result") !== "cancel";
  return (
    <div className="guest" style={{ maxWidth: 480, textAlign: "center" }}>
      <h1>{ok ? "✅" : "✖"}</h1>
      <PaymentResult />
      <p className="muted">{ok ? t("You can close this page now.") : t("You can try again with the link you received.")}</p>
    </div>
  );
}

/** Digital receipt behind the link in the receipt e-mail or SMS. */
export function ReceiptPage() {
  const { id } = useParams();
  const [data, setData] = useState<{ text: string; qr: string | null } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => void api.get<{ text: string; qr: string | null }>(`/api/public/receipts/${id}`).then(setData).catch((e) => setError(e.message)), [id]);
  if (error) return <div className="guest"><h1>{t("Receipt not found")}</h1></div>;
  if (!data) return <div className="guest">{t("Loading…")}</div>;
  return (
    <div className="guest" style={{ maxWidth: 480 }}>
      <pre className="receipt-text panel">{data.text}</pre>
      {data.qr && <p className="small muted" style={{ wordBreak: "break-all" }}>{t("TSE signature")}: {data.qr}</p>}
      <button className="btn no-print" onClick={() => print()}>🖨 {t("Print")}</button>
    </div>
  );
}

/** Rating page from the review request e-mail. */
export function ReviewPage() {
  const { token } = useParams();
  const [info, setInfo] = useState<{ status: string; location_name: string } | null>(null);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [done, setDone] = useState<null | { googleUrl?: string | null }>(null);
  const [error, setError] = useState("");
  const { fail } = useToast();
  useEffect(() => void api.get<{ status: string; location_name: string }>(`/api/public/reviews/${token}`).then(setInfo).catch((e) => setError(e.message)), [token]);
  const submit = () => api.post<{ shareUrl?: string | null }>(`/api/public/reviews/${token}`, { rating, comment: comment || undefined }).then((r) => setDone({ googleUrl: r.shareUrl })).catch(fail);
  if (error) return <div className="guest"><h1>{t("Link not valid")}</h1></div>;
  if (!info) return <div className="guest">{t("Loading…")}</div>;
  if (done || info.status === "received")
    return (
      <div className="guest" style={{ maxWidth: 480, textAlign: "center" }}>
        <h1>{t("Thank you for your feedback!")}</h1>
        {done?.googleUrl && <a className="btn primary" href={done.googleUrl}>{t("Share it on Google")}</a>}
      </div>
    );
  return (
    <div className="guest stack" style={{ maxWidth: 480 }}>
      <h1>{t("How was your visit at {name}?", { name: info.location_name ?? "" })}</h1>
      <div className="row" style={{ fontSize: "2.2rem" }}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} className="btn ghost" aria-label={`${n}`} style={{ fontSize: "2rem" }} onClick={() => setRating(n)}>{n <= rating ? "★" : "☆"}</button>
        ))}
      </div>
      <textarea rows={4} placeholder={t("Tell us more (optional)")} value={comment} onChange={(e) => setComment(e.target.value)} />
      <button className="btn primary" disabled={!rating} onClick={submit}>{t("Send")}</button>
    </div>
  );
}

/** One-click unsubscribe from marketing messages. */
export function UnsubscribePage() {
  const { id } = useParams();
  const [done, setDone] = useState(false);
  const { fail } = useToast();
  return (
    <div className="guest" style={{ maxWidth: 480, textAlign: "center" }}>
      {done ? (
        <h1>{t("You have been unsubscribed.")}</h1>
      ) : (
        <>
          <h1>{t("Unsubscribe from newsletters?")}</h1>
          <button className="btn primary" onClick={() => api.post(`/api/public/unsubscribe/${id}`, {}).then(() => setDone(true)).catch(fail)}>{t("Unsubscribe")}</button>
        </>
      )}
    </div>
  );
}
