import { useEffect, useRef, useState } from "react";
import { api } from "../../api";
import { Empty, Field, StatusBadge, useToast } from "../../components/ui";
import { useApi, useRealtime } from "../../hooks";
import { dateTime, time as fmtTime } from "../../format";
import { useSession } from "../../session";
import { t } from "../../i18n";
import "./channels.css";

export const CHANNEL_ICONS: Record<string, string> = { whatsapp: "🟢", telegram: "✈️", sms: "💬", voice: "📞", web: "🌐", email: "✉️" };
export const CHANNEL_NAMES: Record<string, string> = { whatsapp: "WhatsApp", telegram: "Telegram", sms: "SMS", voice: "Phone", web: "Website chat", email: "E-mail" };
const PURPOSES: Record<string, string> = { reservation: "Reservations", supplier: "Suppliers", team: "Team" };
const STATUS_LABEL: Record<string, string> = { open: "AI answers", needs_attention: "Needs attention", closed: "Closed" };

/** Messages from guests, suppliers and staff on WhatsApp, Telegram, SMS, phone, website and e-mail. */
export function Inbox() {
  const [tab, setTab] = useState<"inbox" | "setup">("inbox");
  return (
    <div>
      <div className="topbar"><h1 style={{ margin: 0 }}>{t("Inbox")}</h1></div>
      <div className="tabs">
        <button className={tab === "inbox" ? "active" : ""} onClick={() => setTab("inbox")}>{t("Conversations")}</button>
        <button className={tab === "setup" ? "active" : ""} onClick={() => setTab("setup")}>{t("Channels & test")}</button>
      </div>
      {tab === "inbox" ? <Conversations /> : <ChannelSetup />}
    </div>
  );
}

function Conversations() {
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const qs = filter === "attention" ? "status=needs_attention" : filter ? `purpose=${filter}` : "";
  const { data, reload } = useApi<any[]>(`/api/conversations?${qs}`, [qs]);
  useRealtime((e) => {
    if (e.type === "conversation.updated") void reload();
  });
  const chips = [["", "All"], ["attention", "Needs attention"], ["reservation", "Reservations"], ["supplier", "Suppliers"], ["team", "Team"]];
  return (
    <div className={`inbox ${open ? "has-open" : ""}`}>
      <div className="inbox-list">
        <div className="row" style={{ flexWrap: "wrap", gap: "0.3rem", marginBottom: "0.3rem" }}>
          {chips.map(([k, label]) => (
            <button key={k} className={`btn small ${filter === k ? "primary" : ""}`} onClick={() => setFilter(k)}>{t(label)}</button>
          ))}
        </div>
        {!data?.length && <Empty text={t("No conversations yet")} />}
        {data?.map((c) => (
          <button key={c.id} className={`inbox-item ${open === c.id ? "active" : ""} ${c.status === "needs_attention" ? "attention" : ""}`} onClick={() => setOpen(c.id)}>
            <span className="channel-icon" title={t(CHANNEL_NAMES[c.channel] ?? c.channel)}>{CHANNEL_ICONS[c.channel] ?? "•"}</span>
            <span style={{ minWidth: 0, flex: 1 }}>
              <span className="who">{c.contact_name ?? (c.channel === "web" ? t("Website visitor") : c.address)} <span className="badge">{t(PURPOSES[c.purpose] ?? c.purpose)}</span></span>
              <span className="preview">{c.last_direction === "out" ? "↪ " : ""}{c.last_message}</span>
            </span>
            <span className="meta">
              {fmtTime(c.updated_at)}
              {c.unread > 0 && <div><span className="unread-dot">{c.unread}</span></div>}
            </span>
          </button>
        ))}
      </div>
      {open ? <Thread id={open} onBack={() => setOpen(null)} onChange={reload} /> : <div className="thread"><Empty text={t("Choose a conversation")} /></div>}
    </div>
  );
}

function Thread({ id, onBack, onChange }: { id: string; onBack: () => void; onChange: () => void }) {
  const { data: c, reload } = useApi<any>(`/api/conversations/${id}`, [id]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const { fail } = useToast();
  const logRef = useRef<HTMLDivElement>(null);
  useRealtime((e) => {
    if (e.type === "conversation.updated" && e.conversationId === id) void reload();
  });
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [c?.messages?.length]);
  if (!c) return <div className="thread" />;
  const send = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await api.post(`/api/conversations/${id}/messages`, { text });
      setText("");
      await reload();
      onChange();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const status = (s: string) => api.post(`/api/conversations/${id}/status`, { status: s }).then(() => (reload(), onChange())).catch(fail);
  const who = (m: any) => (m.direction === "in" ? c.contact_name ?? c.address : m.sender === "ai" ? t("AI") : m.sender === "staff" ? t("Team") : t("System"));
  return (
    <div className="thread">
      <div className="thread-head">
        <button className="btn ghost" onClick={onBack} aria-label={t("Back")}>←</button>
        <span className="channel-icon">{CHANNEL_ICONS[c.channel]}</span>
        <span className="title">{c.contact_name ?? c.address}<div className="small muted">{t(CHANNEL_NAMES[c.channel] ?? c.channel)}{c.channel !== "web" && ` · ${c.channel === "telegram" ? "Chat " : ""}${c.channel === "email" || c.channel === "telegram" ? c.address : `+${c.address}`}`}</div></span>
        <span className={`badge ${c.status === "needs_attention" ? "amber" : c.status === "closed" ? "" : "green"}`}>{t(STATUS_LABEL[c.status] ?? c.status)}</span>
        {c.purpose === "reservation" && c.status !== "open" && <button className="btn small" onClick={() => status("open")}>{t("Let AI answer")}</button>}
        {c.status !== "closed" && <button className="btn small" onClick={() => status("closed")}>{t("Close")}</button>}
      </div>
      {c.reservations?.length > 0 && (
        <div className="small" style={{ padding: "0.5rem 0.9rem", borderBottom: "1px solid var(--line)" }}>
          🗓 {c.reservations.map((r: any) => <span key={r.id} style={{ marginRight: "0.75rem" }}>{r.name} · {r.party_size} {t("people")} · {dateTime(r.starts_at)} <StatusBadge status={r.status} /></span>)}
        </div>
      )}
      <div className="thread-log" ref={logRef}>
        {c.messages.map((m: any) => (
          <div key={m.id} className={`msg ${m.direction} s-${m.sender}`}>
            {m.body}
            <span className="info">{who(m)} · {fmtTime(m.created_at)}{m.direction === "out" && m.status !== "sent" ? ` · ${t(m.status)}` : ""}{m.error ? ` · ${m.error}` : ""}</span>
          </div>
        ))}
      </div>
      {c.channel !== "voice" && (
        <div className="composer-row">
          <textarea rows={2} value={text} placeholder={c.purpose === "reservation" ? t("Reply as team (the AI pauses for this chat)") : t("Write a reply")} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), void send()); }} />
          <button className="btn primary" disabled={busy || !text.trim()} onClick={send}>{t("Send")}</button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------- setup & test

function ChannelSetup() {
  const { data: s } = useApi<any>("/api/channels/status");
  const { can } = useSession();
  const { notify, fail } = useToast();
  if (!s) return null;
  const card = (key: string, extra?: React.ReactNode) => (
    <div className="panel channel-card" key={key}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <strong>{CHANNEL_ICONS[key]} {t(CHANNEL_NAMES[key])}</strong>
        <span className={`badge ${s[key].configured ? "green" : ""}`}>{s[key].configured ? t("Active") : t("Not set up (messages are only logged)")}</span>
      </div>
      {s[key].webhook && <div className="small muted" style={{ marginTop: "0.4rem" }}>{t("Webhook URL")}: <code>{s[key].webhook}</code></div>}
      {extra}
    </div>
  );
  return (
    <div className="stack" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
      <p className="muted" style={{ margin: 0 }}>{t("Keys and settings are entered under Integrations. Until then all channels can be tried out with the simulator below.")}</p>
      <div className="channel-grid">
        {card("whatsapp")}
        {card("telegram", can("integrations.manage") && (
          <button className="btn small" style={{ marginTop: "0.5rem" }} onClick={() => api.post("/api/channels/telegram/webhook").then(() => notify(t("Webhook registered"))).catch(fail)}>{t("Register webhook with Telegram")}</button>
        ))}
        {card("voice", s.voice.number && <div className="small" style={{ marginTop: "0.3rem" }}>📞 {s.voice.number}</div>)}
        {card("sms")}
        {card("email", !s.email.webhook && <div className="small muted" style={{ marginTop: "0.4rem" }}>{t("Set an inbound e-mail key under Integrations → Chat & phone agent to receive supplier replies by e-mail.")}</div>)}
        {card("web", (
          <div className="small" style={{ marginTop: "0.4rem" }}>
            <div>{t("Chat page")}: <a href={s.web.page} target="_blank" rel="noreferrer"><code>{s.web.page}</code></a></div>
            <div style={{ marginTop: "0.3rem" }}>{t("Embed on your website")}:</div>
            <code>{`<script src="${s.web.widget}" data-location="${s.web.page.split("/").pop()}" async></script>`}</code>
          </div>
        ))}
      </div>
      <div className="grid cols-2">
        <LinkCode />
        <Simulator />
      </div>
      <TeamNotify />
    </div>
  );
}

/** Code that links a supplier's or employee's Telegram chat / WhatsApp number. */
function LinkCode() {
  const { can } = useSession();
  const { data: suppliers } = useApi<any[]>(can("purchasing.manage") ? "/api/suppliers" : null);
  const { data: employees } = useApi<any[]>(can("employees.manage") ? "/api/employees" : null);
  const [target, setTarget] = useState("");
  const [code, setCode] = useState<any>(null);
  const { fail } = useToast();
  const create = () => {
    const [kind, id] = target.split(":");
    api.post("/api/channels/link-code", kind === "s" ? { supplierId: id } : { employeeId: id }).then(setCode).catch(fail);
  };
  return (
    <div className="panel">
      <h3>{t("Connect a chat")}</h3>
      <p className="small muted">{t("Suppliers and staff send the code to the Telegram bot or your WhatsApp number once. Then orders and notifications arrive there.")}</p>
      <div className="row">
        <select value={target} onChange={(e) => (setTarget(e.target.value), setCode(null))} style={{ flex: 1 }}>
          <option value="">—</option>
          {suppliers?.length ? <optgroup label={t("Suppliers")}>{suppliers.map((s) => <option key={s.id} value={`s:${s.id}`}>{s.name}</option>)}</optgroup> : null}
          {employees?.length ? <optgroup label={t("Employees")}>{employees.map((e) => <option key={e.id} value={`e:${e.id}`}>{e.first_name} {e.last_name ?? ""}</option>)}</optgroup> : null}
        </select>
        <button className="btn" disabled={!target} onClick={create}>{t("Create code")}</button>
      </div>
      {code && (
        <div style={{ marginTop: "0.6rem" }}>
          <div style={{ fontSize: "1.6rem", fontWeight: 800, letterSpacing: "0.15em" }}>{code.code}</div>
          {code.telegramUrl && <div className="small">Telegram: <a href={code.telegramUrl} target="_blank" rel="noreferrer">{code.telegramUrl}</a></div>}
          <div className="small">WhatsApp: „{code.whatsappText}“</div>
          <div className="small muted">{t("Valid for 7 days, once.")}</div>
        </div>
      )}
    </div>
  );
}

/** Sends a test message as if it came from a guest or supplier. */
function Simulator() {
  const [form, setForm] = useState({ channel: "whatsapp", from: "+49 151 23456789", name: "Test Gast", text: "Hallo, habt ihr morgen um 19 Uhr einen Tisch für 4?" });
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const { fail } = useToast();
  const run = async () => {
    setBusy(true);
    try {
      setResult(await api.post("/api/channels/simulate", form));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  return (
    <div className="panel">
      <h3>{t("Simulator")}</h3>
      <div className="grid cols-2">
        <Field label={t("Channel")}>
          <select value={form.channel} onChange={set("channel")}>{["whatsapp", "telegram", "sms", "email", "web"].map((c) => <option key={c} value={c}>{t(CHANNEL_NAMES[c])}</option>)}</select>
        </Field>
        <Field label={t("From (number, chat ID or e-mail)")}><input value={form.from} onChange={set("from")} /></Field>
      </div>
      <Field label={t("Name")}><input value={form.name} onChange={set("name")} /></Field>
      <Field label={t("Message")}><textarea rows={2} value={form.text} onChange={set("text")} /></Field>
      <button className="btn primary" disabled={busy} onClick={run}>{busy ? t("Sending…") : t("Send test message")}</button>
      {result?.conversation && (
        <div className="thread-log" style={{ maxHeight: "16rem", padding: "0.5rem 0" }}>
          {result.conversation.messages.slice(-6).map((m: any) => <div key={m.id} className={`msg ${m.direction} s-${m.sender}`}>{m.body}</div>)}
        </div>
      )}
    </div>
  );
}

function TeamNotify() {
  const { can } = useSession();
  const [text, setText] = useState("");
  const { notify, fail } = useToast();
  if (!can("employees.manage") && !can("timeclock.manage")) return null;
  return (
    <div className="panel">
      <h3>{t("Message to the team")}</h3>
      <p className="small muted">{t("Goes to every employee with a notification channel (Employees → Notifications).")}</p>
      <div className="row">
        <input style={{ flex: 1 }} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("e.g. Team meeting today at 5 pm")} />
        <button className="btn primary" disabled={!text.trim()} onClick={() => api.post<{ sent: number }>("/api/team/notify", { text }).then((r) => (notify(t("Sent to {n} people", { n: r.sent })), setText(""))).catch(fail)}>{t("Send")}</button>
      </div>
    </div>
  );
}
