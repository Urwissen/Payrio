import { useState } from "react";
import { api } from "../../api";
import { Field, Modal, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { t } from "../../i18n";
import { dayLabel, usePlanningLocation } from "./shared";

type Channel = "instagram" | "facebook" | "tiktok" | "google";
interface Suggestion {
  key: string;
  date: string;
  time: string;
  topic: string;
  channels: Channel[];
  format: string;
  caption: string;
  hashtags: string[];
  image_idea: string;
  reason: string;
  product_id: string | null;
  simulated: boolean;
  planned: boolean;
}
interface Post {
  id: string;
  status: "draft" | "scheduled" | "published" | "failed" | "cancelled";
  scheduled_at: string | null;
  channels: Channel[];
  format: string;
  topic: string;
  caption: string;
  hashtags: string[];
  image_idea: string | null;
  image_url: string | null;
  reason: string | null;
  suggestion_key: string | null;
  results: { channel: Channel; ok: boolean; simulated?: boolean; manual?: boolean; error?: string }[];
}
type Draft = Partial<Post> & { caption: string };

const CH_ICON: Record<Channel, string> = { instagram: "📸", facebook: "👍", tiktok: "🎵", google: "🔍" };
const TOPIC_ICON: Record<string, string> = { event: "⭐", local_event: "🎟️", holiday: "📅", trend: "🔥", format: "🎬", quiet_day: "🌙", weather: "🌦️" };
const STATUS_BADGE = { draft: "", scheduled: "blue", published: "green", failed: "red", cancelled: "" } as const;

/** Social media planner: suggestions matching events, holidays and trends, plan, schedule, publish. */
export function SocialPage() {
  const { locationId, picker } = usePlanningLocation();
  const { data: s, reload: reloadS } = useApi<{ publishing: string | null; suggestions: Suggestion[] }>(locationId ? `/api/social/suggestions?location_id=${locationId}` : null);
  const { data: posts, reload: reloadP } = useApi<Post[]>(locationId ? `/api/social/posts?location_id=${locationId}` : null);
  const { fail, notify } = useToast();
  const [edit, setEdit] = useState<{ id?: string; draft: Draft } | null>(null);
  const reload = () => (reloadS(), reloadP());
  const take = (x: Suggestion) => setEdit({ draft: { suggestion_key: x.key, caption: x.caption, hashtags: x.hashtags, channels: x.channels, format: x.format, topic: x.topic, image_idea: x.image_idea, reason: x.reason, scheduled_at: `${x.date}T${x.time}` } });
  const publish = (p: Post) => api.post<Post>(`/api/social/posts/${p.id}/publish`).then((r) => (r.status === "published" ? notify(s?.publishing ? t("Published") : t("Published in demo mode (nothing was sent)")) : notify(r.results.find((x) => !x.ok)?.error ?? t("Failed")), reload())).catch(fail);
  const cancel = (p: Post) => api.del(`/api/social/posts/${p.id}`).then(reload).catch(fail);
  const upcoming = (posts ?? []).filter((p) => p.status !== "published");
  const done = (posts ?? []).filter((p) => p.status === "published");

  return (
    <div className="stack" style={{ gap: "0.9rem" }}>
      <div className="topbar" style={{ marginBottom: 0 }}>
        <h1 style={{ margin: 0 }}>📱 {t("Social media")}</h1>
        <div className="spacer" />
        {picker}
        <button className="btn primary" onClick={() => setEdit({ draft: { caption: "", hashtags: [], channels: ["instagram"], format: "post" } })}>+ {t("New post")}</button>
      </div>
      {!s?.publishing && <div className="insight info"><div className="detail">{t("Demo mode: posts are not sent. Connect Facebook and Instagram under Integrations → Social media to publish automatically.")}</div></div>}

      <div className="panel stack">
        <h3>{t("Plan")}</h3>
        {!upcoming.length && <p className="muted">{t("No posts planned yet. Take over a suggestion below.")}</p>}
        {upcoming.map((p) => (
          <div key={p.id} className="row" style={{ alignItems: "flex-start", gap: "0.6rem" }}>
            <div style={{ minWidth: "7rem" }} className="small">
              <strong>{p.scheduled_at ? `${dayLabel(p.scheduled_at.slice(0, 10))} ${p.scheduled_at.slice(11, 16)}` : t("No date")}</strong>
              <div><span className={`badge ${STATUS_BADGE[p.status]}`}>{t({ draft: "Draft", scheduled: "Scheduled", published: "Published", failed: "Failed", cancelled: "Cancelled" }[p.status])}</span></div>
            </div>
            <div style={{ flex: 1 }}>
              <div>{p.channels.map((c) => CH_ICON[c]).join(" ")} {p.caption}</div>
              <div className="small muted">{p.hashtags.join(" ")}</div>
              {p.results.filter((r) => !r.ok).map((r, i) => <div key={i} className="small" style={{ color: "var(--danger)" }}>{r.channel}: {r.error}</div>)}
            </div>
            <button className="btn" onClick={() => setEdit({ id: p.id, draft: p })}>{t("Edit")}</button>
            <button className="btn primary" onClick={() => publish(p)}>{t("Publish now")}</button>
            <button className="btn" onClick={() => cancel(p)}>✕</button>
          </div>
        ))}
      </div>

      <div className="panel stack">
        <h3>💡 {t("Suggestions")}</h3>
        <p className="small muted">{t("Based on your events, events nearby, holidays, weather, quiet days and current trends.")}</p>
        {s?.suggestions.filter((x) => !x.planned).map((x) => (
          <div key={x.key} className="row" style={{ alignItems: "flex-start", gap: "0.6rem" }}>
            <div style={{ minWidth: "7rem" }} className="small"><strong>{dayLabel(x.date)}</strong><div>{x.time} {x.channels.map((c) => CH_ICON[c]).join("")}</div></div>
            <div style={{ flex: 1 }}>
              <div>{TOPIC_ICON[x.topic] ?? "•"} {x.caption}</div>
              <div className="small muted">{x.hashtags.join(" ")}</div>
              <div className="small">🖼️ {x.image_idea}</div>
              <div className="small muted">{t("Why")}: {x.reason}{x.simulated ? ` · ${t("demo")}` : ""} · {t({ post: "Post", reel: "Reel", story: "Story", carousel: "Carousel" }[x.format] ?? "Post")}</div>
            </div>
            <button className="btn primary" onClick={() => take(x)}>{t("Take over")}</button>
          </div>
        ))}
        {s && !s.suggestions.some((x) => !x.planned) && <p className="muted">{t("All current suggestions are planned.")}</p>}
      </div>

      {done.length > 0 && (
        <div className="panel stack">
          <h3>{t("Published")}</h3>
          {done.slice(-8).reverse().map((p) => (
            <div key={p.id} className="small">{p.channels.map((c) => CH_ICON[c]).join(" ")} {p.caption.slice(0, 90)} {p.results.some((r) => r.simulated) && <span className="badge">{t("demo")}</span>} {p.results.some((r) => r.manual) && <span className="badge amber">{t("Post TikTok/Google manually")}</span>}</div>
          ))}
        </div>
      )}
      {edit && <PostEditor locationId={locationId} id={edit.id} draft={edit.draft} onClose={() => setEdit(null)} onSaved={() => (setEdit(null), reload())} />}
    </div>
  );
}

function PostEditor({ locationId, id, draft, onClose, onSaved }: { locationId: string; id?: string; draft: Draft; onClose: () => void; onSaved: () => void }) {
  const { fail } = useToast();
  const [d, setD] = useState<Draft>(draft);
  const channels = d.channels ?? ["instagram"];
  const toggle = (c: Channel) => setD({ ...d, channels: channels.includes(c) ? channels.filter((x) => x !== c) : [...channels, c] });
  const save = () => {
    const payload = { suggestion_key: d.suggestion_key ?? undefined, caption: d.caption, hashtags: d.hashtags ?? [], channels: channels.length ? channels : ["instagram"], format: d.format ?? "post", topic: d.topic, image_idea: d.image_idea ?? undefined, image_url: d.image_url || undefined, reason: d.reason ?? undefined, scheduled_at: d.scheduled_at || undefined };
    (id ? api.put(`/api/social/posts/${id}?location_id=${locationId}`, payload) : api.post(`/api/social/posts?location_id=${locationId}`, payload)).then(onSaved).catch(fail);
  };
  return (
    <Modal title={id ? t("Edit post") : t("New post")} onClose={onClose} footer={<button className="btn primary" disabled={!d.caption.trim()} onClick={save}>{t("Save")}</button>}>
      <div className="stack">
        <Field label={t("Caption")}><textarea rows={5} value={d.caption} onChange={(e) => setD({ ...d, caption: e.target.value })} /></Field>
        <Field label={t("Hashtags")}><input value={(d.hashtags ?? []).join(" ")} onChange={(e) => setD({ ...d, hashtags: e.target.value.split(/\s+/).filter(Boolean) })} /></Field>
        <div className="row">{(["instagram", "facebook", "tiktok", "google"] as const).map((c) => <label key={c} className="row small"><input type="checkbox" checked={channels.includes(c)} onChange={() => toggle(c)} /> {CH_ICON[c]} {c}</label>)}</div>
        <Field label={t("Format")}>
          <select value={d.format ?? "post"} onChange={(e) => setD({ ...d, format: e.target.value })}>
            {(["post", "reel", "story", "carousel"] as const).map((f) => <option key={f} value={f}>{t({ post: "Post", reel: "Reel", story: "Story", carousel: "Carousel" }[f])}</option>)}
          </select>
        </Field>
        <Field label={t("Publish at")}><input type="datetime-local" value={d.scheduled_at ?? ""} onChange={(e) => setD({ ...d, scheduled_at: e.target.value })} /></Field>
        <Field label={t("Image or video URL (needed for Instagram)")}><input value={d.image_url ?? ""} onChange={(e) => setD({ ...d, image_url: e.target.value })} placeholder="https://…" /></Field>
        {d.image_idea && <div className="small muted">🖼️ {t("Idea")}: {d.image_idea}</div>}
      </div>
    </Modal>
  );
}
