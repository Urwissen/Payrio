import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { Modal, NumPad, useToast } from "../components/ui";
import { money } from "../format";
import { lang, setLang, t } from "../i18n";
import { useSession } from "../session";
import { CartLine, CartList, cartTotal, GuestMenu, PublicMenu, toApiLines } from "./public/GuestMenu";

type Step = "start" | "menu" | "pay" | "done";
const IDLE_MS = 90_000;

/**
 * Self-order kiosk on a register tablet: guests choose eat in or take away, order from the
 * menu and pay by card at the terminal or at the counter. Orders arrive in the POS and the
 * kitchen like any other order (source "kiosk"). A hidden corner button with a manager PIN
 * leaves kiosk mode.
 */
export function Kiosk() {
  const { device } = useSession();
  const nav = useNavigate();
  const { fail } = useToast();
  const [step, setStep] = useState<Step>("start");
  const [type, setType] = useState<"dine_in" | "takeaway">("takeaway");
  const [menu, setMenu] = useState<PublicMenu | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ number: number; paid: boolean } | null>(null);
  const [exit, setExit] = useState(false);
  const idle = useRef<number | undefined>(undefined);

  const reset = () => {
    setStep("start");
    setCart([]);
    setName("");
    setResult(null);
  };
  // back to the start screen after inactivity
  useEffect(() => {
    const bump = () => {
      window.clearTimeout(idle.current);
      if (step !== "start") idle.current = window.setTimeout(reset, step === "done" ? 15_000 : IDLE_MS);
    };
    bump();
    window.addEventListener("pointerdown", bump);
    return () => {
      window.removeEventListener("pointerdown", bump);
      window.clearTimeout(idle.current);
    };
  }, [step]);

  const choose = async (tp: "dine_in" | "takeaway") => {
    setType(tp);
    try {
      setMenu(await api.get<PublicMenu>(`/api/public/locations/${device.locationId}/menu?type=${tp}`));
      setStep("menu");
    } catch (e) {
      fail(e);
    }
  };

  const order = async (payByCard: boolean) => {
    setBusy(true);
    try {
      const o = await api.post<any>("/api/orders", { locationId: device.locationId, registerId: device.registerId, type, source: "kiosk", name: name || `Kiosk`, lines: toApiLines(cart) });
      if (payByCard) {
        await api.post(`/api/orders/${o.id}/payments`, { method: "card", useTerminal: true });
        await api.post(`/api/orders/${o.id}/send`, {});
      }
      setResult({ number: o.number, paid: payByCard });
      setStep("done");
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  if (!device.registerId || !device.locationId) return <div className="kiosk-start"><h1>{t("Kiosk mode needs a register")}</h1><button className="btn" onClick={() => nav("/setup")}>{t("Device setup")}</button></div>;
  const count = cart.reduce((a, l) => a + l.quantity, 0);
  return (
    <div className="kiosk">
      <button className="kiosk-exit" aria-label={t("Exit kiosk mode")} onClick={() => setExit(true)} />
      {step === "start" && (
        <div className="kiosk-start">
          <div style={{ fontSize: "4rem" }}>👋</div>
          <h1>{t("Welcome! Order here")}</h1>
          <div className="choices">
            <button onClick={() => choose("dine_in")}>🍽<br />{t("Eat in")}</button>
            <button onClick={() => choose("takeaway")}>🥡<br />{t("Take away")}</button>
          </div>
          <button className="btn ghost" onClick={() => setLang(lang() === "de" ? "en" : "de")}>{lang() === "de" ? "English" : "Deutsch"}</button>
        </div>
      )}
      {step === "menu" && menu && (
        <div className="guest">
          <div className="row" style={{ justifyContent: "space-between", padding: "0.5rem 0 1rem" }}>
            <button className="btn" onClick={reset}>✕ {t("Cancel")}</button>
            <strong>{type === "dine_in" ? t("Eat in") : t("Take away")}</strong>
          </div>
          <GuestMenu menu={menu} cart={cart} setCart={setCart} />
          {count > 0 && (
            <div className="guest-cart-bar">
              <button className="btn primary big" onClick={() => setStep("pay")}>
                <span>{count} × {t("Go to checkout")}</span>
                <span style={{ marginLeft: "auto" }}>{money(cartTotal(cart))}</span>
              </button>
            </div>
          )}
        </div>
      )}
      {step === "pay" && (
        <div className="guest">
          <div className="row" style={{ padding: "0.5rem 0 1rem" }}><button className="btn" onClick={() => setStep("menu")}>← {t("Back")}</button></div>
          <h1>{t("Your order")}</h1>
          <CartList cart={cart} setCart={setCart} />
          <div className="row" style={{ justifyContent: "space-between", fontSize: "1.4rem", margin: "1rem 0" }}><strong>{t("Total")}</strong><strong>{money(cartTotal(cart))}</strong></div>
          <input placeholder={t("Your name for the pickup call (optional)")} value={name} onChange={(e) => setName(e.target.value)} style={{ width: "100%", marginBottom: "1rem", fontSize: "1.1rem", padding: "0.8rem" }} />
          <div className="stack">
            <button className="btn primary big-action" disabled={busy || !cart.length} onClick={() => order(true)}>💳 {t("Pay by card")}</button>
            <button className="btn big-action" disabled={busy || !cart.length} onClick={() => order(false)}>💶 {t("Pay at the counter")}</button>
          </div>
          {busy && <p className="muted" style={{ textAlign: "center" }}>{t("Please follow the instructions on the card terminal")}</p>}
        </div>
      )}
      {step === "done" && result && (
        <div className="kiosk-start" onClick={reset}>
          <div style={{ fontSize: "4rem" }}>✅</div>
          <h1>{t("Thank you!")}</h1>
          <div className="muted">{t("Your order number")}</div>
          <div style={{ fontSize: "6rem", fontWeight: 900 }}>{result.number}</div>
          <p style={{ fontSize: "1.2rem" }}>{result.paid ? t("We are preparing your order. We will call your number.") : t("Please pay at the counter. We start preparing right after.")}</p>
        </div>
      )}
      {exit && <KioskExit onClose={() => setExit(false)} onExit={() => nav("/pos")} />}
    </div>
  );
}

function KioskExit({ onClose, onExit }: { onClose: () => void; onExit: () => void }) {
  const { device } = useSession();
  const { fail } = useToast();
  const [pin, setPin] = useState("");
  const check = async () => {
    try {
      const r = await api.post<any>("/api/auth/pin", { pin, registerId: device.registerId });
      if (!r.employee.permissions.includes("pos.cash_management")) throw new Error(t("A shift leader PIN is needed"));
      onExit();
    } catch (e) {
      setPin("");
      fail(e);
    }
  };
  return (
    <Modal title={t("Exit kiosk mode")} onClose={onClose} footer={<button className="btn primary" disabled={pin.length < 4} onClick={check}>{t("Exit")}</button>}>
      <div className="pin-dots">{[0, 1, 2, 3].map((i) => <span key={i} className={pin.length > i ? "on" : ""} />)}</div>
      <NumPad onKey={(k) => (k === "⌫" ? setPin(pin.slice(0, -1)) : k === "C" ? setPin("") : pin.length < 8 && setPin(pin + k))} extra="C" />
    </Modal>
  );
}
