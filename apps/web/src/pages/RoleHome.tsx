import { Link } from "react-router-dom";
import { LanguagePicker } from "../components/LanguagePicker";
import { Kpi } from "../components/ui";
import { fmtDate, money, time, today, weekdayShort } from "../format";
import { useApi } from "../hooks";
import { t } from "../i18n";
import { useSession } from "../session";

const greeting = (hour = new Date().getHours()) => (hour < 11 ? "Good morning" : hour < 18 ? "Hello" : "Good evening");

/**
 * Role home screen ("Systemgastro 2.0"): one screen per role with the few things that
 * person does every day as big touch targets, today's numbers where they matter, and
 * the own shift. Built mobile first (2 columns on phones, more on tablets and desktop).
 */
export function RoleHome() {
  const { employee, workspace, can } = useSession();
  const kpis = !!workspace?.kpis && can("reports.view");
  const lowStock = can("inventory.manage") && (workspace?.id === "stock" || workspace?.id === "manager" || workspace?.id === "owner");
  const { data: summary } = useApi<any>(kpis ? `/api/reports/summary?from=${today()}&to=${today()}` : null);
  const { data: low } = useApi<any[]>(lowStock ? "/api/inventory?low=true" : null);
  const { data: me } = useApi<any>("/api/me/overview");
  if (!employee || !workspace) return null;
  const entry = me?.entry;
  const next = me?.nextShift;
  const openTasks = (me?.tasks ?? []).filter((x: any) => x.run_on !== "interval").length;

  return (
    <div className="role-home">
      <header className="role-head">
        <div>
          <div className="muted small">{fmtDate(new Date(), { weekday: "long", day: "numeric", month: "long" })}</div>
          <h1>{t(greeting())}, {employee.first_name}</h1>
          <div className="role-badge">
            <span aria-hidden>{workspace.icon}</span> {t(workspace.label)} · <span className="muted">{t(workspace.summary)}</span>
          </div>
        </div>
        <LanguagePicker variant="buttons" />
      </header>

      {kpis && summary && (
        <section className="grid cols-4 role-kpis" aria-label={t("Today")}>
          <Kpi label={t("Revenue today")} value={money(summary.gross)} hint={`${t("Net")} ${money(summary.net)}`} />
          <Kpi label={t("Orders")} value={summary.orders} hint={`${t("Avg. ticket")} ${money(summary.average_ticket)}`} />
          <Kpi label={t("Guests")} value={summary.guests} />
          <Kpi label={t("Tips")} value={money(summary.tips)} />
        </section>
      )}

      <section className="role-status">
        <Link to="/team" className="status-card">
          <span className="ico" aria-hidden>{entry ? "🟢" : "⚪"}</span>
          <span>
            <strong>{entry ? t("Checked in since {time}", { time: time(entry.clock_in) }) : t("Not clocked in")}</strong>
            <span className="muted small">
              {next ? t("Next shift: {when}", { when: `${weekdayShort(next.starts_at)} ${time(next.starts_at)}–${time(next.ends_at)}` }) : t("No upcoming shift")}
            </span>
          </span>
        </Link>
        {me?.training?.open > 0 && (
          <Link to="/learn" className="status-card">
            <span className="ico" aria-hidden>{me.training.blocked ? "🔒" : "🎓"}</span>
            <span>
              <strong>{t("{n} trainings open", { n: me.training.open })}</strong>
              <span className="muted small">{me.training.blocked ? t("Check-in is blocked until your mandatory training is done.") : t("Please complete them by the due date.")}</span>
            </span>
          </Link>
        )}
        {openTasks > 0 && (
          <Link to="/team" className="status-card warn">
            <span className="ico" aria-hidden>☑️</span>
            <span><strong>{t("{n} open tasks", { n: openTasks })}</strong><span className="muted small">{t("Checklists and hygiene checks")}</span></span>
          </Link>
        )}
        {lowStock && (low?.length ?? 0) > 0 && (
          <Link to="/admin/stock" className="status-card warn">
            <span className="ico" aria-hidden>📉</span>
            <span><strong>{t("{n} items below minimum stock", { n: low!.length })}</strong><span className="muted small">{t("Reorder now")}</span></span>
          </Link>
        )}
      </section>

      <nav className="home-tiles" aria-label={t("My tasks")}>
        {workspace.tiles.map((tile) => (
          <Link key={tile.to + tile.label} to={tile.to} className="home-tile">
            <span className="ico" aria-hidden>{tile.icon}</span>
            <span className="label">{t(tile.label)}</span>
            {tile.hint && <span className="hint">{t(tile.hint)}</span>}
          </Link>
        ))}
      </nav>
    </div>
  );
}
