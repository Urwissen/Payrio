import { useEffect, useState } from "react";
import { api, openHtml } from "../../api";
import { Field, Modal, MoneyInput, useToast } from "../../components/ui";
import { money } from "../../format";
import { t } from "../../i18n";
import { CustomerDialog } from "./dialogs";

/**
 * POS tools for bars and business guests: age check, bar tabs with a card on file,
 * empties (Leergut), invoices and the Bewirtungsbeleg.
 */

/** Youth protection: confirm the guest's age (ID checked or date of birth entered). */
export function AgeCheckDialog({ name, minAge, onConfirm, onClose }: { name: string; minAge: number; onConfirm: () => void; onClose: () => void }) {
  const [birth, setBirth] = useState("");
  const age = birth ? ageOn(birth, new Date().toISOString().slice(0, 10)) : null;
  const tooYoung = age != null && age < minAge;
  return (
    <Modal
      title={`🪪 ${t("Age check")} ${minAge}+`}
      onClose={onClose}
      footer={
        <>
          <button className="btn danger" onClick={onClose}>{t("Refuse sale")}</button>
          <button className="btn success big" disabled={tooYoung} onClick={onConfirm}>{birth ? t("Age confirmed") : t("ID checked")}</button>
        </>
      }
    >
      <p>{t("{name} may only be sold to guests aged {age} or older.", { name, age: minAge })}</p>
      <Field label={t("Date of birth (optional)")}>
        <input type="date" value={birth} onChange={(e) => setBirth(e.target.value)} max={new Date().toISOString().slice(0, 10)} />
      </Field>
      {age != null && <p className={tooYoung ? "error" : "success"}>{tooYoung ? `⛔ ${t("Too young")} (${age})` : `✓ ${age} ${t("years")}`}</p>}
    </Modal>
  );
}

function ageOn(birth: string, on: string) {
  const [by, bm, bd] = birth.split("-").map(Number);
  const [y, m, d] = on.split("-").map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

/** Opens a tab: the card is pre-authorised for the limit on the register's terminal. */
export function OpenTabDialog({ order, locationId, registerId, onDone, onClose }: { order: any | null; locationId: string; registerId?: string | null; onDone: (tab: any) => void; onClose: () => void }) {
  const [name, setName] = useState(order?.name ?? "");
  const [limit, setLimit] = useState(5000);
  const [busy, setBusy] = useState(false);
  const { fail } = useToast();
  const open = async () => {
    setBusy(true);
    try {
      onDone(await api.post("/api/tabs", { locationId, registerId, orderId: order?.id ?? null, name: name || t("Tab"), limit }));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`💳 ${t("Open tab")}`} onClose={onClose} footer={<button className="btn primary big" disabled={busy || limit <= 0} onClick={open}>{busy ? t("Follow the terminal…") : t("Pre-authorise card")}</button>}>
      <p className="small muted">{t("The guest's card is reserved for the limit. At the end the actual amount plus tip is charged and the rest released.")}</p>
      <Field label={t("Name on the tab")}><input value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder={t("e.g. Anna, red jacket")} /></Field>
      <Field label={t("Limit")}>
        <div className="row">
          {[3000, 5000, 10000, 20000].map((v) => (
            <button key={v} className={`btn ${limit === v ? "primary" : ""}`} onClick={() => setLimit(v)}>{money(v)}</button>
          ))}
          <MoneyInput value={limit} onChange={setLimit} style={{ width: 110 }} />
        </div>
      </Field>
    </Modal>
  );
}

/** Banner for an order with a card on file. */
export function TabBanner({ orderId, total, onClosed, onReleased }: { orderId: string; total: number; onClosed: (o: any) => void; onReleased: () => void }) {
  const [tab, setTab] = useState<any>(null);
  const [closing, setClosing] = useState(false);
  const { fail } = useToast();
  useEffect(() => void api.get(`/api/tabs/${orderId}`).then(setTab).catch(() => setTab(null)), [orderId, total]);
  if (!tab?.preauth || tab.preauth.status !== "authorized") return null;
  const p = tab.preauth;
  const used = Math.min(100, Math.round((total / p.amount) * 100));
  return (
    <div className={`tab-banner ${tab.overLimit ? "over" : ""}`}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <span>💳 {p.card_brand ?? t("Card")} •••• {p.card_last4 ?? "—"}</span>
        <span>{money(total)} / {money(p.amount)}</span>
      </div>
      <div className="meter"><span style={{ width: `${used}%` }} /></div>
      {tab.overLimit && <div className="small error">⚠ {t("Tab is over the pre-authorised limit")}</div>}
      <div className="row">
        <button className="btn success" onClick={() => setClosing(true)}>{t("Close tab")}</button>
        <button className="btn" onClick={() => api.post(`/api/tabs/${orderId}/release`).then(() => { setTab(null); onReleased(); }).catch(fail)}>{t("Release card")}</button>
      </div>
      {closing && <CloseTabDialog orderId={orderId} due={total} onClose={() => setClosing(false)} onDone={onClosed} />}
    </div>
  );
}

function CloseTabDialog({ orderId, due, onDone, onClose }: { orderId: string; due: number; onDone: (o: any) => void; onClose: () => void }) {
  const [tip, setTip] = useState(0);
  const [busy, setBusy] = useState(false);
  const { fail } = useToast();
  const options = [0, 5, 10, 15].map((p) => Math.round((due * p) / 100));
  return (
    <Modal
      title={t("Close tab")}
      onClose={onClose}
      footer={
        <button className="btn success big" disabled={busy} onClick={() => { setBusy(true); api.post(`/api/tabs/${orderId}/close`, { tip }).then(onDone).catch((e) => { setBusy(false); fail(e); }); }}>
          {t("Charge")} {money(due + tip)}
        </button>
      }
    >
      <p>{t("Total")}: <strong>{money(due)}</strong></p>
      <Field label={t("Tip")}>
        <div className="row">
          {options.map((v, i) => <button key={i} className={`btn ${tip === v ? "primary" : ""}`} onClick={() => setTip(v)}>{i === 0 ? t("No tip") : `${[0, 5, 10, 15][i]} % · ${money(v)}`}</button>)}
          <MoneyInput value={tip} onChange={setTip} style={{ width: 100 }} />
        </div>
      </Field>
    </Modal>
  );
}

/** Empties returned by the guest. */
export function DepositReturnDialog({ onSubmit, onClose }: { onSubmit: (items: { productId: string; quantity: number }[]) => Promise<void>; onClose: () => void }) {
  const [items, setItems] = useState<any[]>([]);
  const [qty, setQty] = useState<Record<string, number>>({});
  const { fail } = useToast();
  useEffect(() => void api.get("/api/deposit-items").then(setItems).catch(fail), [fail]);
  const total = items.reduce((s, i) => s + (qty[i.id] ?? 0) * i.price, 0);
  return (
    <Modal
      title={`♻ ${t("Empties")}`}
      onClose={onClose}
      footer={<button className="btn primary big" disabled={!total} onClick={() => onSubmit(Object.entries(qty).filter(([, q]) => q > 0).map(([productId, quantity]) => ({ productId, quantity })))}>{t("Credit")} −{money(total)}</button>}
    >
      {!items.length && <p className="muted">{t("No deposit items set up. Mark products as deposit items in the catalog.")}</p>}
      {items.map((i) => (
        <div key={i.id} className="row" style={{ justifyContent: "space-between", padding: "0.4rem 0" }}>
          <span>{i.name} · {money(i.price)}</span>
          <span className="row">
            <button className="btn big" onClick={() => setQty({ ...qty, [i.id]: Math.max(0, (qty[i.id] ?? 0) - 1) })}>−</button>
            <input inputMode="numeric" value={qty[i.id] ?? 0} onChange={(e) => setQty({ ...qty, [i.id]: Math.max(0, Number(e.target.value) || 0) })} style={{ width: 64, textAlign: "center" }} />
            <button className="btn big" onClick={() => setQty({ ...qty, [i.id]: (qty[i.id] ?? 0) + 1 })}>+</button>
            <button className="btn" onClick={() => setQty({ ...qty, [i.id]: (qty[i.id] ?? 0) + 20 })}>+20</button>
          </span>
        </div>
      ))}
    </Modal>
  );
}

/** Bewirtungsbeleg: printed with the receipt for business meals. */
export function EntertainmentDialog({ orderId, onClose }: { orderId: string; onClose: () => void }) {
  const [occasion, setOccasion] = useState("");
  const [attendees, setAttendees] = useState("");
  const [host, setHost] = useState("");
  const [text, setText] = useState<string | null>(null);
  const { fail, notify } = useToast();
  const list = attendees.split("\n").map((s) => s.trim()).filter(Boolean);
  return (
    <Modal
      title={`🧾 ${t("Entertainment receipt")}`}
      onClose={onClose}
      wide
      footer={
        !text && (
          <button className="btn primary" disabled={!occasion || !host || !list.length} onClick={() => api.post(`/api/orders/${orderId}/entertainment-receipt`, { occasion, attendees: list, host }).then((r) => { setText(r.text); notify(t("Receipt printed")); }).catch(fail)}>
            🖨 {t("Print")}
          </button>
        )
      }
    >
      {text ? (
        <pre style={{ fontFamily: "ui-monospace, monospace", fontSize: 12, whiteSpace: "pre-wrap" }}>{text}</pre>
      ) : (
        <div className="stack">
          <p className="small muted">{t("For business meals the guest can deduct 70 % of the costs. The form is printed below the receipt and signed by the host.")}</p>
          <Field label={t("Occasion")}><input value={occasion} onChange={(e) => setOccasion(e.target.value)} placeholder={t("e.g. project meeting with Muster AG")} autoFocus /></Field>
          <Field label={t("Guests (one per line, with company)")}><textarea rows={4} value={attendees} onChange={(e) => setAttendees(e.target.value)} /></Field>
          <Field label={t("Host")}><input value={host} onChange={(e) => setHost(e.target.value)} /></Field>
        </div>
      )}
    </Modal>
  );
}

/** Invoice for a business customer from a paid order (XRechnung XML + printable invoice). */
export function InvoiceDialog({ order, onClose }: { order: any; onClose: () => void }) {
  const [customer, setCustomer] = useState<any>(order.customer_id ? { id: order.customer_id, company: order.customer_name } : null);
  const [picking, setPicking] = useState(false);
  const [reference, setReference] = useState("");
  const [invoice, setInvoice] = useState<any>(null);
  const [email, setEmail] = useState("");
  const { fail, notify } = useToast();
  if (picking) return <CustomerDialog onClose={() => setPicking(false)} onSelect={(c) => { setCustomer(c); setPicking(false); }} />;
  return (
    <Modal
      title={`📄 ${t("Invoice")}`}
      onClose={onClose}
      footer={
        invoice ? (
          <>
            <button className="btn" onClick={() => openHtml(`/api/invoices/${invoice.id}/html`).catch(fail)}>🖨 {t("Print / PDF")}</button>
            <button className="btn primary" onClick={() => api.post(`/api/invoices/${invoice.id}/send`, { email: email || null }).then(() => notify(t("Invoice sent"))).catch(fail)}>✉ {t("Send e-invoice")}</button>
          </>
        ) : (
          <button className="btn primary" disabled={!customer} onClick={() => api.post(`/api/orders/${order.id}/invoice`, { customerId: customer.id, buyerReference: reference || null }).then((r) => { setInvoice(r); setEmail(r.buyer.email ?? ""); }).catch(fail)}>
            {t("Create invoice")}
          </button>
        )
      }
    >
      {invoice ? (
        <div className="stack">
          <p>✓ {t("Invoice")} <strong>{invoice.number}</strong> · {money(invoice.gross)}</p>
          <Field label={t("E-mail")}><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        </div>
      ) : (
        <div className="stack">
          <button className="btn wide" onClick={() => setPicking(true)}>👤 {customer ? customer.company || [customer.first_name, customer.last_name].filter(Boolean).join(" ") : t("Choose business customer")}</button>
          <Field label={t("Buyer reference / order number (optional)")}><input value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
          <p className="small muted">{t("The invoice is created as e-invoice (XRechnung) and as a printable PDF. Customer address and VAT ID come from the customer record.")}</p>
        </div>
      )}
    </Modal>
  );
}
