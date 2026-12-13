import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useApi } from "../hooks";
import { Field, useToast } from "../components/ui";
import { t } from "../i18n";
import { Device, useSession } from "../session";

/** Assigns this browser/tablet to a location, register or kitchen station. */
export function DeviceSetup() {
  const { device, setDevice } = useSession();
  const [d, setD] = useState<Device>(device);
  const { data: locations } = useApi<any[]>("/api/locations");
  const { data: registers } = useApi<any[]>(d.locationId ? `/api/registers?location_id=${d.locationId}` : null, [d.locationId]);
  const { data: stations } = useApi<any[]>(d.locationId ? `/api/kitchen-stations?location_id=${d.locationId}` : null, [d.locationId]);
  const nav = useNavigate();
  const { notify } = useToast();

  return (
    <div style={{ maxWidth: 560 }}>
      <h1>{t("Device setup")}</h1>
      <div className="panel stack">
        <p className="muted">{t("Choose what this device is used for. The setting is stored on this device only.")}</p>
        <Field label={t("Location")}>
          <select value={d.locationId ?? ""} onChange={(e) => setD({ locationId: e.target.value || undefined })}>
            <option value="">—</option>
            {locations?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </Field>
        <Field label={t("Register")}>
          <select
            value={d.registerId ?? ""}
            onChange={(e) => {
              const r = registers?.find((x) => x.id === e.target.value);
              setD({ ...d, registerId: r?.id, mode: r?.mode });
            }}
          >
            <option value="">{t("None (kitchen display or back office only)")}</option>
            {registers?.map((r) => <option key={r.id} value={r.id}>{r.name} ({t(r.mode)})</option>)}
          </select>
        </Field>
        <Field label={t("Kitchen station (for kitchen display)")}>
          <select value={d.stationId ?? ""} onChange={(e) => setD({ ...d, stationId: e.target.value || undefined })}>
            <option value="">{t("All stations")}</option>
            {stations?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <div className="row">
          <button
            className="btn primary"
            onClick={() => {
              setDevice(d);
              notify(t("Saved"));
              nav(d.registerId ? "/pos" : d.stationId ? "/kds" : "/admin");
            }}
          >
            {t("Save")}
          </button>
        </div>
      </div>
    </div>
  );
}
