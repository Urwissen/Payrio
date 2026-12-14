import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, isQueued, mutate } from "../../api";
import { Field, Modal, ReasonDialog, StatusBadge, useToast } from "../../components/ui";
import { useOnline, useRealtime, useScanner } from "../../hooks";
import { money } from "../../format";
import { t } from "../../i18n";
import { useSession } from "../../session";
import { Product, useCatalog } from "./catalog";
import { CustomerDialog, DraftLine, ItemDialog, PaymentDialog } from "./dialogs";
import { AgeCheckDialog, DepositReturnDialog, OpenTabDialog, TabBanner } from "./BarTools";

type Order = any;

const lineDraftPayload = (d: DraftLine) => ({
  productId: d.productId,
  quantity: d.quantity,
  modifierIds: d.modifierIds,
  note: d.note,
  seat: d.seat,
  course: d.course,
  price: d.price,
  serialNumber: d.serialNumber,
  giftCardCode: d.giftCardCode,
  hold: d.hold,
  ageVerified: d.ageVerified,
});

/** Order entry for hospitality (table/quick service) and retail. */
export function OrderScreen() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const location = useLocation();
  // A new sale is created on another route, so this screen mounts again: the created order (and an open
  // payment dialog) are handed over in the history state, which also keeps offline orders on screen.
  const handoff = (location.state as { order?: Order; pay?: boolean } | null)?.order?.id === id ? (location.state as { order: Order; pay?: boolean }) : null;
  const { device, employee, can, logout } = useSession();
  const { notify, fail } = useToast();
  const online = useOnline();
  const { catalog } = useCatalog(device.locationId);
  const isRetail = device.mode === "retail";

  const [order, setOrder] = useState<Order | null>(handoff?.order ?? null);
  const [drafts, setDrafts] = useState<DraftLine[]>([]);
  const [category, setCategory] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [itemDialog, setItemDialog] = useState<{ product: Product; initial?: Partial<DraftLine> } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | "pay" | "customer" | "discount" | "void" | "cancel" | "split" | "transfer" | "guests" | "loyalty" | "lineDiscount" | "tab" | "empties">(handoff?.pay ? "pay" : null);
  // youth protection: highest age already checked for this sale, and the product waiting for the check
  const [ageChecked, setAgeChecked] = useState(0);
  const [ageCheck, setAgeCheck] = useState<{ product: Product; opts: { quantity?: number; price?: number; serialNumber?: string } } | null>(null);
  const [customer, setCustomer] = useState<any | null>(null);
  const [orderType, setOrderType] = useState<string>(handoff?.order.type ?? params.get("type") ?? (params.get("table") ? "dine_in" : isRetail ? "retail" : "takeaway"));
  const tableId = params.get("table");
  const [guests, setGuests] = useState(Number(params.get("guests") ?? 1));

  const load = useCallback(async (orderId: string) => {
    try {
      const o = await api.get(`/api/orders/${orderId}`);
      setOrder(o);
      setOrderType(o.type);
      setGuests(o.guests);
      if (o.status !== "open" && o.status !== "parked") notify(t("Order is {status}", { status: t(o.status) }));
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 503)) fail(e);
    }
  }, [fail, notify]);

  useEffect(() => {
    if (id) void load(id);
  }, [id, load]);

  // Consume the handoff so a reload does not open the payment dialog again
  useEffect(() => {
    if (handoff) nav(location.pathname + location.search, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mirror the current sale to the customer-facing display of this register
  useEffect(() => {
    if (!device.registerId || !navigator.onLine) return;
    const handle = setTimeout(() => {
      const lines = [
        ...((order?.lines ?? []) as any[]).filter((l) => l.status !== "voided").map((l) => ({ name: l.name, quantity: l.quantity, total: l.total })),
        ...drafts.map((d) => ({ name: d.name, quantity: d.quantity, total: Math.round((d.unitPrice + d.modifierTotal) * d.quantity) })),
      ];
      const total = (order?.total ?? 0) + drafts.reduce((s, d) => s + Math.round((d.unitPrice + d.modifierTotal) * d.quantity), 0);
      void api.post(`/api/registers/${device.registerId}/display`, lines.length ? { state: "sale", lines, total, due: order ? order.due + total - order.total : total } : { state: "idle" }).catch(() => undefined);
    }, 400);
    return () => clearTimeout(handle);
  }, [order, drafts, device.registerId]);

  useRealtime((e) => {
    if (e.type === "order.updated" && order && e.orderId === order.id && drafts.length === 0) void load(order.id);
  });

  const topProducts = useMemo(() => {
    if (!catalog) return [];
    const q = search.trim().toLowerCase();
    return catalog.products.filter(
      (p) => !p.parent_id && p.kind !== "ingredient" && !p.is_deposit && (q ? p.name.toLowerCase().includes(q) || p.sku?.toLowerCase() === q || p.barcode === q : !category || p.category_id === category),
    );
  }, [catalog, category, search]);

  const needsDialog = (p: Product) =>
    !!catalog && (p.open_price || p.kind === "gift_card" || p.serial_tracking || catalog.products.some((x) => x.parent_id === p.id) || catalog.productModifierGroups.some((g) => g.product_id === p.id));

  const addProduct = (p: Product, opts: { quantity?: number; price?: number; serialNumber?: string } = {}, ageOk = false) => {
    if (p.sold_out) return notify(t("{name} is sold out", { name: p.name }));
    if (p.min_age && p.min_age > ageChecked && !ageOk) return setAgeCheck({ product: p, opts });
    if (!opts.serialNumber && opts.price == null && opts.quantity == null && needsDialog(p)) return setItemDialog({ product: p });
    const vatId = orderType === "dine_in" ? p.vat_in_house : p.vat_takeaway;
    const unitPrice = opts.price ?? (orderType !== "dine_in" && p.takeaway_price != null ? p.takeaway_price : p.price);
    setDrafts((ds) => {
      const same = ds.find((d) => d.productId === p.id && !d.modifierIds.length && !d.note && !d.serialNumber && opts.price == null && opts.quantity == null);
      if (same && !opts.serialNumber) return ds.map((d) => (d === same ? { ...d, quantity: d.quantity + 1 } : d));
      return [
        ...ds,
        {
          key: crypto.randomUUID(), productId: p.id, name: p.name, quantity: opts.quantity ?? 1, unitPrice, vatId, modifierIds: [], modifierNames: [], modifierTotal: 0,
          course: p.default_course ?? catalog?.categories.find((c) => c.id === p.category_id)?.default_course ?? null, price: opts.price, serialNumber: opts.serialNumber ?? null,
          ageVerified: p.min_age ? true : undefined,
        },
      ];
    });
  };

  // Barcode scanner
  const onScan = useCallback(
    async (code: string) => {
      const local = catalog?.products.find((p) => p.barcode === code || p.sku === code);
      if (local && !local.serial_tracking) return addProduct(local);
      try {
        const r = await api.get(`/api/pos/scan/${encodeURIComponent(code)}`);
        if (r.kind === "gift_card") return notify(r.card ? `${t("Gift card")} ${r.card.code}: ${money(r.card.balance)}` : t("Unknown gift card"));
        const p = catalog?.products.find((x) => x.id === r.product.id) ?? r.product;
        addProduct(p, { quantity: r.quantity, price: r.price, serialNumber: r.serialNumber });
      } catch {
        notify(t("No product found for {code}", { code }));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalog, orderType],
  );
  useScanner(onScan, !itemDialog && !dialog);

  /** Persists draft lines. Creates the order if needed. Works offline via the queue. */
  const commit = async (opts: { pay?: boolean } = {}): Promise<Order | null> => {
    if (!drafts.length) return order;
    const lines = drafts.map(lineDraftPayload);
    try {
      if (!order) {
        const newId = crypto.randomUUID();
        const r = await mutate("POST", "/api/orders", { id: newId, tableId, type: orderType, guests, customerId: customer?.id ?? null, registerId: device.registerId, locationId: device.locationId, lines });
        const o = isQueued(r) ? localOrder(newId, drafts, { tableId, type: orderType, customer }) : r;
        setOrder(o);
        setDrafts([]);
        if (!id) nav(`/pos/order/${o.id}`, { replace: true, state: { order: o, pay: opts.pay } });
        return o;
      }
      const r = await mutate("POST", `/api/orders/${order.id}/lines`, lines);
      const o = isQueued(r) ? { ...order, lines: [...order.lines, ...localLines(drafts)], total: order.total + draftTotal(drafts), due: order.due + draftTotal(drafts), offline: true } : r;
      setOrder(o);
      setDrafts([]);
      return o;
    } catch (e) {
      fail(e);
      return null;
    }
  };

  const send = async () => {
    const o = await commit();
    if (!o) return;
    const r = await mutate("POST", `/api/orders/${o.id}/send`, {});
    if (!isQueued(r)) setOrder(r);
    notify(isQueued(r) ? t("Offline: order queued for the kitchen") : t("Sent to kitchen"));
    if (!isRetail && tableId) nav("/pos");
  };

  const pay = async () => {
    const o = await commit({ pay: true });
    if (o) setDialog("pay");
  };

  const action = async (fn: () => Promise<Order>, msg?: string) => {
    try {
      const r = await fn();
      if (r && !isQueued(r)) setOrder(r);
      if (msg) notify(msg);
      return r;
    } catch (e) {
      fail(e);
    }
  };

  const selectedLine = order?.lines.find((l: any) => l.id === selected);
  const selectedDraft = drafts.find((d) => d.key === selected);
  const total = (order?.total ?? 0) + draftTotal(drafts);
  const due = (order?.due ?? 0) + draftTotal(drafts);
  const courses = [...new Set<number>([...(order?.lines ?? []).filter((l: any) => l.status === "held").map((l: any) => l.course)])].filter(Boolean);
  const editable = !order || order.status === "open" || order.status === "parked";

  const finishPayment = (o: Order) => {
    setDialog(null);
    notify(t("Payment completed"));
    setOrder(null);
    setDrafts([]);
    setCustomer(null);
    setAgeChecked(0);
    nav(isRetail ? "/pos" : tableId || o.table_id ? "/pos" : "/pos/quick", { replace: true });
    if (isRetail) {
      // stay on the sale screen for the next customer
      setOrderType("retail");
    }
  };

  if (!catalog) return <div className="main">{t("Loading catalog…")}</div>;

  const visibleCategories = catalog.categories.filter((c) => catalog.products.some((p) => p.category_id === c.id && !p.parent_id && p.kind !== "ingredient"));

  return (
    <div className="pos">
      <div className="pos-left">
        {!online && <div className="offline-banner">{t("Offline mode: sales are stored and synced automatically")}</div>}
        <div className="pos-bar">
          {!isRetail && <button className="btn" onClick={() => nav("/pos")}>← {t("Tables")}</button>}
          <strong>{order?.table_name ? `${t("Table")} ${order.table_name}` : order ? `#${order.number ?? "…"}` : t("New sale")}</strong>
          {!isRetail && (
            <select value={orderType} disabled={!editable} onChange={(e) => (order ? action(() => api.patch(`/api/orders/${order.id}`, { type: e.target.value })) : setOrderType(e.target.value))} style={{ width: "auto" }}>
              <option value="dine_in">{t("Dine in")}</option>
              <option value="takeaway">{t("Takeaway")}</option>
              <option value="delivery">{t("Delivery")}</option>
            </select>
          )}
          <input
            placeholder={t("Search or scan…")}
            value={search}
            data-scanner="1"
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && search) {
                void onScan(search);
                setSearch("");
              }
            }}
            style={{ flex: 1, minWidth: 140 }}
          />
          <button className="btn" onClick={() => nav("/pos/orders")}>{t("Orders")}</button>
          <button className="btn" onClick={() => nav("/pos/more")}>☰</button>
          <span className="small">{employee?.first_name}</span>
          <button className="btn" onClick={() => { logout(); nav("/login"); }}>⏻</button>
        </div>
        <div className="categories">
          <button className={!category && !search ? "active" : ""} onClick={() => { setCategory(null); setSearch(""); }}>{t("All")}</button>
          {visibleCategories.map((c) => (
            <button key={c.id} className={category === c.id ? "active" : ""} style={{ borderLeftColor: c.color ?? "transparent" }} onClick={() => { setCategory(c.id); setSearch(""); }}>
              {c.name}
            </button>
          ))}
        </div>
        <div className="products">
          {topProducts.map((p) => {
            const color = p.color ?? catalog.categories.find((c) => c.id === p.category_id)?.color ?? undefined;
            return (
              <button key={p.id} className={`product-tile ${p.sold_out ? "soldout" : ""}`} style={{ borderTopColor: color }} disabled={!editable} onClick={() => addProduct(p)}>
                <span className="name">{p.name}</span>
                <span className="price">
                  {p.open_price || p.kind === "gift_card" ? t("open price") : money(orderType !== "dine_in" && p.takeaway_price != null ? p.takeaway_price : p.price)}
                  {p.on_hand != null && <span className={p.on_hand <= 0 ? "error" : ""}> · {p.on_hand}</span>}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="cart">
        <div className="cart-head row" style={{ justifyContent: "space-between" }}>
          <div>
            <button className="btn ghost" onClick={() => setDialog("customer")}>👤 {order?.customer_name || customer ? order?.customer_name || [customer.first_name, customer.last_name].filter(Boolean).join(" ") || customer.company : t("Customer")}</button>
            {customer?.allergies && <div className="small error">⚠ {customer.allergies}</div>}
          </div>
          {!isRetail && (
            <button className="btn ghost" onClick={() => setDialog("guests")}>👥 {guests}</button>
          )}
          {order && <StatusBadge status={order.offline ? "pending" : order.status} />}
        </div>
        <div className="cart-lines">
          {groupByCourse(order?.lines ?? []).map(([course, lines]) => (
            <div key={course}>
              {course !== "none" && (
                <div className="cart-course">
                  <span>{t("Course")} {course}</span>
                  {lines.some((l: any) => l.status === "held") && editable && (
                    <button className="btn ghost small" onClick={() => action(() => api.post(`/api/orders/${order.id}/fire/${course}`), t("Course fired"))}>🔥 {t("Fire")}</button>
                  )}
                </div>
              )}
              {lines.map((l: any) => (
                <div key={l.id} className={`cart-line ${selected === l.id ? "selected" : ""} ${l.status === "voided" ? "voided" : ""}`} onClick={() => setSelected(selected === l.id ? null : l.id)}>
                  <strong>{fmtQty(l.quantity)}×</strong>
                  <div>
                    {l.name}
                    {l.modifiers?.length > 0 && <div className="mods">{l.modifiers.map((m: any) => m.name).join(", ")}</div>}
                    {l.note && <div className="mods">“{l.note}”</div>}
                    {l.serial_number && <div className="mods">SN {l.serial_number}</div>}
                    <div className="status">
                      <StatusBadge status={l.status} /> {l.seat ? <span className="badge">P{l.seat}</span> : null}
                    </div>
                  </div>
                  <div className="right">{money(l.total)}</div>
                </div>
              ))}
            </div>
          ))}
          {drafts.length > 0 && <div className="cart-course"><span>{t("New items")}</span></div>}
          {drafts.map((d) => (
            <div key={d.key} className={`cart-line ${selected === d.key ? "selected" : ""}`} onClick={() => setSelected(selected === d.key ? null : d.key)}>
              <strong>{fmtQty(d.quantity)}×</strong>
              <div>
                {d.name}
                {d.modifierNames.length > 0 && <div className="mods">{d.modifierNames.join(", ")}</div>}
                {d.note && <div className="mods">“{d.note}”</div>}
                {d.serialNumber && <div className="mods">SN {d.serialNumber}</div>}
                <div className="status">
                  {d.hold && <span className="badge amber">{t("held")}</span>} {d.course ? <span className="badge">{t("Course")} {d.course}</span> : null} {d.seat ? <span className="badge">P{d.seat}</span> : null}
                </div>
              </div>
              <div className="right">{money(Math.round((d.unitPrice + d.modifierTotal) * d.quantity))}</div>
            </div>
          ))}
        </div>

        {(selectedLine || selectedDraft) && editable && (
          <div className="row" style={{ padding: "0.5rem 0.8rem", borderTop: "1px solid var(--line)" }}>
            {selectedDraft && (
              <>
                <button className="btn" onClick={() => setDrafts(drafts.map((d) => (d.key === selected ? { ...d, quantity: d.quantity + 1 } : d)))}>+1</button>
                <button className="btn" onClick={() => setDrafts(drafts.map((d) => (d.key === selected ? { ...d, quantity: Math.max(1, d.quantity - 1) } : d)))}>−1</button>
                <button className="btn" onClick={() => setItemDialog({ product: catalog.products.find((p) => p.id === selectedDraft.productId)!, initial: selectedDraft })}>✎</button>
                <button className="btn danger" onClick={() => { setDrafts(drafts.filter((d) => d.key !== selected)); setSelected(null); }}>{t("Remove")}</button>
              </>
            )}
            {selectedLine && selectedLine.status !== "voided" && (
              <>
                {["pending", "held"].includes(selectedLine.status) && (
                  <button className="btn" onClick={() => action(() => api.patch(`/api/orders/${order.id}/lines/${selectedLine.id}`, { quantity: selectedLine.quantity + 1 }))}>+1</button>
                )}
                {can("pos.discount") && <button className="btn" onClick={() => setDialog("lineDiscount")}>%</button>}
                <button className="btn danger" onClick={() => setDialog("void")}>{t("Void")}</button>
              </>
            )}
          </div>
        )}

        {order?.tab_limit != null && order.status === "open" && (
          <TabBanner orderId={order.id} total={order.total} onClosed={finishPayment} onReleased={() => load(order.id)} />
        )}
        <div className="cart-totals">
          {order?.discount_total > 0 && <div className="row" style={{ justifyContent: "space-between" }}><span className="muted">{t("Discounts")}</span><span>−{money(order.discount_total)}</span></div>}
          {order?.promotions?.map((p: any) => <div key={p.promotionId} className="row small muted" style={{ justifyContent: "space-between" }}><span>🏷 {p.name}</span><span>−{money(p.amount)}</span></div>)}
          {order?.service_charge > 0 && <div className="row" style={{ justifyContent: "space-between" }}><span className="muted">{t("Service charge")}</span><span>{money(order.service_charge)}</span></div>}
          {order?.paid > 0 && <div className="row" style={{ justifyContent: "space-between" }}><span className="muted">{t("Paid")}</span><span>{money(order.paid)}</span></div>}
          <div className="row" style={{ justifyContent: "space-between" }}>
            <span className="muted">{order?.paid > 0 ? t("Remaining") : t("Total")}</span>
            <span className="total">{money(order?.paid > 0 ? due : total)}</span>
          </div>
        </div>

        {editable && (
          <div className="cart-actions">
            {!isRetail && <button className="btn accent big" disabled={!drafts.length && !order?.lines?.some((l: any) => l.status === "pending")} onClick={send}>🍳 {t("Send")}</button>}
            {isRetail && <button className="btn big" disabled={!order && !drafts.length} onClick={async () => { const o = await commit(); if (o) await action(() => api.post(`/api/orders/${o.id}/park`), t("Sale parked")); setOrder(null); nav("/pos"); }}>⏸ {t("Park")}</button>}
            {isRetail && <button className="btn big" disabled={!order && !drafts.length} onClick={async () => { const due = prompt(t("Layaway: pick-up by (YYYY-MM-DD)"), new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)); if (!due) return; const o = await commit(); if (o) await action(() => api.post(`/api/orders/${o.id}/layaway`, { dueDate: due }), t("Layaway started")); setOrder(null); nav("/pos"); }}>🗓 {t("Layaway")}</button>}
            <button className="btn big" disabled={!order && !drafts.length} onClick={async () => { await commit(); setDialog("discount"); }}>% {t("Discount")}</button>
            <button className="btn success big" style={{ gridColumn: isRetail ? "span 1" : "span 1" }} disabled={total <= 0 && !order?.lines?.length && !drafts.length} onClick={pay}>
              {t("Pay")}
            </button>
            {order && !isRetail && (
              <>
                <button className="btn" onClick={() => setDialog("split")}>✂ {t("Split")}</button>
                <button className="btn" onClick={() => setDialog("transfer")}>⇄ {t("Move")}</button>
                <button className="btn" onClick={() => action(() => api.post(`/api/orders/${order.id}/print`, { kind: "bill" }), t("Bill printed"))}>🧾 {t("Bill")}</button>
              </>
            )}
            {!isRetail && order?.tab_limit == null && <button className="btn" disabled={!device.registerId} onClick={async () => { const o = await commit(); if (o || !drafts.length) setDialog("tab"); }}>💳 {t("Tab")}</button>}
            <button className="btn" onClick={() => setDialog("empties")}>♻ {t("Empties")}</button>
            {order && order.total < 0 && order.paid > order.total && (
              <button className="btn success" onClick={() => action(() => api.post(`/api/orders/${order.id}/payments`, { method: "cash", amount: order.total - order.paid }), t("Deposit paid out")).then((o) => o && finishPayment(o))}>
                💶 {t("Pay out")} {money(order.paid - order.total)}
              </button>
            )}
            {order?.customer_id && <button className="btn" onClick={() => setDialog("loyalty")}>⭐ {t("Points")}</button>}
            {order && <button className="btn" onClick={() => setDialog("cancel")}>✕ {t("Cancel order")}</button>}
            {courses.length > 0 && courses.map((c) => <button key={c} className="btn" onClick={() => action(() => api.post(`/api/orders/${order.id}/fire/${c}`), t("Course fired"))}>🔥 {t("Course")} {c}</button>)}
          </div>
        )}
        {order && !editable && (
          <div className="cart-actions">
            <button className="btn wide" onClick={() => nav(`/pos/orders/${order.id}`)}>{t("Show receipt / refund")}</button>
          </div>
        )}
      </div>

      {itemDialog && (
        <ItemDialog
          catalog={catalog}
          product={itemDialog.product}
          orderType={orderType}
          initial={itemDialog.initial}
          onClose={() => setItemDialog(null)}
          onAdd={(added) => {
            const line = catalog.products.find((p) => p.id === added.productId)?.min_age || itemDialog.product.min_age ? { ...added, ageVerified: true } : added;
            setDrafts((ds) => (itemDialog.initial?.key ? ds.map((d) => (d.key === itemDialog.initial!.key ? { ...line, key: d.key } : d)) : [...ds, line]));
            setItemDialog(null);
          }}
        />
      )}
      {dialog === "pay" && order && <PaymentDialog order={order} onClose={() => { setDialog(null); if (order?.id) void load(order.id); }} onDone={finishPayment} />}
      {dialog === "customer" && (
        <CustomerDialog
          onClose={() => setDialog(null)}
          onSelect={async (c) => {
            setCustomer(c);
            setDialog(null);
            if (order) await action(() => api.patch(`/api/orders/${order.id}`, { customerId: c?.id ?? null }));
          }}
        />
      )}
      {dialog === "discount" && order && <DiscountDialog catalog={catalog} onClose={() => setDialog(null)} onApply={(discount, managerPin) => action(() => api.patch(`/api/orders/${order.id}`, { discount, managerPin }), t("Discount applied")).then(() => setDialog(null))} />}
      {dialog === "lineDiscount" && selectedLine && (
        <DiscountDialog catalog={catalog} onClose={() => setDialog(null)} onApply={(discount) => action(() => api.patch(`/api/orders/${order.id}/lines/${selectedLine.id}`, { discount })).then(() => setDialog(null))} />
      )}
      {dialog === "void" && selectedLine && (
        <ReasonDialog
          title={`${t("Void")}: ${selectedLine.name}`}
          askPin={!can("pos.void") && !["pending", "held"].includes(selectedLine.status)}
          onClose={() => setDialog(null)}
          onSubmit={(reason, managerPin) => action(() => api.post(`/api/orders/${order.id}/lines/${selectedLine.id}/void`, { reason, managerPin }), t("Item voided")).then(() => { setDialog(null); setSelected(null); })}
        />
      )}
      {dialog === "cancel" && order && (
        <ReasonDialog
          title={t("Cancel order")}
          askPin={!can("pos.void")}
          onClose={() => setDialog(null)}
          onSubmit={(reason, managerPin) => action(() => api.post(`/api/orders/${order.id}/cancel`, { reason, managerPin }), t("Order cancelled")).then(() => { setDialog(null); nav("/pos"); })}
        />
      )}
      {dialog === "split" && order && <SplitDialog order={order} onClose={() => setDialog(null)} onDone={(o) => { setOrder(o.source); setDialog(null); notify(t("New check #{n} created", { n: o.created.number })); }} />}
      {dialog === "transfer" && order && <TransferDialog order={order} onClose={() => setDialog(null)} onDone={() => { setDialog(null); nav("/pos"); }} />}
      {dialog === "guests" && (
        <Modal title={t("Guests")} onClose={() => setDialog(null)}>
          <div className="row">
            {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
              <button key={n} className={`btn big ${guests === n ? "primary" : ""}`} onClick={() => { setGuests(n); setDialog(null); if (order) void action(() => api.patch(`/api/orders/${order.id}`, { guests: n })); }}>{n}</button>
            ))}
          </div>
        </Modal>
      )}
      {ageCheck && (
        <AgeCheckDialog
          name={ageCheck.product.name}
          minAge={ageCheck.product.min_age!}
          onClose={() => setAgeCheck(null)}
          onConfirm={() => {
            const { product, opts } = ageCheck;
            setAgeChecked(Math.max(ageChecked, product.min_age!));
            setAgeCheck(null);
            // state updates are async, so bypass the check for this call
            addProduct(product, opts, true);
          }}
        />
      )}
      {dialog === "tab" && (
        <OpenTabDialog
          order={order}
          locationId={device.locationId!}
          registerId={device.registerId}
          onClose={() => setDialog(null)}
          onDone={(tab) => {
            setDialog(null);
            setOrder(tab.order);
            notify(t("Tab opened"));
            if (!id) nav(`/pos/order/${tab.order.id}`, { replace: true });
          }}
        />
      )}
      {dialog === "empties" && (
        <DepositReturnDialog
          onClose={() => setDialog(null)}
          onSubmit={async (items) => {
            let o = await commit();
            if (!o) o = await api.post("/api/orders", { type: orderType === "dine_in" && !tableId ? "takeaway" : orderType, tableId, registerId: device.registerId, locationId: device.locationId, customerId: customer?.id ?? null });
            for (const it of items) o = await api.post(`/api/orders/${o.id}/deposit-returns`, it);
            setOrder(o);
            setDialog(null);
            if (!id) nav(`/pos/order/${o.id}`, { replace: true });
          }}
        />
      )}
      {dialog === "loyalty" && order && <LoyaltyDialog order={order} onClose={() => setDialog(null)} onApply={(points) => action(() => api.post(`/api/orders/${order.id}/loyalty`, { points })).then(() => setDialog(null))} />}
    </div>
  );
}

function DiscountDialog({ catalog, onApply, onClose }: { catalog: any; onApply: (d: any, managerPin?: string) => void; onClose: () => void }) {
  const [type, setType] = useState<"percent" | "amount">("percent");
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [pin, setPin] = useState("");
  const { can } = useSession();
  return (
    <Modal
      title={t("Discount")}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={() => onApply(null)}>{t("Remove discount")}</button>
          <button className="btn primary" disabled={!value} onClick={() => onApply(type === "percent" ? { type, value: Number(value), reason } : { type, value: Math.round(Number(value.replace(",", ".")) * 100), reason }, pin || undefined)}>
            {t("Apply")}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="row">
          {catalog.discounts.map((d: any) => (
            <button key={d.id} className="btn" onClick={() => { setType(d.type); setValue(d.type === "percent" ? String(d.value) : (d.value / 100).toFixed(2)); setReason(d.name); }}>
              {d.name}
            </button>
          ))}
        </div>
        <div className="row">
          <select value={type} onChange={(e) => setType(e.target.value as never)} style={{ width: "auto" }}>
            <option value="percent">%</option>
            <option value="amount">€</option>
          </select>
          <input value={value} onChange={(e) => setValue(e.target.value)} inputMode="decimal" autoFocus />
        </div>
        <Field label={t("Reason")}><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        {!can("pos.discount") && <Field label={t("Manager PIN")}><input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} /></Field>}
      </div>
    </Modal>
  );
}

function SplitDialog({ order, onDone, onClose }: { order: any; onDone: (r: any) => void; onClose: () => void }) {
  const [qty, setQty] = useState<Record<string, number>>({});
  const { fail } = useToast();
  const lines = order.lines.filter((l: any) => l.status !== "voided");
  const seats = [...new Set(lines.map((l: any) => l.seat).filter(Boolean))] as number[];
  const selectedTotal = lines.reduce((a: number, l: any) => a + Math.round((l.total * (qty[l.id] ?? 0)) / l.quantity), 0);
  return (
    <Modal
      title={t("Split bill")}
      onClose={onClose}
      footer={
        <button
          className="btn primary"
          disabled={!Object.values(qty).some((q) => q > 0)}
          onClick={() =>
            api
              .post(`/api/orders/${order.id}/split`, { items: Object.entries(qty).filter(([, q]) => q > 0).map(([lineId, quantity]) => ({ lineId, quantity })) })
              .then(onDone)
              .catch(fail)
          }
        >
          {t("Move to new check")} · {money(selectedTotal)}
        </button>
      }
    >
      <p className="small muted">{t("Select the items for the new check. To split evenly, use the split buttons in the payment screen.")}</p>
      {seats.length > 0 && (
        <div className="row" style={{ marginBottom: "0.5rem" }}>
          {seats.map((s) => (
            <button key={s} className="btn" onClick={() => setQty(Object.fromEntries(lines.filter((l: any) => l.seat === s).map((l: any) => [l.id, l.quantity])))}>
              {t("Seat")} {s}
            </button>
          ))}
        </div>
      )}
      <table className="data">
        <tbody>
          {lines.map((l: any) => (
            <tr key={l.id}>
              <td>{l.name}</td>
              <td className="right">{money(l.total)}</td>
              <td className="nowrap right">
                <button className="btn" onClick={() => setQty({ ...qty, [l.id]: Math.max(0, (qty[l.id] ?? 0) - 1) })}>−</button>{" "}
                <strong>{qty[l.id] ?? 0}</strong> / {fmtQty(l.quantity)}{" "}
                <button className="btn" onClick={() => setQty({ ...qty, [l.id]: Math.min(l.quantity, (qty[l.id] ?? 0) + 1) })}>+</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

function TransferDialog({ order, onDone, onClose }: { order: any; onDone: () => void; onClose: () => void }) {
  const { device } = useSession();
  const [floors, setFloors] = useState<any[]>([]);
  const { fail, notify } = useToast();
  useEffect(() => void api.get(`/api/floor?location_id=${device.locationId}`).then(setFloors).catch(fail), [device.locationId, fail]);
  return (
    <Modal title={t("Move to table")} onClose={onClose} wide>
      {floors.map((f) => (
        <div key={f.id} style={{ marginBottom: "0.8rem" }}>
          <h3>{f.name}</h3>
          <div className="row">
            {f.tables.filter((tb: any) => tb.id !== order.table_id).map((tb: any) => (
              <button key={tb.id} className={`btn ${tb.status !== "free" ? "accent" : ""}`} onClick={() => api.post(`/api/orders/${order.id}/transfer`, { tableId: tb.id }).then(() => { notify(tb.status === "free" ? t("Moved") : t("Merged with open order")); onDone(); }).catch(fail)}>
                {tb.name}
              </button>
            ))}
          </div>
        </div>
      ))}
    </Modal>
  );
}

function LoyaltyDialog({ order, onApply, onClose }: { order: any; onApply: (points: number) => void; onClose: () => void }) {
  const [customer, setCustomer] = useState<any>(null);
  const [cfg, setCfg] = useState<any>(null);
  const [points, setPoints] = useState(order.loyalty_points_redeemed || 0);
  useEffect(() => {
    void api.get(`/api/customers/${order.customer_id}`).then(setCustomer);
    void api.get("/api/loyalty/config").then(setCfg);
  }, [order.customer_id]);
  if (!customer || !cfg) return null;
  return (
    <Modal title={t("Redeem points")} onClose={onClose} footer={<button className="btn primary" onClick={() => onApply(points)}>{t("Apply")}</button>}>
      <p>{t("{points} points available (1 point = {value})", { points: customer.loyalty_points, value: money(cfg.pointValue) })}</p>
      <input type="range" min={0} max={customer.loyalty_points} step={10} value={points} onChange={(e) => setPoints(Number(e.target.value))} style={{ width: "100%" }} />
      <p>
        {points} {t("pts")} = <strong>{money(points * cfg.pointValue)}</strong> {points > 0 && points < cfg.minRedeem && <span className="error">({t("minimum")} {cfg.minRedeem})</span>}
      </p>
    </Modal>
  );
}

function groupByCourse(lines: any[]): [string, any[]][] {
  const map = new Map<string, any[]>();
  for (const l of lines) {
    const k = l.course ? String(l.course) : "none";
    map.set(k, [...(map.get(k) ?? []), l]);
  }
  return [...map.entries()].sort(([a], [b]) => (a === "none" ? -1 : b === "none" ? 1 : Number(a) - Number(b)));
}

const fmtQty = (q: number) => (Number.isInteger(q) ? String(q) : q.toFixed(3).replace(/0+$/, ""));
const draftTotal = (ds: DraftLine[]) => ds.reduce((a, d) => a + Math.round((d.unitPrice + d.modifierTotal) * d.quantity), 0);

function localLines(ds: DraftLine[]) {
  return ds.map((d) => ({ id: d.key, name: d.name, quantity: d.quantity, total: Math.round((d.unitPrice + d.modifierTotal) * d.quantity), modifiers: d.modifierNames.map((name) => ({ name })), note: d.note, status: "pending", course: d.course, seat: d.seat }));
}

/** Synthetic order shown while offline until the queue is synced. */
function localOrder(id: string, ds: DraftLine[], o: { tableId: string | null; type: string; customer: any }) {
  const total = draftTotal(ds);
  return { id, number: null, status: "open", offline: true, table_id: o.tableId, type: o.type, customer_id: o.customer?.id ?? null, lines: localLines(ds), total, due: total, paid: 0, discount_total: 0, service_charge: 0, promotions: [] };
}
