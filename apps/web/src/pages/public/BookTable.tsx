import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../../api";
import { Field, useToast } from "../../components/ui";
import { date as fmtDate, time as fmtTime, today } from "../../format";
import { t } from "../../i18n";
import { LanguagePicker } from "../../components/LanguagePicker";

/** Online table booking: pick party size, day and a free time slot. Tables are assigned automatically. */
export function BookTable() {
  const { locationId } = useParams();
  const [location, setLocation] = useState<any>(null);
  const [party, setParty] = useState(2);
  const [day, setDay] = useState(today());
  const [slots, setSlots] = useState<{ time: string; available: boolean }[] | null>(null);
  const [slot, setSlot] = useState("");
  const [form, setForm] = useState({ name: "", phone: "", email: "", notes: "" });
  const [done, setDone] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const { fail } = useToast();

  useEffect(() => {
    api.get<any[]>("/api/public/locations").then((l) => setLocation(l.find((x) => x.id === locationId) ?? null)).catch(fail);
  }, [locationId]);
  useEffect(() => {
    setSlot("");
    setSlots(null);
    api.get<any[]>(`/api/public/locations/${locationId}/availability?date=${day}&party_size=${party}`).then(setSlots).catch(fail);
  }, [locationId, day, party]);

  const submit = async () => {
    setBusy(true);
    try {
      setDone(await api.post(`/api/public/locations/${locationId}/reservations`, { name: form.name, phone: form.phone, email: form.email || undefined, notes: form.notes || undefined, partySize: party, date: day, time: slot }));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  if (done)
    return (
      <div className="guest">
        <h1>{t("Your table is booked!")}</h1>
        <div className="panel">
          <p>{t("{n} people on {date} at {time}", { n: done.partySize, date: fmtDate(done.startsAt), time: fmtTime(done.startsAt) })}</p>
          <p className="muted">{location?.name} · {location?.phone}</p>
        </div>
      </div>
    );

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  return (
    <div className="guest">
      <div className="guest-header row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <h1 style={{ margin: 0 }}>{t("Book a table")}</h1>
          <div className="muted">{location?.name}</div>
        </div>
        <LanguagePicker variant="buttons" />
      </div>
      <div className="panel stack">
        <div className="grid cols-2">
          <Field label={t("Guests")}>
            <select value={party} onChange={(e) => setParty(Number(e.target.value))}>{Array.from({ length: 12 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}</select>
          </Field>
          <Field label={t("Date")}><input type="date" min={today()} value={day} onChange={(e) => setDay(e.target.value)} /></Field>
        </div>
        <div>
          <h3>{t("Time")}</h3>
          {!slots ? <p>{t("Loading…")}</p> : slots.some((s) => s.available) ? (
            <div className="row" style={{ flexWrap: "wrap" }}>
              {slots.filter((s) => s.available).map((s) => <button key={s.time} className={`btn ${slot === s.time ? "primary" : ""}`} onClick={() => setSlot(s.time)}>{s.time}</button>)}
            </div>
          ) : <p className="muted">{t("Unfortunately there are no free tables on this day. Please choose another day or call us.")}</p>}
        </div>
        {slot && (
          <>
            <div className="grid cols-2">
              <Field label={t("Name")}><input value={form.name} onChange={set("name")} /></Field>
              <Field label={t("Phone")}><input type="tel" value={form.phone} onChange={set("phone")} /></Field>
              <Field label={t("E-mail")}><input type="email" value={form.email} onChange={set("email")} /></Field>
            </div>
            <Field label={t("Notes (allergies, occasion, high chair …)")}><textarea value={form.notes} onChange={set("notes")} /></Field>
            <button className="btn primary big" disabled={busy || !form.name || form.phone.length < 5} onClick={submit}>{t("Book now")}</button>
          </>
        )}
      </div>
    </div>
  );
}
