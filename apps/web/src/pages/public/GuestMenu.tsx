import { useMemo, useState } from "react";
import { Modal } from "../../components/ui";
import { money } from "../../format";
import { t } from "../../i18n";

/** Menu as returned by the public API (/api/public/.../menu). */
export interface PublicMenu {
  categories: { id: string; name: string; parent_id: string | null }[];
  products: { id: string; name: string; description: string | null; category_id: string | null; price: number; image_url: string | null; allergens: string[] | null; tags: string[] | null; sold_out: boolean; kind: string; parent_id: string | null }[];
  modifierGroups: { id: string; name: string; min_select: number; max_select: number }[];
  modifiers: { id: string; group_id: string; name: string; price: number; is_default: boolean }[];
  productModifierGroups: { product_id: string; group_id: string }[];
}

export interface CartLine {
  key: string;
  productId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  modifierIds: string[];
  modifierNames: string[];
  note?: string;
}

export const cartTotal = (lines: CartLine[]) => lines.reduce((a, l) => a + l.unitPrice * l.quantity, 0);
export const toApiLines = (lines: CartLine[]) => lines.map((l) => ({ productId: l.productId, quantity: l.quantity, modifierIds: l.modifierIds, note: l.note || undefined }));

/** Shared guest-facing menu with modifier selection and a cart, used by QR ordering and the online shop. */
export function GuestMenu({ menu, cart, setCart }: { menu: PublicMenu; cart: CartLine[]; setCart: (c: CartLine[]) => void }) {
  const [category, setCategory] = useState<string | "all">("all");
  const [picking, setPicking] = useState<PublicMenu["products"][number] | null>(null);
  // Variant parents are not sold themselves; their variants are listed instead.
  const products = useMemo(() => {
    const parents = new Set(menu.products.map((p) => p.parent_id).filter(Boolean));
    return menu.products.filter((p) => !parents.has(p.id) && (category === "all" || p.category_id === category));
  }, [menu, category]);
  const usedCategories = menu.categories.filter((c) => menu.products.some((p) => p.category_id === c.id));

  const add = (p: PublicMenu["products"][number], modifierIds: string[] = [], note?: string) => {
    const mods = menu.modifiers.filter((m) => modifierIds.includes(m.id));
    const key = `${p.id}|${modifierIds.sort().join(",")}|${note ?? ""}`;
    const existing = cart.find((l) => l.key === key);
    if (existing) setCart(cart.map((l) => (l.key === key ? { ...l, quantity: l.quantity + 1 } : l)));
    else setCart([...cart, { key, productId: p.id, name: p.name, quantity: 1, unitPrice: p.price + mods.reduce((a, m) => a + m.price, 0), modifierIds, modifierNames: mods.map((m) => m.name), note }]);
  };
  const groupsOf = (productId: string) => menu.productModifierGroups.filter((g) => g.product_id === productId).map((g) => menu.modifierGroups.find((x) => x.id === g.group_id)!).filter(Boolean);

  return (
    <>
      <div className="tabs" style={{ position: "sticky", top: 0, background: "var(--bg)", zIndex: 2 }}>
        <button className={category === "all" ? "active" : ""} onClick={() => setCategory("all")}>{t("All")}</button>
        {usedCategories.map((c) => <button key={c.id} className={category === c.id ? "active" : ""} onClick={() => setCategory(c.id)}>{c.name}</button>)}
      </div>
      {products.map((p) => (
        <div key={p.id} className="menu-item">
          <div>
            <strong>{p.name}</strong>
            {p.description && <div className="desc">{p.description}</div>}
            {!!p.allergens?.length && <div className="small muted">{t("Allergens")}: {p.allergens.join(", ")}</div>}
            {!!p.tags?.length && <div className="row" style={{ gap: 4, marginTop: 4 }}>{p.tags.map((tag) => <span key={tag} className="badge">{t(tag)}</span>)}</div>}
          </div>
          <div style={{ textAlign: "right", minWidth: 90 }}>
            <div>{money(p.price)}</div>
            {p.sold_out ? <span className="badge red">{t("Sold out")}</span> : <button className="btn primary" style={{ marginTop: 4 }} onClick={() => (groupsOf(p.id).length ? setPicking(p) : add(p))}>+</button>}
          </div>
        </div>
      ))}
      {picking && <ModifierPicker product={picking} groups={groupsOf(picking.id)} modifiers={menu.modifiers} onClose={() => setPicking(null)} onAdd={(ids, note) => { add(picking, ids, note); setPicking(null); }} />}
    </>
  );
}

function ModifierPicker({ product, groups, modifiers, onAdd, onClose }: { product: PublicMenu["products"][number]; groups: PublicMenu["modifierGroups"]; modifiers: PublicMenu["modifiers"]; onAdd: (ids: string[], note?: string) => void; onClose: () => void }) {
  const [selected, setSelected] = useState<string[]>(() => modifiers.filter((m) => m.is_default && groups.some((g) => g.id === m.group_id)).map((m) => m.id));
  const [note, setNote] = useState("");
  const toggle = (g: PublicMenu["modifierGroups"][number], id: string) => {
    const inGroup = selected.filter((s) => modifiers.find((m) => m.id === s)?.group_id === g.id);
    if (selected.includes(id)) return setSelected(selected.filter((s) => s !== id));
    if (g.max_select === 1) return setSelected([...selected.filter((s) => !inGroup.includes(s)), id]);
    if (g.max_select && inGroup.length >= g.max_select) return;
    setSelected([...selected, id]);
  };
  const missing = groups.find((g) => selected.filter((s) => modifiers.find((m) => m.id === s)?.group_id === g.id).length < g.min_select);
  const price = product.price + modifiers.filter((m) => selected.includes(m.id)).reduce((a, m) => a + m.price, 0);
  return (
    <Modal title={product.name} onClose={onClose} footer={<button className="btn primary" disabled={!!missing} onClick={() => onAdd(selected, note.trim() || undefined)}>{t("Add")} · {money(price)}</button>}>
      {groups.map((g) => (
        <div key={g.id} style={{ marginBottom: "1rem" }}>
          <h3>{g.name} {g.min_select > 0 && <span className="small muted">({t("required")})</span>}</h3>
          {modifiers.filter((m) => m.group_id === g.id).map((m) => (
            <label key={m.id} className="check" style={{ display: "flex", justifyContent: "space-between", padding: "0.4rem 0" }}>
              <span><input type={g.max_select === 1 ? "radio" : "checkbox"} checked={selected.includes(m.id)} onChange={() => toggle(g, m.id)} /> {m.name}</span>
              {m.price ? <span className="muted">+{money(m.price)}</span> : null}
            </label>
          ))}
        </div>
      ))}
      <textarea placeholder={t("Note (e.g. no onions)")} value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
    </Modal>
  );
}

export function CartList({ cart, setCart }: { cart: CartLine[]; setCart: (c: CartLine[]) => void }) {
  const change = (key: string, d: number) => setCart(cart.flatMap((l) => (l.key !== key ? [l] : l.quantity + d <= 0 ? [] : [{ ...l, quantity: l.quantity + d }])));
  return (
    <table className="data">
      <tbody>
        {cart.map((l) => (
          <tr key={l.key}>
            <td>
              <strong>{l.name}</strong>
              {l.modifierNames.length > 0 && <div className="small muted">{l.modifierNames.join(", ")}</div>}
              {l.note && <div className="small muted">„{l.note}“</div>}
            </td>
            <td className="nowrap">
              <button className="btn" onClick={() => change(l.key, -1)}>−</button> {l.quantity} <button className="btn" onClick={() => change(l.key, 1)}>+</button>
            </td>
            <td className="right">{money(l.unitPrice * l.quantity)}</td>
          </tr>
        ))}
        <tr><td><strong>{t("Total")}</strong></td><td /><td className="right"><strong>{money(cartTotal(cart))}</strong></td></tr>
      </tbody>
    </table>
  );
}
