import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { isLang } from "@payrio/core";
import { api } from "../../api";
import { LanguagePicker } from "../../components/LanguagePicker";
import { useToast } from "../../components/ui";
import { date as fmtDate } from "../../format";
import { setLang, t } from "../../i18n";
import "./channels.css";

type Availability = "ok" | "partial" | "out_of_stock";
type Line = { id: string; name: string; quantity: number; unit: string | null; confirmedQuantity: number | null; availability: string | null };

/**
 * Supplier page from the link in a purchase order (no login): confirm everything, change
 * quantities, mark items as not available and set the delivery date.
 */
export function SupplierOrder() {
  const { token } = useParams();
  const [po, setPo] = useState<any>(null);
  const [notFound, setNotFound] = useState(false);
  const [lines, setLines] = useState<Record<string, { qty: number; availability: Availability }>>({});
  const [delivery, setDelivery] = useState("");
  const [note, setNote] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { fail } = useToast();

  useEffect(() => {
    api.get<any>(`/api/public/supplier-orders/${token}`).then((r) => {
      setPo(r);
      if (isLang(r.language) && !localStorage.getItem("payrio.lang")) setLang(r.language, { remember: false });
      setDelivery(r.expectedAt?.slice(0, 10) ?? "");
      setLines(Object.fromEntries(r.lines.map((l: Line) => [l.id, { qty: l.confirmedQuantity ?? l.quantity, availability: (l.availability as Availability) ?? "ok" }])));
    }).catch(() => setNotFound(true));
  }, [token]);

  if (notFound) return <div className="po-page"><h1>{t("Order not found")}</h1><p className="muted">{t("The link is incomplete or the order was withdrawn.")}</p></div>;
  if (!po) return <div className="po-page" />;
  const editable = ["ordered", "partially_received"].includes(po.status);
  const changed = po.lines.some((l: Line) => lines[l.id] && (lines[l.id].availability !== "ok" || lines[l.id].qty !== l.quantity));
  const submit = async (status: "confirmed" | "changed" | "rejected") => {
    setBusy(true);
    try {
      const r = await api.post(`/api/public/supplier-orders/${token}/respond`, {
        status, deliveryDate: delivery || null, note: note || null,
        lines: status === "rejected" ? [] : po.lines.map((l: Line) => ({ lineId: l.id, confirmedQuantity: lines[l.id].availability === "out_of_stock" ? 0 : lines[l.id].qty, availability: lines[l.id].availability === "ok" && lines[l.id].qty < l.quantity ? "partial" : lines[l.id].availability })),
      });
      setPo(r);
      setDone(status);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const setLine = (id: string, patch: Partial<{ qty: number; availability: Availability }>) => setLines({ ...lines, [id]: { ...lines[id], ...patch } });

  return (
    <div className="po-page">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <h1 style={{ margin: 0 }}>{t("Order")} {po.number}</h1>
          <div className="muted">{po.company} → {po.supplier}</div>
        </div>
        <LanguagePicker guest variant="buttons" />
      </div>
      <div className="panel" style={{ marginTop: "1rem" }}>
        <div className="small muted">{t("Deliver to")}</div>
        <div><strong>{po.deliverTo.name}</strong></div>
        <div>{po.deliverTo.address}</div>
        {po.deliverTo.phone && <div><a href={`tel:${po.deliverTo.phone}`}>{po.deliverTo.phone}</a></div>}
        {po.orderedAt && <div className="small muted" style={{ marginTop: "0.3rem" }}>{t("Ordered on {date}", { date: fmtDate(po.orderedAt) })}</div>}
      </div>
      {(done || (po.confirmation && po.confirmation !== "pending")) && (
        <div className="panel" style={{ marginTop: "1rem", background: "#dcfce7" }}>
          ✅ {done === "rejected" || po.confirmation === "rejected" ? t("Thank you, we have noted that you cannot deliver.") : t("Thank you, your confirmation has been received.")}
        </div>
      )}
      <div className="panel" style={{ marginTop: "1rem" }}>
        {po.lines.map((l: Line) => {
          const v = lines[l.id];
          return (
            <div className="po-line" key={l.id}>
              <div><strong>{l.name}</strong><div className="small muted">{t("Ordered")}: {l.quantity} {l.unit ?? ""}</div></div>
              <input type="number" min={0} step="any" disabled={!editable || v.availability === "out_of_stock"} value={v.availability === "out_of_stock" ? 0 : v.qty} onChange={(e) => setLine(l.id, { qty: Number(e.target.value), availability: "ok" })} aria-label={t("Quantity you deliver")} />
              {editable && (
                <div className="controls">
                  <button className={v.availability === "ok" && v.qty === l.quantity ? "on" : ""} onClick={() => setLine(l.id, { qty: l.quantity, availability: "ok" })}>✓ {t("As ordered")}</button>
                  <button className={v.availability === "out_of_stock" ? "on" : ""} onClick={() => setLine(l.id, { availability: "out_of_stock" })}>✕ {t("Not available")}</button>
                </div>
              )}
            </div>
          );
        })}
        <div className="grid cols-2" style={{ marginTop: "0.75rem" }}>
          <label className="field"><span>{t("Delivery date")}</span><input type="date" value={delivery} disabled={!editable} onChange={(e) => setDelivery(e.target.value)} /></label>
          <label className="field"><span>{t("Note")}</span><input value={note} disabled={!editable} onChange={(e) => setNote(e.target.value)} placeholder={t("e.g. substitute, price change")} /></label>
        </div>
      </div>
      {editable && (
        <div className="sticky-actions">
          <button className="btn primary" disabled={busy} onClick={() => submit(changed ? "changed" : "confirmed")}>{changed ? t("Send changes") : t("Confirm order")}</button>
          <button className="btn danger" disabled={busy} onClick={() => submit("rejected")}>{t("Cannot deliver")}</button>
        </div>
      )}
    </div>
  );
}
