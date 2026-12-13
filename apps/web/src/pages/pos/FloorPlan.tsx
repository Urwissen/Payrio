import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useApi, useNow, useRealtime } from "../../hooks";
import { minutesSince, money, time } from "../../format";
import { t } from "../../i18n";
import { useSession } from "../../session";
import { useToast } from "../../components/ui";

/** Hospitality home: live table plan with status, timers and waiter calls. */
export function FloorPlan() {
  const { device, employee, logout } = useSession();
  const nav = useNavigate();
  const { notify } = useToast();
  const { data: floors, reload } = useApi<any[]>(`/api/floor?location_id=${device.locationId}`);
  const [floorId, setFloorId] = useState<string | null>(null);
  const now = useNow(30_000);
  useRealtime((e) => {
    if (["order.updated", "kitchen.ready", "reservation.updated"].includes(e.type)) void reload();
    if (e.type === "kitchen.ready") notify(t("Food is ready for pickup"));
    if (e.type === "table.call_waiter") notify(`🔔 ${t("Table")} ${e.tableName}: ${t(String(e.reason))}`);
  });
  const floor = floors?.find((f) => f.id === floorId) ?? floors?.[0];

  return (
    <div style={{ minHeight: "100vh" }}>
      <div className="pos-bar">
        <strong>Payrio</strong>
        {floors?.map((f) => (
          <button key={f.id} className={`btn ${floor?.id === f.id ? "accent" : ""}`} onClick={() => setFloorId(f.id)}>
            {f.name}
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <button className="btn" onClick={() => nav("/pos/quick")}>⚡ {t("Quick sale")}</button>
        <button className="btn" onClick={() => nav("/pos/orders")}>{t("Orders")}</button>
        <button className="btn" onClick={() => nav("/reservations")}>{t("Reservations")}</button>
        <button className="btn" onClick={() => nav("/pos/more")}>☰</button>
        <span className="small">{employee?.first_name}</span>
        <button className="btn" onClick={() => { logout(); nav("/login"); }}>⏻</button>
      </div>
      <div style={{ padding: "1rem" }}>
        <div className="row small" style={{ marginBottom: "0.5rem" }}>
          <span className="badge green">{t("free")}</span>
          <span className="badge blue">{t("occupied")}</span>
          <span className="badge amber">{t("ready")}</span>
          <span className="badge" style={{ background: "#fae8ff" }}>{t("reserved")}</span>
        </div>
        <div className="floor">
          <div className="floor-canvas" style={{ width: floor?.width ?? 1000, height: floor?.height ?? 700 }}>
            {floor?.tables.map((tb: any) => {
              const o = tb.orders[0];
              return (
                <div
                  key={tb.id}
                  className={`table-shape ${tb.shape === "round" ? "round" : ""} ${tb.status}`}
                  style={{ left: tb.x, top: tb.y, width: tb.w, height: tb.h, transform: `rotate(${tb.rotation}deg)` }}
                  onClick={() => (o ? nav(`/pos/order/${o.id}`) : nav(`/pos/new?table=${tb.id}&guests=${tb.reservation?.party_size ?? tb.seats}`))}
                >
                  <span>{tb.name}</span>
                  {o && <span className="meta">{money(o.total)} · {minutesSince(o.opened_at, now)}′</span>}
                  {o && <span className="meta">👥 {o.guests} · {o.employee_name}</span>}
                  {!o && tb.reservation && <span className="meta">{time(tb.reservation.starts_at)} {tb.reservation.name}</span>}
                  {!o && !tb.reservation && <span className="meta">{tb.seats} {t("seats")}</span>}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
