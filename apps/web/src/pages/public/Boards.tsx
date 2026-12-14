import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { api } from "../../api";
import { money } from "../../format";
import { t } from "../../i18n";

/** Pickup screen for counters and takeaway: order numbers in preparation and ready. */
export function PickupBoard() {
  const { locationId } = useParams();
  const [data, setData] = useState<{ preparing: number[]; ready: number[] }>({ preparing: [], ready: [] });
  const [prevReady, setPrevReady] = useState<number[]>([]);
  useEffect(() => {
    let stop = false;
    const load = () =>
      api
        .get(`/api/public/locations/${locationId}/pickup-board`)
        .then((d) => {
          if (stop) return;
          setData((old) => {
            setPrevReady(old.ready);
            return d;
          });
        })
        .catch(() => undefined);
    void load();
    const timer = setInterval(load, 4000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [locationId]);
  // a short chime when a new number is ready
  useEffect(() => {
    if (data.ready.some((n) => !prevReady.includes(n)) && prevReady.length + data.ready.length > 0) {
      try {
        const ctx = new AudioContext();
        const o = ctx.createOscillator();
        o.frequency.value = 880;
        o.connect(ctx.destination);
        o.start();
        o.stop(ctx.currentTime + 0.25);
      } catch {
        /* audio blocked until the first tap */
      }
    }
  }, [data.ready, prevReady]);
  return (
    <div className="board">
      <section>
        <h2>{t("In preparation")}</h2>
        <div className="numbers">{data.preparing.map((n) => <span key={n}>{n}</span>)}</div>
      </section>
      <section className="ready">
        <h2>{t("Ready for pickup")}</h2>
        <div className="numbers">{data.ready.map((n) => <span key={n} className={prevReady.includes(n) ? "" : "new"}>{n}</span>)}</div>
      </section>
    </div>
  );
}

/** Digital menu board for TVs: categories with prices, sold-out items hidden. */
export function MenuBoard() {
  const { locationId } = useParams();
  const [params] = useSearchParams();
  const rotate = params.get("rotate") === "1";
  const [data, setData] = useState<any>(null);
  const [page, setPage] = useState(0);
  useEffect(() => {
    const load = () => api.get(`/api/public/locations/${locationId}/menu-board`).then(setData).catch(() => undefined);
    void load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, [locationId]);
  useEffect(() => {
    if (!rotate || !data) return;
    const timer = setInterval(() => setPage((p) => (p + 1) % Math.max(1, data.categories.length)), 12_000);
    return () => clearInterval(timer);
  }, [rotate, data]);
  if (!data) return <div className="menu-board" />;
  const cats = rotate ? data.categories.slice(page, page + 1) : data.categories;
  return (
    <div className="menu-board">
      <h1>{data.location}</h1>
      <div className={`menu-cats ${rotate ? "single" : ""}`}>
        {cats.map((c: any) => (
          <section key={c.id} style={{ borderTopColor: c.color ?? undefined }}>
            <h2>{c.name}</h2>
            {c.products.map((p: any) => (
              <div key={p.id} className={`menu-item ${p.sold_out ? "soldout" : ""}`}>
                <div>
                  <strong>{p.name}</strong>
                  {p.tags?.length > 0 && <span className="tags">{p.tags.join(" · ")}</span>}
                  {p.description && <div className="desc">{p.description}</div>}
                </div>
                <span className="price">{p.sold_out ? t("sold out") : money(p.price)}</span>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
