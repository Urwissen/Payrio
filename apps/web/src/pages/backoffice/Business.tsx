import { useEffect, useState } from "react";
import { api, download, openHtml } from "../../api";
import { CrudPage, VAT_OPTIONS } from "../../components/CrudPage";
import { Field, Kpi, Modal, MoneyInput, StatusBadge, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { date, money, today } from "../../format";
import { t } from "../../i18n";
import { useSession } from "../../session";

/**
 * Back office for invoices (e-invoices), lots and best-before dates, payroll export,
 * sales commission, customer groups and the links to pickup and menu boards.
 */

type Row = Record<string, any>;

function Page({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div>
      <div className="topbar"><h1 style={{ margin: 0 }}>{title}</h1><div className="spacer" />{action}</div>
      {children}
    </div>
  );
}

const customerName = (c: Row) => c.company || [c.first_name, c.last_name].filter(Boolean).join(" ") || c.email || c.customer_number;

// ---------------------------------------------------------------------------
// Invoices
// ---------------------------------------------------------------------------

export function Invoices() {
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const { data, reload } = useApi<Row[]>(`/api/invoices?${new URLSearchParams({ ...(status ? { status } : {}), ...(q ? { q } : {}) })}`);
  const [open, setOpen] = useState<string | null>(null);
  const [create, setCreate] = useState(false);
  const canEdit = useSession().can("customers.manage");
  const openSum = (data ?? []).filter((i) => i.status === "issued" && i.kind === "invoice").reduce((s, i) => s + i.open, 0);
  const overdue = (data ?? []).filter((i) => i.overdue);
  return (
    <Page title={t("Invoices")} action={canEdit ? <button className="btn primary" onClick={() => setCreate(true)}>+ {t("New invoice")}</button> : undefined}>
      <div className="grid cols-3" style={{ marginBottom: "1rem" }}>
        <Kpi label={t("Open receivables")} value={money(openSum)} />
        <Kpi label={t("Overdue")} value={<span className={overdue.length ? "error" : ""}>{overdue.length}</span>} hint={money(overdue.reduce((s, i) => s + i.open, 0))} />
        <Kpi label={t("Invoices")} value={data?.length ?? "…"} hint={t("XRechnung / ZUGFeRD")} />
      </div>
      <div className="row" style={{ marginBottom: "0.5rem" }}>
        <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: "auto" }}>
          <option value="">{t("All")}</option>
          <option value="issued">{t("Open")}</option>
          <option value="paid">{t("paid")}</option>
          <option value="cancelled">{t("cancelled")}</option>
        </select>
        <input placeholder={t("Search")} value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, minWidth: 140 }} />
      </div>
      <div className="panel table-scroll" style={{ padding: 0 }}>
        <table className="data">
          <thead><tr><th>{t("No.")}</th><th>{t("Customer")}</th><th>{t("Date")}</th><th>{t("Due")}</th><th className="right">{t("Amount")}</th><th className="right">{t("Open")}</th><th>{t("Status")}</th></tr></thead>
          <tbody>
            {data?.map((i) => (
              <tr key={i.id} onClick={() => setOpen(i.id)} style={{ cursor: "pointer" }}>
                <td className="nowrap">{i.kind === "credit_note" ? "↩ " : ""}{i.number}</td>
                <td>{i.buyer_name}</td>
                <td>{date(i.issue_date)}</td>
                <td className={i.overdue ? "error" : ""}>{date(i.due_date)}</td>
                <td className="right">{money(i.gross)}</td>
                <td className="right">{i.open > 0 && i.status === "issued" ? money(i.open) : ""}</td>
                <td><StatusBadge status={i.overdue ? "overdue" : i.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && <InvoiceDetail id={open} onClose={() => { setOpen(null); void reload(); }} />}
      {create && <NewInvoice onClose={() => setCreate(false)} onDone={(inv) => { setCreate(false); void reload(); setOpen(inv.id); }} />}
    </Page>
  );
}

function InvoiceDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: inv, reload } = useApi<Row>(`/api/invoices/${id}`);
  // the accountant (accounting.export) may read and download, but not change invoices
  const canEdit = useSession().can("customers.manage");
  const [email, setEmail] = useState("");
  const { fail, notify } = useToast();
  useEffect(() => setEmail(inv?.buyer?.email ?? ""), [inv]);
  if (!inv) return null;
  return (
    <Modal
      title={`${inv.kind === "credit_note" ? t("Credit note") : t("Invoice")} ${inv.number}`}
      onClose={onClose}
      wide
      footer={
        <div className="row">
          <button className="btn" onClick={() => openHtml(`/api/invoices/${id}/html`).catch(fail)}>🖨 {t("Print / PDF")}</button>
          <button className="btn" onClick={() => download(`/api/invoices/${id}/xml`, `${inv.number}.xml`).catch(fail)}>⬇ XRechnung</button>
          <button className="btn" onClick={() => download(`/api/invoices/${id}/xml?profile=en16931`, `${inv.number}-zugferd.xml`).catch(fail)}>⬇ ZUGFeRD XML</button>
          {canEdit && inv.status === "issued" && inv.kind === "invoice" && <button className="btn success" onClick={() => api.post(`/api/invoices/${id}/pay`, {}).then(() => { notify(t("Marked as paid")); void reload(); }).catch(fail)}>✓ {t("Paid")}</button>}
          {canEdit && inv.status !== "cancelled" && inv.kind === "invoice" && (
            <button className="btn danger" onClick={() => { const reason = prompt(t("Reason for the credit note")); if (reason) api.post(`/api/invoices/${id}/credit`, { reason }).then(() => { notify(t("Credit note created")); onClose(); }).catch(fail); }}>↩ {t("Cancel with credit note")}</button>
          )}
        </div>
      }
    >
      {inv.warnings?.length > 0 && <div className="panel" style={{ background: "#fef3c7", marginBottom: "0.5rem" }}>⚠ {inv.warnings.map((w: string) => t(w)).join(" · ")}</div>}
      <div className="grid cols-2">
        <div><strong>{inv.buyer.name}</strong><div className="small">{inv.buyer.street}<br />{inv.buyer.zip} {inv.buyer.city}{inv.buyer.vatId && <><br />{t("VAT ID")} {inv.buyer.vatId}</>}</div></div>
        <div className="small">{t("Date")}: {date(inv.issue_date)}<br />{t("Due")}: {date(inv.due_date)}<br />{inv.buyer_reference && <>{t("Reference")}: {inv.buyer_reference}<br /></>}<StatusBadge status={inv.status} /></div>
      </div>
      <table className="data" style={{ marginTop: "0.5rem" }}>
        <thead><tr><th>{t("Item")}</th><th className="right">{t("Qty")}</th><th className="right">{t("VAT")}</th><th className="right">{t("Net")}</th></tr></thead>
        <tbody>{inv.lines.map((l: Row) => <tr key={l.id}><td>{l.name}</td><td className="right">{l.quantity}</td><td className="right">{l.vatRate} %</td><td className="right">{money(l.netAmount)}</td></tr>)}</tbody>
        <tfoot>
          <tr><td colSpan={3} className="right">{t("Net")}</td><td className="right">{money(inv.net)}</td></tr>
          {inv.taxes.map((x: Row) => <tr key={x.rate}><td colSpan={3} className="right">{t("VAT")} {x.rate} %</td><td className="right">{money(x.tax)}</td></tr>)}
          <tr><td colSpan={3} className="right"><strong>{t("Total")}</strong></td><td className="right"><strong>{money(inv.gross)}</strong></td></tr>
          {inv.paid_amount > 0 && <tr><td colSpan={3} className="right">{t("Paid")}</td><td className="right">{money(inv.paid_amount)}</td></tr>}
        </tfoot>
      </table>
      {inv.notes && <p className="small">{inv.notes}</p>}
      <div className="row" style={{ marginTop: "0.5rem" }}>
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("E-mail")} style={{ flex: 1 }} />
        <button className="btn primary" disabled={!email} onClick={() => api.post(`/api/invoices/${id}/send`, { email }).then(() => { notify(t("Invoice sent")); void reload(); }).catch(fail)}>✉ {t("Send e-invoice")}</button>
      </div>
      {inv.sent_at && <p className="small muted">{t("Sent")} {date(inv.sent_at)}</p>}
    </Modal>
  );
}

function NewInvoice({ onDone, onClose }: { onDone: (inv: Row) => void; onClose: () => void }) {
  const { device } = useSession();
  const { data: customers } = useApi<Row[]>("/api/customers?limit=1000");
  const { data: locations } = useApi<Row[]>("/api/locations");
  const [customerId, setCustomerId] = useState<string>("");
  const [locationId, setLocationId] = useState<string>(device.locationId ?? "");
  const [reference, setReference] = useState("");
  const [lines, setLines] = useState<Row[]>([{ name: "", quantity: 1, unitPrice: 0, vatId: 2 }]);
  const { fail } = useToast();
  useEffect(() => { if (!locationId && locations?.length) setLocationId(locations[0].id); }, [locations, locationId]);
  const total = lines.reduce((s, l) => s + Math.round(l.unitPrice * l.quantity), 0);
  const setLine = (i: number, patch: Row) => setLines(lines.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  return (
    <Modal
      title={t("New invoice")}
      wide
      onClose={onClose}
      footer={<button className="btn primary" disabled={!customerId || !lines.some((l) => l.name)} onClick={() => api.post("/api/invoices", { locationId, customerId, buyerReference: reference || null, lines: lines.filter((l) => l.name) }).then(onDone).catch(fail)}>{t("Create invoice")} · {money(total)}</button>}
    >
      <div className="grid cols-2">
        <Field label={t("Customer")}>
          <select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
            <option value="">—</option>
            {customers?.map((c) => <option key={c.id} value={c.id}>{customerName(c)}</option>)}
          </select>
        </Field>
        <Field label={t("Location")}>
          <select value={locationId} onChange={(e) => setLocationId(e.target.value)}>{locations?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
        </Field>
      </div>
      <Field label={t("Buyer reference / Leitweg-ID")}><input value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
      <p className="small muted">{t("Prices are gross (incl. VAT), as on the menu.")}</p>
      <div className="table-scroll">
        <table className="data">
          <thead><tr><th>{t("Item")}</th><th>{t("Qty")}</th><th>{t("Unit price (gross)")}</th><th>{t("VAT")}</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td><input value={l.name} onChange={(e) => setLine(i, { name: e.target.value })} placeholder={t("e.g. Buffet per person")} /></td>
                <td><input type="number" step="any" style={{ width: 70 }} value={l.quantity} onChange={(e) => setLine(i, { quantity: Number(e.target.value) || 1 })} /></td>
                <td><MoneyInput value={l.unitPrice} onChange={(v) => setLine(i, { unitPrice: v })} style={{ width: 100 }} /></td>
                <td><select value={l.vatId} onChange={(e) => setLine(i, { vatId: Number(e.target.value) })}>{VAT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></td>
                <td><button className="btn ghost" onClick={() => setLines(lines.filter((_, k) => k !== i))}>✕</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button className="btn" onClick={() => setLines([...lines, { name: "", quantity: 1, unitPrice: 0, vatId: 1 }])}>+ {t("Line")}</button>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Lots and best-before dates
// ---------------------------------------------------------------------------

export function Lots() {
  const { device } = useSession();
  const [days, setDays] = useState("7");
  const [q, setQ] = useState("");
  const { data, reload } = useApi<Row[]>(`/api/lots?${new URLSearchParams({ ...(device.locationId ? { locationId: device.locationId } : {}), ...(days ? { expiringDays: days } : {}), ...(q ? { q } : {}) })}`);
  const [trace, setTrace] = useState<string | null>(null);
  const { fail, notify } = useToast();
  const expired = (data ?? []).filter((l) => l.status === "expired");
  return (
    <Page title={t("Lots & best-before dates")} action={<button className="btn" onClick={() => { const lot = prompt(t("Lot number for recall")); if (lot) setTrace(lot); }}>🔎 {t("Recall / trace lot")}</button>}>
      <div className="grid cols-3" style={{ marginBottom: "1rem" }}>
        <Kpi label={t("Expired")} value={<span className={expired.length ? "error" : ""}>{expired.length}</span>} hint={money(expired.reduce((s, l) => s + l.value, 0))} />
        <Kpi label={t("Expiring in 2 days")} value={(data ?? []).filter((l) => l.status === "critical").length} />
        <Kpi label={t("Stock value shown")} value={money((data ?? []).reduce((s, l) => s + l.value, 0))} />
      </div>
      <div className="row" style={{ marginBottom: "0.5rem" }}>
        <select value={days} onChange={(e) => setDays(e.target.value)} style={{ width: "auto" }}>
          <option value="2">{t("Expiring in 2 days")}</option>
          <option value="7">{t("Expiring in 7 days")}</option>
          <option value="30">{t("Expiring in 30 days")}</option>
          <option value="">{t("All open lots")}</option>
        </select>
        <input placeholder={t("Search product or lot")} value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, minWidth: 140 }} />
      </div>
      <div className="panel table-scroll" style={{ padding: 0 }}>
        <table className="data">
          <thead><tr><th>{t("Product")}</th><th>{t("Lot")}</th><th>{t("Best before")}</th><th className="right">{t("Quantity")}</th><th className="right">{t("Value")}</th><th /></tr></thead>
          <tbody>
            {data?.map((l) => (
              <tr key={l.id}>
                <td>{l.product_name}</td>
                <td>{l.lot_number ? <button className="btn ghost" onClick={() => setTrace(l.lot_number)}>{l.lot_number}</button> : "—"}</td>
                <td><span className={`badge ${l.status === "expired" ? "red" : l.status === "critical" ? "amber" : l.status === "soon" ? "blue" : ""}`}>{l.best_before ? `${date(l.best_before)} (${l.days_left} ${t("days")})` : t("no date")}</span></td>
                <td className="right">{l.quantity} {l.unit}</td>
                <td className="right">{money(l.value)}</td>
                <td className="right"><button className="btn danger" onClick={() => api.post(`/api/lots/${l.id}/write-off`, { reason: l.status === "expired" ? "expired" : "spoiled" }).then(() => { notify(t("Booked as waste")); void reload(); }).catch(fail)}>{t("Write off")}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">{t("Enable lots per product in the catalog. Lot number and best-before date are entered on goods receipt; sales use the lot that expires first.")}</p>
      {trace && <TraceDialog lot={trace} onClose={() => setTrace(null)} />}
    </Page>
  );
}

function TraceDialog({ lot, onClose }: { lot: string; onClose: () => void }) {
  const { data } = useApi<Row[]>(`/api/lots/trace?lot=${encodeURIComponent(lot)}`);
  return (
    <Modal title={`${t("Lot")} ${lot}`} onClose={onClose} wide>
      {data && !data.length && <p className="muted">{t("Lot not found")}</p>}
      {data?.map((l) => (
        <div key={l.id} className="panel" style={{ marginBottom: "0.5rem" }}>
          <strong>{l.product_name}</strong> · {t("Supplier")}: {l.supplier_name ?? "—"} · {t("Received")} {date(l.received_at)} · {t("Best before")} {date(l.best_before)}
          <div className="small">{t("Received")}: {l.received_quantity} · {t("Sold")}: {l.sold} · {t("Left")}: {l.quantity} · {t("Customers known")}: {l.customers.length}</div>
          <table className="data">
            <tbody>{l.uses.map((u: Row, i: number) => <tr key={i}><td>{date(u.created_at)}</td><td>{t(u.ref_type)}</td><td>{u.order_number ? `#${u.order_number}` : ""}</td><td className="right">{u.quantity}</td></tr>)}</tbody>
          </table>
        </div>
      ))}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Payroll
// ---------------------------------------------------------------------------

const prevMonth = () => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};

export function Payroll() {
  const [month, setMonth] = useState(prevMonth());
  const { data } = useApi<Row>(`/api/payroll?month=${month}`);
  const { fail } = useToast();
  const h = (m: number) => (m / 60).toFixed(1);
  return (
    <Page
      title={t("Payroll export")}
      action={
        <div className="row">
          <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} style={{ width: "auto" }} />
          <button className="btn primary" onClick={() => download(`/api/payroll/export?month=${month}&format=lodas`, `lodas-${month}.txt`).catch(fail)}>⬇ DATEV LODAS</button>
          <button className="btn" onClick={() => download(`/api/payroll/export?month=${month}&format=csv`, `lohn-${month}.csv`).catch(fail)}>⬇ CSV</button>
        </div>
      }
    >
      <p className="small muted">{t("Sunday, holiday and night surcharges are tax-free under § 3b EStG up to a base wage of 50 €/h: night 25 % (20-6 h), 40 % (0-4 h if started before midnight), Sunday 50 %, public holidays 125 %, 24 Dec from 14 h, 25/26 Dec and 1 May 150 %.")}</p>
      {(data?.missingPersonnelNumbers?.length ?? 0) > 0 && data && <div className="panel" style={{ background: "#fef3c7", marginBottom: "0.5rem" }}>⚠ {t("Personnel number missing")}: {data.missingPersonnelNumbers.join(", ")}</div>}
      <div className="panel table-scroll" style={{ padding: 0 }}>
        <table className="data">
          <thead>
            <tr><th>{t("No.")}</th><th>{t("Employee")}</th><th className="right">{t("Hours")}</th><th className="right">{t("Night 25 %")}</th><th className="right">{t("Night 40 %")}</th><th className="right">{t("Sunday 50 %")}</th><th className="right">{t("Holiday 125 %")}</th><th className="right">{t("Holiday 150 %")}</th><th className="right">{t("Surcharges")}</th><th className="right">{t("Tips")}</th><th className="right">{t("Leave")}</th><th className="right">{t("Sick")}</th><th className="right">{t("Commission")}</th></tr>
          </thead>
          <tbody>
            {data?.rows.map((r: Row) => (
              <tr key={r.employeeId}>
                <td>{r.personnelNumber}</td><td className="nowrap">{r.name}</td><td className="right">{r.hours.toFixed(2)}</td>
                <td className="right">{h(r.sfn.night25)}</td><td className="right">{h(r.sfn.night40)}</td><td className="right">{h(r.sfn.sunday50)}</td><td className="right">{h(r.sfn.holiday125)}</td><td className="right">{h(r.sfn.holiday150)}</td>
                <td className="right" title={`${t("tax-free")}: ${money(r.surcharge.taxFree)}`}>{money(r.surcharge.total)}</td>
                <td className="right">{money(r.tips)}</td><td className="right">{r.vacationDays}</td><td className="right">{r.sickDays}</td><td className="right">{money(r.commission)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data && <p className="small muted">{t("Public holidays")}: {data.holidays.map((d: string) => date(d)).join(", ") || "—"}</p>}
    </Page>
  );
}

// ---------------------------------------------------------------------------
// Commission
// ---------------------------------------------------------------------------

export function Commissions() {
  const first = `${today().slice(0, 7)}-01`;
  const [from, setFrom] = useState(first);
  const [to, setTo] = useState(today());
  const { data } = useApi<Row[]>(`/api/reports/commissions?from=${from}&to=${to}`);
  return (
    <Page title={t("Sales commission")} action={<div className="row"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>}>
      <div className="panel" style={{ padding: 0 }}>
        <table className="data">
          <thead><tr><th>{t("Employee")}</th><th className="right">{t("Net sales")}</th><th className="right">{t("Commission")}</th></tr></thead>
          <tbody>{data?.map((r) => <tr key={r.employee_id}><td>{r.name}</td><td className="right">{money(r.net_sales)}</td><td className="right"><strong>{money(r.commission)}</strong></td></tr>)}</tbody>
        </table>
      </div>
      <p className="small muted">{t("Rates: product, otherwise category, otherwise employee. Set them in the catalog and on the employee.")}</p>
    </Page>
  );
}

// ---------------------------------------------------------------------------
// Customer groups
// ---------------------------------------------------------------------------

export function CustomerGroups() {
  const [prices, setPrices] = useState<Row | null>(null);
  return (
    <>
      <CrudPage
        title={t("Customer groups & price lists")}
        path="customer-groups"
        search={false}
        fields={[
          { key: "name", label: t("Name"), required: true, list: true },
          { key: "discount_percent", label: t("Discount %"), type: "number", list: true },
          { key: "payment_terms_days", label: t("Payment terms (days)"), type: "number", list: true },
          { key: "active", label: t("Active"), type: "bool", list: true },
        ]}
        defaults={{ discount_percent: 0, payment_terms_days: 14, active: true }}
        rowActions={(row) => <button className="btn ghost" onClick={() => setPrices(row)}>{t("Prices")}</button>}
      />
      {prices && <GroupPrices group={prices} onClose={() => setPrices(null)} />}
    </>
  );
}

function GroupPrices({ group, onClose }: { group: Row; onClose: () => void }) {
  const { data: products } = useApi<Row[]>("/api/products?limit=2000");
  const { data: current } = useApi<Row[]>(`/api/customer-groups/${group.id}/prices`);
  const [map, setMap] = useState<Record<string, number>>({});
  const [q, setQ] = useState("");
  const { fail, notify } = useToast();
  useEffect(() => setMap(Object.fromEntries((current ?? []).map((p) => [p.product_id, p.price]))), [current]);
  const list = (products ?? []).filter((p) => p.kind !== "ingredient" && !p.is_deposit && (!q || p.name.toLowerCase().includes(q.toLowerCase())));
  return (
    <Modal
      title={`${t("Prices")}: ${group.name}`}
      wide
      onClose={onClose}
      footer={<button className="btn primary" onClick={() => api.put(`/api/customer-groups/${group.id}/prices`, Object.entries(map).filter(([, v]) => v != null && !Number.isNaN(v)).map(([productId, price]) => ({ productId, price }))).then(() => { notify(t("Saved")); onClose(); }).catch(fail)}>{t("Save")}</button>}
    >
      <input placeholder={t("Search")} value={q} onChange={(e) => setQ(e.target.value)} style={{ width: "100%", marginBottom: "0.5rem" }} />
      <div className="table-scroll" style={{ maxHeight: "60vh" }}>
        <table className="data">
          <thead><tr><th>{t("Product")}</th><th className="right">{t("List price")}</th><th>{t("Group price")}</th></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td className="right">{money(p.price)}</td>
                <td className="row">
                  <MoneyInput value={map[p.id] ?? null} onChange={(v) => setMap({ ...map, [p.id]: v })} placeholder="—" style={{ width: 100 }} />
                  {map[p.id] != null && <button className="btn ghost" onClick={() => { const m = { ...map }; delete m[p.id]; setMap(m); }}>✕</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Screens: pickup board and menu board links
// ---------------------------------------------------------------------------

export function Screens() {
  const { data: locations } = useApi<Row[]>("/api/locations");
  const base = window.location.origin;
  return (
    <Page title={t("Screens & signage")}>
      <div className="grid cols-2">
        {locations?.map((l) => (
          <div key={l.id} className="panel stack">
            <h3 style={{ margin: 0 }}>{l.name}</h3>
            <a className="btn" href={`${base}/board/${l.id}`} target="_blank" rel="noreferrer">📣 {t("Pickup board")}</a>
            <a className="btn" href={`${base}/menu-board/${l.id}`} target="_blank" rel="noreferrer">🍽 {t("Digital menu board")}</a>
            <a className="btn" href={`${base}/menu-board/${l.id}?rotate=1`} target="_blank" rel="noreferrer">🔄 {t("Menu board, one category at a time")}</a>
            <p className="small muted">{t("Open on a TV or tablet in full-screen mode. No login needed; the screens update by themselves.")}</p>
          </div>
        ))}
      </div>
    </Page>
  );
}
