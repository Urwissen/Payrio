import { useState } from "react";
import { api } from "../../api";
import { useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { dateTime, time as fmtTime } from "../../format";
import { t } from "../../i18n";
import { CHANNEL_ICONS, CHANNEL_NAMES } from "./Inbox";
import "./channels.css";

const CONFIRMATION: Record<string, [string, string]> = {
  pending: ["Waiting for supplier", "amber"],
  confirmed: ["Confirmed by supplier", "green"],
  changed: ["Changed by supplier", "amber"],
  rejected: ["Rejected by supplier", "red"],
};

/** "Send to supplier" in the purchase order: WhatsApp, Telegram or e-mail (with confirmation link). */
export function SendToSupplier({ id, status, onSent }: { id: string; status: string; onSent: () => void }) {
  const [open, setOpen] = useState(false);
  const { notify, fail } = useToast();
  if (["received", "cancelled"].includes(status)) return null;
  const send = (channel?: string) =>
    api.post<{ sent: boolean; channel: string | null }>(`/api/purchase-orders/${id}/dispatch`, { channel }).then((r) => {
      setOpen(false);
      if (r.sent) notify(t("Sent via {channel}", { channel: t(CHANNEL_NAMES[r.channel!] ?? r.channel!) }));
      else fail(new Error(t("The supplier has no WhatsApp, Telegram or e-mail address.")));
      onSent();
    }).catch(fail);
  return (
    <span style={{ position: "relative" }}>
      <button className="btn" onClick={() => setOpen(!open)}>📤 {t("Send to supplier")}</button>
      {open && (
        <div className="panel" style={{ position: "absolute", right: 0, top: "110%", zIndex: 20, minWidth: "13rem", display: "flex", flexDirection: "column", gap: "0.3rem" }}>
          <button className="btn" onClick={() => send()}>{t("Automatic (supplier's channel)")}</button>
          {["whatsapp", "telegram", "email"].map((c) => <button key={c} className="btn" onClick={() => send(c)}>{CHANNEL_ICONS[c]} {t(CHANNEL_NAMES[c])}</button>)}
        </div>
      )}
    </span>
  );
}

/** Supplier's answer and the chat about this order. */
export function SupplierConfirmation({ id, lines }: { id: string; lines: any[] }) {
  const { data } = useApi<any>(`/api/purchase-orders/${id}/conversation`, [id]);
  const [showChat, setShowChat] = useState(false);
  if (!data?.confirmation) return null;
  const [label, color] = CONFIRMATION[data.confirmation] ?? [data.confirmation, ""];
  const problems = lines.filter((l) => l.availability && l.availability !== "ok");
  return (
    <div className="panel" style={{ marginBottom: "1rem", padding: "0.75rem" }}>
      <div className="row" style={{ flexWrap: "wrap", gap: "0.5rem" }}>
        <span className={`badge ${color}`}>{t(label)}</span>
        {data.sent_via && <span className="small muted">{CHANNEL_ICONS[data.sent_via]} {t(CHANNEL_NAMES[data.sent_via] ?? data.sent_via)}</span>}
        {data.confirmed_at && <span className="small muted">{dateTime(data.confirmed_at)}</span>}
        <div style={{ flex: 1 }} />
        {data.supplier_link && <a className="small" href={data.supplier_link} target="_blank" rel="noreferrer">{t("Supplier page")} ↗</a>}
        {data.conversation && <button className="btn small" onClick={() => setShowChat(!showChat)}>💬 {t("Chat")} ({data.conversation.messages.length})</button>}
      </div>
      {problems.length > 0 && (
        <ul className="small" style={{ margin: "0.5rem 0 0", paddingLeft: "1.2rem" }}>
          {problems.map((l) => <li key={l.id}>{l.name}: {l.availability === "out_of_stock" ? t("not available") : t("{n} instead of {m}", { n: l.confirmed_quantity, m: l.quantity })}</li>)}
        </ul>
      )}
      {data.supplier_note && <div className="small" style={{ marginTop: "0.4rem", whiteSpace: "pre-wrap" }}>📝 {data.supplier_note}</div>}
      {showChat && data.conversation && (
        <div className="thread-log" style={{ maxHeight: "18rem", padding: "0.5rem 0 0" }}>
          {data.conversation.messages.map((m: any) => (
            <div key={m.id} className={`msg ${m.direction} s-${m.sender}`}>{m.body}<span className="info">{fmtTime(m.created_at)}{m.direction === "out" && m.status !== "sent" ? ` · ${t(m.status)}` : ""}</span></div>
          ))}
        </div>
      )}
    </div>
  );
}
