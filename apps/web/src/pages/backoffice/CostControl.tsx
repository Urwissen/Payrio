import { ReactNode, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../api";
import { Empty, Field, Kpi, Modal, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { date, dateTime, money, today } from "../../format";
import { t } from "../../i18n";
import { useSession } from "../../session";
import { WASTE_REASONS, WasteDialog } from "../team/TeamApp";

/** Location chooser that remembers the device location and defaults to the first location. */
export function useLocationChoice(): [string, (id: string) => void, ReactNode] {
  const { device } = useSession();
  const { data: locations } = useApi<{ id: string; name: string; kind: string }[]>("/api/locations");
  const [loc, setLoc] = useState(device.locationId ?? "");
  useEffect(() => {
    if (!loc && locations?.length) setLoc((locations.find((l) => l.kind !== "retail") ?? locations[0]).id);
  }, [locations, loc]);
  const select = (
    <select value={loc} onChange={(e) => setLoc(e.target.value)}>
      {locations?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
    </select>
  );
  return [loc, setLoc, select];
}

const pct = (v: number | null | undefined) => (v == null ? "–" : `${v.toLocaleString(undefined, { maximumFractionDigits: 1 })} %`);
const qty = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 3 });
const STATUS_COLOR: Record<string, string> = { ok: "green", warning: "amber", critical: "red" };

// ---------------------------------------------------------------------------
// Food cost and price alerts
// ---------------------------------------------------------------------------

export function FoodCost() {
  const [loc, , select] = useLocationChoice();
  const { data, reload } = useApi<any>(loc ? `/api/food-cost?location_id=${loc}` : null, [loc]);
  const { data: alerts, reload: reloadAlerts } = useApi<any[]>("/api/cost-alerts?status=open");
  const [open, setOpen] = useState<any | null>(null);
  const [filter, setFilter] = useState<"all" | "above">("above");
  const [settings, setSettings] = useState<any | null>(null);
  const { notify, fail } = useToast();
  const nav = useNavigate();
  const applyPrices = (prices: { productId: string; price: number }[]) =>
    api.post("/api/food-cost/prices", prices).then(() => { notify(t("Prices updated")); void reload(); }).catch(fail);
  const dishes = (data?.dishes ?? []).filter((d: any) => filter === "all" || d.status !== "ok" || !d.hasRecipe);
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Food cost & recipes")}</h1>
        {select}
        <div className="spacer" />
        <button className="btn" onClick={() => setSettings(data?.settings)}>⚙ {t("Target")}</button>
      </div>
      {data && (
        <div className="grid cols-4" style={{ marginBottom: "1rem" }}>
          <Kpi label={t("Average food cost")} value={pct(data.averageFoodCostPercent)} hint={`${t("Target")} ${data.settings.targetPercent} %`} />
          <Kpi label={t("Dishes above target")} value={data.aboveTarget} />
          <Kpi label={t("Dishes without recipe")} value={data.dishes.filter((d: any) => !d.hasRecipe).length} hint={t("cost from the product only")} />
          <Kpi label={t("Open price alerts")} value={alerts?.length ?? 0} />
        </div>
      )}
      {alerts && alerts.length > 0 && (
        <div className="panel" style={{ marginBottom: "1rem", borderLeft: "4px solid var(--danger)" }}>
          <h2>⚠ {t("Purchase price changes")}</h2>
          {alerts.map((a) => (
            <div key={a.id} style={{ borderBottom: "1px solid var(--line)", padding: "0.6rem 0" }}>
              <div className="row" style={{ justifyContent: "space-between" }}>
                <span><strong>{a.product_name}</strong>: {money(a.old_cost)} → {money(a.new_cost)} / {a.unit} <span className={`badge ${a.change_percent > 0 ? "red" : "green"}`}>{a.change_percent > 0 ? "+" : ""}{pct(a.change_percent)}</span> <span className="small muted">{dateTime(a.created_at)}</span></span>
                <span className="row">
                  {a.affected.some((x: any) => x.suggestedPrice > x.price) && (
                    <button className="btn primary" onClick={() => applyPrices(a.affected.filter((x: any) => x.suggestedPrice > x.price).map((x: any) => ({ productId: x.productId, price: x.suggestedPrice })))}>{t("Apply suggested prices")}</button>
                  )}
                  <button className="btn" onClick={() => api.post(`/api/cost-alerts/${a.id}/acknowledge`).then(reloadAlerts).catch(fail)}>{t("Acknowledge")}</button>
                </span>
              </div>
              <div className="small">
                {a.affected.length ? a.affected.map((x: any) => (
                  <span key={x.productId} style={{ marginRight: "1rem" }}>{x.name}: {t("food cost")} <span className={`badge ${STATUS_COLOR[x.status]}`}>{pct(x.foodCostPercent)}</span> {x.suggestedPrice > x.price && <>· {money(x.price)} → <strong>{money(x.suggestedPrice)}</strong></>}</span>
                )) : <span className="muted">{t("Not used in any recipe")}</span>}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="panel" style={{ padding: 0 }}>
        <div className="row" style={{ padding: "0.6rem 0.8rem" }}>
          <button className={`btn ${filter === "above" ? "primary" : ""}`} onClick={() => setFilter("above")}>{t("Needs attention")}</button>
          <button className={`btn ${filter === "all" ? "primary" : ""}`} onClick={() => setFilter("all")}>{t("All dishes")}</button>
        </div>
        <table className="data">
          <thead><tr><th>{t("Dish")}</th><th className="right">{t("Price")}</th><th className="right">{t("Cost")}</th><th className="right">{t("Margin")}</th><th className="right">{t("Food cost")}</th><th className="right">{t("Price for target")}</th><th /></tr></thead>
          <tbody>
            {dishes.map((d: any) => (
              <tr key={d.id} className="clickable" onClick={() => setOpen(d)}>
                <td>{d.name}<div className="small muted">{d.category}{!d.hasRecipe && ` · ${t("no recipe")}`}</div></td>
                <td className="right">{money(d.price)}</td>
                <td className="right">{money(d.cost)}</td>
                <td className="right">{money(d.margin)}</td>
                <td className="right"><span className={`badge ${STATUS_COLOR[d.status]}`}>{pct(d.foodCostPercent)}</span></td>
                <td className="right">{d.targetPrice > d.price ? <strong>{money(d.targetPrice)}</strong> : <span className="muted">{money(d.targetPrice)}</span>}</td>
                <td className="right">{d.targetPrice > d.price && <button className="btn small" onClick={(e) => { e.stopPropagation(); void applyPrices([{ productId: d.id, price: d.targetPrice }]); }}>{t("Apply")}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!dishes.length && <Empty text={t("All dishes are within the target food cost.")} />}
      </div>
      {open && (
        <Modal wide title={`${t("Recipe")}: ${open.name}`} onClose={() => setOpen(null)} footer={<button className="btn" onClick={() => nav("/admin/products")}>{t("Edit recipe in the product")}</button>}>
          <table className="data">
            <thead><tr><th>{t("Ingredient")}</th><th className="right">{t("Quantity")}</th><th className="right">{t("Trim loss")}</th><th className="right">{t("Unit cost")}</th><th className="right">{t("Cost")}</th></tr></thead>
            <tbody>
              {open.components.map((c: any) => <tr key={c.productId}><td>{c.name}</td><td className="right">{qty(c.quantity)} {c.unit}</td><td className="right">{c.wastePercent ? `${c.wastePercent} %` : ""}</td><td className="right">{money(c.unitCost)}</td><td className="right">{money(c.cost)}</td></tr>)}
              <tr><td colSpan={4}><strong>{t("Total")}</strong></td><td className="right"><strong>{money(open.cost)}</strong></td></tr>
            </tbody>
          </table>
          <p className="small muted">{t("Costs use the current average purchase price at the location and are updated with every goods receipt.")}</p>
        </Modal>
      )}
      {settings && (
        <Modal title={t("Food cost settings")} onClose={() => setSettings(null)} footer={<button className="btn primary" onClick={() => api.put("/api/food-cost/settings", settings).then(() => { setSettings(null); void reload(); }).catch(fail)}>{t("Save")}</button>}>
          <Field label={t("Target food cost (% of net price)")}><input type="number" value={settings.targetPercent} onChange={(e) => setSettings({ ...settings, targetPercent: Number(e.target.value) })} /></Field>
          <Field label={t("Alert on purchase price change from (%)")}><input type="number" value={settings.alertThresholdPercent} onChange={(e) => setSettings({ ...settings, alertThresholdPercent: Number(e.target.value) })} /></Field>
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Menu engineering
// ---------------------------------------------------------------------------

const CLASS_INFO: Record<string, { icon: string; label: string; hint: string }> = {
  star: { icon: "⭐", label: "Stars", hint: "popular and profitable" },
  plowhorse: { icon: "🐴", label: "Plowhorses", hint: "popular, low margin" },
  puzzle: { icon: "🧩", label: "Puzzles", hint: "profitable, rarely sold" },
  dog: { icon: "🐕", label: "Dogs", hint: "low margin, rarely sold" },
};

export function MenuEngineering() {
  const [loc, , select] = useLocationChoice();
  const [from, setFrom] = useState(new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(today());
  const { data } = useApi<any>(loc ? `/api/menu-engineering?from=${from}&to=${to}&location_id=${loc}` : null, [loc, from, to]);
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Menu engineering")}</h1>
        {select}
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      {!data?.items.length ? <Empty text={t("No dishes sold in this period.")} /> : (
        <>
          <div className="grid cols-4" style={{ marginBottom: "1rem" }}>
            <Kpi label={t("Net revenue")} value={money(data.netRevenue)} />
            <Kpi label={t("Food cost")} value={pct(data.foodCostPercent)} hint={money(data.cost)} />
            <Kpi label={t("Average margin per dish")} value={money(data.averageMargin)} />
            <Kpi label={t("Popular from")} value={pct(data.popularityThreshold)} hint={t("share of dishes sold")} />
          </div>
          <div className="matrix" style={{ marginBottom: "1rem" }}>
            {["plowhorse", "star", "dog", "puzzle"].map((c) => (
              <div key={c} className={`q ${c}`}>
                <strong>{CLASS_INFO[c].icon} {t(CLASS_INFO[c].label)}</strong> <span className="small muted">({t(CLASS_INFO[c].hint)})</span>
                <div className="small" style={{ marginTop: "0.4rem" }}>{data.items.filter((i: any) => i.class === c).map((i: any) => i.name).join(", ") || "–"}</div>
              </div>
            ))}
          </div>
          <div className="panel" style={{ padding: 0 }}>
            <table className="data">
              <thead><tr><th>{t("Dish")}</th><th /><th className="right">{t("Sold")}</th><th className="right">{t("Mix")}</th><th className="right">{t("Margin / dish")}</th><th className="right">{t("Total margin")}</th><th className="right">{t("Food cost")}</th><th>{t("Recommendation")}</th></tr></thead>
              <tbody>
                {data.items.map((i: any) => (
                  <tr key={i.id}>
                    <td>{i.name}<div className="small muted">{i.category}</div></td>
                    <td title={t(CLASS_INFO[i.class].label)}>{CLASS_INFO[i.class].icon}</td>
                    <td className="right">{qty(i.sold)}</td>
                    <td className="right">{pct(i.mixPercent)}</td>
                    <td className="right">{money(i.margin)}</td>
                    <td className="right">{money(i.totalMargin)}</td>
                    <td className="right">{pct(i.foodCostPercent)}</td>
                    <td className="small">{t(i.recommendation)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Automatic reorder (optimised purchase list)
// ---------------------------------------------------------------------------

export function Reorder() {
  const [loc, , select] = useLocationChoice();
  const { data, reload } = useApi<any>(loc ? `/api/reorder/suggestions?location_id=${loc}` : null, [loc]);
  const [settings, setSettings] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const { notify, fail } = useToast();
  const nav = useNavigate();
  const run = async (send: boolean, supplierIds?: string[]) => {
    setBusy(true);
    try {
      const pos = await api.post<any[]>("/api/reorder/run", { locationId: loc, send, supplierIds });
      notify(send ? t("{n} orders sent to suppliers", { n: pos.length }) : t("{n} draft orders created", { n: pos.length }));
      void reload();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Automatic reorder")}</h1>
        {select}
        <div className="spacer" />
        <button className="btn" onClick={() => setSettings(data?.settings)}>⚙ {t("Settings")}</button>
        <button className="btn" onClick={() => nav("/admin/purchase-orders")}>{t("Purchase orders")}</button>
      </div>
      <p className="muted small">{t("Order quantities come from the consumption forecast (same weekdays of the last weeks, including recipe usage and waste) for the delivery time plus the order cycle, with safety stock, full packs and a cap at what can be used within the shelf life.")}</p>
      {data && (
        <div className="grid cols-4" style={{ marginBottom: "1rem" }}>
          <Kpi label={t("Order value")} value={money(data.total)} />
          <Kpi label={t("Suppliers")} value={data.suppliers.length} />
          <Kpi label={t("Possible savings")} value={money(data.possibleSavings)} hint={t("buying from the cheapest supplier")} />
          <Kpi label={t("Capped by shelf life")} value={data.suppliers.reduce((a: number, g: any) => a + g.lines.filter((l: any) => l.cappedByShelfLife).length, 0)} hint={t("less spoilage")} />
        </div>
      )}
      {data && !data.suppliers.length && <Empty text={t("Stock covers the forecast. Nothing to order right now.")} />}
      {data?.suppliers.map((g: any) => (
        <div key={g.supplierId} className="panel" style={{ padding: 0, marginBottom: "1rem" }}>
          <div className="row" style={{ padding: "0.7rem 0.8rem", justifyContent: "space-between" }}>
            <div>
              <h2 style={{ margin: 0 }}>{g.supplierName}</h2>
              <div className="small muted">{t("Delivery in {n} days", { n: g.leadTimeDays })} · {g.email ?? t("no e-mail")} · {money(g.total)}{g.belowMinimum && <span className="badge amber" style={{ marginLeft: 6 }}>{t("below minimum order value {v}", { v: money(g.minOrderValue) })}</span>}</div>
            </div>
            <div className="row">
              <button className="btn" disabled={busy} onClick={() => run(false, [g.supplierId])}>{t("Create draft")}</button>
              <button className="btn primary" disabled={busy || !g.email} onClick={() => run(true, [g.supplierId])}>✉ {t("Order now")}</button>
            </div>
          </div>
          <table className="data">
            <thead><tr><th>{t("Item")}</th><th className="right">{t("In stock")}</th><th className="right">{t("Use / day")}</th><th className="right">{t("Lasts")}</th><th className="right">{t("Order")}</th><th className="right">{t("Value")}</th><th>{t("Note")}</th></tr></thead>
            <tbody>
              {g.lines.map((l: any) => (
                <tr key={l.productId}>
                  <td>{l.name}<div className="small muted">{l.supplierSku ?? ""} {l.packSize > 1 ? `· ${t("pack of {n}", { n: l.packSize })}` : ""}</div></td>
                  <td className="right">{qty(l.onHand)} {l.unit}{l.onOrder > 0 && <div className="small muted">+{qty(l.onOrder)} {t("on order")}</div>}</td>
                  <td className="right">{qty(l.dailyUsage)}</td>
                  <td className="right">{l.daysLeft != null ? `${l.daysLeft} ${t("days")}` : "–"}</td>
                  <td className="right"><strong>{qty(l.quantity)} {l.unit}</strong></td>
                  <td className="right">{money(Math.round(l.quantity * l.unitCost))}</td>
                  <td className="small">
                    {l.reason === "reorder_point" && <div>{t("below minimum stock")}</div>}
                    {l.cappedByShelfLife && <div className="ok">🥬 {t("limited to {n} days shelf life", { n: l.shelfLifeDays })}</div>}
                    {l.cheaper && <div className="error">💶 {t("{s} cheaper at {name}", { s: money(l.cheaper.saving), name: l.cheaper.supplierName })}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {data?.withoutSupplier.length > 0 && (
        <div className="panel">
          <h3>{t("Items without supplier")}</h3>
          {data.withoutSupplier.map((l: any) => <div key={l.productId} className="small">{l.name}: {qty(l.quantity)} {l.unit}</div>)}
        </div>
      )}
      {settings && (
        <Modal title={t("Reorder settings")} onClose={() => setSettings(null)} footer={<button className="btn primary" onClick={() => api.put("/api/reorder/settings", settings).then(() => { setSettings(null); void reload(); }).catch(fail)}>{t("Save")}</button>}>
          <div className="grid cols-2">
            <Field label={t("History (weeks)")}><input type="number" value={settings.lookbackWeeks} onChange={(e) => setSettings({ ...settings, lookbackWeeks: Number(e.target.value) })} /></Field>
            <Field label={t("Days until the next order")}><input type="number" value={settings.coverageDays} onChange={(e) => setSettings({ ...settings, coverageDays: Number(e.target.value) })} /></Field>
            <Field label={t("Safety stock (%)")}><input type="number" value={settings.safetyPercent} onChange={(e) => setSettings({ ...settings, safetyPercent: Number(e.target.value) })} /></Field>
            <Field label={t("Daily run at")}><input type="time" value={settings.runAt} onChange={(e) => setSettings({ ...settings, runAt: e.target.value })} /></Field>
            <label className="check"><input type="checkbox" checked={settings.preferCheapest} onChange={(e) => setSettings({ ...settings, preferCheapest: e.target.checked })} /> {t("Buy each item from the cheapest supplier")}</label>
            <label className="check"><input type="checkbox" checked={settings.autoRun} onChange={(e) => setSettings({ ...settings, autoRun: e.target.checked })} /> {t("Create orders automatically every day")}</label>
            <label className="check"><input type="checkbox" checked={settings.autoSend} onChange={(e) => setSettings({ ...settings, autoSend: e.target.checked })} /> {t("Send them to the supplier by e-mail right away")}</label>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Waste and shrinkage
// ---------------------------------------------------------------------------

const reasonLabel = (key: string) => t(WASTE_REASONS.find(([k]) => k === key)?.[1] ?? key);

export function Waste() {
  const [loc, , select] = useLocationChoice();
  const [from, setFrom] = useState(new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(today());
  const { data, reload } = useApi<any>(loc ? `/api/waste?from=${from}&to=${to}&location_id=${loc}` : null, [loc, from, to]);
  const [add, setAdd] = useState(false);
  const bars = (rows: any[], label: (k: string) => string) => {
    const max = Math.max(1, ...rows.map((r) => r.value));
    return rows.slice(0, 8).map((r) => (
      <div key={r.key} style={{ marginBottom: 6 }}>
        <div className="row small" style={{ justifyContent: "space-between" }}><span>{label(r.key)}</span><span>{money(r.value)}</span></div>
        <div className="progress bad"><span style={{ width: `${(r.value / max) * 100}%` }} /></div>
      </div>
    ));
  };
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Waste & shrinkage")}</h1>
        {select}
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <div className="spacer" />
        <button className="btn primary" onClick={() => setAdd(true)}>+ {t("Log waste")}</button>
      </div>
      {data && (
        <>
          <div className="grid cols-4" style={{ marginBottom: "1rem" }}>
            <Kpi label={t("Waste value")} value={money(data.total)} hint={data.changePercent != null ? `${data.changePercent > 0 ? "▲" : "▼"} ${pct(Math.abs(data.changePercent))} ${t("vs. previous period")}` : undefined} />
            <Kpi label={t("Share of revenue")} value={pct(data.percentOfRevenue)} />
            <Kpi label={t("Entries")} value={data.entries.length} />
            <Kpi label={t("Biggest reason")} value={data.byReason[0] ? reasonLabel(data.byReason[0].key) : "–"} />
          </div>
          {data.insights.length > 0 && (
            <div className="panel" style={{ marginBottom: "1rem", borderLeft: "4px solid var(--warning)" }}>
              <h2>💡 {t("How to reduce waste")}</h2>
              {data.insights.map((i: any, n: number) => (
                <div key={n} className="small" style={{ marginBottom: 4 }}><strong>{i.kind === "reason" ? reasonLabel(i.key) : i.key}</strong> ({i.share} %, {money(i.value)}): {t(i.tip)}</div>
              ))}
            </div>
          )}
          <div className="grid cols-3" style={{ marginBottom: "1rem" }}>
            <div className="panel"><h3>{t("By reason")}</h3>{bars(data.byReason, reasonLabel)}</div>
            <div className="panel"><h3>{t("By product")}</h3>{bars(data.byProduct, (k) => k)}</div>
            <div className="panel"><h3>{t("By employee")}</h3>{bars(data.byEmployee, (k) => k)}</div>
          </div>
          <div className="panel" style={{ padding: 0 }}>
            <table className="data">
              <thead><tr><th>{t("Time")}</th><th>{t("Product")}</th><th className="right">{t("Quantity")}</th><th>{t("Reason")}</th><th className="right">{t("Value")}</th><th>{t("Employee")}</th><th>{t("Note")}</th></tr></thead>
              <tbody>
                {data.entries.map((e: any) => <tr key={e.id}><td>{dateTime(e.created_at)}</td><td>{e.name}</td><td className="right">{qty(e.quantity)} {e.unit}</td><td>{reasonLabel(e.reason)}</td><td className="right">{money(e.value)}</td><td>{e.employee}</td><td className="small">{e.note}</td></tr>)}
              </tbody>
            </table>
            {!data.entries.length && <Empty text={t("No waste recorded in this period.")} />}
          </div>
        </>
      )}
      {add && <WasteDialog onClose={() => setAdd(false)} onSaved={reload} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stock count variance (Soll-Ist)
// ---------------------------------------------------------------------------

export function CountAnalysis() {
  const { data: counts } = useApi<any[]>("/api/stock-counts");
  const [id, setId] = useState("");
  useEffect(() => {
    if (!id && counts?.length) setId(counts[0].id);
  }, [counts, id]);
  const { data } = useApi<any>(id ? `/api/stock-counts/${id}/analysis` : null, [id]);
  return (
    <div>
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Count variance")}</h1>
        <select value={id} onChange={(e) => setId(e.target.value)}>
          {counts?.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.location_name} · {t(c.status)}</option>)}
        </select>
      </div>
      {!counts?.length && <Empty text={t("No stock counts yet. Start one under Stock counts.")} />}
      {data && (
        <>
          <p className="muted small">{t("Expected stock = last count + goods received − sales and recipe usage − recorded waste ± transfers. The difference is unexplained loss (theft, unrecorded waste, wrong portions, booking errors).")} {data.since ? `${t("Period")}: ${date(data.since)} – ${date(data.until)}` : ""}</p>
          <div className="grid cols-4" style={{ marginBottom: "1rem" }}>
            <Kpi label={t("Unexplained loss")} value={money(-data.lossValue)} />
            <Kpi label={t("Usage in period")} value={money(data.usageValue)} />
            <Kpi label={t("Loss in % of usage")} value={pct(data.lossPercentOfUsage)} hint={t("good: below 2 %")} />
            <Kpi label={t("Total difference")} value={money(data.totalValue)} />
          </div>
          <div className="panel" style={{ padding: 0 }}>
            <table className="data">
              <thead><tr><th>{t("Item")}</th><th className="right">{t("Received")}</th><th className="right">{t("Usage")}</th><th className="right">{t("Waste")}</th><th className="right">{t("Expected")}</th><th className="right">{t("Counted")}</th><th className="right">{t("Difference")}</th><th className="right">{t("Value")}</th><th className="right">{t("% of usage")}</th></tr></thead>
              <tbody>
                {data.lines.map((l: any) => (
                  <tr key={l.productId}>
                    <td>{l.name}</td><td className="right">{qty(l.received)}</td><td className="right">{qty(l.usage)}</td><td className="right">{qty(l.waste)}</td>
                    <td className="right">{qty(l.expected)}</td><td className="right">{qty(l.counted)}</td>
                    <td className={`right ${l.difference < 0 ? "error" : ""}`}>{qty(l.difference)} {l.unit}</td>
                    <td className={`right ${l.value < 0 ? "error" : ""}`}>{money(l.value)}</td>
                    <td className="right">{l.percentOfUsage != null ? <span className={`badge ${Math.abs(l.percentOfUsage) > 5 ? "red" : Math.abs(l.percentOfUsage) > 2 ? "amber" : "green"}`}>{pct(l.percentOfUsage)}</span> : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!data.lines.length && <Empty text={t("Nothing counted yet.")} />}
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Prep list (also full screen for the kitchen tablet)
// ---------------------------------------------------------------------------

export function PrepList({ standalone }: { standalone?: boolean }) {
  const [loc, , select] = useLocationChoice();
  const [day, setDay] = useState(today());
  const { data } = useApi<any>(loc ? `/api/prep-list?location_id=${loc}&date=${day}` : null, [loc, day]);
  const nav = useNavigate();
  return (
    <div className={standalone ? "team" : ""}>
      <div className="topbar">
        {standalone && <button className="btn" onClick={() => nav(-1)}>←</button>}
        <h1 style={{ margin: 0 }}>{t("Prep list")}</h1>
        {select}
        <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
      </div>
      <p className="muted small">{t("Portions from the sales forecast for this weekday. Prepare to the forecast instead of fixed amounts to avoid overproduction.")}</p>
      {data && (
        <div className="grid cols-2">
          <div className="panel">
            <h2>{t("Expected portions")}</h2>
            {data.dishes.length ? data.dishes.map((d: any) => <div key={d.productId} className="shift-pill"><span>{d.name}</span><strong>{d.portions}</strong></div>) : <p className="muted small">{t("Not enough sales history yet.")}</p>}
          </div>
          <div className="panel">
            <h2>{t("Ingredients needed")} {data.shortages > 0 && <span className="badge red">{t("{n} short", { n: data.shortages })}</span>}</h2>
            {data.ingredients.map((i: any) => (
              <div key={i.productId} className="shift-pill">
                <span>{i.name}<div className="small muted">{t("in stock")}: {qty(i.onHand)} {i.unit}</div></span>
                <strong className={i.short ? "error" : ""}>{qty(i.quantity)} {i.unit}</strong>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

