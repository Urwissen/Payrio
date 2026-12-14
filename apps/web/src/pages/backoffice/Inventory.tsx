import { useState } from "react";
import { api } from "../../api";
import { CrudPage } from "../../components/CrudPage";
import { Field, Modal, MoneyInput, StatusBadge, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { dateTime, money } from "../../format";
import { t } from "../../i18n";
import { SendToSupplier, SupplierConfirmation } from "../channels/SupplierChat";

function LocationSelect({ value, onChange, all }: { value: string; onChange: (v: string) => void; all?: boolean }) {
  const { data } = useApi<any[]>("/api/locations");
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} style={{ width: "auto" }}>
      {all && <option value="">{t("All locations")}</option>}
      {data?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
    </select>
  );
}

export function Stock() {
  const [loc, setLoc] = useState("");
  const [low, setLow] = useState(false);
  const [q, setQ] = useState("");
  const { data, reload } = useApi<any[]>(`/api/inventory?low=${low}${loc ? `&location_id=${loc}` : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}`, [loc, low, q]);
  const [adjust, setAdjust] = useState<any | null>(null);
  const [history, setHistory] = useState<any | null>(null);
  const { notify, fail } = useToast();
  const value = (data ?? []).reduce((a, r) => a + r.value, 0);
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Stock")}</h1>
        <LocationSelect value={loc} onChange={setLoc} all />
        <label className="check"><input type="checkbox" checked={low} onChange={(e) => setLow(e.target.checked)} /> {t("Only low stock")}</label>
        <input placeholder={t("Search")} value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="spacer" />
        <span className="muted">{t("Stock value")}: <strong>{money(value)}</strong></span>
        {loc && <button className="btn primary" onClick={() => api.post("/api/purchase-orders/auto", { locationId: loc }).then((r) => notify(t("{n} purchase orders created", { n: r.length }))).catch(fail)}>{t("Auto reorder")}</button>}
      </div>
      <div className="panel" style={{ padding: 0 }}>
        <table className="data">
          <thead><tr><th>{t("Product")}</th><th>SKU</th><th>{t("Location")}</th><th className="right">{t("On hand")}</th><th className="right">{t("On order")}</th><th className="right">{t("Reorder point")}</th><th className="right">{t("Suggested")}</th><th className="right">{t("Value")}</th><th /></tr></thead>
          <tbody>
            {data?.map((r) => (
              <tr key={`${r.product_id}-${r.location_id}`}>
                <td>{r.name} {r.low && <span className="badge red">{t("low")}</span>}</td>
                <td className="small">{r.sku}</td>
                <td>{r.location_name}</td>
                <td className="right">{r.on_hand} {r.unit !== "Stück" ? r.unit : ""}</td>
                <td className="right">{r.on_order || ""}</td>
                <td className="right">{r.reorder_point}</td>
                <td className="right">{r.suggested_order || ""}</td>
                <td className="right">{money(r.value)}</td>
                <td className="nowrap right">
                  <button className="btn ghost" onClick={() => setAdjust(r)}>±</button>
                  <button className="btn ghost" onClick={() => setHistory(r)}>⏱</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {adjust && <AdjustDialog row={adjust} onClose={() => setAdjust(null)} onDone={() => { setAdjust(null); void reload(); }} />}
      {history && <MovementsDialog row={history} onClose={() => setHistory(null)} />}
    </div>
  );
}

function AdjustDialog({ row, onDone, onClose }: { row: any; onDone: () => void; onClose: () => void }) {
  const [type, setType] = useState("adjustment");
  const [qty, setQty] = useState(0);
  const [cost, setCost] = useState(row.avg_cost);
  const [note, setNote] = useState("");
  const { fail } = useToast();
  return (
    <Modal title={`${row.name} · ${row.location_name}`} onClose={onClose} footer={<button className="btn primary" onClick={() => api.post("/api/inventory/adjust", { productId: row.product_id, locationId: row.location_id, type, quantity: type === "waste" ? Math.abs(qty) : qty, unitCost: type === "receipt" ? cost : undefined, note }).then(onDone).catch(fail)}>{t("Book")}</button>}>
      <div className="grid cols-2">
        <Field label={t("Type")}>
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="adjustment">{t("Correction (+/-)")}</option>
            <option value="receipt">{t("Goods receipt")}</option>
            <option value="waste">{t("Waste / breakage")}</option>
          </select>
        </Field>
        <Field label={t("Quantity")}><input type="number" step="any" value={qty} onChange={(e) => setQty(Number(e.target.value))} /></Field>
        {type === "receipt" && <Field label={t("Unit cost")}><MoneyInput value={cost} onChange={setCost} /></Field>}
        <Field label={t("Note")}><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function MovementsDialog({ row, onClose }: { row: any; onClose: () => void }) {
  const { data } = useApi<any[]>(`/api/inventory/movements?product_id=${row.product_id}&location_id=${row.location_id}`);
  return (
    <Modal title={`${t("Stock movements")}: ${row.name}`} onClose={onClose} wide>
      <table className="data">
        <thead><tr><th>{t("Date")}</th><th>{t("Type")}</th><th className="right">{t("Quantity")}</th><th className="right">{t("Unit cost")}</th><th>{t("Note")}</th></tr></thead>
        <tbody>{data?.map((m) => <tr key={m.id}><td>{dateTime(m.created_at)}</td><td>{t(m.type)}</td><td className="right">{m.quantity}</td><td className="right">{money(m.unit_cost)}</td><td className="small">{m.note ?? m.reference_type}</td></tr>)}</tbody>
      </table>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Purchase orders
// ---------------------------------------------------------------------------

export function PurchaseOrders() {
  const { data, reload } = useApi<any[]>("/api/purchase-orders");
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Purchase orders")}</h1>
        <div className="spacer" />
        <button className="btn primary" onClick={() => setCreating(true)}>+ {t("New")}</button>
      </div>
      <div className="panel" style={{ padding: 0 }}>
        <table className="data">
          <thead><tr><th>{t("Number")}</th><th>{t("Supplier")}</th><th>{t("Location")}</th><th>{t("Created")}</th><th>{t("Status")}</th><th className="right">{t("Total")}</th></tr></thead>
          <tbody>{data?.map((po) => <tr key={po.id} className="clickable" onClick={() => setOpen(po.id)}><td>{po.number}</td><td>{po.supplier_name}</td><td>{po.location_name}</td><td>{dateTime(po.created_at)}</td><td><StatusBadge status={po.status} /></td><td className="right">{money(po.total)}</td></tr>)}</tbody>
        </table>
      </div>
      {open && <PurchaseOrderDialog id={open} onClose={() => { setOpen(null); void reload(); }} />}
      {creating && <NewPurchaseOrder onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); setOpen(id); void reload(); }} />}
    </div>
  );
}

function NewPurchaseOrder({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { data: suppliers } = useApi<any[]>("/api/suppliers");
  const { data: locations } = useApi<any[]>("/api/locations");
  const { data: products } = useApi<any[]>("/api/products?limit=2000&track_stock=true");
  const [supplierId, setSupplier] = useState("");
  const [locationId, setLocation] = useState("");
  const [lines, setLines] = useState<{ productId: string; quantity: number }[]>([]);
  const { fail } = useToast();
  return (
    <Modal title={t("New purchase order")} onClose={onClose} wide footer={<button className="btn primary" disabled={!supplierId || !locationId || !lines.length} onClick={() => api.post("/api/purchase-orders", { supplierId, locationId, lines }).then((po) => onCreated(po.id)).catch(fail)}>{t("Create")}</button>}>
      <div className="grid cols-2">
        <Field label={t("Supplier")}><select value={supplierId} onChange={(e) => setSupplier(e.target.value)}><option value="">—</option>{suppliers?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label={t("Location")}><select value={locationId} onChange={(e) => setLocation(e.target.value)}><option value="">—</option>{locations?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
      </div>
      <h3 style={{ marginTop: "1rem" }}>{t("Items")}</h3>
      {lines.map((l, i) => (
        <div key={i} className="row" style={{ marginBottom: 4 }}>
          <select value={l.productId} style={{ flex: 1 }} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, productId: e.target.value } : x)))}>
            {products?.filter((p) => !supplierId || !p.default_supplier_id || p.default_supplier_id === supplierId).map((p) => <option key={p.id} value={p.id}>{p.name} {p.sku ? `(${p.sku})` : ""}</option>)}
          </select>
          <input type="number" step="any" value={l.quantity} style={{ width: 90 }} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, quantity: Number(e.target.value) } : x)))} />
          <button className="btn ghost" onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button className="btn" onClick={() => products?.length && setLines([...lines, { productId: products[0].id, quantity: 1 }])}>+ {t("Add item")}</button>
    </Modal>
  );
}

function PurchaseOrderDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: po, reload } = useApi<any>(`/api/purchase-orders/${id}`);
  const [receive, setReceive] = useState<Record<string, { quantity: number; serials: string; lotNumber?: string; bestBefore?: string }>>({});
  const { notify, fail } = useToast();
  if (!po) return null;
  const act = (path: string, body?: unknown) => api.post(`/api/purchase-orders/${id}/${path}`, body).then(() => { notify(t("Saved")); void reload(); }).catch(fail);
  const receivable = ["ordered", "partially_received"].includes(po.status);
  return (
    <Modal title={`${po.number} · ${po.supplier_name}`} onClose={onClose} wide>
      <div className="row" style={{ marginBottom: "1rem" }}>
        <StatusBadge status={po.status} />
        <span className="muted">{po.location_name}</span>
        <div className="spacer" style={{ flex: 1 }} />
        {po.status === "draft" && <button className="btn primary" onClick={() => act("send")}>{t("Mark as ordered")}</button>}
        <SendToSupplier id={id} status={po.status} onSent={reload} />
        {!["received", "cancelled"].includes(po.status) && <button className="btn danger" onClick={() => act("cancel")}>{t("Cancel")}</button>}
        <button className="btn" onClick={() => window.print()}>🖨</button>
      </div>
      <SupplierConfirmation id={id} lines={po.lines} />
      <table className="data">
        <thead><tr><th>{t("Product")}</th><th className="right">{t("Ordered")}</th><th className="right">{t("Received")}</th><th className="right">{t("Unit cost")}</th>{receivable && <th>{t("Receive now")}</th>}</tr></thead>
        <tbody>
          {po.lines.map((l: any) => (
            <tr key={l.id}>
              <td>{l.name}<div className="small muted">{l.sku}</div></td>
              <td className="right">{l.quantity}</td>
              <td className="right">{l.received_quantity}</td>
              <td className="right">{money(l.unit_cost)}</td>
              {receivable && (
                <td>
                  <input type="number" step="any" style={{ width: 80 }} value={receive[l.id]?.quantity ?? ""} placeholder={String(l.quantity - l.received_quantity)} onChange={(e) => setReceive({ ...receive, [l.id]: { quantity: Number(e.target.value), serials: receive[l.id]?.serials ?? "" } })} />
                  {l.serial_tracking && <textarea placeholder={t("Serial numbers, one per line")} rows={2} value={receive[l.id]?.serials ?? ""} onChange={(e) => setReceive({ ...receive, [l.id]: { quantity: receive[l.id]?.quantity ?? 0, serials: e.target.value } })} />}
                  {l.track_lots && (
                    <div className="row" style={{ marginTop: 4 }}>
                      <input placeholder={t("Lot no.")} style={{ width: 100 }} value={receive[l.id]?.lotNumber ?? ""} onChange={(e) => setReceive({ ...receive, [l.id]: { ...(receive[l.id] ?? { quantity: 0, serials: "" }), lotNumber: e.target.value } })} />
                      <input type="date" title={t("Best before")} value={receive[l.id]?.bestBefore ?? ""} onChange={(e) => setReceive({ ...receive, [l.id]: { ...(receive[l.id] ?? { quantity: 0, serials: "" }), bestBefore: e.target.value } })} />
                    </div>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="right"><strong>{t("Total")}: {money(po.total)}</strong></p>
      {receivable && (
        <div className="row">
          <button className="btn" onClick={() => setReceive(Object.fromEntries(po.lines.map((l: any) => [l.id, { quantity: l.quantity - l.received_quantity, serials: "" }])))}>{t("Everything received")}</button>
          <button className="btn primary" onClick={() => act("receive", Object.entries(receive).map(([lineId, r]) => ({ lineId, quantity: r.quantity, serials: r.serials ? r.serials.split("\n").map((s) => s.trim()).filter(Boolean) : undefined, lotNumber: r.lotNumber || null, bestBefore: r.bestBefore || null })))}>{t("Book goods receipt")}</button>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Transfers & counts
// ---------------------------------------------------------------------------

export function Transfers() {
  const { data, reload } = useApi<any[]>("/api/transfers");
  const { data: products } = useApi<any[]>("/api/products?limit=2000&track_stock=true");
  const [creating, setCreating] = useState<any | null>(null);
  const { notify, fail } = useToast();
  const act = (id: string, path: string) => api.post(`/api/transfers/${id}/${path}`, path === "receive" ? [] : {}).then(() => { notify(t("Saved")); void reload(); }).catch(fail);
  return (
    <div>
      <div className="topbar"><h1 style={{ margin: 0 }}>{t("Stock transfers")}</h1><div className="spacer" /><button className="btn primary" onClick={() => setCreating({ fromLocationId: "", toLocationId: "", lines: [] })}>+ {t("New")}</button></div>
      <div className="panel" style={{ padding: 0 }}>
        <table className="data">
          <thead><tr><th>{t("Number")}</th><th>{t("From")}</th><th>{t("To")}</th><th>{t("Created")}</th><th>{t("Status")}</th><th /></tr></thead>
          <tbody>{data?.map((tr) => <tr key={tr.id}><td>{tr.number}</td><td>{tr.from_location_name}</td><td>{tr.to_location_name}</td><td>{dateTime(tr.created_at)}</td><td><StatusBadge status={tr.status} /></td><td className="right">{tr.status === "draft" && <button className="btn" onClick={() => act(tr.id, "send")}>{t("Send")}</button>}{tr.status === "in_transit" && <button className="btn primary" onClick={() => act(tr.id, "receive")}>{t("Receive")}</button>}</td></tr>)}</tbody>
        </table>
      </div>
      {creating && (
        <Modal title={t("New transfer")} onClose={() => setCreating(null)} wide footer={<button className="btn primary" onClick={() => api.post("/api/transfers", creating).then(() => { setCreating(null); void reload(); }).catch(fail)}>{t("Create")}</button>}>
          <div className="grid cols-2">
            <Field label={t("From")}><LocationSelect value={creating.fromLocationId} onChange={(v) => setCreating({ ...creating, fromLocationId: v })} all /></Field>
            <Field label={t("To")}><LocationSelect value={creating.toLocationId} onChange={(v) => setCreating({ ...creating, toLocationId: v })} all /></Field>
          </div>
          {creating.lines.map((l: any, i: number) => (
            <div key={i} className="row" style={{ marginTop: 4 }}>
              <select style={{ flex: 1 }} value={l.productId} onChange={(e) => setCreating({ ...creating, lines: creating.lines.map((x: any, j: number) => (j === i ? { ...x, productId: e.target.value } : x)) })}>{products?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
              <input type="number" style={{ width: 90 }} value={l.quantity} onChange={(e) => setCreating({ ...creating, lines: creating.lines.map((x: any, j: number) => (j === i ? { ...x, quantity: Number(e.target.value) } : x)) })} />
            </div>
          ))}
          <button className="btn" style={{ marginTop: 6 }} onClick={() => setCreating({ ...creating, lines: [...creating.lines, { productId: products?.[0]?.id, quantity: 1 }] })}>+ {t("Add item")}</button>
        </Modal>
      )}
    </div>
  );
}

export function StockCounts() {
  const { data, reload } = useApi<any[]>("/api/stock-counts");
  const [loc, setLoc] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const { fail } = useToast();
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Stock counts")}</h1>
        <div className="spacer" />
        <LocationSelect value={loc} onChange={setLoc} all />
        <button className="btn primary" disabled={!loc} onClick={() => api.post("/api/stock-counts", { locationId: loc }).then((c) => { void reload(); setOpen(c.id); }).catch(fail)}>+ {t("Start count")}</button>
      </div>
      <div className="panel" style={{ padding: 0 }}>
        <table className="data"><tbody>{data?.map((c) => <tr key={c.id} className="clickable" onClick={() => setOpen(c.id)}><td>{c.name}</td><td>{c.location_name}</td><td>{dateTime(c.created_at)}</td><td><StatusBadge status={c.status} /></td></tr>)}</tbody></table>
      </div>
      {open && <CountDialog id={open} onClose={() => { setOpen(null); void reload(); }} />}
    </div>
  );
}

function CountDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: c, setData } = useApi<any>(`/api/stock-counts/${id}`);
  const [scan, setScan] = useState("");
  const [weigh, setWeigh] = useState<any>(null);
  const { fail, notify } = useToast();
  if (!c) return null;
  const record = (productId: string, counted: number, mode: "set" | "add" = "set") => api.post(`/api/stock-counts/${id}/entries`, [{ productId, counted, mode }]).then(setData).catch(fail);
  const open = c.status === "open";
  return (
    <>
    {weigh && <WeighDialog line={weigh} onClose={() => setWeigh(null)} onSave={(fullBottles, weightsGrams) => api.post(`/api/stock-counts/${id}/weights`, [{ productId: weigh.product_id, fullBottles, weightsGrams }]).then((r) => { setData(r); setWeigh(null); }).catch(fail)} />}
    <Modal title={c.name} onClose={onClose} wide footer={open && <button className="btn primary" onClick={() => api.post(`/api/stock-counts/${id}/complete`).then(() => { notify(t("Count completed, differences booked")); onClose(); }).catch(fail)}>{t("Complete and book differences")}</button>}>
      {open && (
        <input
          placeholder={t("Scan barcode to count +1")}
          value={scan}
          data-scanner="1"
          onChange={(e) => setScan(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            const line = c.lines.find((l: any) => l.barcode === scan || l.sku === scan);
            if (line) void record(line.product_id, 1, "add");
            else notify(t("No product found for {code}", { code: scan }));
            setScan("");
          }}
          style={{ width: "100%", marginBottom: "0.5rem" }}
        />
      )}
      <table className="data">
        <thead><tr><th>{t("Product")}</th><th className="right">{t("Expected")}</th><th className="right">{t("Counted")}</th><th className="right">{t("Difference")}</th></tr></thead>
        <tbody>
          {c.lines.map((l: any) => (
            <tr key={l.id}>
              <td>{l.name}<div className="small muted">{l.sku ?? l.barcode}</div></td>
              <td className="right">{l.expected}</td>
              <td className="right">
                {open ? <input type="number" step="any" style={{ width: 90 }} defaultValue={l.counted ?? ""} key={l.counted ?? "x"} onBlur={(e) => e.target.value !== "" && record(l.product_id, Number(e.target.value))} /> : l.counted}
                {open && l.full_weight_g && <button className="btn ghost" title={t("Count by weight")} onClick={() => setWeigh(l)}>⚖</button>}
              </td>
              <td className={`right ${l.counted != null && l.counted !== l.expected ? "error" : ""}`}>{l.counted != null ? (l.counted - l.expected).toFixed(2) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="right">{t("Variance value")}: <strong>{money(c.variance.totalValue)}</strong></p>
    </Modal>
    </>
  );
}

export function Suppliers() {
  return (
    <CrudPage
      title={t("Suppliers")}
      path="suppliers"
      fields={[
        { key: "name", label: t("Name"), required: true, list: true },
        { key: "contact_name", label: t("Contact"), list: true },
        { key: "email", label: t("E-mail"), list: true },
        { key: "phone", label: t("Phone"), list: true },
        { key: "whatsapp", label: t("WhatsApp number") },
        { key: "telegram_chat_id", label: t("Telegram chat ID (or connect in the inbox)") },
        { key: "order_channel", label: t("Send orders via"), type: "select", options: [{ value: "whatsapp", label: "WhatsApp" }, { value: "telegram", label: "Telegram" }, { value: "email", label: t("E-mail") }] },
        { key: "language", label: t("Language of orders"), type: "select", options: [{ value: "de", label: "Deutsch" }, { value: "en", label: "English" }, { value: "ka", label: "ქართული" }] },
        { key: "customer_number", label: t("Our customer number") },
        { key: "street", label: t("Street") },
        { key: "zip", label: t("ZIP") },
        { key: "city", label: t("City") },
        { key: "vat_id", label: t("VAT ID") },
        { key: "lead_time_days", label: t("Lead time (days)"), type: "number" },
        { key: "min_order_value", label: t("Minimum order value"), type: "money" },
        { key: "notes", label: t("Notes"), type: "textarea" },
      ]}
    />
  );
}

export function Serials() {
  const [q, setQ] = useState("");
  const { data } = useApi<any[]>(`/api/serials?q=${encodeURIComponent(q)}`, [q]);
  return (
    <div>
      <div className="topbar"><h1 style={{ margin: 0 }}>{t("Serial numbers")}</h1><div className="spacer" /><input placeholder={t("Search")} value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="panel" style={{ padding: 0 }}>
        <table className="data">
          <thead><tr><th>{t("Serial number")}</th><th>{t("Product")}</th><th>{t("Status")}</th><th>{t("Received")}</th><th>{t("Sold")}</th><th>{t("Warranty until")}</th></tr></thead>
          <tbody>{data?.map((s) => <tr key={s.id}><td>{s.serial}</td><td>{s.product_name}</td><td><StatusBadge status={s.status} /></td><td>{dateTime(s.received_at)}</td><td>{dateTime(s.sold_at)}</td><td>{s.warranty_until ?? ""}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

/** Bar count: closed bottles plus the weight of each open bottle (scale in grams). */
function WeighDialog({ line, onSave, onClose }: { line: any; onSave: (fullBottles: number, weights: number[]) => void; onClose: () => void }) {
  const [full, setFull] = useState(0);
  const [weights, setWeights] = useState<string[]>([""]);
  const parsed = weights.map((w) => Number(w.replace(",", "."))).filter((w) => w > 0);
  const share = (w: number) => Math.min(1, Math.max(0, (w - line.empty_weight_g) / (line.full_weight_g - line.empty_weight_g)));
  const total = full + parsed.reduce((s, w) => s + share(w), 0);
  return (
    <Modal title={`⚖ ${line.name}`} onClose={onClose} footer={<button className="btn primary" onClick={() => onSave(full, parsed)}>{t("Save")} · {total.toFixed(2)}</button>}>
      <p className="small muted">{t("Full bottle {full} g, empty bottle {empty} g", { full: line.full_weight_g, empty: line.empty_weight_g })}</p>
      <Field label={t("Closed bottles")}><input type="number" inputMode="numeric" value={full} onChange={(e) => setFull(Number(e.target.value) || 0)} /></Field>
      <Field label={t("Open bottles: weight in grams")}>
        <div className="stack">
          {weights.map((w, i) => (
            <div key={i} className="row">
              <input inputMode="decimal" value={w} autoFocus={i === weights.length - 1} onChange={(e) => setWeights(weights.map((x, k) => (k === i ? e.target.value : x)))} onKeyDown={(e) => e.key === "Enter" && setWeights([...weights, ""])} />
              <span className="small muted">{Number(w) > 0 ? `${Math.round(share(Number(w.replace(",", "."))) * 100)} %` : ""}</span>
            </div>
          ))}
          <button className="btn" onClick={() => setWeights([...weights, ""])}>+ {t("Bottle")}</button>
        </div>
      </Field>
    </Modal>
  );
}
