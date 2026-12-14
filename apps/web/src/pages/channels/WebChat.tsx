import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../../api";
import { LanguagePicker } from "../../components/LanguagePicker";
import { lang, t } from "../../i18n";
import "./channels.css";

type Msg = { from: "guest" | "assistant" | "staff"; text: string; at: string };

/**
 * Website chat with the reservation assistant (guest page, also shown in the widget iframe).
 * The session id stays in the browser so the guest can come back to the conversation.
 */
export function WebChat() {
  const { locationId } = useParams();
  const key = `payrio.chat.${locationId}`;
  const [session, setSession] = useState<string | null>(() => localStorage.getItem(key));
  const [messages, setMessages] = useState<Msg[]>([]);
  const [location, setLocation] = useState<any>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const embedded = new URLSearchParams(window.location.search).has("embed");

  useEffect(() => {
    api.get<any[]>("/api/public/locations").then((l) => setLocation(l.find((x) => x.id === locationId) ?? null)).catch(() => undefined);
  }, [locationId]);
  // history, and staff answers while the page is open
  useEffect(() => {
    if (!session) return;
    const load = () => api.get<{ messages: Msg[] }>(`/api/public/locations/${locationId}/chat/${session}`).then((r) => setMessages(r.messages)).catch(() => undefined);
    void load();
    const timer = setInterval(load, 8000);
    return () => clearInterval(timer);
  }, [session, locationId]);
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" });
  }, [messages.length, busy]);

  const send = async (message: string) => {
    if (!message.trim() || busy) return;
    setBusy(true);
    setError(null);
    setText("");
    setMessages((m) => [...m, { from: "guest", text: message, at: new Date().toISOString() }]);
    try {
      const r = await api.post<{ session: string; messages: Msg[] }>(`/api/public/locations/${locationId}/chat`, { session: session ?? undefined, message, lang: lang() });
      localStorage.setItem(key, r.session);
      setSession(r.session);
      setMessages(r.messages);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const starters = [t("Book a table"), t("Change my reservation"), t("Opening hours")];
  return (
    <div className="webchat">
      <header>
        <span aria-hidden>💬</span>
        <h1>{location?.name ?? t("Chat")}</h1>
        <LanguagePicker guest variant="buttons" />
        {embedded && <button className="btn ghost" style={{ color: "#fff" }} aria-label={t("Close")} onClick={() => window.parent.postMessage({ payrioChat: "close" }, "*")}>✕</button>}
      </header>
      <div className="thread-log" ref={logRef} aria-live="polite">
        <div className="msg theirs">{t("Hello! I can book, move or cancel a table for you, or answer questions. How can I help?")}</div>
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.from === "guest" ? "mine" : m.from === "staff" ? "theirs staff" : "theirs"}`}>
            {m.text}
          </div>
        ))}
        {busy && <div className="msg theirs muted">…</div>}
        {error && <div className="small" style={{ color: "var(--danger)" }}>{error}</div>}
      </div>
      {!messages.length && (
        <div className="suggest">{starters.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>
      )}
      <div className="composer-row">
        <textarea rows={1} value={text} placeholder={t("Write a message")} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), void send(text)); }} />
        <button className="btn primary" disabled={busy || !text.trim()} onClick={() => send(text)}>{t("Send")}</button>
      </div>
    </div>
  );
}
