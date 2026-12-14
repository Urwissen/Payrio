import { useState } from "react";
import { api, getToken } from "../../api";
import { CrudPage, FieldDef } from "../../components/CrudPage";
import { Field, Modal, MoneyInput, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { money } from "../../format";
import { t } from "../../i18n";

const PRODUCT_FIELDS: FieldDef[] = [
  { key: "name", label: t("Name"), required: true, list: true },
  { key: "kind", label: t("Type"), type: "select", required: true, list: true, options: ["standard", "weighted", "service", "gift_card", "combo", "ingredient", "variant"].map((v) => ({ value: v, label: t(v) })) },
  { key: "category_id", label: t("Category"), type: "select", source: ["/api/categories", "name"], list: true },
  { key: "price", label: t("Price (gross)"), type: "money", list: true },
  { key: "takeaway_price", label: t("Takeaway price"), type: "money" },
  { key: "cost", label: t("Cost price (net)"), type: "money", list: true },
  { key: "vat_in_house", label: t("VAT eat-in"), type: "vat" },
  { key: "vat_takeaway", label: t("VAT takeaway / retail"), type: "vat" },
  { key: "sku", label: "SKU", list: true },
  { key: "barcode", label: t("Barcode (EAN)") },
  { key: "plu", label: "PLU" },
  { key: "brand", label: t("Brand") },
  { key: "unit", label: t("Unit") },
  { key: "kitchen_station_id", label: t("Kitchen station"), type: "select", source: ["/api/kitchen-stations", "name"] },
  { key: "default_course", label: t("Default course"), type: "number" },
  { key: "prep_minutes", label: t("Preparation time (min)"), type: "number" },
  { key: "reorder_point", label: t("Reorder point"), type: "number" },
  { key: "max_stock", label: t("Max stock"), type: "number" },
  { key: "default_supplier_id", label: t("Default supplier"), type: "select", source: ["/api/suppliers", "name"] },
  { key: "color", label: t("Button colour"), placeholder: "#e76f51" },
  { key: "image_url", label: t("Image URL") },
  { key: "allergens", label: t("Allergens"), type: "tags" },
  { key: "tags", label: t("Tags"), type: "tags" },
  { key: "description", label: t("Description"), type: "textarea" },
  { key: "track_stock", label: t("Track stock"), type: "bool", list: true },
  { key: "serial_tracking", label: t("Serial numbers"), type: "bool" },
  { key: "open_price", label: t("Open price"), type: "bool" },
  { key: "available_online", label: t("Available online / QR"), type: "bool" },
  { key: "sold_out", label: t("Sold out"), type: "bool" },
  { key: "min_age", label: t("Minimum age (youth protection)"), type: "select", options: [{ value: 16, label: "16+" }, { value: 18, label: "18+" }] },
  { key: "deposit_product_id", label: t("Deposit (Pfand)"), type: "select", source: ["/api/products?is_deposit=true", "name"] },
  { key: "is_deposit", label: t("Is a deposit item"), type: "bool" },
  { key: "track_lots", label: t("Lots and best-before dates"), type: "bool" },
  { key: "full_weight_g", label: t("Full bottle weight (g)"), type: "number" },
  { key: "empty_weight_g", label: t("Empty bottle weight (g)"), type: "number" },
  { key: "commission_percent", label: t("Sales commission %"), type: "number" },
];

export function Products() {
  const [detail, setDetail] = useState<any | null>(null);
  return (
    <>
      <CrudPage
        title={t("Products")}
        path="products"
        query="limit=2000"
        fields={PRODUCT_FIELDS}
        defaults={{ kind: "standard", vat_in_house: 1, vat_takeaway: 1, price: 0, cost: 0, available_online: true, unit: "Stück" }}
        rowActions={(row) => (
          <>
            <button className="btn ghost" title={t("Print labels")} onClick={() => { const n = prompt(t("Number of labels"), "1"); if (n) window.open(`/api/labels?ids=${row.id}&copies=${Number(n) || 1}&token=${encodeURIComponent(getToken() ?? "")}`, "_blank"); }}>🏷</button>
            <button className="btn ghost" onClick={() => setDetail(row)}>{t("Details")}</button>
          </>
        )}
      />
      {detail && <ProductDetail productId={detail.id} onClose={() => setDetail(null)} />}
    </>
  );
}

function ProductDetail({ productId, onClose }: { productId: string; onClose: () => void }) {
  const { data, reload } = useApi<any>(`/api/products/${productId}/details`);
  const { data: groups } = useApi<any[]>("/api/modifier-groups");
  const { data: products } = useApi<any[]>("/api/products?limit=2000");
  const { data: locations } = useApi<any[]>("/api/locations");
  const { data: suppliers } = useApi<any[]>("/api/suppliers");
  const [tab, setTab] = useState("modifiers");
  const { notify, fail } = useToast();
  const [attrs, setAttrs] = useState("Größe: S, M, L\nFarbe: Schwarz, Weiß");
  if (!data) return null;
  const p = data.product;
  const save = (path: string, body: unknown) => api.put(`/api/products/${productId}/${path}`, body).then(() => { notify(t("Saved")); void reload(); }).catch(fail);

  return (
    <Modal title={p.name} onClose={onClose} wide>
      <div className="tabs">
        {[["modifiers", t("Modifiers")], ["variants", t("Variants")], ["recipe", t("Recipe / combo")], ["prices", t("Location prices")], ["suppliers", t("Suppliers")], ["stock", t("Stock & serials")]].map(([k, l]) => (
          <button key={k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {tab === "modifiers" && (
        <div className="stack">
          {groups?.map((g) => {
            const on = data.modifierGroups.some((x: any) => x.id === g.id);
            return (
              <label key={g.id} className="check">
                <input type="checkbox" checked={on} onChange={() => save("modifier-groups", on ? data.modifierGroups.filter((x: any) => x.id !== g.id).map((x: any) => x.id) : [...data.modifierGroups.map((x: any) => x.id), g.id])} />
                {g.name} <span className="muted small">(min {g.min_select}, max {g.max_select ?? "∞"})</span>
              </label>
            );
          })}
        </div>
      )}
      {tab === "variants" && (
        <div className="stack">
          <table className="data"><tbody>{data.variants.map((v: any) => <tr key={v.id}><td>{v.name}</td><td>{v.sku}</td><td>{v.barcode}</td><td className="right">{money(v.price)}</td></tr>)}</tbody></table>
          <Field label={t("Generate variants (one attribute per line: Name: value, value)")}><textarea rows={3} value={attrs} onChange={(e) => setAttrs(e.target.value)} /></Field>
          <button
            className="btn primary"
            onClick={() => {
              const attributes = Object.fromEntries(attrs.split("\n").filter((l) => l.includes(":")).map((l) => [l.split(":")[0].trim(), l.split(":")[1].split(",").map((s) => s.trim()).filter(Boolean)]));
              api.post(`/api/products/${productId}/variants`, { attributes, generateBarcodes: true }).then(() => { notify(t("Variants created")); void reload(); }).catch(fail);
            }}
          >
            {t("Generate")}
          </button>
        </div>
      )}
      {tab === "recipe" && <ComponentEditor components={data.components} products={products ?? []} cost={data.recipeCost} price={p.price} onSave={(c) => save("components", c)} />}
      {tab === "prices" && (
        <RowsEditor
          rows={data.locationPrices.map((r: any) => ({ locationId: r.location_id, price: r.price, available: r.available }))}
          template={{ locationId: locations?.[0]?.id, price: p.price, available: true }}
          columns={[
            { key: "locationId", label: t("Location"), render: (v, set) => <select value={v} onChange={(e) => set(e.target.value)}>{locations?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select> },
            { key: "price", label: t("Price"), render: (v, set) => <MoneyInput value={v} onChange={set} /> },
            { key: "available", label: t("Available"), render: (v, set) => <input type="checkbox" checked={v} onChange={(e) => set(e.target.checked)} /> },
          ]}
          onSave={(rows) => save("location-prices", rows)}
        />
      )}
      {tab === "suppliers" && (
        <RowsEditor
          rows={data.suppliers.map((r: any) => ({ supplierId: r.supplier_id, supplierSku: r.supplier_sku, cost: r.cost, packSize: r.pack_size }))}
          template={{ supplierId: suppliers?.[0]?.id, supplierSku: "", cost: p.cost, packSize: 1 }}
          columns={[
            { key: "supplierId", label: t("Supplier"), render: (v, set) => <select value={v} onChange={(e) => set(e.target.value)}>{suppliers?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select> },
            { key: "supplierSku", label: t("Supplier SKU"), render: (v, set) => <input value={v ?? ""} onChange={(e) => set(e.target.value)} /> },
            { key: "cost", label: t("Cost"), render: (v, set) => <MoneyInput value={v} onChange={set} /> },
            { key: "packSize", label: t("Pack size"), render: (v, set) => <input type="number" value={v} onChange={(e) => set(Number(e.target.value))} style={{ width: 80 }} /> },
          ]}
          onSave={(rows) => save("suppliers", rows)}
        />
      )}
      {tab === "stock" && (
        <div className="grid cols-2">
          <table className="data"><thead><tr><th>{t("Location")}</th><th className="right">{t("On hand")}</th><th className="right">{t("Avg. cost")}</th></tr></thead><tbody>{data.stock.map((s: any) => <tr key={s.location_id}><td>{s.location_name}</td><td className="right">{s.on_hand}</td><td className="right">{money(s.avg_cost)}</td></tr>)}</tbody></table>
          <table className="data"><thead><tr><th>{t("Serial number")}</th><th>{t("Status")}</th></tr></thead><tbody>{data.serials.map((s: any) => <tr key={s.id}><td>{s.serial}</td><td>{t(s.status)}</td></tr>)}</tbody></table>
        </div>
      )}
    </Modal>
  );
}

function ComponentEditor({ components, products, cost, price, onSave }: { components: any[]; products: any[]; cost: number; price: number; onSave: (c: any[]) => void }) {
  const [rows, setRows] = useState(components.map((c) => ({ componentId: c.component_id, quantity: c.quantity, wastePercent: c.waste_percent, kind: c.kind })));
  return (
    <div className="stack">
      <p className="muted small">{t("Ingredients are deducted from stock when the product is sold.")} {t("Food cost")}: <strong>{money(cost)}</strong> ({price ? Math.round((cost / (price / 1.07)) * 100) : 0} %)</p>
      {rows.map((r, i) => (
        <div key={i} className="row">
          <select value={r.componentId} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, componentId: e.target.value } : x)))} style={{ flex: 1 }}>
            {products.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.unit})</option>)}
          </select>
          <input type="number" step="any" value={r.quantity} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, quantity: Number(e.target.value) } : x)))} style={{ width: 90 }} />
          <input type="number" step="any" value={r.wastePercent ?? 0} title={t("Waste %")} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, wastePercent: Number(e.target.value) } : x)))} style={{ width: 70 }} />
          <select value={r.kind} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, kind: e.target.value } : x)))} style={{ width: "auto" }}>
            <option value="recipe">{t("Ingredient")}</option>
            <option value="combo">{t("Combo item")}</option>
          </select>
          <button className="btn ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <div className="row">
        <button className="btn" onClick={() => setRows([...rows, { componentId: products[0]?.id, quantity: 1, wastePercent: 0, kind: "recipe" }])}>+ {t("Add")}</button>
        <button className="btn primary" onClick={() => onSave(rows)}>{t("Save")}</button>
      </div>
    </div>
  );
}

function RowsEditor({ rows: initial, template, columns, onSave }: { rows: any[]; template: any; columns: { key: string; label: string; render: (v: any, set: (v: any) => void) => React.ReactNode }[]; onSave: (rows: any[]) => void }) {
  const [rows, setRows] = useState(initial);
  return (
    <div className="stack">
      <table className="data">
        <thead><tr>{columns.map((c) => <th key={c.key}>{c.label}</th>)}<th /></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {columns.map((c) => <td key={c.key}>{c.render(r[c.key], (v) => setRows(rows.map((x, j) => (j === i ? { ...x, [c.key]: v } : x))))}</td>)}
              <td><button className="btn ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row">
        <button className="btn" onClick={() => setRows([...rows, { ...template }])}>+ {t("Add")}</button>
        <button className="btn primary" onClick={() => onSave(rows)}>{t("Save")}</button>
      </div>
    </div>
  );
}

export function Categories() {
  return (
    <CrudPage
      title={t("Categories")}
      path="categories"
      search={false}
      fields={[
        { key: "name", label: t("Name"), required: true, list: true },
        { key: "parent_id", label: t("Parent category"), type: "select", source: ["/api/categories", "name"] },
        { key: "color", label: t("Colour"), list: true },
        { key: "sort", label: t("Sort order"), type: "number", list: true },
        { key: "kitchen_station_id", label: t("Kitchen station"), type: "select", source: ["/api/kitchen-stations", "name"], list: true },
        { key: "default_course", label: t("Default course"), type: "number" },
        { key: "visible_pos", label: t("Visible on POS"), type: "bool" },
        { key: "visible_online", label: t("Visible online"), type: "bool" },
        { key: "commission_percent", label: t("Sales commission %"), type: "number" },
      ]}
      defaults={{ visible_pos: true, visible_online: true, sort: 0 }}
    />
  );
}

export function Modifiers() {
  const [group, setGroup] = useState<any | null>(null);
  return group ? (
    <div>
      <button className="btn" onClick={() => setGroup(null)}>← {t("Modifier groups")}</button>
      <CrudPage
        title={`${t("Modifiers")}: ${group.name}`}
        path="modifiers"
        query={`group_id=${group.id}`}
        search={false}
        defaults={{ group_id: group.id, price: 0 }}
        fields={[
          { key: "group_id", label: "", hideInForm: true },
          { key: "name", label: t("Name"), required: true, list: true },
          { key: "price", label: t("Surcharge"), type: "money", list: true },
          { key: "product_id", label: t("Linked product (for stock)"), type: "select", source: ["/api/products?limit=2000", "name"] },
          { key: "sort", label: t("Sort order"), type: "number" },
          { key: "is_default", label: t("Preselected"), type: "bool", list: true },
        ]}
        extraKeys={["group_id"]}
      />
    </div>
  ) : (
    <CrudPage
      title={t("Modifier groups")}
      path="modifier-groups"
      search={false}
      onSelect={setGroup}
      fields={[
        { key: "name", label: t("Name"), required: true, list: true },
        { key: "min_select", label: t("Minimum selections"), type: "number", list: true },
        { key: "max_select", label: t("Maximum selections"), type: "number", list: true },
        { key: "sort", label: t("Sort order"), type: "number" },
      ]}
      defaults={{ min_select: 0 }}
    />
  );
}

export function Promotions() {
  const { data: categories } = useApi<any[]>("/api/categories");
  return (
    <div className="stack">
      <CrudPage
        title={t("Promotions")}
        path="promotions"
        search={false}
        fields={[
          { key: "name", label: t("Name"), required: true, list: true },
          { key: "active", label: t("Active"), type: "bool", list: true },
        ]}
        defaults={{ active: true, rule: { type: "percent_off", percent: 10 } }}
        extraKeys={["rule"]}
        extraForm={(row, setRow) => <RuleEditor rule={row.rule ?? {}} categories={categories ?? []} onChange={(rule) => setRow({ ...row, rule })} />}
      />
      <CrudPage
        title={t("Preset discounts")}
        path="discounts"
        search={false}
        fields={[
          { key: "name", label: t("Name"), required: true, list: true },
          { key: "type", label: t("Type"), type: "select", required: true, list: true, options: [{ value: "percent", label: "%" }, { value: "amount", label: "€ (cents)" }] },
          { key: "value", label: t("Value (percent or cents)"), type: "number", list: true },
          { key: "requires_manager", label: t("Requires manager"), type: "bool", list: true },
        ]}
        defaults={{ type: "percent", value: 10 }}
      />
    </div>
  );
}

function RuleEditor({ rule, categories, onChange }: { rule: any; categories: any[]; onChange: (r: any) => void }) {
  const set = (k: string, v: unknown) => onChange({ ...rule, [k]: v });
  const sched = rule.schedule ?? {};
  return (
    <div className="stack" style={{ marginTop: "1rem" }}>
      <h3>{t("Rule")}</h3>
      <div className="grid cols-3">
        <Field label={t("Type")}>
          <select value={rule.type} onChange={(e) => set("type", e.target.value)}>
            <option value="percent_off">{t("Percent off")}</option>
            <option value="buy_x_get_y">{t("Buy X get Y")}</option>
            <option value="bundle_price">{t("Bundle price (menu)")}</option>
          </select>
        </Field>
        {rule.type !== "bundle_price" && <Field label={t("Discount %")}><input type="number" value={rule.percent ?? 0} onChange={(e) => set("percent", Number(e.target.value))} /></Field>}
        {rule.type === "buy_x_get_y" && (
          <>
            <Field label={t("Buy")}><input type="number" value={rule.buy ?? 2} onChange={(e) => set("buy", Number(e.target.value))} /></Field>
            <Field label={t("Get")}><input type="number" value={rule.get ?? 1} onChange={(e) => set("get", Number(e.target.value))} /></Field>
          </>
        )}
        {rule.type === "bundle_price" && <Field label={t("Bundle price (cents)")}><input type="number" value={rule.price ?? 0} onChange={(e) => set("price", Number(e.target.value))} /></Field>}
      </div>
      {rule.type !== "bundle_price" ? (
        <Field label={t("Categories (empty = all)")}>
          <select multiple value={rule.categoryIds ?? []} onChange={(e) => set("categoryIds", [...e.target.selectedOptions].map((o) => o.value))} style={{ height: 100 }}>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
      ) : (
        <Field label={t("Bundle groups: one category per group")}>
          <select multiple value={(rule.groups ?? []).map((g: any) => g.categoryIds?.[0])} onChange={(e) => set("groups", [...e.target.selectedOptions].map((o) => ({ categoryIds: [o.value] })))} style={{ height: 100 }}>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
      )}
      <h3>{t("Schedule (happy hour)")}</h3>
      <div className="grid cols-4">
        <Field label={t("From")}><input type="time" value={sched.from ?? ""} onChange={(e) => set("schedule", { ...sched, from: e.target.value || undefined })} /></Field>
        <Field label={t("To")}><input type="time" value={sched.to ?? ""} onChange={(e) => set("schedule", { ...sched, to: e.target.value || undefined })} /></Field>
        <Field label={t("Start date")}><input type="date" value={sched.startDate ?? ""} onChange={(e) => set("schedule", { ...sched, startDate: e.target.value || undefined })} /></Field>
        <Field label={t("End date")}><input type="date" value={sched.endDate ?? ""} onChange={(e) => set("schedule", { ...sched, endDate: e.target.value || undefined })} /></Field>
      </div>
      <div className="row">
        {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d, i) => (
          <label key={d} className="check">
            <input type="checkbox" checked={(sched.weekdays ?? []).includes(i)} onChange={(e) => set("schedule", { ...sched, weekdays: e.target.checked ? [...(sched.weekdays ?? []), i] : (sched.weekdays ?? []).filter((x: number) => x !== i) })} />
            {t(d)}
          </label>
        ))}
      </div>
    </div>
  );
}
