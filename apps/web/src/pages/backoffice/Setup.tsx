import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { api, download } from "../../api";
import { CrudPage } from "../../components/CrudPage";
import { Field, Modal, StatusBadge, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { dateTime, money, today } from "../../format";
import { t } from "../../i18n";
import { LANGUAGE_NAMES, LANGUAGES } from "@payrio/core";

export function Locations() {
  return (
    <CrudPage
      title={t("Locations")}
      path="locations"
      search={false}
      fields={[
        { key: "name", label: t("Name"), required: true, list: true },
        { key: "kind", label: t("Type"), type: "select", required: true, list: true, options: [{ value: "hospitality", label: t("hospitality") }, { value: "retail", label: t("retail") }, { value: "hybrid", label: t("hybrid") }] },
        { key: "street", label: t("Street"), list: true },
        { key: "zip", label: t("ZIP") },
        { key: "city", label: t("City"), list: true },
        { key: "phone", label: t("Phone") },
        { key: "email", label: t("E-mail") },
        { key: "tax_number", label: t("Tax number") },
        { key: "vat_id", label: t("VAT ID") },
        { key: "service_charge_percent", label: t("Service charge % (dine-in)"), type: "number" },
        { key: "timezone", label: t("Time zone") },
        { key: "country", label: t("Country") },
        { key: "language", label: t("Receipt language (empty = default)"), type: "select", list: true, options: LANGUAGES.map((l) => ({ value: l, label: LANGUAGE_NAMES[l] })) },
      ]}
      defaults={{ kind: "hospitality", country: "DEU", timezone: "Europe/Berlin" }}
    />
  );
}

export function Registers() {
  return (
    <div className="stack">
      <CrudPage
        title={t("Registers")}
        path="registers"
        search={false}
        fields={[
          { key: "name", label: t("Name"), required: true, list: true },
          { key: "location_id", label: t("Location"), type: "select", source: ["/api/locations", "name"], required: true, list: true },
          { key: "serial", label: t("Serial number (cash register ID)"), required: true, list: true },
          { key: "mode", label: t("Mode"), type: "select", required: true, list: true, options: [{ value: "hospitality", label: t("hospitality") }, { value: "quick_service", label: t("quick_service") }, { value: "retail", label: t("retail") }] },
          { key: "receipt_printer_id", label: t("Receipt printer"), type: "select", source: ["/api/printers", "name"] },
          { key: "tse_client_id", label: t("TSE client ID") },
          { key: "training_mode", label: t("Training mode"), type: "bool", list: true },
        ]}
        defaults={{ mode: "hospitality" }}
      />
      <TerminalSettings />
    </div>
  );
}

function TerminalSettings() {
  const { data: registers } = useApi<any[]>("/api/registers");
  const { data: settings, reload } = useApi<any>("/api/settings");
  const [cfg, setCfg] = useState<Record<string, any>>({});
  const { notify, fail } = useToast();
  useEffect(() => setCfg(settings?.terminals ?? {}), [settings]);
  return (
    <div className="panel">
      <h2>{t("Card terminals")}</h2>
      <table className="data">
        <thead><tr><th>{t("Register")}</th><th>{t("Type")}</th><th>{t("Host")}</th><th>{t("Port")}</th><th>{t("Password")}</th><th>{t("Reader ID")}</th></tr></thead>
        <tbody>
          {registers?.map((r) => {
            const c = cfg[r.id] ?? { type: "simulator" };
            const set = (k: string, v: unknown) => setCfg({ ...cfg, [r.id]: { ...c, [k]: v } });
            return (
              <tr key={r.id}>
                <td>{r.name}</td>
                <td><select value={c.type} onChange={(e) => set("type", e.target.value)}><option value="simulator">{t("Simulator")}</option><option value="external">{t("External (standalone)")}</option><option value="zvt">ZVT (TCP)</option><option value="sumup">SumUp Solo (Cloud)</option><option value="stripe">Stripe Terminal</option></select></td>
                <td><input value={c.host ?? ""} onChange={(e) => set("host", e.target.value)} disabled={c.type !== "zvt"} /></td>
                <td><input value={c.port ?? 20007} onChange={(e) => set("port", Number(e.target.value))} disabled={c.type !== "zvt"} style={{ width: 90 }} /></td>
                <td><input value={c.password ?? "000000"} onChange={(e) => set("password", e.target.value)} disabled={c.type !== "zvt"} style={{ width: 90 }} /></td>
                <td><input value={c.readerId ?? ""} onChange={(e) => set("readerId", e.target.value)} disabled={c.type !== "sumup" && c.type !== "stripe"} placeholder={c.type === "stripe" ? "tmr_…" : ""} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="small muted">{t("Bar tabs pre-authorise the card on ZVT, Stripe Terminal and the simulator. SumUp needs the API key and merchant code under Integrations.")}</p>
      <button className="btn primary" style={{ marginTop: "0.5rem" }} onClick={() => api.put("/api/settings/terminals", cfg).then(() => { notify(t("Saved")); void reload(); }).catch(fail)}>{t("Save")}</button>
    </div>
  );
}

export function Printers() {
  return (
    <div className="stack">
      <CrudPage
        title={t("Printers")}
        path="printers"
        search={false}
        fields={[
          { key: "name", label: t("Name"), required: true, list: true },
          { key: "location_id", label: t("Location"), type: "select", source: ["/api/locations", "name"], required: true, list: true },
          { key: "kind", label: t("Type"), type: "select", required: true, list: true, options: ["receipt", "kitchen", "bar", "label"].map((v) => ({ value: v, label: t(v) })) },
          { key: "host", label: t("IP address"), list: true },
          { key: "port", label: t("Port"), type: "number" },
          { key: "width", label: t("Characters per line"), type: "number" },
        ]}
        defaults={{ kind: "receipt", port: 9100, width: 42 }}
      />
      <CrudPage
        title={t("Kitchen stations")}
        path="kitchen-stations"
        search={false}
        fields={[
          { key: "name", label: t("Name"), required: true, list: true },
          { key: "location_id", label: t("Location"), type: "select", source: ["/api/locations", "name"], required: true, list: true },
          { key: "printer_id", label: t("Printer"), type: "select", source: ["/api/printers", "name"], list: true },
          { key: "has_display", label: t("Kitchen display"), type: "bool", list: true },
          { key: "color", label: t("Colour") },
          { key: "sort", label: t("Sort order"), type: "number" },
        ]}
        defaults={{ has_display: true }}
      />
      <PrintQueue />
    </div>
  );
}

function PrintQueue() {
  const { data, reload } = useApi<any[]>("/api/print-jobs?status=queued");
  const [preview, setPreview] = useState<any | null>(null);
  return (
    <div className="panel">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2 style={{ margin: 0 }}>{t("Print queue")}</h2>
        <button className="btn" onClick={reload}>↻</button>
      </div>
      <p className="small muted">{t("Jobs are sent directly to network printers (PAYRIO_DIRECT_PRINT=1) or picked up by the local print agent.")}</p>
      <table className="data"><tbody>{data?.slice(0, 20).map((j) => <tr key={j.id} className="clickable" onClick={() => setPreview(j)}><td>{dateTime(j.created_at)}</td><td>{t(j.kind)}</td><td className="small">{j.text_preview?.split("\n")[0]}</td><td><StatusBadge status={j.status} /></td></tr>)}</tbody></table>
      {preview && <Modal title={t("Preview")} onClose={() => setPreview(null)}><pre style={{ fontSize: 12 }}>{preview.text_preview}</pre></Modal>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Floor plan editor
// ---------------------------------------------------------------------------

export function FloorEditor() {
  const { data: locations } = useApi<any[]>("/api/locations");
  const [loc, setLoc] = useState("");
  const locationId = loc || locations?.find((l) => l.kind !== "retail")?.id;
  const { data: floors, reload: reloadFloors } = useApi<any[]>(locationId ? `/api/floors?location_id=${locationId}` : null, [locationId]);
  const [floorId, setFloorId] = useState("");
  const floor = floors?.find((f) => f.id === floorId) ?? floors?.[0];
  const { data: tables, setData: setTables, reload } = useApi<any[]>(floor ? `/api/tables?floor_id=${floor.id}` : null, [floor?.id]);
  const [selected, setSelected] = useState<any | null>(null);
  const [qr, setQr] = useState<any | null>(null);
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const { fail, notify } = useToast();

  const move = (e: React.MouseEvent) => {
    if (!drag.current || !tables) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = Math.max(0, Math.round((e.clientX - rect.left - drag.current.dx) / 10) * 10);
    const y = Math.max(0, Math.round((e.clientY - rect.top - drag.current.dy) / 10) * 10);
    setTables(tables.map((tb) => (tb.id === drag.current!.id ? { ...tb, x, y } : tb)));
  };
  const drop = () => {
    if (!drag.current || !tables) return;
    const tb = tables.find((x) => x.id === drag.current!.id);
    drag.current = null;
    if (tb) api.patch(`/api/tables/${tb.id}`, { x: tb.x, y: tb.y }).catch(fail);
  };
  const addTable = () => floor && api.post("/api/tables", { floor_id: floor.id, name: String((tables?.length ?? 0) + 1), seats: 4, x: 20, y: 20 }).then(reload).catch(fail);
  const addFloor = () => {
    const name = prompt(t("Name of the room"));
    if (name && locationId) api.post("/api/floors", { location_id: locationId, name }).then(reloadFloors).catch(fail);
  };

  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Floor plan")}</h1>
        <select value={locationId ?? ""} onChange={(e) => setLoc(e.target.value)} style={{ width: "auto" }}>{locations?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
        {floors?.map((f) => <button key={f.id} className={`btn ${floor?.id === f.id ? "primary" : ""}`} onClick={() => setFloorId(f.id)}>{f.name}</button>)}
        <button className="btn" onClick={addFloor}>+ {t("Room")}</button>
        <div className="spacer" />
        <button className="btn primary" onClick={addTable}>+ {t("Table")}</button>
      </div>
      <p className="small muted">{t("Drag tables to arrange them. Click a table to edit it or print its QR code for ordering at the table.")}</p>
      <div className="floor">
        <div className="floor-canvas" style={{ width: floor?.width ?? 1000, height: floor?.height ?? 700 }} onMouseMove={move} onMouseUp={drop} onMouseLeave={drop}>
          {tables?.map((tb) => (
            <div
              key={tb.id}
              className={`table-shape free ${tb.shape === "round" ? "round" : ""}`}
              style={{ left: tb.x, top: tb.y, width: tb.w, height: tb.h, transform: `rotate(${tb.rotation}deg)`, cursor: "move" }}
              onMouseDown={(e) => {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                drag.current = { id: tb.id, dx: e.clientX - r.left, dy: e.clientY - r.top };
              }}
              onDoubleClick={() => setSelected(tb)}
              onClick={(e) => e.detail === 1 && setTimeout(() => !drag.current && setSelected(tb), 0)}
            >
              {tb.name}
              <span className="meta">{tb.seats} {t("seats")}</span>
            </div>
          ))}
        </div>
      </div>
      {selected && (
        <Modal
          title={`${t("Table")} ${selected.name}`}
          onClose={() => setSelected(null)}
          footer={
            <>
              <button className="btn danger" onClick={() => api.del(`/api/tables/${selected.id}`).then(() => { setSelected(null); void reload(); }).catch(fail)}>{t("Delete")}</button>
              <button className="btn" onClick={() => setQr(selected)}>QR</button>
              <button className="btn primary" onClick={() => api.patch(`/api/tables/${selected.id}`, { name: selected.name, seats: Number(selected.seats), shape: selected.shape, w: Number(selected.w), h: Number(selected.h), rotation: Number(selected.rotation), reservable: selected.reservable }).then(() => { notify(t("Saved")); setSelected(null); void reload(); }).catch(fail)}>{t("Save")}</button>
            </>
          }
        >
          <div className="grid cols-3">
            <Field label={t("Name")}><input value={selected.name} onChange={(e) => setSelected({ ...selected, name: e.target.value })} /></Field>
            <Field label={t("Seats")}><input type="number" value={selected.seats} onChange={(e) => setSelected({ ...selected, seats: e.target.value })} /></Field>
            <Field label={t("Shape")}><select value={selected.shape} onChange={(e) => setSelected({ ...selected, shape: e.target.value })}>{["square", "round", "rect", "bar"].map((s) => <option key={s} value={s}>{t(s)}</option>)}</select></Field>
            <Field label={t("Width")}><input type="number" value={selected.w} onChange={(e) => setSelected({ ...selected, w: e.target.value })} /></Field>
            <Field label={t("Height")}><input type="number" value={selected.h} onChange={(e) => setSelected({ ...selected, h: e.target.value })} /></Field>
            <Field label={t("Rotation")}><input type="number" value={selected.rotation} onChange={(e) => setSelected({ ...selected, rotation: e.target.value })} /></Field>
            <label className="check"><input type="checkbox" checked={selected.reservable} onChange={(e) => setSelected({ ...selected, reservable: e.target.checked })} /> {t("Reservable")}</label>
          </div>
        </Modal>
      )}
      {qr && <QrDialog table={qr} onClose={() => setQr(null)} />}
    </div>
  );
}

function QrDialog({ table, onClose }: { table: any; onClose: () => void }) {
  const [src, setSrc] = useState("");
  const url = `${location.origin}/t/${table.qr_token}`;
  useEffect(() => void QRCode.toDataURL(url, { width: 320, margin: 1 }).then(setSrc), [url]);
  return (
    <Modal title={`QR ${t("Table")} ${table.name}`} onClose={onClose} footer={<button className="btn primary" onClick={() => window.print()}>🖨 {t("Print")}</button>}>
      <div style={{ textAlign: "center" }}>
        {src && <img src={src} alt="QR" />}
        <p><strong>{t("Scan to order")}</strong></p>
        <p className="small muted">{url}</p>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Fiscal
// ---------------------------------------------------------------------------

export function Fiscal() {
  const { data: status, reload } = useApi<any>("/api/fiscal/status");
  const { data: closings } = useApi<any[]>("/api/closings");
  const [from, setFrom] = useState(new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(today());
  const [provider, setProvider] = useState<"software" | "fiskaly">("software");
  const [fiskaly, setFiskaly] = useState({ apiKey: "", apiSecret: "", tssId: "" });
  const { fail, notify } = useToast();
  useEffect(() => {
    if (status) setProvider(status.settings.provider);
  }, [status]);
  return (
    <div className="stack">
      <h1>{t("Fiscal (KassenSichV)")}</h1>
      <div className="grid cols-2">
        <div className="panel stack">
          <h2>{t("Technical security device (TSE)")}</h2>
          {status?.info?.certified === false && <div className="badge red">{t("Software TSE: not certified, for testing and training only")}</div>}
          {status?.info?.error && <div className="error">{status.info.error}</div>}
          {status?.info?.serialNumber && <div className="small">{t("Serial number")}: <code style={{ wordBreak: "break-all" }}>{status.info.serialNumber}</code></div>}
          {status?.info?.signatureAlgorithm && <div className="small">{t("Algorithm")}: {status.info.signatureAlgorithm}</div>}
          <div className="small">{t("Failed fiscal transactions")}: <strong className={status?.failedTransactions ? "error" : ""}>{status?.failedTransactions ?? 0}</strong></div>
          <Field label={t("Provider")}>
            <select value={provider} onChange={(e) => setProvider(e.target.value as never)}>
              <option value="software">{t("Software TSE (test/training)")}</option>
              <option value="fiskaly">fiskaly SIGN DE ({t("certified cloud TSE")})</option>
            </select>
          </Field>
          {provider === "fiskaly" && (
            <div className="grid cols-3">
              <Field label="API key"><input value={fiskaly.apiKey} onChange={(e) => setFiskaly({ ...fiskaly, apiKey: e.target.value })} /></Field>
              <Field label="API secret"><input type="password" value={fiskaly.apiSecret} onChange={(e) => setFiskaly({ ...fiskaly, apiSecret: e.target.value })} /></Field>
              <Field label="TSS ID"><input value={fiskaly.tssId} onChange={(e) => setFiskaly({ ...fiskaly, tssId: e.target.value })} /></Field>
            </div>
          )}
          <button className="btn primary" onClick={() => api.put("/api/fiscal/settings", { provider, fiskaly: provider === "fiskaly" ? fiskaly : undefined }).then(() => { notify(t("Saved")); void reload(); }).catch(fail)}>{t("Save")}</button>
        </div>
        <div className="panel stack">
          <h2>{t("DSFinV-K export")}</h2>
          <p className="small muted">{t("Export for tax audits (Kassen-Nachschau, Betriebsprüfung). Contains all closings in the period.")}</p>
          <div className="row">
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <button className="btn primary" onClick={() => download(`/api/fiscal/dsfinvk?from=${from}&to=${to}`, `dsfinvk_${from}_${to}.zip`).catch(fail)}>⬇ {t("Download DSFinV-K (ZIP)")}</button>
          <button className="btn" onClick={() => download("/api/fiscal/tse-export", "tse-export.tar").catch(fail)}>⬇ {t("TSE TAR export")}</button>
        </div>
      </div>
      <div className="panel" style={{ padding: 0 }}>
        <h2 style={{ padding: "1rem 1rem 0" }}>{t("Closings (Z reports)")}</h2>
        <table className="data">
          <thead><tr><th>Z</th><th>{t("Register")}</th><th>{t("Business day")}</th><th>{t("Created")}</th><th className="right">{t("Sales")}</th><th className="right">{t("Expected cash")}</th><th className="right">{t("Counted")}</th><th className="right">{t("Difference")}</th></tr></thead>
          <tbody>{closings?.map((c) => <tr key={c.id}><td>{c.z_number}</td><td>{c.register_name}</td><td>{c.business_day}</td><td>{dateTime(c.created_at)}</td><td className="right">{money(c.totals.grossSales)}</td><td className="right">{money(c.expected_cash)}</td><td className="right">{money(c.counted_cash)}</td><td className={`right ${c.difference ? "error" : ""}`}>{money(c.difference)}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function Settings() {
  const { data, reload } = useApi<any>("/api/settings");
  const { data: loyalty, reload: reloadLoyalty } = useApi<any>("/api/loyalty/config");
  const [company, setCompany] = useState<any>({});
  const [online, setOnline] = useState<any>({});
  const [resv, setResv] = useState<any>({});
  const [loy, setLoy] = useState<any>(null);
  const { notify, fail } = useToast();
  useEffect(() => {
    if (!data) return;
    setCompany(data.company ?? {});
    setOnline(data.online_ordering ?? {});
    setResv(data.reservations ?? {});
  }, [data]);
  useEffect(() => setLoy(loyalty), [loyalty]);
  const save = (key: string, value: unknown) => api.put(`/api/settings/${key}`, value).then(() => { notify(t("Saved")); void reload(); }).catch(fail);
  const text = (obj: any, set: (v: any) => void, key: string, label: string) => <Field label={label}><input value={obj[key] ?? ""} onChange={(e) => set({ ...obj, [key]: e.target.value })} /></Field>;
  return (
    <div className="stack">
      <h1>{t("Settings")}</h1>
      <div className="panel stack">
        <h2>{t("Company & receipt")}</h2>
        <div className="grid cols-3">
          {text(company, setCompany, "name", t("Company name"))}
          {text(company, setCompany, "street", t("Street"))}
          {text(company, setCompany, "zip", t("ZIP"))}
          {text(company, setCompany, "city", t("City"))}
          {text(company, setCompany, "taxNumber", t("Tax number"))}
          {text(company, setCompany, "vatId", t("VAT ID"))}
        </div>
        <Field label={t("Receipt footer (one line each)")}><textarea value={(company.footer ?? []).join("\n")} onChange={(e) => setCompany({ ...company, footer: e.target.value.split("\n") })} /></Field>
        <button className="btn primary" onClick={() => save("company", company)}>{t("Save")}</button>
      </div>
      <div className="grid cols-2">
        <div className="panel stack">
          <h2>{t("QR & online ordering")}</h2>
          <label className="check"><input type="checkbox" checked={online.autoSend !== false} onChange={(e) => setOnline({ ...online, autoSend: e.target.checked })} /> {t("Send QR orders to the kitchen automatically")}</label>
          <p className="small muted">{t("Online shop link")}: <code>{location.origin}/shop/&lt;location-id&gt;</code> · {t("Booking link")}: <code>{location.origin}/book/&lt;location-id&gt;</code></p>
          <button className="btn primary" onClick={() => save("online_ordering", online)}>{t("Save")}</button>
        </div>
        <div className="panel stack">
          <h2>{t("Online reservations")}</h2>
          <div className="grid cols-2">
            {text(resv, setResv, "from", t("First slot (HH:MM)"))}
            {text(resv, setResv, "to", t("Last slot (HH:MM)"))}
            <Field label={t("Slot length (min)")}><input type="number" value={resv.slotMinutes ?? 30} onChange={(e) => setResv({ ...resv, slotMinutes: Number(e.target.value) })} /></Field>
            <Field label={t("Default duration (min)")}><input type="number" value={resv.durationMinutes ?? 120} onChange={(e) => setResv({ ...resv, durationMinutes: Number(e.target.value) })} /></Field>
            <Field label={t("Max. party size online")}><input type="number" value={resv.maxPartySize ?? 12} onChange={(e) => setResv({ ...resv, maxPartySize: Number(e.target.value) })} /></Field>
          </div>
          <button className="btn primary" onClick={() => save("reservations", resv)}>{t("Save")}</button>
        </div>
      </div>
      {loy && (
        <div className="panel stack">
          <h2>{t("Loyalty program")}</h2>
          <label className="check"><input type="checkbox" checked={loy.enabled} onChange={(e) => setLoy({ ...loy, enabled: e.target.checked })} /> {t("Enabled")}</label>
          <div className="grid cols-3">
            <Field label={t("Points per euro")}><input type="number" step="any" value={loy.pointsPerEuro} onChange={(e) => setLoy({ ...loy, pointsPerEuro: Number(e.target.value) })} /></Field>
            <Field label={t("Value per point (cents)")}><input type="number" value={loy.pointValue} onChange={(e) => setLoy({ ...loy, pointValue: Number(e.target.value) })} /></Field>
            <Field label={t("Minimum points to redeem")}><input type="number" value={loy.minRedeem} onChange={(e) => setLoy({ ...loy, minRedeem: Number(e.target.value) })} /></Field>
          </div>
          <table className="data">
            <thead><tr><th>{t("Tier")}</th><th>{t("From revenue")}</th><th>{t("Points multiplier")}</th><th>{t("Discount %")}</th></tr></thead>
            <tbody>
              {loy.tiers.map((tier: any, i: number) => {
                const set = (k: string, v: unknown) => setLoy({ ...loy, tiers: loy.tiers.map((x: any, j: number) => (j === i ? { ...x, [k]: v } : x)) });
                return (
                  <tr key={tier.id}>
                    <td><input value={tier.name} onChange={(e) => set("name", e.target.value)} /></td>
                    <td><input type="number" value={tier.minSpend / 100} onChange={(e) => set("minSpend", Math.round(Number(e.target.value) * 100))} /></td>
                    <td><input type="number" step="0.05" value={tier.multiplier} onChange={(e) => set("multiplier", Number(e.target.value))} /></td>
                    <td><input type="number" value={tier.discountPercent ?? 0} onChange={(e) => set("discountPercent", Number(e.target.value))} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <button className="btn primary" onClick={() => api.put("/api/loyalty/config", loy).then(() => { notify(t("Saved")); void reloadLoyalty(); }).catch(fail)}>{t("Save")}</button>
        </div>
      )}
    </div>
  );
}

export function AuditLog() {
  const [day, setDay] = useState(today());
  const { data } = useApi<any[]>(`/api/audit-log?from=${day}&to=${day}`, [day]);
  return (
    <div>
      <div className="topbar"><h1 style={{ margin: 0 }}>{t("Audit log")}</h1><input type="date" value={day} onChange={(e) => setDay(e.target.value)} /></div>
      <div className="panel" style={{ padding: 0 }}>
        <table className="data">
          <thead><tr><th>{t("Time")}</th><th>{t("Employee")}</th><th>{t("Action")}</th><th>{t("Object")}</th><th>{t("Details")}</th></tr></thead>
          <tbody>{data?.map((a) => <tr key={a.id}><td>{dateTime(a.created_at)}</td><td>{a.employee ?? "—"}</td><td>{t(a.action)}</td><td className="small">{a.entity}</td><td className="small"><code>{a.data ? JSON.stringify(a.data) : ""}</code></td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}
