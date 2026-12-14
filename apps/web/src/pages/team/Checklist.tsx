import { useEffect, useState } from "react";
import { api, ApiError } from "../../api";
import { Modal, useToast } from "../../components/ui";
import { dateTime } from "../../format";
import { t } from "../../i18n";

export interface TaskItemDef {
  id: string;
  text: string;
  proof: "none" | "photo" | "signature" | "number";
  min?: number | null;
  max?: number | null;
  unit?: string | null;
  hint?: string | null;
}

export interface TaskRunView {
  id: string;
  name: string;
  status: string;
  category?: string;
  due_at: string;
  items: TaskItemDef[];
  results: { itemId: string; doneAt: string; proof?: unknown; status?: string; correctiveAction?: string | null }[];
}

const limits = (i: TaskItemDef) =>
  i.min != null || i.max != null ? `${i.min ?? "…"} – ${i.max ?? "…"} ${i.unit ?? ""}`.trim() : null;

/**
 * Checklist on a phone or tablet: big tick buttons, measured values with limits (a value
 * outside the limits asks for the corrective action), initials and photos as proof.
 */
export function ChecklistSheet({ runId, onClose, onDone }: { runId: string; onClose: () => void; onDone?: () => void }) {
  const { fail } = useToast();
  const [run, setRun] = useState<TaskRunView | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [actions, setActions] = useState<Record<string, string>>({});
  const [deviation, setDeviation] = useState<Record<string, boolean>>({});
  const load = () => api.get<TaskRunView>(`/api/task-runs/${runId}`).then(setRun).catch(fail);
  useEffect(() => void load(), [runId]);
  if (!run) return null;
  const done = new Map(run.results.map((r) => [r.itemId, r]));
  const complete = async (item: TaskItemDef, proof?: string | number | null) => {
    try {
      const r = await api.post<TaskRunView>(`/api/task-runs/${runId}/items/${item.id}`, { proof: proof ?? null, correctiveAction: actions[item.id] || null });
      await load();
      if (r.status === "done") onDone?.();
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) setDeviation({ ...deviation, [item.id]: true });
      else fail(e);
    }
  };
  const photo = (item: TaskItemDef, file: File) => {
    const reader = new FileReader();
    reader.onload = () => void shrinkImage(String(reader.result)).then((img) => complete(item, img));
    reader.readAsDataURL(file);
  };
  const count = run.items.filter((i) => done.has(i.id)).length;
  return (
    <Modal title={run.name} onClose={onClose}>
      <div className="small muted">{dateTime(run.due_at)} · {count}/{run.items.length}</div>
      <div className="progress" style={{ margin: "0.5rem 0" }}><span style={{ width: `${(count / Math.max(1, run.items.length)) * 100}%` }} /></div>
      {run.items.map((i) => {
        const res = done.get(i.id);
        const lim = limits(i);
        return (
          <div key={i.id} className={`task-item ${res ? "done" : ""}`}>
            {i.proof === "none" ? (
              <button className="check" disabled={!!res} onClick={() => complete(i)} aria-label={t("Done")}>{res ? "✓" : ""}</button>
            ) : (
              <span className="check">{res ? "✓" : ""}</span>
            )}
            <div style={{ flex: 1 }}>
              <div className="text">{i.text}</div>
              {i.hint && <div className="small muted">{i.hint}</div>}
              {lim && <div className="small muted">{t("Limits")}: {lim}</div>}
              {res && res.proof != null && i.proof !== "photo" && <div className="small">{String(res.proof)} {i.unit ?? ""} {res.status && res.status !== "ok" && <span className="badge red">{t(res.status === "high" ? "too high" : "too low")}</span>}</div>}
              {res?.correctiveAction && <div className="small">↳ {res.correctiveAction}</div>}
              {!res && i.proof === "number" && (
                <div className="stack" style={{ marginTop: "0.4rem" }}>
                  <div className="row">
                    <input inputMode="decimal" placeholder={i.unit ?? ""} value={values[i.id] ?? ""} onChange={(e) => setValues({ ...values, [i.id]: e.target.value })} />
                    <button className="btn primary" disabled={!values[i.id] || (deviation[i.id] && !actions[i.id])} onClick={() => complete(i, Number(values[i.id].replace(",", ".")))}>{t("Save")}</button>
                  </div>
                  {deviation[i.id] && (
                    <>
                      <div className="error small">{t("Value is outside the limits. What did you do?")}</div>
                      <textarea rows={2} placeholder={t("Corrective action, e.g. goods moved, technician called")} value={actions[i.id] ?? ""} onChange={(e) => setActions({ ...actions, [i.id]: e.target.value })} />
                    </>
                  )}
                </div>
              )}
              {!res && i.proof === "signature" && (
                <div className="row" style={{ marginTop: "0.4rem" }}>
                  <input placeholder={t("Initials or note")} value={values[i.id] ?? ""} onChange={(e) => setValues({ ...values, [i.id]: e.target.value })} />
                  <button className="btn primary" disabled={!values[i.id]} onClick={() => complete(i, values[i.id])}>{t("Confirm")}</button>
                </div>
              )}
              {!res && i.proof === "photo" && (
                <label className="btn" style={{ marginTop: "0.4rem" }}>📷 {t("Take photo")}<input type="file" accept="image/*" capture="environment" hidden onChange={(e) => e.target.files?.[0] && photo(i, e.target.files[0])} /></label>
              )}
            </div>
          </div>
        );
      })}
      {run.status === "done" ? (
        <button className="btn success big-action" style={{ marginTop: "0.8rem" }} onClick={onClose}>✅ {t("Checklist completed")}</button>
      ) : (
        <p className="small muted">{t("Tick every point. Your name and the time are saved with each entry.")}</p>
      )}
    </Modal>
  );
}

/** Scales a photo down so proof pictures stay small on the server. */
export function shrinkImage(dataUrl: string, max = 1024): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL("image/jpeg", 0.7));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}
