import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { Field, Modal, StatusBadge, useToast } from "../components/ui";
import { useApi, useRealtime } from "../hooks";
import { time, today } from "../format";
import { t } from "../i18n";
import { useSession } from "../session";
import { CHANNEL_ICONS, CHANNEL_NAMES } from "./channels/Inbox";

const STATUSES = ["booked", "confirmed", "arrived", "seated", "completed", "cancelled", "no_show", "waitlist"];

/** Reservation book with timeline per table, walk-ins and waitlist. */
export function Reservations() {
  const { device } = useSession();
  const nav = useNavigate();
  const { fail, notify } = useToast();
  const [day, setDay] = useState(today());
  const [locationId, setLocationId] = useState(device.locationId ?? "");
  const { data: locations } = useApi<any[]>("/api/locations");
  const loc = locationId || locations?.[0]?.id;
  const { data: list, reload } = useApi<any[]>(loc ? `/api/reservations?location_id=${loc}&from=${day}&to=${day}` : null, [day, loc]);
  const { data: floors } = useApi<any[]>(loc ? `/api/floor?location_id=${loc}` : null, [loc]);
  const [editing, setEditing] = useState<any | null>(null);
  useRealtime((e) => e.type === "reservation.updated" && void reload());
  const tables = floors?.flatMap((f) => f.tables) ?? [];
  const covers = (list ?? []).filter((r) => !["cancelled", "no_show"].includes(r.status)).reduce((a, r) => a + r.party_size, 0);

  const save = async () => {
    try {
      const body = { locationId: loc, name: editing.name, phone: editing.phone, email: editing.email, partySize: Number(editing.party_size), startsAt: new Date(`${day}T${editing.time}`).toISOString(), durationMinutes: Number(editing.duration_minutes ?? 120), tableIds: editing.table_ids?.length ? editing.table_ids : undefined, notes: editing.notes, status: editing.status, source: editing.source ?? "phone" };
      if (editing.id) await api.patch(`/api/reservations/${editing.id}`, body);
      else await api.post("/api/reservations", body);
      setEditing(null);
      notify(t("Saved"));
      void reload();
    } catch (e) {
      fail(e);
    }
  };

  const seat = async (r: any) => {
    try {
      await api.patch(`/api/reservations/${r.id}`, { status: "seated" });
      const o = await api.post("/api/orders", { tableId: r.table_ids[0] ?? null, guests: r.party_size, reservationId: r.id, customerId: r.customer_id, name: r.name, registerId: device.registerId, locationId: loc });
      nav(`/pos/order/${o.id}`);
    } catch (e) {
      fail(e);
    }
  };

  return (
    <div className="main">
      <div className="topbar">
        <button className="btn" onClick={() => nav(-1)}>← {t("Back")}</button>
        <h1 style={{ margin: 0 }}>{t("Reservations")}</h1>
        <select value={loc ?? ""} onChange={(e) => setLocationId(e.target.value)} style={{ width: "auto" }}>
          {locations?.filter((l) => l.kind !== "retail").map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
        <span className="muted">{list?.length ?? 0} {t("reservations")} · {covers} {t("covers")}</span>
        <div className="spacer" />
        <button className="btn" onClick={() => setEditing({ time: new Date().toTimeString().slice(0, 5), party_size: 2, status: "seated", source: "walk_in", name: t("Walk-in") })}>{t("Walk-in")}</button>
        <button className="btn primary" onClick={() => setEditing({ time: "19:00", party_size: 2, status: "booked" })}>+ {t("Reservation")}</button>
      </div>

      <div className="panel" style={{ overflowX: "auto", marginBottom: "1rem" }}>
        <Timeline tables={tables} reservations={list ?? []} day={day} onClick={setEditing} />
      </div>

      <div className="panel" style={{ padding: 0 }}>
        <table className="data">
          <thead><tr><th>{t("Time")}</th><th>{t("Name")}</th><th>{t("Guests")}</th><th>{t("Table")}</th><th>{t("Notes")}</th><th>{t("Status")}</th><th /></tr></thead>
          <tbody>
            {list?.map((r) => (
              <tr key={r.id} className="clickable" onClick={() => setEditing({ ...r, time: time(r.starts_at) })}>
                <td>{time(r.starts_at)}</td>
                <td><strong>{r.name}</strong><div className="small muted">{r.phone} {r.visit_count ? `· ${r.visit_count} ${t("visits")}` : ""}</div>{r.allergies && <div className="small error">⚠ {r.allergies}</div>}</td>
                <td>{r.party_size}</td>
                <td>{r.table_ids.map((id: string) => tables.find((x) => x.id === id)?.name).join(" + ") || <span className="error">{t("none")}</span>}</td>
                <td className="small">{r.notes}</td>
                <td><StatusBadge status={r.status} /> <span className="badge">{r.channel ? `${CHANNEL_ICONS[r.channel] ?? ""} ${t(CHANNEL_NAMES[r.channel] ?? r.channel)}` : t(r.source)}</span></td>
                <td className="nowrap" onClick={(e) => e.stopPropagation()}>
                  {["booked", "confirmed", "arrived"].includes(r.status) && <button className="btn success" onClick={() => seat(r)}>{t("Seat")}</button>}
                  {r.status === "booked" && <button className="btn" onClick={() => api.patch(`/api/reservations/${r.id}`, { status: "confirmed" }).then(reload)}>✓</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <Modal title={editing.id ? t("Edit reservation") : t("New reservation")} onClose={() => setEditing(null)} wide footer={<><button className="btn" onClick={() => setEditing(null)}>{t("Cancel")}</button><button className="btn primary" onClick={save}>{t("Save")}</button></>}>
          <div className="grid cols-3">
            <Field label={t("Name")}><input value={editing.name ?? ""} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></Field>
            <Field label={t("Phone")}><input value={editing.phone ?? ""} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} /></Field>
            <Field label={t("E-mail")}><input value={editing.email ?? ""} onChange={(e) => setEditing({ ...editing, email: e.target.value })} /></Field>
            <Field label={t("Time")}><input type="time" value={editing.time} onChange={(e) => setEditing({ ...editing, time: e.target.value })} /></Field>
            <Field label={t("Guests")}><input type="number" min={1} value={editing.party_size} onChange={(e) => setEditing({ ...editing, party_size: e.target.value })} /></Field>
            <Field label={t("Duration (min)")}><input type="number" value={editing.duration_minutes ?? 120} onChange={(e) => setEditing({ ...editing, duration_minutes: e.target.value })} /></Field>
            <Field label={t("Status")}>
              <select value={editing.status} onChange={(e) => setEditing({ ...editing, status: e.target.value })}>{STATUSES.map((s) => <option key={s} value={s}>{t(s)}</option>)}</select>
            </Field>
            <Field label={t("Tables (empty = automatic)")}>
              <select multiple value={editing.table_ids ?? []} onChange={(e) => setEditing({ ...editing, table_ids: [...e.target.selectedOptions].map((o) => o.value) })} style={{ height: 90 }}>
                {tables.map((tb) => <option key={tb.id} value={tb.id}>{tb.name} ({tb.seats})</option>)}
              </select>
            </Field>
            <Field label={t("Notes")}><textarea value={editing.notes ?? ""} onChange={(e) => setEditing({ ...editing, notes: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Timeline({ tables, reservations, day, onClick }: { tables: any[]; reservations: any[]; day: string; onClick: (r: any) => void }) {
  const startHour = 11, endHour = 24, pxPerHour = 80;
  const dayStart = new Date(`${day}T${String(startHour).padStart(2, "0")}:00`).getTime();
  return (
    <div style={{ minWidth: (endHour - startHour) * pxPerHour + 80 }}>
      <div style={{ display: "flex", marginLeft: 80 }}>
        {Array.from({ length: endHour - startHour }, (_, i) => <div key={i} className="small muted" style={{ width: pxPerHour }}>{startHour + i}:00</div>)}
      </div>
      {tables.map((tb) => (
        <div key={tb.id} style={{ display: "flex", alignItems: "center", height: 30, borderTop: "1px solid var(--line)" }}>
          <div style={{ width: 80 }} className="small"><strong>{tb.name}</strong> <span className="muted">({tb.seats})</span></div>
          <div style={{ position: "relative", flex: 1, height: 26 }}>
            {reservations.filter((r) => r.table_ids.includes(tb.id) && !["cancelled", "no_show"].includes(r.status)).map((r) => {
              const left = ((new Date(r.starts_at).getTime() - dayStart) / 3_600_000) * pxPerHour;
              return (
                <div key={r.id} onClick={() => onClick({ ...r, time: time(r.starts_at) })} title={r.name} style={{ position: "absolute", left, width: (r.duration_minutes / 60) * pxPerHour - 2, top: 2, bottom: 2, background: r.status === "seated" ? "#bfdbfe" : "#e9d5ff", borderRadius: 6, fontSize: 12, padding: "2px 6px", overflow: "hidden", whiteSpace: "nowrap", cursor: "pointer" }}>
                  {r.name} · {r.party_size}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
