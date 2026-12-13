import { ReactNode, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { useApi } from "../hooks";
import { money } from "../format";
import { t } from "../i18n";
import { Empty, Field, Modal, MoneyInput, useToast } from "./ui";

export type FieldDef = {
  key: string;
  label: string;
  type?: "text" | "number" | "money" | "bool" | "select" | "textarea" | "tags" | "vat" | "date" | "datetime" | "email" | "password";
  options?: { value: string | number; label: string }[];
  /** Load options from an API list: [path, labelKey] */
  source?: [string, string];
  required?: boolean;
  list?: boolean; // show in table
  hideInForm?: boolean;
  placeholder?: string;
};

export const VAT_OPTIONS = [
  { value: 1, label: "19 %" },
  { value: 2, label: "7 %" },
  { value: 3, label: "10,7 %" },
  { value: 4, label: "5,5 %" },
  { value: 5, label: t("0 % (not taxable)") },
  { value: 6, label: t("0 % (exempt)") },
];

type Row = Record<string, any>;

function OptionsLoader({ source, children }: { source: [string, string]; children: (opts: { value: string; label: string }[]) => ReactNode }) {
  const { data } = useApi<Row[]>(source[0]);
  return <>{children((data ?? []).map((r) => ({ value: r.id, label: String(r[source[1]] ?? r.id) })))}</>;
}

export function FormFields({ fields, value, onChange }: { fields: FieldDef[]; value: Row; onChange: (v: Row) => void }) {
  const set = (k: string, v: unknown) => onChange({ ...value, [k]: v });
  return (
    <div className="grid cols-2">
      {fields
        .filter((f) => !f.hideInForm)
        .map((f) => {
          const v = value[f.key];
          let input: ReactNode;
          switch (f.type) {
            case "bool":
              return (
                <label key={f.key} className="check">
                  <input type="checkbox" checked={!!v} onChange={(e) => set(f.key, e.target.checked)} /> {f.label}
                </label>
              );
            case "money":
              input = <MoneyInput value={v} onChange={(c) => set(f.key, c)} />;
              break;
            case "number":
              input = <input type="number" step="any" value={v ?? ""} onChange={(e) => set(f.key, e.target.value === "" ? null : Number(e.target.value))} />;
              break;
            case "vat":
              input = (
                <select value={v ?? 1} onChange={(e) => set(f.key, Number(e.target.value))}>
                  {VAT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              );
              break;
            case "select":
              input = f.source ? (
                <OptionsLoader source={f.source}>
                  {(opts) => (
                    <select value={v ?? ""} onChange={(e) => set(f.key, e.target.value || null)}>
                      <option value="">—</option>
                      {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  )}
                </OptionsLoader>
              ) : (
                <select value={v ?? ""} onChange={(e) => set(f.key, e.target.value || null)}>
                  {!f.required && <option value="">—</option>}
                  {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              );
              break;
            case "textarea":
              input = <textarea rows={3} value={v ?? ""} onChange={(e) => set(f.key, e.target.value)} />;
              break;
            case "tags":
              input = <input value={(v ?? []).join(", ")} placeholder={f.placeholder ?? t("comma separated")} onChange={(e) => set(f.key, e.target.value.split(",").map((s) => s.trim()).filter(Boolean))} />;
              break;
            case "datetime":
              input = <input type="datetime-local" value={v ? String(v).slice(0, 16) : ""} onChange={(e) => set(f.key, e.target.value ? new Date(e.target.value).toISOString() : null)} />;
              break;
            default:
              input = <input type={f.type === "date" ? "date" : f.type === "email" ? "email" : f.type === "password" ? "password" : "text"} value={v ?? ""} placeholder={f.placeholder} onChange={(e) => set(f.key, e.target.value)} />;
          }
          return <Field key={f.key} label={f.label + (f.required ? " *" : "")}>{input}</Field>;
        })}
    </div>
  );
}

const sourceCache = new Map<string, Promise<Row[]>>();
function SourceLabel({ source, id }: { source: [string, string]; id: string }) {
  const [label, setLabel] = useState<string>("…");
  useEffect(() => {
    if (!sourceCache.has(source[0])) sourceCache.set(source[0], api.get<Row[]>(source[0]).catch(() => []));
    void sourceCache.get(source[0])!.then((rows) => setLabel(String(rows.find((r) => r.id === id)?.[source[1]] ?? id)));
  }, [source, id]);
  return <>{label}</>;
}

function display(f: FieldDef, v: unknown): ReactNode {
  if (v == null || v === "") return <span className="muted">—</span>;
  if (f.type === "money") return money(v as number);
  if (f.type === "bool") return v ? "✓" : "";
  if (f.type === "vat") return VAT_OPTIONS.find((o) => o.value === v)?.label;
  if (f.type === "tags") return (v as string[]).join(", ");
  if (f.type === "select" && f.source) return <SourceLabel source={f.source} id={String(v)} />;
  if (f.type === "select" && f.options) return f.options.find((o) => o.value === v)?.label ?? String(v);
  if (f.type === "datetime") return new Date(v as string).toLocaleString();
  return String(v);
}

export interface CrudPageProps {
  title: string;
  path: string;
  fields: FieldDef[];
  defaults?: Row;
  query?: string;
  /** Strip or transform values before saving */
  toPayload?: (row: Row) => Row;
  rowActions?: (row: Row, reload: () => void) => ReactNode;
  extraForm?: (row: Row, setRow: (r: Row) => void) => ReactNode;
  onSelect?: (row: Row) => void;
  canEdit?: boolean;
  search?: boolean;
  /** Additional keys (set by extraForm) to include in the payload */
  extraKeys?: string[];
}

/** Generic list + create/edit dialog for simple resources. */
export function CrudPage({ title, path, fields, defaults = {}, query = "", toPayload, rowActions, extraForm, onSelect, canEdit = true, search = true, extraKeys = [] }: CrudPageProps) {
  const [q, setQ] = useState("");
  const { data, reload, error } = useApi<Row[]>(`/api/${path}?${query}${q ? `&q=${encodeURIComponent(q)}` : ""}`, [q]);
  const [editing, setEditing] = useState<Row | null>(null);
  const { notify, fail } = useToast();
  const listFields = useMemo(() => fields.filter((f) => f.list), [fields]);

  const save = async () => {
    if (!editing) return;
    const payload: Row = {};
    for (const f of fields) if (editing[f.key] !== undefined && !f.hideInForm) payload[f.key] = editing[f.key];
    for (const k of extraKeys) if (editing[k] !== undefined) payload[k] = editing[k];
    const body = toPayload ? toPayload(payload) : payload;
    for (const k of Object.keys(body)) if (body[k] === "" ) body[k] = null;
    try {
      if (editing.id) await api.patch(`/api/${path}/${editing.id}`, body);
      else await api.post(`/api/${path}`, body);
      notify(t("Saved"));
      setEditing(null);
      void reload();
    } catch (e) {
      fail(e);
    }
  };

  const remove = async (row: Row) => {
    if (!confirm(t("Delete this entry?"))) return;
    try {
      await api.del(`/api/${path}/${row.id}`);
      void reload();
    } catch (e) {
      fail(e);
    }
  };

  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{title}</h1>
        <div className="spacer" />
        {search && <input placeholder={t("Search")} value={q} onChange={(e) => setQ(e.target.value)} />}
        {canEdit && <button className="btn primary" onClick={() => setEditing({ ...defaults })}>+ {t("New")}</button>}
      </div>
      {error && <div className="error">{error}</div>}
      <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
        {data && !data.length ? (
          <Empty text={t("No entries yet")} />
        ) : (
          <table className="data">
            <thead>
              <tr>
                {listFields.map((f) => <th key={f.key}>{f.label}</th>)}
                <th />
              </tr>
            </thead>
            <tbody>
              {(data ?? []).map((row) => (
                <tr key={row.id} className="clickable" onClick={() => (onSelect ? onSelect(row) : canEdit && setEditing(row))}>
                  {listFields.map((f) => <td key={f.key}>{display(f, row[f.key])}</td>)}
                  <td className="right nowrap" onClick={(e) => e.stopPropagation()}>
                    {rowActions?.(row, reload)}
                    {canEdit && <button className="btn ghost" onClick={() => setEditing(row)}>✎</button>}
                    {canEdit && <button className="btn ghost" onClick={() => remove(row)}>🗑</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {editing && (
        <Modal
          title={editing.id ? t("Edit") : t("New")}
          onClose={() => setEditing(null)}
          wide
          footer={
            <>
              <button className="btn" onClick={() => setEditing(null)}>{t("Cancel")}</button>
              <button className="btn primary" onClick={save}>{t("Save")}</button>
            </>
          }
        >
          <FormFields fields={fields} value={editing} onChange={setEditing} />
          {extraForm?.(editing, setEditing)}
        </Modal>
      )}
    </div>
  );
}
