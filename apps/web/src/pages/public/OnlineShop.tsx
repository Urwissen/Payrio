import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../../api";
import { Field, Modal, StatusBadge, useToast } from "../../components/ui";
import { PaymentResult } from "./Pay";
import { money } from "../../format";
import { t } from "../../i18n";
import { LanguagePicker } from "../../components/LanguagePicker";
import { CartLine, CartList, cartTotal, GuestMenu, PublicMenu, toApiLines } from "./GuestMenu";

/** Online ordering for pickup or delivery. Orders go straight to the kitchen and appear on the POS. */
export function OnlineShop() {
  const { locationId } = useParams();
  const [type, setType] = useState<"takeaway" | "delivery">("takeaway");
  const [menu, setMenu] = useState<PublicMenu | null>(null);
  const [location, setLocation] = useState<any>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [checkout, setCheckout] = useState(false);
  const [form, setForm] = useState({ name: "", phone: "", email: "", pickupAt: "", deliveryAddress: "", note: "" });
  const [placed, setPlaced] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [methods, setMethods] = useState<{ online: boolean; crypto: boolean } | null>(null);
  const placedKey = `payrio.shop.${locationId}.order`;

  // Restore the last order after returning from the online checkout
  useEffect(() => {
    void api.get<{ online: boolean; crypto: boolean }>("/api/public/payment-methods").then(setMethods).catch(() => undefined);
    const last = localStorage.getItem(placedKey);
    if (last) void api.get(`/api/public/orders/${last}`).then(setPlaced).catch(() => localStorage.removeItem(placedKey));
  }, [locationId]);

  const payOnline = async (method: "online" | "crypto") => {
    setBusy(true);
    try {
      const r = await api.post<{ checkoutUrl: string }>(`/api/public/orders/${placed.id}/pay`, { method, email: form.email || undefined, returnUrl: `${window.location.origin}/shop/${locationId}` });
      window.location.href = r.checkoutUrl;
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };
  const { fail } = useToast();

  useEffect(() => {
    api.get<any[]>("/api/public/locations").then((l) => setLocation(l.find((x) => x.id === locationId) ?? null)).catch(fail);
  }, [locationId]);
  useEffect(() => {
    api.get<PublicMenu>(`/api/public/locations/${locationId}/menu?type=${type}`).then(setMenu).catch(fail);
  }, [locationId, type]);
  // Poll the order status after placing it.
  useEffect(() => {
    if (!placed || ["paid", "cancelled"].includes(placed.status)) return;
    const id = setInterval(() => api.get(`/api/public/orders/${placed.id}`).then(setPlaced).catch(() => undefined), 15_000);
    return () => clearInterval(id);
  }, [placed?.id, placed?.status]);

  const submit = async () => {
    setBusy(true);
    try {
      const order = await api.post("/api/public/locations/" + locationId + "/orders", {
        type,
        name: form.name,
        phone: form.phone,
        email: form.email || undefined,
        pickupAt: form.pickupAt ? new Date(`${new Date().toISOString().slice(0, 10)}T${form.pickupAt}`).toISOString() : undefined,
        deliveryAddress: type === "delivery" ? form.deliveryAddress : undefined,
        note: form.note || undefined,
        lines: toApiLines(cart),
      });
      setPlaced(order);
      localStorage.setItem(placedKey, (order as { id: string }).id);
      setCart([]);
      setCheckout(false);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  if (placed)
    return (
      <div className="guest">
        <h1>{t("Thank you for your order!")}</h1>
        <PaymentResult onDone={() => void api.get(`/api/public/orders/${placed.id}`).then(setPlaced)} />
        <div className="panel stack">
          <div>{t("Order number")}: <strong style={{ fontSize: "1.5rem" }}>{placed.number}</strong></div>
          <div>{t("Status")}: <StatusBadge status={placed.lines.every((l: any) => l.status === "ready" || l.status === "served") ? "ready" : placed.status} /></div>
          <table className="data"><tbody>{placed.lines.map((l: any, i: number) => <tr key={i}><td>{l.quantity} × {l.name}</td><td className="right">{money(l.total)}</td></tr>)}</tbody></table>
          <div className="right"><strong>{t("Total")}: {money(placed.total)}</strong></div>
          {placed.status === "open" && placed.due > 0 && (methods?.online || methods?.crypto) ? (
            <div className="row">
              {methods?.online && <button className="btn primary" disabled={busy} onClick={() => payOnline("online")}>💳 {t("Pay online now")}</button>}
              {methods?.crypto && <button className="btn" disabled={busy} onClick={() => payOnline("crypto")}>₿ {t("Pay with crypto")}</button>}
            </div>
          ) : null}
          <p className="small muted">{placed.status === "paid" ? t("Paid") : t("Payment on pickup or delivery.")}</p>
          <button className="btn ghost" onClick={() => { localStorage.removeItem(placedKey); setPlaced(null); }}>{t("New order")}</button>
        </div>
      </div>
    );

  const count = cart.reduce((a, l) => a + l.quantity, 0);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  return (
    <div className="guest">
      <div className="guest-header row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <h1 style={{ margin: 0 }}>{location?.name ?? t("Online ordering")}</h1>
          {location && <div className="muted">{[location.street, `${location.zip ?? ""} ${location.city ?? ""}`.trim(), location.phone].filter(Boolean).join(" · ")}</div>}
        </div>
        <LanguagePicker variant="buttons" />
      </div>
      <div className="row" style={{ marginBottom: "1rem" }}>
        <button className={`btn ${type === "takeaway" ? "primary" : ""}`} onClick={() => setType("takeaway")}>🛍 {t("Pickup")}</button>
        <button className={`btn ${type === "delivery" ? "primary" : ""}`} onClick={() => setType("delivery")}>🛵 {t("Delivery")}</button>
      </div>
      {menu ? <GuestMenu menu={menu} cart={cart} setCart={setCart} /> : <p>{t("Loading…")}</p>}
      {count > 0 && (
        <div className="guest-cart-bar">
          <button className="btn primary big" onClick={() => setCheckout(true)}>
            <span>{count} × {t("Checkout")}</span>
            <span style={{ marginLeft: "auto" }}>{money(cartTotal(cart))}</span>
          </button>
        </div>
      )}
      {checkout && (
        <Modal title={t("Checkout")} onClose={() => setCheckout(false)} footer={<button className="btn primary" disabled={busy || !form.name || form.phone.length < 5 || (type === "delivery" && !form.deliveryAddress)} onClick={submit}>{t("Place order")} · {money(cartTotal(cart))}</button>}>
          <CartList cart={cart} setCart={setCart} />
          <div className="grid cols-2" style={{ marginTop: "1rem" }}>
            <Field label={t("Name")}><input value={form.name} onChange={set("name")} /></Field>
            <Field label={t("Phone")}><input type="tel" value={form.phone} onChange={set("phone")} /></Field>
            <Field label={t("E-mail")}><input type="email" value={form.email} onChange={set("email")} /></Field>
            <Field label={type === "delivery" ? t("Desired delivery time") : t("Pickup time")}><input type="time" value={form.pickupAt} onChange={set("pickupAt")} /></Field>
          </div>
          {type === "delivery" && <Field label={t("Delivery address")}><textarea value={form.deliveryAddress} onChange={set("deliveryAddress")} /></Field>}
          <Field label={t("Note")}><textarea value={form.note} onChange={set("note")} /></Field>
        </Modal>
      )}
    </div>
  );
}
