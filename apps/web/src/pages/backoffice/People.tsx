import { useState } from "react";
import { LANGUAGE_NAMES, LANGUAGES, PERMISSIONS, PROFILE_IDS, WORKSPACES } from "@payrio/core";
import { api } from "../../api";
import { CrudPage } from "../../components/CrudPage";
import { Field, Modal, MoneyInput, StatusBadge, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { date, dateTime, money, today } from "../../format";
import { t } from "../../i18n";

export function Customers() {
  const [detail, setDetail] = useState<any | null>(null);
  return (
    <>
      <CrudPage
        title={t("Customers")}
        path="customers"
        fields={[
          { key: "customer_number", label: t("No."), list: true, hideInForm: true },
          { key: "first_name", label: t("First name"), list: true },
          { key: "last_name", label: t("Last name"), list: true },
          { key: "company", label: t("Company"), list: true },
          { key: "email", label: t("E-mail"), list: true },
          { key: "phone", label: t("Phone") },
          { key: "birthday", label: t("Birthday"), type: "date" },
          { key: "street", label: t("Street") },
          { key: "zip", label: t("ZIP") },
          { key: "city", label: t("City") },
          { key: "country", label: t("Country") },
          { key: "vat_id", label: t("VAT ID") },
          { key: "group_id", label: t("Customer group"), type: "select", source: ["/api/customer-groups", "name"], list: true },
          { key: "invoice_email", label: t("Invoice e-mail"), type: "email" },
          { key: "buyer_reference", label: t("Buyer reference / Leitweg-ID") },
          { key: "credit_limit", label: t("Credit limit (house account)"), type: "money" },
          { key: "allergies", label: t("Allergies") },
          { key: "tags", label: t("Tags"), type: "tags" },
          { key: "notes", label: t("Notes"), type: "textarea" },
          { key: "marketing_opt_in", label: t("Marketing consent"), type: "bool" },
          { key: "loyalty_points", label: t("Points"), list: true, hideInForm: true },
          { key: "lifetime_spend", label: t("Revenue"), type: "money", list: true, hideInForm: true },
        ]}
        rowActions={(row) => <button className="btn ghost" onClick={() => setDetail(row)}>{t("History")}</button>}
      />
      {detail && <CustomerDetail customer={detail} onClose={() => setDetail(null)} />}
    </>
  );
}

function CustomerDetail({ customer, onClose }: { customer: any; onClose: () => void }) {
  const { data } = useApi<any>(`/api/customers/${customer.id}/history`);
  const { data: c, reload } = useApi<any>(`/api/customers/${customer.id}`);
  const [points, setPoints] = useState(0);
  const [settle, setSettle] = useState(0);
  const { fail, notify } = useToast();
  if (!data || !c) return null;
  return (
    <Modal title={[c.first_name, c.last_name].filter(Boolean).join(" ") || c.company} onClose={onClose} wide>
      <div className="grid cols-3">
        <div className="panel"><div className="muted small">{t("Points")}</div><strong>{c.loyalty_points}</strong></div>
        <div className="panel"><div className="muted small">{t("Revenue")}</div><strong>{money(c.lifetime_spend)}</strong> · {c.visit_count} {t("visits")}</div>
        <div className="panel"><div className="muted small">{t("Open balance (house account)")}</div><strong>{money(c.account_balance)}</strong></div>
      </div>
      <div className="row" style={{ margin: "1rem 0" }}>
        <input type="number" value={points} onChange={(e) => setPoints(Number(e.target.value))} style={{ width: 100 }} />
        <button className="btn" onClick={() => api.post(`/api/customers/${c.id}/loyalty`, { points, reason: "manual" }).then(() => { notify(t("Saved")); void reload(); }).catch(fail)}>{t("Adjust points")}</button>
        {c.account_balance > 0 && (
          <>
            <MoneyInput value={settle} onChange={setSettle} style={{ width: 100 }} />
            <button className="btn" onClick={() => api.post(`/api/customers/${c.id}/settle`, { amount: settle, method: "other" }).then(() => { notify(t("Saved")); void reload(); }).catch(fail)}>{t("Record payment")}</button>
          </>
        )}
      </div>
      <h3>{t("Orders")}</h3>
      <table className="data"><tbody>{data.orders.map((o: any) => <tr key={o.id}><td>#{o.number}</td><td>{dateTime(o.closed_at)}</td><td><StatusBadge status={o.status} /></td><td className="right">{money(o.total)}</td></tr>)}</tbody></table>
      <h3 style={{ marginTop: "1rem" }}>{t("Reservations")}</h3>
      <table className="data"><tbody>{data.reservations.map((r: any) => <tr key={r.id}><td>{dateTime(r.starts_at)}</td><td>{r.party_size}</td><td><StatusBadge status={r.status} /></td></tr>)}</tbody></table>
      <h3 style={{ marginTop: "1rem" }}>{t("Loyalty")}</h3>
      <table className="data"><tbody>{data.loyalty.map((l: any) => <tr key={l.id}><td>{dateTime(l.created_at)}</td><td>{t(l.reason)}</td><td className="right">{l.points}</td></tr>)}</tbody></table>
    </Modal>
  );
}

export function GiftCards() {
  const [q, setQ] = useState("");
  const { data, reload } = useApi<any[]>(`/api/gift-cards?q=${encodeURIComponent(q)}`, [q]);
  const [issuing, setIssuing] = useState(false);
  const [value, setValue] = useState(2500);
  const [reason, setReason] = useState("");
  const [detail, setDetail] = useState<any | null>(null);
  const { fail, notify } = useToast();
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Gift cards")}</h1>
        <div className="spacer" />
        <input placeholder={t("Code")} value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn primary" onClick={() => setIssuing(true)}>+ {t("Issue free card")}</button>
      </div>
      <p className="small muted">{t("Gift cards are sold on the POS with the gift card product. Cards issued here are free (e.g. compensation) and not a sale.")}</p>
      <div className="panel" style={{ padding: 0 }}>
        <table className="data">
          <thead><tr><th>{t("Code")}</th><th>{t("Issued")}</th><th>{t("Valid until")}</th><th className="right">{t("Initial value")}</th><th className="right">{t("Balance")}</th><th>{t("Status")}</th><th /></tr></thead>
          <tbody>
            {data?.map((g) => (
              <tr key={g.id} className="clickable" onClick={() => api.get(`/api/gift-cards/${g.code}`).then(setDetail)}>
                <td><code>{g.code}</code></td><td>{date(g.created_at)}</td><td>{date(g.expires_at)}</td><td className="right">{money(g.initial_value)}</td><td className="right">{money(g.balance)}</td><td><StatusBadge status={g.status} /></td>
                <td onClick={(e) => e.stopPropagation()}>
                  <button className="btn ghost" onClick={() => api.post(`/api/gift-cards/${g.code}/status`, { status: g.status === "active" ? "blocked" : "active" }).then(reload).catch(fail)}>{g.status === "active" ? t("Block") : t("Unblock")}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {issuing && (
        <Modal title={t("Issue free card")} onClose={() => setIssuing(false)} footer={<button className="btn primary" disabled={!reason} onClick={() => api.post("/api/gift-cards", { value, reason }).then((g) => { notify(`${t("Card issued")}: ${g.code}`); setIssuing(false); void reload(); }).catch(fail)}>{t("Issue")}</button>}>
          <Field label={t("Value")}><MoneyInput value={value} onChange={setValue} /></Field>
          <Field label={t("Reason")}><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </Modal>
      )}
      {detail && (
        <Modal title={detail.code} onClose={() => setDetail(null)}>
          <table className="data"><tbody>{detail.transactions.map((tx: any) => <tr key={tx.id}><td>{dateTime(tx.created_at)}</td><td>{t(tx.type)}</td><td className="right">{money(tx.amount)}</td></tr>)}</tbody></table>
        </Modal>
      )}
    </div>
  );
}

export function Employees() {
  const { data: locations } = useApi<any[]>("/api/locations");
  return (
    <CrudPage
      title={t("Employees")}
      path="employees"
      fields={[
        { key: "first_name", label: t("First name"), required: true, list: true },
        { key: "last_name", label: t("Last name"), list: true },
        { key: "role_id", label: t("Role"), type: "select", source: ["/api/roles", "name"], required: true, list: true },
        { key: "email", label: t("E-mail (back office login)"), type: "email", list: true },
        { key: "phone", label: t("Phone") },
        { key: "pin", label: t("New PIN (4-8 digits)"), type: "password" },
        { key: "password", label: t("New password (min. 8)"), type: "password" },
        { key: "hourly_wage", label: t("Hourly wage"), type: "money" },
        { key: "personnel_number", label: t("Personnel number (payroll)") },
        { key: "commission_percent", label: t("Sales commission %"), type: "number" },
        { key: "tip_weight", label: t("Tip pool weight"), type: "number" },
        { key: "positions", label: t("Positions (e.g. Service, Küche, Bar)"), type: "tags", list: true },
        { key: "contract_hours_week", label: t("Contract hours per week"), type: "number" },
        { key: "max_hours_week", label: t("Max. hours per week"), type: "number" },
        { key: "vacation_days_year", label: t("Vacation days per year"), type: "number" },
        { key: "color", label: t("Colour") },
        { key: "language", label: t("Language (empty = default)"), type: "select", options: LANGUAGES.map((l) => ({ value: l, label: LANGUAGE_NAMES[l] })) },
        { key: "notify_channel", label: t("Team notifications via"), type: "select", options: [{ value: "telegram", label: "Telegram" }, { value: "whatsapp", label: "WhatsApp" }, { value: "sms", label: "SMS" }, { value: "email", label: t("E-mail") }] },
        { key: "telegram_chat_id", label: t("Telegram chat ID (or connect in the inbox)") },
        { key: "has_pin", label: "PIN", type: "bool", list: true, hideInForm: true },
      ]}
      defaults={{ role_id: "role_server", location_ids: [] }}
      extraKeys={["location_ids"]}
      toPayload={(p) => {
        if (!p.pin) delete p.pin;
        if (!p.password) delete p.password;
        if (!p.email) p.email = null;
        return p;
      }}
      extraForm={(row, setRow) => (
        <div style={{ marginTop: "1rem" }}>
          <h3>{t("Locations (none = all)")}</h3>
          <div className="row">
            {locations?.map((l) => (
              <label key={l.id} className="check">
                <input type="checkbox" checked={(row.location_ids ?? []).includes(l.id)} onChange={(e) => setRow({ ...row, location_ids: e.target.checked ? [...(row.location_ids ?? []), l.id] : (row.location_ids ?? []).filter((x: string) => x !== l.id) })} />
                {l.name}
              </label>
            ))}
          </div>
        </div>
      )}
    />
  );
}

export function Roles() {
  return (
    <CrudPage
      title={t("Roles & permissions")}
      path="roles"
      search={false}
      fields={[
        { key: "name", label: t("Name"), required: true, list: true },
        {
          key: "profile", label: t("Workspace (home screen and menu)"), type: "select", list: true,
          options: PROFILE_IDS.map((id) => ({ value: id, label: `${WORKSPACES[id].icon} ${t(WORKSPACES[id].label)}` })),
        },
      ]}
      defaults={{ permissions: ["pos.sell"] }}
      extraKeys={["permissions"]}
      extraForm={(row, setRow) => (
        <>
        <p className="small muted" style={{ marginTop: "0.75rem" }}>
          {row.profile ? t(WORKSPACES[row.profile as keyof typeof WORKSPACES]?.summary ?? "") : t("Without a workspace it is derived from the permissions.")}
        </p>
        <div className="grid cols-3" style={{ marginTop: "1rem" }}>
          {PERMISSIONS.map((p) => (
            <label key={p} className="check">
              <input type="checkbox" checked={(row.permissions ?? []).includes(p)} onChange={(e) => setRow({ ...row, permissions: e.target.checked ? [...(row.permissions ?? []), p] : row.permissions.filter((x: string) => x !== p) })} />
              {t(p)}
            </label>
          ))}
        </div>
        </>
      )}
    />
  );
}

export function Timesheets() {
  const [from, setFrom] = useState(new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(today());
  const { data, reload } = useApi<any>(`/api/timeclock/sheet?from=${from}&to=${to}`, [from, to]);
  const { data: locations } = useApi<any[]>("/api/locations");
  const [loc, setLoc] = useState("");
  const { data: pool } = useApi<any>(loc ? `/api/timeclock/tip-pool?from=${from}&to=${to}&location_id=${loc}` : null, [from, to, loc]);
  const [edit, setEdit] = useState<any | null>(null);
  const { fail } = useToast();
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Timesheets")}</h1>
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <div className="grid cols-2">
        <div className="panel">
          <h3>{t("Summary")}</h3>
          <table className="data"><thead><tr><th>{t("Employee")}</th><th className="right">{t("Hours")}</th><th className="right">{t("Labour cost")}</th><th className="right">{t("Declared tips")}</th></tr></thead>
            <tbody>{data?.summary.map((s: any) => <tr key={s.employee_id}><td>{s.name}</td><td className="right">{(s.minutes / 60).toFixed(2)}</td><td className="right">{money(s.cost)}</td><td className="right">{money(s.tips)}</td></tr>)}</tbody>
          </table>
        </div>
        <div className="panel">
          <h3>{t("Tip pool")}</h3>
          <select value={loc} onChange={(e) => setLoc(e.target.value)}><option value="">{t("Choose location")}</option>{locations?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
          {pool && (
            <>
              <p>{t("Tips in period")}: <strong>{money(pool.pool)}</strong></p>
              <table className="data"><tbody>{pool.shares.map((s: any) => <tr key={s.employeeId}><td>{s.name}</td><td className="right">{money(s.amount)}</td></tr>)}</tbody></table>
            </>
          )}
        </div>
      </div>
      <div className="panel" style={{ padding: 0, marginTop: "1rem" }}>
        <table className="data">
          <thead><tr><th>{t("Employee")}</th><th>{t("Clock in")}</th><th>{t("Clock out")}</th><th className="right">{t("Breaks")}</th><th className="right">{t("Worked")}</th><th>{t("Warnings")}</th></tr></thead>
          <tbody>
            {data?.entries.map((e: any) => (
              <tr key={e.id} className="clickable" onClick={() => setEdit(e)}>
                <td>{e.first_name} {e.last_name}</td><td>{dateTime(e.clock_in)}</td><td>{e.clock_out ? dateTime(e.clock_out) : <span className="badge amber">{t("open")}</span>}</td>
                <td className="right">{e.breaks.length}</td><td className="right">{Math.floor(e.worked_minutes / 60)}:{String(e.worked_minutes % 60).padStart(2, "0")}</td>
                <td>{e.warnings.map((w: any) => <div key={w.code} className="small error">{t(w.message)}</div>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <Modal title={t("Edit time entry")} onClose={() => setEdit(null)} footer={<button className="btn primary" onClick={() => api.patch(`/api/time-entries/${edit.id}`, { clock_in: edit.clock_in, clock_out: edit.clock_out }).then(() => { setEdit(null); void reload(); }).catch(fail)}>{t("Save")}</button>}>
          <Field label={t("Clock in")}><input type="datetime-local" value={toLocal(edit.clock_in)} onChange={(e) => setEdit({ ...edit, clock_in: new Date(e.target.value).toISOString() })} /></Field>
          <Field label={t("Clock out")}><input type="datetime-local" value={edit.clock_out ? toLocal(edit.clock_out) : ""} onChange={(e) => setEdit({ ...edit, clock_out: e.target.value ? new Date(e.target.value).toISOString() : null })} /></Field>
        </Modal>
      )}
    </div>
  );
}

const toLocal = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

export function Shifts() {
  return (
    <CrudPage
      title={t("Shift planning")}
      path="shifts"
      search={false}
      fields={[
        { key: "employee_id", label: t("Employee"), type: "select", source: ["/api/employees", "first_name"], required: true, list: true },
        { key: "location_id", label: t("Location"), type: "select", source: ["/api/locations", "name"], required: true, list: true },
        { key: "starts_at", label: t("Start"), type: "datetime", required: true, list: true },
        { key: "ends_at", label: t("End"), type: "datetime", required: true, list: true },
        { key: "position", label: t("Position"), list: true },
        { key: "note", label: t("Note") },
        { key: "published", label: t("Published"), type: "bool", list: true },
      ]}
    />
  );
}
