import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../api";
import { CrudPage } from "../../components/CrudPage";
import { Empty, Field, Modal, MoneyInput, StatusBadge, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { date, dateTime, money } from "../../format";
import { t } from "../../i18n";
import { useSession } from "../../session";

type Row = Record<string, any>;

function useLookups() {
  const { data: locations } = useApi<Row[]>("/api/locations");
  const { data: customers } = useApi<Row[]>("/api/customers?limit=500");
  const { data: products } = useApi<Row[]>("/api/products?limit=2000");
  const { data: suppliers } = useApi<Row[]>("/api/suppliers");
  return { locations: locations ?? [], customers: customers ?? [], products: (products ?? []).filter((p) => p.kind !== "ingredient"), suppliers: suppliers ?? [] };
}

const customerName = (c: Row) => [c.first_name, c.last_name].filter(Boolean).join(" ") || c.company || c.email || c.customer_number;

function Select({ value, onChange, options, empty = true }: { value: string | null | undefined; onChange: (v: string | null) => void; options: { value: string; label: string }[]; empty?: boolean }) {
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
      {empty && <option value="">—</option>}
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

function ListPage({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div>
      <div className="topbar"><h1 style={{ margin: 0 }}>{title}</h1><div className="spacer" />{action}</div>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Quotes
// ---------------------------------------------------------------------------

interface QuoteLine { productId: string | null; name?: string; quantity: number; unitPrice?: number }

export function Quotes() {
  const nav = useNavigate();
  const { device } = useSession();
  const { data, reload } = useApi<Row[]>("/api/quotes");
  const lk = useLookups();
  const [edit, setEdit] = useState<Row | null>(null);
  const { fail, notify } = useToast();
  const save = async () => {
    try {
      const payload = { locationId: edit!.locationId, customerId: edit!.customerId, validUntil: edit!.validUntil || null, notes: edit!.notes || null, lines: (edit!.lines as QuoteLine[]).filter((l) => l.productId || l.name) };
      if (edit!.id) await api.put(`/api/quotes/${edit!.id}`, payload);
      else await api.post("/api/quotes", payload);
      setEdit(null);
      void reload();
    } catch (e) {
      fail(e);
    }
  };
  const send = (q: Row) => {
    const email = prompt(t("E-mail"), lk.customers.find((c) => c.id === q.customer_id)?.email ?? "");
    if (email) api.post(`/api/quotes/${q.id}/send`, { email }).then(() => { notify(t("Quote sent")); void reload(); }).catch(fail);
  };
  const convert = (q: Row) => api.post<Row>(`/api/quotes/${q.id}/convert`, {}).then((o) => nav(`/pos/order/${o.id}`)).catch(fail);
  const lines = (edit?.lines ?? []) as QuoteLine[];
  const setLine = (i: number, patch: Partial<QuoteLine>) => setEdit({ ...edit, lines: lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  return (
    <ListPage title={t("Quotes")} action={<button className="btn primary" onClick={() => setEdit({ locationId: device.locationId ?? lk.locations[0]?.id, lines: [{ productId: null, quantity: 1 }] })}>+ {t("New")}</button>}>
      <div className="panel" style={{ padding: 0 }}>
        {data && !data.length ? <Empty text={t("No entries yet")} /> : (
          <table className="data">
            <thead><tr><th>{t("No.")}</th><th>{t("Customer")}</th><th>{t("Valid until")}</th><th className="right">{t("Total")}</th><th>{t("Status")}</th><th /></tr></thead>
            <tbody>
              {data?.map((q) => (
                <tr key={q.id}>
                  <td>{q.number}</td><td>{q.customer_name}</td><td>{date(q.valid_until)}</td><td className="right">{money(q.total)}</td><td><StatusBadge status={q.status} /></td>
                  <td className="right nowrap">
                    {q.status !== "converted" && <button className="btn ghost" onClick={() => setEdit({ id: q.id, locationId: q.location_id, customerId: q.customer_id, validUntil: q.valid_until, notes: q.notes, lines: q.lines })}>✎</button>}
                    {q.status !== "converted" && <button className="btn ghost" onClick={() => send(q)}>✉ {t("Send")}</button>}
                    {["draft", "sent", "accepted"].includes(q.status) && <button className="btn" onClick={() => convert(q)}>{t("Convert to sale")}</button>}
                    {q.order_id && <button className="btn ghost" onClick={() => nav(`/pos/orders/${q.order_id}`)}>→</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {edit && (
        <Modal title={edit.id ? t("Edit quote") : t("New quote")} wide onClose={() => setEdit(null)} footer={<button className="btn primary" onClick={save}>{t("Save")}</button>}>
          <div className="grid cols-3">
            <Field label={t("Location")}><Select empty={false} value={edit.locationId} onChange={(v) => setEdit({ ...edit, locationId: v })} options={lk.locations.map((l) => ({ value: l.id, label: l.name }))} /></Field>
            <Field label={t("Customer")}><Select value={edit.customerId} onChange={(v) => setEdit({ ...edit, customerId: v })} options={lk.customers.map((c) => ({ value: c.id, label: customerName(c) }))} /></Field>
            <Field label={t("Valid until")}><input type="date" value={edit.validUntil ?? ""} onChange={(e) => setEdit({ ...edit, validUntil: e.target.value })} /></Field>
          </div>
          <table className="data">
            <thead><tr><th>{t("Product")}</th><th>{t("Quantity")}</th><th>{t("Unit price (optional)")}</th><th /></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td><Select value={l.productId} onChange={(v) => setLine(i, { productId: v })} options={lk.products.map((p) => ({ value: p.id, label: `${p.name}${p.sku ? ` (${p.sku})` : ""} · ${money(p.price)}` }))} /></td>
                  <td><input type="number" min={1} style={{ width: 80 }} value={l.quantity} onChange={(e) => setLine(i, { quantity: Number(e.target.value) || 1 })} /></td>
                  <td><MoneyInput value={l.unitPrice ?? null} onChange={(c) => setLine(i, { unitPrice: c || undefined })} /></td>
                  <td><button className="btn ghost" onClick={() => setEdit({ ...edit, lines: lines.filter((_, j) => j !== i) })}>🗑</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="btn" onClick={() => setEdit({ ...edit, lines: [...lines, { productId: null, quantity: 1 }] })}>+ {t("Line")}</button>
          <Field label={t("Notes")}><textarea value={edit.notes ?? ""} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></Field>
        </Modal>
      )}
    </ListPage>
  );
}

// ---------------------------------------------------------------------------
// Repairs / service orders
// ---------------------------------------------------------------------------

const SERVICE_STATUSES = ["received", "diagnosing", "waiting_approval", "waiting_parts", "in_progress", "ready", "picked_up", "cancelled"];

export function ServiceOrders() {
  const nav = useNavigate();
  const { device } = useSession();
  const [status, setStatus] = useState("");
  const { data, reload } = useApi<Row[]>(`/api/service-orders${status ? `?status=${status}` : ""}`, [status]);
  const lk = useLookups();
  const { data: employees } = useApi<Row[]>("/api/employees");
  const [create, setCreate] = useState<Row | null>(null);
  const [open, setOpen] = useState<Row | null>(null);
  const { fail } = useToast();
  const submit = () =>
    api.post("/api/service-orders", { ...create, estimate: create!.estimate || null }).then(() => { setCreate(null); void reload(); }).catch(fail);
  const update = (patch: Row) =>
    api.put<Row>(`/api/service-orders/${open!.id}`, patch).then((r) => { setOpen(r); void reload(); }).catch(fail);
  const checkout = () => api.post<Row>(`/api/service-orders/${open!.id}/checkout`, {}).then((o) => nav(`/pos/order/${o.id}`)).catch(fail);
  return (
    <ListPage
      title={t("Repairs & service")}
      action={
        <>
          <select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{t("All")}</option>{SERVICE_STATUSES.map((s) => <option key={s} value={s}>{t(s)}</option>)}</select>
          <button className="btn primary" onClick={() => setCreate({ locationId: device.locationId ?? lk.locations[0]?.id, itemDescription: "" })}>+ {t("New")}</button>
        </>
      }
    >
      <div className="panel" style={{ padding: 0 }}>
        {data && !data.length ? <Empty text={t("No entries yet")} /> : (
          <table className="data">
            <thead><tr><th>{t("No.")}</th><th>{t("Item")}</th><th>{t("Customer")}</th><th>{t("Technician")}</th><th>{t("Due")}</th><th>{t("Status")}</th></tr></thead>
            <tbody>
              {data?.map((s) => (
                <tr key={s.id} className="clickable" onClick={() => setOpen(s)}>
                  <td>{s.number}</td><td>{s.item_description}{s.serial && <div className="small muted">{s.serial}</div>}</td><td>{s.customer_name}</td><td>{s.technician}</td><td>{date(s.due_at)}</td><td><StatusBadge status={s.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {create && (
        <Modal title={t("New repair")} onClose={() => setCreate(null)} footer={<button className="btn primary" disabled={!create.itemDescription} onClick={submit}>{t("Save")}</button>}>
          <div className="grid cols-2">
            <Field label={t("Customer")}><Select value={create.customerId} onChange={(v) => setCreate({ ...create, customerId: v })} options={lk.customers.map((c) => ({ value: c.id, label: customerName(c) }))} /></Field>
            <Field label={t("Item")}><input value={create.itemDescription} onChange={(e) => setCreate({ ...create, itemDescription: e.target.value })} /></Field>
            <Field label={t("Serial number")}><input value={create.serial ?? ""} onChange={(e) => setCreate({ ...create, serial: e.target.value })} /></Field>
            <Field label={t("Estimate")}><MoneyInput value={create.estimate ?? null} onChange={(c) => setCreate({ ...create, estimate: c })} /></Field>
            <Field label={t("Due")}><input type="date" value={create.dueAt ?? ""} onChange={(e) => setCreate({ ...create, dueAt: e.target.value })} /></Field>
            <Field label={t("Technician")}><Select value={create.technicianId} onChange={(v) => setCreate({ ...create, technicianId: v })} options={(employees ?? []).map((e) => ({ value: e.id, label: `${e.first_name} ${e.last_name ?? ""}` }))} /></Field>
          </div>
          <Field label={t("Problem")}><textarea value={create.problem ?? ""} onChange={(e) => setCreate({ ...create, problem: e.target.value })} /></Field>
        </Modal>
      )}
      {open && (
        <Modal title={`${t("Repair")} ${open.number} · ${open.item_description}`} wide onClose={() => setOpen(null)} footer={!open.order_id && open.status !== "cancelled" && <button className="btn primary" onClick={checkout}>{t("Check out at the register")}</button>}>
          <div className="row" style={{ flexWrap: "wrap" }}>
            {SERVICE_STATUSES.map((s) => <button key={s} className={`btn ${open.status === s ? "primary" : ""}`} onClick={() => update({ status: s })}>{t(s)}</button>)}
          </div>
          <p className="muted">{open.problem}</p>
          <ServiceLines lines={open.lines ?? []} products={lk.products} onSave={(lines) => update({ lines })} />
          <h3>{t("History")}</h3>
          <ul className="small">{(open.history ?? []).map((h: Row, i: number) => <li key={i}>{dateTime(h.at)} · {t(h.status ?? "")}</li>)}</ul>
        </Modal>
      )}
    </ListPage>
  );
}

function ServiceLines({ lines: initial, products, onSave }: { lines: Row[]; products: Row[]; onSave: (lines: Row[]) => void }) {
  const [lines, setLines] = useState<Row[]>(initial);
  const set = (i: number, patch: Row) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const total = lines.reduce((s, l) => s + Math.round((l.unitPrice ?? 0) * (l.quantity ?? 1)), 0);
  return (
    <div className="stack">
      <h3>{t("Parts & labour")}</h3>
      <table className="data">
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td>
                <Select value={l.productId} onChange={(v) => { const p = products.find((x) => x.id === v); set(i, { productId: v, description: p?.name ?? l.description, unitPrice: p?.price ?? l.unitPrice }); }} options={products.map((p) => ({ value: p.id, label: p.name }))} />
                <input placeholder={t("Description")} value={l.description ?? ""} onChange={(e) => set(i, { description: e.target.value })} />
              </td>
              <td><input type="number" style={{ width: 70 }} value={l.quantity ?? 1} onChange={(e) => set(i, { quantity: Number(e.target.value) || 1 })} /></td>
              <td><MoneyInput value={l.unitPrice ?? 0} onChange={(c) => set(i, { unitPrice: c })} /></td>
              <td><button className="btn ghost" onClick={() => setLines(lines.filter((_, j) => j !== i))}>🗑</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <button className="btn" onClick={() => setLines([...lines, { productId: null, description: "", quantity: 1, unitPrice: 0 }])}>+ {t("Line")}</button>
        <span>{t("Total")}: <strong>{money(total)}</strong></span>
        <button className="btn primary" onClick={() => onSave(lines.filter((l) => l.description))}>{t("Save")}</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Special orders, layaways & deposits
// ---------------------------------------------------------------------------

export function SpecialOrders() {
  const { device } = useSession();
  const { data, reload } = useApi<Row[]>("/api/special-orders");
  const lk = useLookups();
  const [create, setCreate] = useState<Row | null>(null);
  const { fail, notify } = useToast();
  const act = (id: string, path: string, body: Row = {}) => api.post(`/api/special-orders/${id}/${path}`, body).then(() => { notify(t("Saved")); void reload(); }).catch(fail);
  return (
    <ListPage title={t("Special orders")} action={<button className="btn primary" onClick={() => setCreate({ locationId: device.locationId ?? lk.locations[0]?.id, quantity: 1 })}>+ {t("New")}</button>}>
      <div className="panel" style={{ padding: 0 }}>
        {data && !data.length ? <Empty text={t("No entries yet")} /> : (
          <table className="data">
            <thead><tr><th>{t("No.")}</th><th>{t("Product")}</th><th>{t("Customer")}</th><th>{t("Quantity")}</th><th>{t("Status")}</th><th /></tr></thead>
            <tbody>
              {data?.map((s) => (
                <tr key={s.id}>
                  <td>{s.number}</td><td>{s.product_name ?? s.description}</td><td>{s.customer_name}</td><td>{s.quantity}</td><td><StatusBadge status={s.status} /></td>
                  <td className="right nowrap">
                    {s.status === "requested" && <button className="btn" onClick={() => act(s.id, "order")}>{t("Order from supplier")}</button>}
                    {s.status === "ordered" && <button className="btn" onClick={() => act(s.id, "arrived")}>{t("Arrived, notify customer")}</button>}
                    {["received", "notified"].includes(s.status) && <button className="btn success" onClick={() => act(s.id, "status", { status: "completed" })}>{t("Picked up")}</button>}
                    {!["completed", "cancelled"].includes(s.status) && <button className="btn ghost" onClick={() => act(s.id, "status", { status: "cancelled" })}>✕</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {create && (
        <Modal title={t("New special order")} onClose={() => setCreate(null)} footer={<button className="btn primary" disabled={!create.productId && !create.description} onClick={() => api.post("/api/special-orders", create).then(() => { setCreate(null); void reload(); }).catch(fail)}>{t("Save")}</button>}>
          <div className="grid cols-2">
            <Field label={t("Customer")}><Select value={create.customerId} onChange={(v) => setCreate({ ...create, customerId: v })} options={lk.customers.map((c) => ({ value: c.id, label: customerName(c) }))} /></Field>
            <Field label={t("Product")}><Select value={create.productId} onChange={(v) => setCreate({ ...create, productId: v })} options={lk.products.map((p) => ({ value: p.id, label: p.name }))} /></Field>
            <Field label={t("Or description")}><input value={create.description ?? ""} onChange={(e) => setCreate({ ...create, description: e.target.value })} /></Field>
            <Field label={t("Quantity")}><input type="number" min={1} value={create.quantity} onChange={(e) => setCreate({ ...create, quantity: Number(e.target.value) || 1 })} /></Field>
            <Field label={t("Unit price")}><MoneyInput value={create.unitPrice ?? null} onChange={(c) => setCreate({ ...create, unitPrice: c })} /></Field>
            <Field label={t("Supplier")}><Select value={create.supplierId} onChange={(v) => setCreate({ ...create, supplierId: v })} options={lk.suppliers.map((s) => ({ value: s.id, label: s.name }))} /></Field>
          </div>
          <Field label={t("Notes")}><textarea value={create.notes ?? ""} onChange={(e) => setCreate({ ...create, notes: e.target.value })} /></Field>
        </Modal>
      )}
    </ListPage>
  );
}

export function Layaways() {
  const nav = useNavigate();
  const { device } = useSession();
  const { data } = useApi<Row[]>("/api/layaways");
  const lk = useLookups();
  const [deposit, setDeposit] = useState<Row | null>(null);
  const { fail } = useToast();
  const createDeposit = () => api.post<Row>("/api/deposits", deposit).then((o) => nav(`/pos/order/${o.id}`)).catch(fail);
  return (
    <ListPage title={t("Layaways & deposits")} action={<button className="btn primary" onClick={() => setDeposit({ locationId: device.locationId ?? lk.locations[0]?.id, amount: 0, note: "" })}>+ {t("Take a deposit")}</button>}>
      <p className="muted small">{t("Start a layaway from an open sale at the register with the Layaway button. Deposits are redeemed as a payment on the final sale.")}</p>
      <div className="panel" style={{ padding: 0 }}>
        {data && !data.length ? <Empty text={t("No entries yet")} /> : (
          <table className="data">
            <thead><tr><th>{t("Order")}</th><th>{t("Customer")}</th><th>{t("Due")}</th><th className="right">{t("Total")}</th><th className="right">{t("Paid")}</th><th /></tr></thead>
            <tbody>
              {data?.map((o) => (
                <tr key={o.id} className="clickable" onClick={() => nav(`/pos/order/${o.id}`)}>
                  <td>{o.number}</td><td>{o.customer_name}</td><td>{date(o.due_date)}</td><td className="right">{money(o.total)}</td><td className="right">{money(o.paid)}</td><td>→</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {deposit && (
        <Modal title={t("Take a deposit")} onClose={() => setDeposit(null)} footer={<button className="btn primary" disabled={!deposit.amount || !deposit.note} onClick={createDeposit}>{t("Continue to payment")}</button>}>
          <Field label={t("Customer")}><Select value={deposit.customerId} onChange={(v) => setDeposit({ ...deposit, customerId: v })} options={lk.customers.map((c) => ({ value: c.id, label: customerName(c) }))} /></Field>
          <Field label={t("Amount")}><MoneyInput value={deposit.amount} onChange={(c) => setDeposit({ ...deposit, amount: c })} /></Field>
          <Field label={t("For")}><input value={deposit.note} onChange={(e) => setDeposit({ ...deposit, note: e.target.value })} placeholder={t("e.g. sofa, special order 12")} /></Field>
          <p className="small muted">{t("A deposit is a down payment; VAT is due when the final sale is made.")}</p>
        </Modal>
      )}
    </ListPage>
  );
}

// ---------------------------------------------------------------------------
// Supplier returns
// ---------------------------------------------------------------------------

export function SupplierReturns() {
  const { device } = useSession();
  const { data, reload } = useApi<Row[]>("/api/supplier-returns");
  const lk = useLookups();
  const [create, setCreate] = useState<Row | null>(null);
  const { fail, notify } = useToast();
  const lines = (create?.lines ?? []) as Row[];
  const setLine = (i: number, patch: Row) => setCreate({ ...create, lines: lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  return (
    <ListPage title={t("Supplier returns")} action={<button className="btn primary" onClick={() => setCreate({ locationId: device.locationId ?? lk.locations[0]?.id, lines: [{ productId: null, quantity: 1 }] })}>+ {t("New")}</button>}>
      <div className="panel" style={{ padding: 0 }}>
        {data && !data.length ? <Empty text={t("No entries yet")} /> : (
          <table className="data">
            <thead><tr><th>{t("No.")}</th><th>{t("Supplier")}</th><th>{t("Reason")}</th><th className="right">{t("Credit")}</th><th>{t("Status")}</th><th /></tr></thead>
            <tbody>
              {data?.map((r) => (
                <tr key={r.id}>
                  <td>{r.number}</td><td>{r.supplier_name}</td><td>{r.reason}</td><td className="right">{money(r.credit_amount)}</td><td><StatusBadge status={r.status} /></td>
                  <td className="right nowrap">
                    {r.status === "draft" && <button className="btn" onClick={() => api.post(`/api/supplier-returns/${r.id}/send`, {}).then(() => { notify(t("Return sent, stock booked out")); void reload(); }).catch(fail)}>{t("Send")}</button>}
                    {r.status === "sent" && <button className="btn success" onClick={() => { const v = prompt(t("Credit amount"), ((r.credit_amount ?? 0) / 100).toFixed(2)); if (v != null) api.post(`/api/supplier-returns/${r.id}/credited`, { amount: Math.round(Number(v.replace(",", ".")) * 100) }).then(reload).catch(fail); }}>{t("Credit received")}</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {create && (
        <Modal title={t("New supplier return")} wide onClose={() => setCreate(null)} footer={<button className="btn primary" disabled={!create.supplierId} onClick={() => api.post("/api/supplier-returns", { ...create, lines: lines.filter((l) => l.productId) }).then(() => { setCreate(null); void reload(); }).catch(fail)}>{t("Save")}</button>}>
          <div className="grid cols-2">
            <Field label={t("Supplier")}><Select value={create.supplierId} onChange={(v) => setCreate({ ...create, supplierId: v })} options={lk.suppliers.map((s) => ({ value: s.id, label: s.name }))} /></Field>
            <Field label={t("Location")}><Select empty={false} value={create.locationId} onChange={(v) => setCreate({ ...create, locationId: v })} options={lk.locations.map((l) => ({ value: l.id, label: l.name }))} /></Field>
          </div>
          <Field label={t("Reason")}><input value={create.reason ?? ""} onChange={(e) => setCreate({ ...create, reason: e.target.value })} /></Field>
          <table className="data">
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td><Select value={l.productId} onChange={(v) => setLine(i, { productId: v })} options={lk.products.map((p) => ({ value: p.id, label: p.name }))} /></td>
                  <td><input type="number" style={{ width: 80 }} value={l.quantity} onChange={(e) => setLine(i, { quantity: Number(e.target.value) || 1 })} /></td>
                  <td><input placeholder={t("Serial number")} value={l.serial ?? ""} onChange={(e) => setLine(i, { serial: e.target.value || null })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="btn" onClick={() => setCreate({ ...create, lines: [...lines, { productId: null, quantity: 1 }] })}>+ {t("Line")}</button>
        </Modal>
      )}
    </ListPage>
  );
}

// ---------------------------------------------------------------------------
// AI document import (supplier invoices, delivery notes)
// ---------------------------------------------------------------------------

export function DocumentImports() {
  const { device } = useSession();
  const { data, reload } = useApi<Row[]>("/api/document-imports");
  const lk = useLookups();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Row | null>(null);
  const { fail, notify } = useToast();
  const upload = (file: File) => {
    const reader = new FileReader();
    reader.onload = async () => {
      setBusy(true);
      try {
        const base64 = String(reader.result).split(",")[1];
        const r = await api.post<Row>("/api/document-imports", { fileName: file.name, mediaType: file.type || "application/pdf", base64 });
        void reload();
        setOpen({ ...r, locationId: device.locationId ?? lk.locations[0]?.id });
      } catch (e) {
        fail(e);
        void reload();
      } finally {
        setBusy(false);
      }
    };
    reader.readAsDataURL(file);
  };
  const ex = open?.extracted;
  const apply = () =>
    api
      .post(`/api/document-imports/${open!.id}/apply`, {
        supplierId: open!.supplier_id,
        locationId: open!.locationId,
        lines: (ex.lines as Row[]).filter((l) => l.productId).map((l) => ({ productId: l.productId, quantity: l.quantity, unitCost: l.unitCost ?? null })),
      })
      .then(() => { notify(t("Goods received and stock booked")); setOpen(null); void reload(); })
      .catch(fail);
  const setLine = (i: number, patch: Row) => setOpen({ ...open, extracted: { ...ex, lines: (ex.lines as Row[]).map((l, j) => (j === i ? { ...l, ...patch } : l)) } });
  return (
    <ListPage
      title={t("Invoice & delivery note import")}
      action={<label className={`btn primary ${busy ? "disabled" : ""}`}>{busy ? t("Reading document…") : `⬆ ${t("Upload PDF or photo")}`}<input type="file" hidden accept="application/pdf,image/*" disabled={busy} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} /></label>}
    >
      <p className="small muted">{t("Claude reads the document, matches the lines to your products and books the goods receipt after you check it.")}</p>
      <div className="panel" style={{ padding: 0 }}>
        {data && !data.length ? <Empty text={t("No entries yet")} /> : (
          <table className="data">
            <thead><tr><th>{t("Date")}</th><th>{t("File")}</th><th>{t("Status")}</th><th /></tr></thead>
            <tbody>
              {data?.map((d) => (
                <tr key={d.id} className="clickable" onClick={() => d.status === "extracted" && api.get<Row>(`/api/document-imports/${d.id}`).then((r) => setOpen({ ...r, locationId: device.locationId ?? lk.locations[0]?.id }))}>
                  <td>{dateTime(d.created_at)}</td><td>{d.file_name}</td><td><StatusBadge status={d.status} />{d.error && <div className="small error">{d.error}</div>}</td><td>{d.status === "extracted" ? "→" : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {open && ex && (
        <Modal title={`${t(ex.documentType ?? "Document")} ${ex.documentNumber ?? ""}`} wide onClose={() => setOpen(null)} footer={<button className="btn primary" disabled={!open.supplier_id} onClick={apply}>{t("Book goods receipt")}</button>}>
          <div className="grid cols-3">
            <Field label={t("Supplier")}><Select value={open.supplier_id} onChange={(v) => setOpen({ ...open, supplier_id: v })} options={lk.suppliers.map((s) => ({ value: s.id, label: s.name }))} /></Field>
            <Field label={t("Location")}><Select empty={false} value={open.locationId} onChange={(v) => setOpen({ ...open, locationId: v })} options={lk.locations.map((l) => ({ value: l.id, label: l.name }))} /></Field>
            <Field label={t("Detected supplier")}><input readOnly value={ex.supplierName ?? ""} /></Field>
          </div>
          <table className="data">
            <thead><tr><th>{t("Document line")}</th><th>{t("Product")}</th><th>{t("Quantity")}</th><th>{t("Unit cost")}</th></tr></thead>
            <tbody>
              {(ex.lines as Row[]).map((l, i) => (
                <tr key={i}>
                  <td className="small">{l.description}{l.sku && <div className="muted">{l.sku}</div>}</td>
                  <td><Select value={l.productId} onChange={(v) => setLine(i, { productId: v })} options={lk.products.map((p) => ({ value: p.id, label: p.name }))} /></td>
                  <td><input type="number" style={{ width: 80 }} value={l.quantity} onChange={(e) => setLine(i, { quantity: Number(e.target.value) })} /></td>
                  <td><MoneyInput value={l.unitCost ?? null} onChange={(c) => setLine(i, { unitCost: c })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Modal>
      )}
    </ListPage>
  );
}

// ---------------------------------------------------------------------------
// Web shop: shipments, subscriptions, abandoned carts
// ---------------------------------------------------------------------------

export function Shipments() {
  const [status, setStatus] = useState("pending");
  const { data, reload } = useApi<Row[]>(`/api/shipments${status ? `?status=${status}` : ""}`, [status]);
  const [ship, setShip] = useState<Row | null>(null);
  const { fail, notify } = useToast();
  return (
    <ListPage title={t("Shipments")} action={<select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{t("All")}</option>{["pending", "shipped", "delivered"].map((s) => <option key={s} value={s}>{t(s)}</option>)}</select>}>
      <div className="panel" style={{ padding: 0 }}>
        {data && !data.length ? <Empty text={t("No entries yet")} /> : (
          <table className="data">
            <thead><tr><th>{t("Order")}</th><th>{t("Name")}</th><th>{t("Address")}</th><th>{t("Tracking")}</th><th>{t("Status")}</th><th /></tr></thead>
            <tbody>
              {data?.map((s) => (
                <tr key={s.id}>
                  <td>{s.number}</td><td>{s.name}<div className="small muted">{s.customer_email}</div></td>
                  <td className="small">{s.address?.text ?? ""}</td>
                  <td>{s.tracking_url ? <a href={s.tracking_url} target="_blank" rel="noreferrer">{s.tracking_number}</a> : s.tracking_number}</td>
                  <td><StatusBadge status={s.status} /></td>
                  <td className="right nowrap">
                    {s.status === "pending" && <button className="btn" onClick={() => setShip({ id: s.id, carrier: "DHL", trackingNumber: "" })}>📦 {t("Ship")}</button>}
                    {s.status === "shipped" && <button className="btn ghost" onClick={() => api.post(`/api/shipments/${s.id}/delivered`, {}).then(reload).catch(fail)}>{t("Delivered")}</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {ship && (
        <Modal title={t("Ship")} onClose={() => setShip(null)} footer={<button className="btn primary" disabled={!ship.trackingNumber} onClick={() => api.post(`/api/shipments/${ship.id}/ship`, { carrier: ship.carrier, trackingNumber: ship.trackingNumber, trackingUrl: ship.trackingUrl || undefined }).then(() => { notify(t("Customer notified")); setShip(null); void reload(); }).catch(fail)}>{t("Save")}</button>}>
          <Field label={t("Carrier")}><select value={ship.carrier} onChange={(e) => setShip({ ...ship, carrier: e.target.value })}>{["DHL", "DPD", "GLS", "Hermes", "UPS", "Deutsche Post", "Georgian Post"].map((c) => <option key={c}>{c}</option>)}</select></Field>
          <Field label={t("Tracking number")}><input value={ship.trackingNumber} onChange={(e) => setShip({ ...ship, trackingNumber: e.target.value })} /></Field>
          <Field label={t("Tracking link (optional)")}><input value={ship.trackingUrl ?? ""} onChange={(e) => setShip({ ...ship, trackingUrl: e.target.value })} /></Field>
        </Modal>
      )}
    </ListPage>
  );
}

export function Subscriptions() {
  return (
    <CrudPage
      title={t("Subscriptions")}
      path="subscriptions"
      search={false}
      fields={[
        { key: "customer_id", label: t("Customer"), type: "select", source: ["/api/customers?limit=500", "email"], required: true, list: true },
        { key: "location_id", label: t("Location"), type: "select", source: ["/api/locations", "name"], required: true },
        { key: "interval", label: t("Interval"), type: "select", required: true, list: true, options: [{ value: "week", label: t("weekly") }, { value: "month", label: t("monthly") }, { value: "quarter", label: t("quarterly") }] },
        { key: "fulfillment", label: t("Fulfilment"), type: "select", required: true, list: true, options: [{ value: "shipping", label: t("Shipping") }, { value: "pickup", label: t("Pickup") }] },
        { key: "next_date", label: t("Next delivery"), type: "date", required: true, list: true },
        { key: "status", label: t("Status"), type: "select", required: true, list: true, options: ["active", "paused", "cancelled"].map((s) => ({ value: s, label: t(s) })) },
      ]}
      defaults={{ interval: "month", fulfillment: "shipping", status: "active", items: [] }}
      extraKeys={["items"]}
      extraForm={(row, setRow) => <SubscriptionItems items={row.items ?? []} onChange={(items) => setRow({ ...row, items })} />}
    />
  );
}

function SubscriptionItems({ items, onChange }: { items: { productId: string; quantity: number }[]; onChange: (i: { productId: string; quantity: number }[]) => void }) {
  const { products } = useLookups();
  return (
    <div className="stack" style={{ marginTop: "0.8rem" }}>
      <h3>{t("Products")}</h3>
      {items.map((it, i) => (
        <div key={i} className="row">
          <Select empty={false} value={it.productId} onChange={(v) => onChange(items.map((x, j) => (j === i ? { ...x, productId: v! } : x)))} options={products.map((p) => ({ value: p.id, label: p.name }))} />
          <input type="number" style={{ width: 80 }} value={it.quantity} onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, quantity: Number(e.target.value) || 1 } : x)))} />
          <button className="btn ghost" onClick={() => onChange(items.filter((_, j) => j !== i))}>🗑</button>
        </div>
      ))}
      <button className="btn" disabled={!products.length} onClick={() => onChange([...items, { productId: products[0].id, quantity: 1 }])}>+ {t("Product")}</button>
    </div>
  );
}

export function AbandonedCarts() {
  const { data } = useApi<Row[]>("/api/carts/abandoned");
  return (
    <ListPage title={t("Abandoned carts")}>
      <p className="small muted">{t("Customers get one reminder e-mail automatically (set the delay under Integrations → Own web shop).")}</p>
      <div className="panel" style={{ padding: 0 }}>
        {data && !data.length ? <Empty text={t("No entries yet")} /> : (
          <table className="data">
            <thead><tr><th>{t("E-mail")}</th><th className="right">{t("Total")}</th><th>{t("Last change")}</th><th>{t("Reminded")}</th></tr></thead>
            <tbody>{data?.map((c) => <tr key={c.id}><td>{c.email}</td><td className="right">{money(c.total)}</td><td>{dateTime(c.updated_at)}</td><td>{dateTime(c.reminded_at)}</td></tr>)}</tbody>
          </table>
        )}
      </div>
    </ListPage>
  );
}

// ---------------------------------------------------------------------------
// RS.ge waybills (Georgia)
// ---------------------------------------------------------------------------

export function Waybills() {
  const { device } = useSession();
  const [direction, setDirection] = useState("incoming");
  const { data, reload } = useApi<Row[]>(`/api/waybills?direction=${direction}`, [direction]);
  const lk = useLookups();
  const [open, setOpen] = useState<Row | null>(null);
  const [create, setCreate] = useState<Row | null>(null);
  const { fail, notify } = useToast();
  const sync = () => api.post<Row>("/api/waybills/sync", {}).then((r) => { notify(t("{n} waybills fetched", { n: r.fetched ?? 0 })); void reload(); }).catch(fail);
  const confirm = () =>
    api.post(`/api/waybills/${open!.id}/confirm`, { locationId: open!.locationId, lines: (open!.lines as Row[]).map((l, index) => ({ index, productId: l.productId ?? null })) })
      .then(() => { notify(t("Waybill confirmed, stock booked")); setOpen(null); void reload(); }).catch(fail);
  const cl = (create?.lines ?? []) as Row[];
  return (
    <ListPage
      title={t("Waybills (RS.ge)")}
      action={
        <>
          <div className="tabs" style={{ margin: 0 }}>
            <button className={direction === "incoming" ? "active" : ""} onClick={() => setDirection("incoming")}>{t("Incoming")}</button>
            <button className={direction === "outgoing" ? "active" : ""} onClick={() => setDirection("outgoing")}>{t("Outgoing")}</button>
          </div>
          {direction === "incoming" ? <button className="btn" onClick={sync}>⟳ {t("Fetch from RS.ge")}</button> : <button className="btn primary" onClick={() => setCreate({ locationId: device.locationId ?? lk.locations[0]?.id, type: 2, startAddress: "", endAddress: "", lines: [{ productId: null, quantity: 1, price: 0 }] })}>+ {t("New waybill")}</button>}
        </>
      }
    >
      <div className="panel" style={{ padding: 0 }}>
        {data && !data.length ? <Empty text={t("No entries yet")} /> : (
          <table className="data">
            <thead><tr><th>{t("No.")}</th><th>{t("Date")}</th><th>{direction === "incoming" ? t("Seller TIN") : t("Buyer TIN")}</th><th className="right">{t("Amount")}</th><th>{t("Status")}</th><th>{t("Stock")}</th><th /></tr></thead>
            <tbody>
              {data?.map((w) => (
                <tr key={w.id}>
                  <td>{w.number ?? w.rs_id}</td><td>{date(w.rs_created_at ?? w.created_at)}</td><td>{direction === "incoming" ? w.seller_tin : w.buyer_tin}</td><td className="right">{money(w.amount)}</td><td><StatusBadge status={w.status} />{w.error && <div className="small error">{w.error}</div>}</td><td>{w.stock_booked ? "✓" : ""}</td>
                  <td className="right nowrap">
                    {direction === "incoming" && !w.stock_booked && w.status !== "rejected" && (
                      <>
                        <button className="btn" onClick={() => setOpen({ ...w, locationId: w.location_id ?? device.locationId ?? lk.locations[0]?.id })}>{t("Check & confirm")}</button>
                        <button className="btn ghost" onClick={() => api.post(`/api/waybills/${w.id}/reject`, {}).then(reload).catch(fail)}>✕</button>
                      </>
                    )}
                    {direction === "outgoing" && w.status === "active" && <button className="btn" onClick={() => api.post(`/api/waybills/${w.id}/close`, {}).then(reload).catch(fail)}>{t("Close")}</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {open && (
        <Modal title={`${t("Waybill")} ${open.number ?? open.rs_id}`} wide onClose={() => setOpen(null)} footer={<button className="btn primary" onClick={confirm}>{t("Confirm and book stock")}</button>}>
          <Field label={t("Location")}><Select empty={false} value={open.locationId} onChange={(v) => setOpen({ ...open, locationId: v })} options={lk.locations.map((l) => ({ value: l.id, label: l.name }))} /></Field>
          <table className="data">
            <thead><tr><th>{t("Waybill line")}</th><th>{t("Quantity")}</th><th className="right">{t("Price")}</th><th>{t("Product")}</th></tr></thead>
            <tbody>
              {(open.lines as Row[]).map((l, i) => (
                <tr key={i}>
                  <td>{l.name}{l.barcode && <div className="small muted">{l.barcode}</div>}</td><td>{l.quantity} {l.unit ?? ""}</td><td className="right">{money(l.price)}</td>
                  <td><Select value={l.productId} onChange={(v) => setOpen({ ...open, lines: (open.lines as Row[]).map((x, j) => (j === i ? { ...x, productId: v } : x)) })} options={lk.products.map((p) => ({ value: p.id, label: p.name }))} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Modal>
      )}
      {create && (
        <Modal title={t("New waybill")} wide onClose={() => setCreate(null)} footer={<button className="btn primary" onClick={() => api.post("/api/waybills", { ...create, activate: true, lines: cl.filter((l) => l.productId || l.name) }).then(() => { setCreate(null); void reload(); }).catch(fail)}>{t("Send to RS.ge")}</button>}>
          <div className="grid cols-2">
            <Field label={t("Type")}><select value={create.type} onChange={(e) => setCreate({ ...create, type: Number(e.target.value) })}>{[[1, "Internal transfer"], [2, "With transport"], [3, "Without transport"], [5, "Return"]].map(([v, l]) => <option key={v} value={v}>{t(String(l))}</option>)}</select></Field>
            <Field label={t("Location")}><Select empty={false} value={create.locationId} onChange={(v) => setCreate({ ...create, locationId: v })} options={lk.locations.map((l) => ({ value: l.id, label: l.name }))} /></Field>
            <Field label={t("Buyer TIN")}><input value={create.buyerTin ?? ""} onChange={(e) => setCreate({ ...create, buyerTin: e.target.value })} /></Field>
            <Field label={t("Buyer name")}><input value={create.buyerName ?? ""} onChange={(e) => setCreate({ ...create, buyerName: e.target.value })} /></Field>
            <Field label={t("Start address")}><input value={create.startAddress} onChange={(e) => setCreate({ ...create, startAddress: e.target.value })} /></Field>
            <Field label={t("End address")}><input value={create.endAddress} onChange={(e) => setCreate({ ...create, endAddress: e.target.value })} /></Field>
            <Field label={t("Driver TIN")}><input value={create.driverTin ?? ""} onChange={(e) => setCreate({ ...create, driverTin: e.target.value })} /></Field>
            <Field label={t("Car number")}><input value={create.carNumber ?? ""} onChange={(e) => setCreate({ ...create, carNumber: e.target.value })} /></Field>
          </div>
          <table className="data">
            <tbody>
              {cl.map((l, i) => (
                <tr key={i}>
                  <td><Select value={l.productId} onChange={(v) => { const p = lk.products.find((x) => x.id === v); setCreate({ ...create, lines: cl.map((x, j) => (j === i ? { ...x, productId: v, price: p?.price ?? x.price } : x)) }); }} options={lk.products.map((p) => ({ value: p.id, label: p.name }))} /></td>
                  <td><input type="number" style={{ width: 80 }} value={l.quantity} onChange={(e) => setCreate({ ...create, lines: cl.map((x, j) => (j === i ? { ...x, quantity: Number(e.target.value) || 1 } : x)) })} /></td>
                  <td><MoneyInput value={l.price} onChange={(c) => setCreate({ ...create, lines: cl.map((x, j) => (j === i ? { ...x, price: c } : x)) })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="btn" onClick={() => setCreate({ ...create, lines: [...cl, { productId: null, quantity: 1, price: 0 }] })}>+ {t("Line")}</button>
        </Modal>
      )}
    </ListPage>
  );
}
