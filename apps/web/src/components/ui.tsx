import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { ApiError } from "../api";
import { centsFromInput, centsToInput, money } from "../format";
import { t, tError } from "../i18n";

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

interface Toast {
  id: number;
  text: string;
  error?: boolean;
}
const ToastContext = createContext<{ notify: (text: string) => void; fail: (e: unknown) => void }>(null as never);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, error = false) => {
    const id = Date.now() + Math.random();
    setToasts((ts) => [...ts, { id, text, error }]);
    setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== id)), error ? 6000 : 3000);
  }, []);
  const notify = useCallback((text: string) => push(text), [push]);
  const fail = useCallback((e: unknown) => push(e instanceof ApiError ? tError(e.message) : e instanceof Error ? e.message : String(e), true), [push]);
  return (
    <ToastContext.Provider value={{ notify, fail }}>
      {children}
      <div className="toasts">
        {toasts.map((x) => (
          <div key={x.id} className={`toast ${x.error ? "error" : ""}`}>
            {x.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
export const useToast = () => useContext(ToastContext);

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------

export function Modal({ title, onClose, children, wide, footer }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? "wide" : ""}`} role="dialog">
        <div className="modal-header">
          <h2 style={{ margin: 0 }}>{title}</h2>
          <button className="btn ghost" onClick={onClose} aria-label={t("Close")}>
            ✕
          </button>
        </div>
        {children}
        {footer && <div className="row" style={{ justifyContent: "flex-end", marginTop: "1rem" }}>{footer}</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export function NumPad({ onKey, extra }: { onKey: (k: string) => void; extra?: string }) {
  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", extra ?? "C", "0", "⌫"];
  return (
    <div className="numpad">
      {keys.map((k) => (
        <button key={k} type="button" onClick={() => onKey(k)}>
          {k}
        </button>
      ))}
    </div>
  );
}

/** Amount entry in cents via numpad ("1250" = 12,50 €). */
export function AmountPad({ value, onChange }: { value: number; onChange: (cents: number) => void }) {
  return (
    <div className="stack">
      <div style={{ fontSize: "2rem", fontWeight: 800, textAlign: "right", padding: "0.4rem" }}>{money(value)}</div>
      <NumPad
        extra="00"
        onKey={(k) => {
          if (k === "⌫") onChange(Math.floor(value / 10));
          else if (k === "C") onChange(0);
          else if (k === "00") onChange(value * 100);
          else onChange(value * 10 + Number(k));
        }}
      />
    </div>
  );
}

export function MoneyInput({ value, onChange, ...rest }: { value: number | null | undefined; onChange: (v: number) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const [text, setText] = useState(centsToInput(value));
  useEffect(() => setText(centsToInput(value)), [value]);
  return <input inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} onBlur={() => onChange(centsFromInput(text))} {...rest} />;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      {label}
      {children}
    </label>
  );
}

export function Kpi({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="panel kpi">
      <span className="label">{label}</span>
      <span className="value">{value}</span>
      {hint && <span className="small muted">{hint}</span>}
    </div>
  );
}

export function BarChart({ data }: { data: { label: string; value: number; display?: string }[] }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div>
      <div className="bar-chart">
        {data.map((d) => (
          <div key={d.label} className="bar" style={{ height: `${(d.value / max) * 100}%` }} data-label={`${d.label}: ${d.display ?? d.value}`} />
        ))}
      </div>
      <div className="bar-labels">
        {data.map((d) => (
          <span key={d.label}>{d.label}</span>
        ))}
      </div>
    </div>
  );
}

export function Empty({ text }: { text: string }) {
  return <div className="muted" style={{ padding: "2rem", textAlign: "center" }}>{text}</div>;
}

export function StatusBadge({ status }: { status: string }) {
  const color: Record<string, string> = {
    paid: "green", completed: "green", received: "green", ready: "green", active: "green", confirmed: "green", seated: "blue", sent: "blue", in_transit: "blue", ordered: "blue",
    open: "amber", draft: "amber", pending: "amber", parked: "amber", booked: "amber", partially_received: "amber", preparing: "blue", held: "amber",
    approved: "green", done: "green", requested: "amber", offered: "amber", accepted: "blue", overdue: "red", rejected: "red", acknowledged: "green",
    cancelled: "red", refunded: "red", voided: "red", blocked: "red", no_show: "red", failed: "red", partially_refunded: "amber",
  };
  return <span className={`badge ${color[status] ?? ""}`}>{t(status)}</span>;
}

/** Asks for a short reason and optional manager PIN (for voids/discounts/refunds). */
export function ReasonDialog({ title, onSubmit, onClose, askPin }: { title: string; onSubmit: (reason: string, pin?: string) => void; onClose: () => void; askPin?: boolean }) {
  const [reason, setReason] = useState("");
  const [pin, setPin] = useState("");
  const presets = [t("Guest changed mind"), t("Wrong item"), t("Quality issue"), t("Waiting time")];
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>{t("Cancel")}</button>
          <button className="btn danger" disabled={!reason} onClick={() => onSubmit(reason, pin || undefined)}>{t("Confirm")}</button>
        </>
      }
    >
      <div className="stack">
        <div className="row">
          {presets.map((p) => (
            <button key={p} className="btn" onClick={() => setReason(p)}>{p}</button>
          ))}
        </div>
        <Field label={t("Reason")}>
          <input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
        </Field>
        {askPin && (
          <Field label={t("Manager PIN (if required)")}>
            <input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} />
          </Field>
        )}
      </div>
    </Modal>
  );
}
