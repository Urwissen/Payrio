import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../../api";
import { Modal, useToast } from "../../components/ui";
import { money } from "../../format";
import { lang, setLang, t } from "../../i18n";
import { PaymentResult, SplitPayModal } from "./Pay";
import { CartLine, CartList, cartTotal, GuestMenu, PublicMenu, toApiLines } from "./GuestMenu";

interface TableInfo {
  table: { name: string; location: string };
  menu: PublicMenu;
  order: { id: string; number: string; total: number; due: number; lines: { name: string; quantity: number; total: number; status: string; modifiers: string[] }[] } | null;
}

/** Guest page behind the table QR code: browse the menu, order to the table, call staff, ask for the bill. */
export function QrOrder() {
  const { token } = useParams();
  const [info, setInfo] = useState<TableInfo | null>(null);
  const [error, setError] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [showCart, setShowCart] = useState(false);
  const [showBill, setShowBill] = useState(false);
  const [busy, setBusy] = useState(false);
  const [paying, setPaying] = useState(false);
  const { notify, fail } = useToast();

  const load = () => api.get<TableInfo>(`/api/public/table/${token}`).then(setInfo).catch((e) => setError(e.message));
  useEffect(() => void load(), [token]);

  const submit = async () => {
    setBusy(true);
    try {
      await api.post(`/api/public/table/${token}/order`, { lines: toApiLines(cart) });
      setCart([]);
      setShowCart(false);
      notify(t("Thank you! Your order has been sent."));
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const call = (reason: "waiter" | "bill" | "water") => api.post(`/api/public/table/${token}/call`, { reason }).then(() => notify(t("Our staff has been notified."))).catch(fail);

  if (error) return <div className="guest"><h1>{t("Table not found")}</h1><p className="muted">{error}</p></div>;
  if (!info) return <div className="guest">{t("Loading…")}</div>;
  const count = cart.reduce((a, l) => a + l.quantity, 0);
  return (
    <div className="guest">
      <div className="guest-header row" style={{ justifyContent: "space-between" }}>
        <div>
          <h1 style={{ margin: 0 }}>{info.table.location}</h1>
          <div className="muted">{t("Table")} {info.table.name}</div>
        </div>
        <button className="btn" onClick={() => setLang(lang() === "de" ? "en" : "de")}>{lang() === "de" ? "EN" : "DE"}</button>
      </div>
      <PaymentResult onDone={() => void load()} />
      <div className="row" style={{ marginBottom: "1rem", flexWrap: "wrap" }}>
        <button className="btn" onClick={() => call("waiter")}>🙋 {t("Call staff")}</button>
        <button className="btn" onClick={() => call("water")}>💧 {t("Water please")}</button>
        <button className="btn" onClick={() => { void call("bill"); }}>🧾 {t("Request bill")}</button>
        {info.order && <button className="btn" onClick={() => setShowBill(true)}>{t("My orders")} · {money(info.order.total)}</button>}
        {info.order && info.order.due > 0 && <button className="btn primary" onClick={() => setPaying(true)}>💳 {t("Pay now")}</button>}
      </div>
      <GuestMenu menu={info.menu} cart={cart} setCart={setCart} />
      {count > 0 && (
        <div className="guest-cart-bar">
          <button className="btn primary big" onClick={() => setShowCart(true)}>
            <span>{count} × {t("View order")}</span>
            <span style={{ marginLeft: "auto" }}>{money(cartTotal(cart))}</span>
          </button>
        </div>
      )}
      {showCart && (
        <Modal title={t("Your order")} onClose={() => setShowCart(false)} footer={<button className="btn primary" disabled={busy || !cart.length} onClick={submit}>{t("Send order")}</button>}>
          <CartList cart={cart} setCart={setCart} />
          <p className="small muted">{t("You pay at the end with our staff.")}</p>
        </Modal>
      )}
      {paying && token && <SplitPayModal token={token} onClose={() => setPaying(false)} />}
      {showBill && info.order && (
        <Modal title={`${t("Order")} ${info.order.number}`} onClose={() => setShowBill(false)}>
          <table className="data">
            <tbody>
              {info.order.lines.map((l, i) => (
                <tr key={i}><td>{l.quantity} × {l.name}{l.modifiers.length > 0 && <div className="small muted">{l.modifiers.join(", ")}</div>}</td><td className="small muted">{t(l.status)}</td><td className="right">{money(l.total)}</td></tr>
              ))}
              <tr><td><strong>{t("Total")}</strong></td><td /><td className="right"><strong>{money(info.order.total)}</strong></td></tr>
            </tbody>
          </table>
        </Modal>
      )}
    </div>
  );
}
