import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { NumPad, useToast } from "../components/ui";
import { t } from "../i18n";
import { LanguagePicker } from "../components/LanguagePicker";
import { useSession } from "../session";

export function Login() {
  const { login, device } = useSession();
  const nav = useNavigate();
  const { fail } = useToast();
  const [pin, setPin] = useState("");
  const [mode, setMode] = useState<"pin" | "password">(device.registerId || device.locationId ? "pin" : "password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const submitPin = async (value: string) => {
    try {
      const r = await api.post("/api/auth/pin", { pin: value, registerId: device.registerId, locationId: device.registerId ? undefined : device.locationId });
      login(r.token, r.employee);
      nav("/");
    } catch (e) {
      setPin("");
      fail(e);
    }
  };

  useEffect(() => {
    if (pin.length === 4 && mode === "pin") void submitPin(pin);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin]);

  const submitPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const r = await api.post("/api/auth/login", { email, password });
      login(r.token, r.employee);
      nav("/");
    } catch (err) {
      fail(err);
    }
  };

  return (
    <div className="login-screen">
      <div className="login-card">
        <div style={{ textAlign: "center", fontWeight: 800, fontSize: "1.8rem" }}>
          Pay<span style={{ color: "var(--accent)" }}>rio</span>
        </div>
        {mode === "pin" ? (
          <>
            <p className="muted" style={{ textAlign: "center" }}>{t("Enter your PIN")}</p>
            <div className="pin-dots">
              {[0, 1, 2, 3].map((i) => <span key={i} className={pin.length > i ? "on" : ""} />)}
            </div>
            <NumPad onKey={(k) => (k === "⌫" ? setPin(pin.slice(0, -1)) : k === "C" ? setPin("") : pin.length < 8 && setPin(pin + k))} extra="C" />
            {pin.length > 4 && <button className="btn primary block" style={{ marginTop: "0.5rem" }} onClick={() => submitPin(pin)}>{t("Login")}</button>}
          </>
        ) : (
          <form className="stack" onSubmit={submitPassword} style={{ marginTop: "1rem" }}>
            <input type="email" placeholder={t("E-mail")} value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
            <input type="password" placeholder={t("Password")} value={password} onChange={(e) => setPassword(e.target.value)} />
            <button className="btn primary block">{t("Login")}</button>
          </form>
        )}
        <div className="row" style={{ justifyContent: "space-between", marginTop: "1rem" }}>
          <button className="btn ghost small" onClick={() => setMode(mode === "pin" ? "password" : "pin")}>
            {mode === "pin" ? t("Back office login") : t("PIN login")}
          </button>
          <LanguagePicker variant="buttons" />
        </div>
        {!device.registerId && mode === "pin" && <p className="small muted">{t("This device is not assigned to a register yet. Log in to the back office and open Device setup.")}</p>}
      </div>
    </div>
  );
}
