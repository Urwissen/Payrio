import { useEffect, useMemo, useState } from "react";
import { tipSuggestions } from "@payrio/core";
import { api, isQueued, mutate } from "../../api";
import { AmountPad, Field, Modal, useToast } from "../../components/ui";
import { money } from "../../format";
import { t } from "../../i18n";
import { useApi } from "../../hooks";
import { PaymentLinkDialog, QrPaymentDialog } from "./Extras";
import { Catalog, groupsFor, Product } from "./catalog";

export interface DraftLine {
  key: string;
  productId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  vatId: number;
  modifierIds: string[];
  modifierNames: string[];
  modifierTotal: number;
  note?: string;
  seat?: number | null;
  course?: number | null;
  price?: number;
  serialNumber?: string | null;
  giftCardCode?: string | null;
  hold?: boolean;
  ageVerified?: boolean;
}

/** Item options: variants, modifiers, open price, serial number, note, seat, course. */
export function ItemDialog({
  catalog,
  product,
  orderType,
  onAdd,
  onClose,
  initial,
}: {
  catalog: Catalog;
  product: Product;
  orderType: string;
  onAdd: (line: DraftLine) => void;
  onClose: () => void;
  initial?: Partial<DraftLine>;
}) {
  const variants = catalog.products.filter((p) => p.parent_id === product.id);
  const [variant, setVariant] = useState<Product | null>(null);
  const target = variant ?? product;
  const groups = useMemo(() => groupsFor(catalog, target.id), [catalog, target.id]);
  const [selected, setSelected] = useState<string[]>(() => initial?.modifierIds ?? groups.flatMap((g) => g.modifiers.filter((m) => m.is_default).map((m) => m.id)));
  const [quantity, setQuantity] = useState(initial?.quantity ?? 1);
  const [note, setNote] = useState(initial?.note ?? "");
  const [seat, setSeat] = useState<number | null>(initial?.seat ?? null);
  const [course, setCourse] = useState<number | null>(initial?.course ?? target.default_course ?? catalog.categories.find((c) => c.id === target.category_id)?.default_course ?? null);
  const [price, setPrice] = useState(initial?.price ?? 0);
  const [serial, setSerial] = useState(initial?.serialNumber ?? "");
  const [giftCode, setGiftCode] = useState("");
  const [hold, setHold] = useState(false);
  const needsPrice = target.open_price || target.kind === "gift_card";

  const toggle = (groupId: string, id: string, max: number | null) => {
    setSelected((s) => {
      if (s.includes(id)) return s.filter((x) => x !== id);
      const inGroup = s.filter((x) => catalog.modifiers.find((m) => m.id === x)?.group_id === groupId);
      if (max === 1) return [...s.filter((x) => !inGroup.includes(x)), id];
      if (max != null && inGroup.length >= max) return s;
      return [...s, id];
    });
  };
  const missing = groups.find((g) => selected.filter((id) => g.modifiers.some((m) => m.id === id)).length < g.group.min_select);
  const mods = catalog.modifiers.filter((m) => selected.includes(m.id));
  const unitPrice = needsPrice ? price : orderType !== "dine_in" && target.takeaway_price != null ? target.takeaway_price : target.price;
  const total = (unitPrice + mods.reduce((a, m) => a + m.price, 0)) * quantity;

  if (variants.length && !variant) {
    return (
      <Modal title={product.name} onClose={onClose}>
        <div className="products" style={{ padding: 0 }}>
          {variants.map((v) => (
            <button key={v.id} className={`product-tile ${v.sold_out ? "soldout" : ""}`} onClick={() => setVariant(v)}>
              <span className="name">{Object.values(v.attributes ?? {}).join(" / ") || v.name}</span>
              <span className="price">{money(v.price)}{v.on_hand != null && ` · ${v.on_hand} ${t("in stock")}`}</span>
            </button>
          ))}
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title={target.name}
      onClose={onClose}
      wide={groups.length > 1}
      footer={
        <>
          <button className="btn" onClick={onClose}>{t("Cancel")}</button>
          <button
            className="btn primary big"
            disabled={!!missing || (needsPrice && price <= 0) || (target.serial_tracking && !serial)}
            onClick={() =>
              onAdd({
                key: crypto.randomUUID(),
                productId: target.id,
                name: target.name,
                quantity: target.serial_tracking ? 1 : quantity,
                unitPrice,
                vatId: orderType === "dine_in" ? target.vat_in_house : target.vat_takeaway,
                modifierIds: selected,
                modifierNames: mods.map((m) => m.name),
                modifierTotal: mods.reduce((a, m) => a + m.price, 0),
                note: note || undefined,
                seat,
                course,
                price: needsPrice ? price : undefined,
                serialNumber: serial || null,
                giftCardCode: giftCode || null,
                hold,
              })
            }
          >
            {t("Add")} · {money(total)}
          </button>
        </>
      }
    >
      <div className="stack">
        {groups.map(({ group, modifiers }) => (
          <div key={group.id}>
            <h3>
              {group.name}{" "}
              <span className="small muted">
                {group.min_select > 0 ? t("required") : t("optional")}
                {group.max_select ? ` · max ${group.max_select}` : ""}
              </span>
            </h3>
            <div className="row">
              {modifiers.map((m) => (
                <button key={m.id} className={`btn ${selected.includes(m.id) ? "primary" : ""}`} onClick={() => toggle(group.id, m.id, group.max_select)}>
                  {m.name}
                  {m.price ? ` +${money(m.price)}` : ""}
                </button>
              ))}
            </div>
          </div>
        ))}
        {needsPrice && (
          <div style={{ maxWidth: 320 }}>
            <h3>{target.kind === "gift_card" ? t("Gift card value") : t("Price")}</h3>
            <AmountPad value={price} onChange={setPrice} />
          </div>
        )}
        {target.kind === "gift_card" && (
          <Field label={t("Reload existing card (optional code)")}>
            <input value={giftCode} onChange={(e) => setGiftCode(e.target.value.toUpperCase())} placeholder="PAYR-XXXX-XXXX-XXXX" />
          </Field>
        )}
        {target.serial_tracking && (
          <Field label={t("Serial number")}>
            <input value={serial} onChange={(e) => setSerial(e.target.value)} autoFocus data-scanner="1" />
          </Field>
        )}
        <div className="grid cols-3">
          {!target.serial_tracking && (
            <Field label={t("Quantity")}>
              <div className="row">
                <button className="btn" onClick={() => setQuantity(Math.max(1, quantity - 1))}>−</button>
                <input style={{ width: 70, textAlign: "center" }} type="number" step="any" value={quantity} onChange={(e) => setQuantity(Math.max(0.001, Number(e.target.value)))} />
                <button className="btn" onClick={() => setQuantity(quantity + 1)}>+</button>
              </div>
            </Field>
          )}
          {orderType === "dine_in" && (
            <>
              <Field label={t("Seat")}>
                <select value={seat ?? ""} onChange={(e) => setSeat(e.target.value ? Number(e.target.value) : null)}>
                  <option value="">—</option>
                  {Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
                </select>
              </Field>
              <Field label={t("Course")}>
                <select value={course ?? ""} onChange={(e) => setCourse(e.target.value ? Number(e.target.value) : null)}>
                  <option value="">—</option>
                  {[1, 2, 3, 4, 5].map((c) => <option key={c} value={c}>{t("Course")} {c}</option>)}
                </select>
              </Field>
            </>
          )}
        </div>
        <Field label={t("Note for kitchen")}>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("e.g. no onions")} />
        </Field>
        {orderType === "dine_in" && (
          <label className="check">
            <input type="checkbox" checked={hold} onChange={(e) => setHold(e.target.checked)} /> {t("Hold (fire later)")}
          </label>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Payment
// ---------------------------------------------------------------------------

export function PaymentDialog({ order, onDone, onClose }: { order: any; onDone: (order: any) => void; onClose: () => void }) {
  const { fail, notify } = useToast();
  const due: number = order.due;
  const [amount, setAmount] = useState(due);
  const [tip, setTip] = useState(0);
  const [tendered, setTendered] = useState(0);
  const [giftCode, setGiftCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [split, setSplit] = useState<number | null>(null);
  const [change, setChange] = useState<number | null>(null);
  const [qr, setQr] = useState<null | "online" | "crypto">(null);
  const [linkDialog, setLinkDialog] = useState(false);
  const { data: config } = useApi<{ payments: { online: boolean; crypto: boolean } }>("/api/config");
  const { data: deposits } = useApi<{ id: string; number: number; amount: number; note: string | null }[]>(order.customer_id ? `/api/customers/${order.customer_id}/deposits` : null);
  const redeem = async (depositOrderId: string) => {
    setBusy(true);
    try {
      const r = await api.post<any>(`/api/orders/${order.id}/redeem-deposit`, { depositOrderId });
      if (r.status === "paid") onDone(r);
      else {
        order.due = r.due;
        setAmount(r.due);
        notify(t("Deposit applied. Remaining: {amount}", { amount: money(r.due) }));
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => setAmount(split ? Math.ceil(due / split) : due), [due, split]);

  const pay = async (method: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const r = await mutate("POST", `/api/orders/${order.id}/payments`, { method, amount: Math.min(amount, due), tip, ...extra });
      if (isQueued(r)) {
        notify(t("Offline: payment queued and will be synced"));
        onDone({ ...order, status: "paid", due: 0 });
        return;
      }
      if (method === "cash" && (r as any).change > 0) setChange((r as any).change);
      if ((r as any).status === "paid") {
        if (!((r as any).change > 0)) onDone(r);
        else setTimeout(() => onDone(r), 2500);
      } else {
        notify(t("Partial payment recorded. Remaining: {amount}", { amount: money((r as any).due) }));
        order.due = (r as any).due;
        setTip(0);
        setTendered(0);
        setAmount(split ? Math.min(Math.ceil((r as any).total / split), (r as any).due) : (r as any).due);
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const quickCash = [amount, Math.ceil(amount / 500) * 500, Math.ceil(amount / 1000) * 1000, Math.ceil(amount / 2000) * 2000, 5000, 10000].filter((v, i, a) => v >= amount + tip && a.indexOf(v) === i).slice(0, 5);

  return (
    <Modal title={`${t("Payment")} · ${money(due)}`} onClose={onClose} wide>
      {change != null ? (
        <div style={{ textAlign: "center", padding: "2rem" }}>
          <div className="muted">{t("Change")}</div>
          <div style={{ fontSize: "3rem", fontWeight: 800 }}>{money(change)}</div>
        </div>
      ) : (
        <div className="grid cols-2">
          <div className="stack">
            <h3>{t("Amount to pay")}</h3>
            <AmountPad value={amount} onChange={setAmount} />
            <div className="row">
              <span className="small muted">{t("Split evenly")}:</span>
              {[2, 3, 4, 5, 6].map((n) => (
                <button key={n} className={`btn ${split === n ? "primary" : ""}`} onClick={() => setSplit(split === n ? null : n)}>
                  1/{n}
                </button>
              ))}
            </div>
          </div>
          <div className="stack">
            <h3>{t("Tip")}</h3>
            <div className="row">
              <button className={`btn ${tip === 0 ? "primary" : ""}`} onClick={() => setTip(0)}>{t("No tip")}</button>
              {tipSuggestions(amount).map((s) => (
                <button key={s.label} className={`btn ${tip === s.amount ? "primary" : ""}`} onClick={() => setTip(s.amount)}>
                  {t(s.label)} · {money(s.amount)}
                </button>
              ))}
            </div>
            <div className="row">
              <span className="muted">{t("Total incl. tip")}:</span> <strong>{money(amount + tip)}</strong>
            </div>
            <h3 style={{ marginTop: "0.5rem" }}>{t("Cash")}</h3>
            <div className="row">
              {quickCash.map((v) => (
                <button key={v} className="btn" disabled={busy} onClick={() => pay("cash", { tendered: v })}>
                  {money(v)}
                </button>
              ))}
            </div>
            <div className="row">
              <input style={{ width: 120 }} inputMode="decimal" placeholder={t("Given")} value={tendered ? (tendered / 100).toFixed(2) : ""} onChange={(e) => setTendered(Math.round(Number(e.target.value.replace(",", ".")) * 100) || 0)} />
              <button className="btn success" disabled={busy} onClick={() => pay("cash", { tendered: tendered || amount + tip })}>
                💶 {t("Cash")}
              </button>
            </div>
            <h3 style={{ marginTop: "0.5rem" }}>{t("Card & other")}</h3>
            <div className="row">
              <button className="btn primary big" disabled={busy} onClick={() => pay("card", { useTerminal: true })}>💳 {t("Card terminal")}</button>
              <button className="btn" disabled={busy} onClick={() => pay("card")}>{t("Card (external)")}</button>
              <button className="btn" disabled={busy} onClick={() => pay("mobile")}>{t("Mobile")}</button>
              {order.customer_id && <button className="btn" disabled={busy} onClick={() => pay("house_account")}>{t("House account")}</button>}
              <button className="btn" disabled={busy} onClick={() => pay("voucher")}>{t("Voucher")}</button>
            </div>
            <div className="row">
              <input placeholder={t("Gift card code")} value={giftCode} onChange={(e) => setGiftCode(e.target.value.toUpperCase())} data-scanner="1" />
              <button className="btn" disabled={busy || !giftCode} onClick={() => pay("gift_card", { giftCardCode: giftCode })}>🎁 {t("Gift card")}</button>
            </div>
            {deposits && deposits.length > 0 && (
              <div className="row">
                {deposits.map((d) => <button key={d.id} className="btn" disabled={busy} onClick={() => redeem(d.id)}>🧾 {t("Deposit")} {d.note ?? d.number} · {money(d.amount)}</button>)}
              </div>
            )}
            {(config?.payments.online || config?.payments.crypto) && (
              <>
                <h3 style={{ marginTop: "0.5rem" }}>{t("Online & crypto")}</h3>
                <div className="row">
                  {config.payments.online && <button className="btn" disabled={busy} onClick={() => setQr("online")}>📱 {t("Pay by QR code")}</button>}
                  {config.payments.crypto && <button className="btn" disabled={busy} onClick={() => setQr("crypto")}>₿ {t("Crypto")}</button>}
                  <button className="btn" disabled={busy} onClick={() => setLinkDialog(true)}>🔗 {t("Payment link")}</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {qr && <QrPaymentDialog order={order} amount={Math.min(amount, due)} tip={tip} method={qr} onPaid={onDone} onClose={() => setQr(null)} />}
      {linkDialog && <PaymentLinkDialog order={order} onClose={() => setLinkDialog(false)} />}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Customer
// ---------------------------------------------------------------------------

export function CustomerDialog({ onSelect, onClose }: { onSelect: (c: any | null) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [list, setList] = useState<any[]>([]);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ first_name: "", last_name: "", email: "", phone: "" });
  const { fail } = useToast();
  useEffect(() => {
    const h = setTimeout(() => api.get(`/api/customers?q=${encodeURIComponent(q)}&limit=30`).then(setList).catch(() => setList([])), 200);
    return () => clearTimeout(h);
  }, [q]);
  return (
    <Modal title={t("Customer")} onClose={onClose} footer={<button className="btn" onClick={() => onSelect(null)}>{t("Remove customer")}</button>}>
      {creating ? (
        <div className="stack">
          <div className="grid cols-2">
            <Field label={t("First name")}><input value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} /></Field>
            <Field label={t("Last name")}><input value={form.last_name} onChange={(e) => setForm({ ...form, last_name: e.target.value })} /></Field>
            <Field label={t("E-mail")}><input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label={t("Phone")}><input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
          </div>
          <button className="btn primary" onClick={() => api.post("/api/customers", form).then(onSelect).catch(fail)}>{t("Create and select")}</button>
        </div>
      ) : (
        <div className="stack">
          <div className="row">
            <input style={{ flex: 1 }} placeholder={t("Name, phone, e-mail or customer number")} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
            <button className="btn" onClick={() => setCreating(true)}>+ {t("New")}</button>
          </div>
          <table className="data">
            <tbody>
              {list.map((c) => (
                <tr key={c.id} className="clickable" onClick={() => onSelect(c)}>
                  <td>
                    <strong>{[c.first_name, c.last_name].filter(Boolean).join(" ") || c.company}</strong>
                    <div className="small muted">{c.customer_number} · {c.phone ?? c.email ?? ""}</div>
                    {c.allergies && <div className="small error">⚠ {c.allergies}</div>}
                  </td>
                  <td className="right small">{c.loyalty_points} {t("pts")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
