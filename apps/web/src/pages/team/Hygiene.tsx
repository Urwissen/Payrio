import { useCallback, useEffect, useState } from "react";
import { api } from "../../api";
import { useToast } from "../../components/ui";
import { useRealtime } from "../../hooks";
import { t } from "../../i18n";
import { useSession } from "../../session";
import type { TaskRunView } from "./Checklist";

/**
 * Full-screen hygiene reminder (e.g. hand washing every hour) for the signed-in employee.
 * Shown on the POS, the kitchen display and the team app; one tap confirms it.
 */
export function HygienePrompt() {
  const { employee } = useSession();
  const { fail } = useToast();
  const [run, setRun] = useState<TaskRunView | null>(null);
  const [snoozed, setSnoozed] = useState<string | null>(null);

  const check = useCallback(() => {
    if (!employee) return;
    api.get<(TaskRunView & { run_on: string; assigned_to: string | null })[]>("/api/me/tasks")
      .then((tasks) => setRun(tasks.find((x) => x.run_on === "interval" && x.status === "open" && x.assigned_to === employee.id) ?? null))
      .catch(() => undefined);
  }, [employee]);

  useEffect(() => {
    check();
    const timer = setInterval(check, 60_000);
    return () => clearInterval(timer);
  }, [check]);
  useRealtime((e) => {
    if (e.type === "task.due" && e.employeeId === employee?.id) check();
  });

  if (!run || snoozed === run.id) return null;
  const confirm = async () => {
    try {
      for (const i of run.items) await api.post(`/api/task-runs/${run.id}/items/${i.id}`, {});
      setRun(null);
    } catch (e) {
      fail(e);
    }
  };
  const hint = run.items[0]?.hint;
  return (
    <div className="hygiene-overlay" role="alertdialog">
      <div className="ico">🧼</div>
      <h1>{run.name}</h1>
      <p style={{ maxWidth: 420 }}>{run.items.map((i) => i.text).join(" · ")}</p>
      {hint && <p className="small" style={{ maxWidth: 420, opacity: 0.85 }}>{hint}</p>}
      <button className="btn success big-action" onClick={confirm}>✓ {t("Done")}</button>
      <button className="btn ghost" style={{ color: "#fff" }} onClick={() => { setSnoozed(run.id); setTimeout(() => setSnoozed(null), 5 * 60_000); }}>{t("In a moment (guest is waiting)")}</button>
    </div>
  );
}
