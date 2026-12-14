import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, getToken } from "../../api";
import { Modal, useToast } from "../../components/ui";
import { money } from "../../format";
import { useApi } from "../../hooks";
import { t } from "../../i18n";
import { dayLabel, Markdown, SEVERITY_ICON, usePlanningLocation, weatherIcon } from "./shared";

interface Turn {
  role: "user" | "assistant";
  text: string;
  tools?: string[];
}
interface Insight {
  severity: string;
  topic: string;
  title: string;
  detail: string;
  link?: string;
}
interface Briefing {
  location: { name: string };
  today: { date: string; revenue: number; low: number; high: number; guests: number; closed: boolean; weather: { weather_code: number; temp_max: number; text: string } | null } | null;
  week: { revenue: number; guests: number };
  insights: Insight[];
  notes: string[];
}

/** Reads server-sent events from a POST response. */
async function streamChat(body: unknown, onEvent: (event: string, data: any) => void) {
  const res = await fetch("/api/assistant/chat", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream", authorization: `Bearer ${getToken()}` },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error ?? res.statusText);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const event = /^event: (.*)$/m.exec(chunk)?.[1];
      const data = /^data: (.*)$/m.exec(chunk)?.[1];
      if (event && data) onEvent(event, JSON.parse(data));
    }
  }
}

/** The AI business assistant: daily briefing, suggested questions and chat. */
export function Assistant() {
  const { locationId, picker } = usePlanningLocation();
  const { data: status } = useApi<{ available: boolean; suggestions: string[] }>(locationId ? `/api/assistant/status?location_id=${locationId}` : null);
  const { data: brief } = useApi<Briefing>(locationId ? `/api/planning/briefing?location_id=${locationId}` : null);
  const conversations = useApi<{ id: string; title: string; updated_at: string }[]>("/api/assistant/conversations");
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [params] = useSearchParams();
  const [input, setInput] = useState(params.get("q") ?? "");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const { fail } = useToast();
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // scrollIntoView returns a promise in newer browsers; it must not become the effect's cleanup
    void endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns.length, progress.length]);

  const send = async (text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    setInput("");
    setBusy(true);
    setProgress([]);
    setTurns((ts) => [...ts, { role: "user", text: message }]);
    try {
      await streamChat({ message, conversationId, locationId }, (event, data) => {
        if (event === "tool") setProgress((p) => (p.includes(data.label) ? p : [...p, data.label]));
        if (event === "answer") {
          setConversationId(data.conversationId);
          setTurns((ts) => [...ts, { role: "assistant", text: data.answer, tools: data.tools.map((x: { label: string }) => x.label) }]);
          void conversations.reload();
        }
        if (event === "error") throw new Error(data.error);
      });
    } catch (e) {
      fail(e);
      setTurns((ts) => ts.slice(0, -1));
      setInput(message);
    } finally {
      setBusy(false);
      setProgress([]);
    }
  };

  const open = async (id: string) => {
    setShowHistory(false);
    const c = await api.get<{ id: string; turns: Turn[] }>(`/api/assistant/conversations/${id}`).catch(fail);
    if (c) {
      setConversationId(c.id);
      setTurns(c.turns);
    }
  };
  const reset = () => {
    setConversationId(undefined);
    setTurns([]);
  };

  return (
    <div className="assistant">
      <div className="assistant-head">
        <h1>✨ {t("Assistant")}</h1>
        {picker}
        <button className="btn ghost" onClick={() => setShowHistory(true)} title={t("Conversations")}>🕘</button>
        {turns.length > 0 && <button className="btn" onClick={reset}>＋ {t("New")}</button>}
      </div>

      {status && !status.available && (
        <div className="insight warning">
          <div className="title">{t("Claude AI is not set up yet")}</div>
          <div className="detail">{t("Add the Anthropic API key under Integrations to chat with the assistant. Briefing and forecast work without it.")} <Link to="/admin/integrations">{t("Integrations")} →</Link></div>
        </div>
      )}

      {turns.length === 0 && (
        <>
          {brief?.today && (
            <div className="kpi-row">
              <div className="panel kpi">
                <span className="label">{t("Today expected")}</span>
                <span className="value">{brief.today.closed ? t("Closed") : money(brief.today.revenue)}</span>
                {!brief.today.closed && <span className="small muted">{money(brief.today.low)} – {money(brief.today.high)} · {Math.round(brief.today.guests)} {t("guests")}</span>}
              </div>
              <div className="panel kpi">
                <span className="label">{t("Next 7 days")}</span>
                <span className="value">{money(brief.week.revenue)}</span>
                <span className="small muted">{brief.week.guests} {t("guests")}</span>
              </div>
              {brief.today.weather && (
                <div className="panel kpi">
                  <span className="label">{t("Weather today")}</span>
                  <span className="value">{weatherIcon(brief.today.weather.weather_code)} {Math.round(brief.today.weather.temp_max)} °C</span>
                  <span className="small muted">{brief.today.weather.text}</span>
                </div>
              )}
            </div>
          )}
          {brief && brief.insights.length > 0 && (
            <div className="stack">
              <h3 style={{ margin: "0.25rem 0 0" }}>{t("Briefing")}</h3>
              {brief.insights.slice(0, 6).map((i, k) => (
                <div key={k} className={`insight ${i.severity}`}>
                  <div className="title">{SEVERITY_ICON[i.severity]} {i.title}</div>
                  <div className="detail">{i.detail} {i.link && <Link to={i.link}>{t("Open")} →</Link>}</div>
                </div>
              ))}
            </div>
          )}
          {status?.available && (
            <div className="stack">
              <h3 style={{ margin: "0.5rem 0 0" }}>{t("Ask me for example")}</h3>
              <div className="suggestions">
                {status.suggestions.map((s) => (
                  <button key={s} onClick={() => void send(s)}>{s}</button>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <div className="chat-log">
        {turns.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="bubble user">{m.text}</div>
          ) : (
            <div key={i} className="bubble assistant">
              {!!m.tools?.length && (
                <div className="tool-chips">{m.tools.map((x) => <span key={x} className="tool-chip">🔎 {x}</span>)}</div>
              )}
              <Markdown text={m.text || "…"} />
            </div>
          ),
        )}
        {busy && (
          <div className="bubble assistant">
            {!!progress.length && <div className="tool-chips">{progress.map((x) => <span key={x} className="tool-chip">🔎 {x}</span>)}</div>}
            <div className="thinking">{progress.length ? t("Analysing {what}…", { what: progress.at(-1)! }) : t("Thinking…")}</div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(input); }}>
        <textarea
          rows={1}
          value={input}
          disabled={!status?.available}
          placeholder={t("Ask about forecasts, events, staff, purchasing, trends…")}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send(input);
            }
          }}
        />
        <button className="btn primary" disabled={busy || !input.trim() || !status?.available} aria-label={t("Send")}>➤</button>
      </form>

      {showHistory && (
        <Modal title={t("Conversations")} onClose={() => setShowHistory(false)}>
          <div className="drawer-list">
            {conversations.data?.length ? conversations.data.map((c) => (
              <button key={c.id} onClick={() => void open(c.id)}>
                <span>{c.title}</span>
                <span className="small muted nowrap">{dayLabel(c.updated_at, { day: "numeric", month: "numeric" })}</span>
              </button>
            )) : <p className="muted">{t("No conversations yet.")}</p>}
          </div>
        </Modal>
      )}
    </div>
  );
}
