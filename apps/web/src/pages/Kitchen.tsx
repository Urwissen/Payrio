import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useApi, useNow, useRealtime } from "../hooks";
import { t } from "../i18n";
import { useSession } from "../session";
import { useToast } from "../components/ui";

/** Kitchen display system: tickets per station, colour coded by waiting time, bump/recall. */
export function KitchenDisplay() {
  const { device, logout } = useSession();
  const nav = useNavigate();
  const { fail } = useToast();
  const [station, setStation] = useState(device.stationId ?? "");
  const [showReady, setShowReady] = useState(false);
  const status = showReady ? "ready" : "new,in_progress";
  const { data: stations } = useApi<any[]>(device.locationId ? `/api/kitchen-stations?location_id=${device.locationId}` : "/api/kitchen-stations");
  const { data: tickets, reload } = useApi<any[]>(`/api/kitchen/tickets?status=${status}${station ? `&station_id=${station}` : ""}${device.locationId ? `&location_id=${device.locationId}` : ""}`, [station, status]);
  const now = useNow(5000);
  const audio = useRef<AudioContext | null>(null);
  const known = useRef(new Set<string>());

  useRealtime((e) => {
    if (e.type === "kitchen.ticket" || e.type === "order.updated") void reload();
  });

  // Beep for new tickets
  useEffect(() => {
    if (!tickets) return;
    const fresh = tickets.filter((x) => !known.current.has(x.id));
    if (known.current.size && fresh.length && !showReady) {
      try {
        audio.current ??= new AudioContext();
        const o = audio.current.createOscillator();
        o.connect(audio.current.destination);
        o.frequency.value = 880;
        o.start();
        o.stop(audio.current.currentTime + 0.2);
      } catch {
        /* audio not allowed */
      }
    }
    tickets.forEach((x) => known.current.add(x.id));
  }, [tickets, showReady]);

  const setStatus = (id: string, s: string) => api.post(`/api/kitchen/tickets/${id}/status`, { status: s }).then(reload).catch(fail);
  const bump = (lineId: string) => api.post(`/api/kitchen/lines/${lineId}/bump`).then(reload).catch(fail);

  // Item totals across open tickets ("all day" view)
  const allDay = new Map<string, number>();
  for (const tk of tickets ?? []) for (const i of tk.items) if (i.status !== "ready" && i.status !== "voided") allDay.set(i.name, (allDay.get(i.name) ?? 0) + i.quantity);

  return (
    <div className="kds">
      <div className="kds-bar">
        <strong>{t("Kitchen")}</strong>
        <select value={station} onChange={(e) => setStation(e.target.value)}>
          <option value="">{t("All stations")}</option>
          {stations?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <button className="btn" onClick={() => setShowReady(!showReady)}>{showReady ? t("Open tickets") : t("Recently ready")}</button>
        <div style={{ flex: 1, overflow: "hidden", whiteSpace: "nowrap", fontSize: "0.85rem", color: "#9ca3af" }}>
          {[...allDay.entries()].map(([n, q]) => `${q}× ${n}`).join("  ·  ")}
        </div>
        <button className="btn" onClick={() => nav("/pos")}>{t("POS")}</button>
        <button className="btn" onClick={() => { logout(); nav("/login"); }}>⏻</button>
      </div>
      <div className="kds-grid">
        {tickets?.map((tk) => {
          const minutes = Math.floor((now - new Date(tk.created_at).getTime()) / 60000);
          const cls = minutes >= 20 ? "late" : minutes >= 10 ? "warn" : "";
          return (
            <div key={tk.id} className={`ticket ${cls} ${tk.status}`}>
              <div className="ticket-head">
                <div>
                  <strong style={{ fontSize: "1.2rem" }}>{tk.table_name ? `${t("Table")} ${tk.table_name}` : `#${tk.order_number}`}</strong>
                  <div className="small" style={{ color: "#9ca3af" }}>
                    {tk.station_name} {tk.course ? `· ${t("Course")} ${tk.course}` : ""} · {tk.server_name ?? tk.source} {tk.order_type !== "dine_in" && `· ${t(tk.order_type)}`}
                  </div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <strong>{minutes}′</strong>
                  {tk.rush ? <div className="badge red">{t("RUSH")}</div> : null}
                </div>
              </div>
              <div className="ticket-items">
                {tk.items.map((i: any) => (
                  <div key={i.id} className={`ticket-item ${i.status === "ready" || i.status === "voided" ? "ready" : ""}`} onClick={() => bump(i.id)}>
                    <strong>{i.quantity}× {i.name}</strong> {i.seat ? <span className="small">(P{i.seat})</span> : null}
                    {i.status === "voided" && <span className="badge red"> {t("VOID")}</span>}
                    {i.modifiers?.length > 0 && <div className="mods">{i.modifiers.map((m: any) => m.name).join(", ")}</div>}
                    {i.note && <div className="mods">» {i.note}</div>}
                  </div>
                ))}
                {tk.order_note && <div className="small" style={{ color: "#fbbf24", marginTop: 6 }}>{tk.order_note}</div>}
              </div>
              <div className="ticket-actions">
                {tk.status === "new" && <button className="btn" onClick={() => setStatus(tk.id, "in_progress")}>{t("Start")}</button>}
                {tk.status !== "ready" && <button className="btn primary" onClick={() => setStatus(tk.id, "ready")}>{t("Ready")}</button>}
                {tk.status === "ready" && <button className="btn" onClick={() => setStatus(tk.id, "recalled")}>{t("Recall")}</button>}
                {tk.status === "ready" && <button className="btn primary" onClick={() => setStatus(tk.id, "served")}>{t("Served")}</button>}
              </div>
            </div>
          );
        })}
      </div>
      {tickets && !tickets.length && <div style={{ textAlign: "center", color: "#6b7280", padding: "4rem" }}>{t("No open tickets")}</div>}
    </div>
  );
}
