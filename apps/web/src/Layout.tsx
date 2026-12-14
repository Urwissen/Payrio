import { ReactNode, useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { t } from "./i18n";
import { LanguagePicker } from "./components/LanguagePicker";
import { useOnline } from "./hooks";
import { useSession } from "./session";
import { HygienePrompt } from "./pages/team/Hygiene";

interface NavItem {
  to: string;
  label: string;
  perm?: string;
  /** Alternative: one of these permissions is enough. */
  anyPerm?: string[];
}

const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: "Overview",
    items: [
      { to: "/admin", label: "Dashboard", perm: "reports.view" },
      { to: "/admin/inbox", label: "Inbox (WhatsApp, Telegram, phone)", anyPerm: ["reservations.manage", "purchasing.manage", "employees.manage"] },
      { to: "/admin/reports", label: "Reports", perm: "reports.view" },
      { to: "/admin/saved-reports", label: "Saved & scheduled reports", perm: "reports.view" },
      { to: "/admin/accounting", label: "Accounting", anyPerm: ["reports.view", "accounting.export"] },
      { to: "/admin/invoices", label: "Invoices (e-invoice)", anyPerm: ["customers.manage", "accounting.export"] },
      { to: "/admin/commissions", label: "Sales commission", perm: "reports.view" },
    ],
  },
  {
    group: "Planning",
    items: [
      { to: "/admin/assistant", label: "✨ Assistant", perm: "reports.view" },
      { to: "/admin/forecast", label: "Forecast & staffing", perm: "reports.view" },
      { to: "/admin/market", label: "Market & actions", perm: "reports.view" },
      { to: "/admin/social", label: "Social media", perm: "reports.view" },
      { to: "/admin/events", label: "Events", perm: "reports.view" },
    ],
  },
  {
    group: "Orders & service",
    items: [
      { to: "/admin/quotes", label: "Quotes", perm: "pos.sell" },
      { to: "/admin/service-orders", label: "Repairs & service", perm: "pos.sell" },
      { to: "/admin/special-orders", label: "Special orders", perm: "pos.sell" },
      { to: "/admin/layaways", label: "Layaways & deposits", perm: "pos.sell" },
    ],
  },
  {
    group: "Web shop",
    items: [
      { to: "/admin/shipments", label: "Shipments", perm: "inventory.manage" },
      { to: "/admin/subscriptions", label: "Subscriptions", perm: "customers.manage" },
      { to: "/admin/abandoned-carts", label: "Abandoned carts", perm: "customers.manage" },
    ],
  },
  {
    group: "Catalog",
    items: [
      { to: "/admin/products", label: "Products", perm: "catalog.manage" },
      { to: "/admin/categories", label: "Categories", perm: "catalog.manage" },
      { to: "/admin/modifiers", label: "Modifiers", perm: "catalog.manage" },
      { to: "/admin/promotions", label: "Promotions & discounts", perm: "catalog.manage" },
    ],
  },
  {
    group: "Inventory",
    items: [
      { to: "/admin/stock", label: "Stock", perm: "inventory.manage" },
      { to: "/admin/receiving", label: "Goods receiving", anyPerm: ["goods.receive", "purchasing.manage", "inventory.manage"] },
      { to: "/admin/purchase-orders", label: "Purchase orders", perm: "purchasing.manage" },
      { to: "/admin/supplier-claims", label: "Supplier claims", anyPerm: ["purchasing.manage", "goods.receive"] },
      { to: "/admin/transfers", label: "Transfers", perm: "inventory.manage" },
      { to: "/admin/stock-counts", label: "Stock counts", perm: "inventory.manage" },
      { to: "/admin/suppliers", label: "Suppliers", perm: "purchasing.manage" },
      { to: "/admin/serials", label: "Serial numbers", perm: "inventory.manage" },
      { to: "/admin/lots", label: "Lots & best-before dates", perm: "inventory.manage" },
      { to: "/admin/supplier-returns", label: "Supplier returns", perm: "purchasing.manage" },
      { to: "/admin/document-imports", label: "Invoice & delivery note import", perm: "purchasing.manage" },
      { to: "/admin/waybills", label: "Waybills (RS.ge)", perm: "inventory.manage" },
    ],
  },
  {
    group: "Cost control",
    items: [
      { to: "/admin/food-cost", label: "Food cost & recipes", perm: "reports.view" },
      { to: "/admin/menu-engineering", label: "Menu engineering", perm: "reports.view" },
      { to: "/admin/reorder", label: "Automatic reorder", perm: "purchasing.manage" },
      { to: "/admin/waste", label: "Waste & shrinkage", perm: "inventory.manage" },
      { to: "/admin/count-analysis", label: "Count variance", perm: "inventory.manage" },
      { to: "/admin/loss-prevention", label: "Loss prevention", anyPerm: ["loss.view", "employees.manage"] },
      { to: "/admin/checks", label: "Control checks", anyPerm: ["goods.receive", "inventory.manage", "loss.view", "employees.manage"] },
      { to: "/admin/prep-list", label: "Prep list", perm: "reports.view" },
    ],
  },
  {
    group: "Customers",
    items: [
      { to: "/admin/customers", label: "Customers", perm: "customers.manage" },
      { to: "/admin/customer-groups", label: "Customer groups & prices", perm: "customers.manage" },
      { to: "/admin/gift-cards", label: "Gift cards", perm: "giftcards.manage" },
      { to: "/reservations", label: "Reservations", perm: "reservations.manage" },
    ],
  },
  {
    group: "Marketing",
    items: [
      { to: "/admin/segments", label: "Customer segments", perm: "marketing.manage" },
      { to: "/admin/campaigns", label: "Campaigns", perm: "marketing.manage" },
      { to: "/admin/reviews", label: "Reviews", perm: "marketing.manage" },
      { to: "/admin/outbox", label: "Sent messages", perm: "marketing.manage" },
    ],
  },
  {
    group: "Staff",
    items: [
      { to: "/admin/employees", label: "Employees", perm: "employees.manage" },
      { to: "/admin/roles", label: "Roles & permissions", perm: "employees.manage" },
      { to: "/admin/planner", label: "Staff planner", perm: "timeclock.manage" },
      { to: "/admin/live-labour", label: "Live labour cost", perm: "reports.view" },
      { to: "/admin/absences", label: "Leave & swaps", perm: "timeclock.manage" },
      { to: "/admin/timesheets", label: "Timesheets & tips", perm: "timeclock.manage" },
      { to: "/admin/payroll", label: "Payroll export", anyPerm: ["timeclock.manage", "accounting.export"] },
      { to: "/admin/shifts", label: "Shift list", perm: "timeclock.manage" },
      { to: "/admin/training", label: "Training & HACCP", anyPerm: ["training.manage", "employees.manage"] },
      { to: "/learn", label: "My training" },
      { to: "/admin/task-lists", label: "Checklists", perm: "employees.manage" },
      { to: "/admin/haccp", label: "HACCP log", perm: "reports.view" },
      { to: "/admin/team-quality", label: "Team quality", perm: "reports.view" },
    ],
  },
  {
    group: "Setup",
    items: [
      { to: "/admin/locations", label: "Locations", perm: "locations.manage" },
      { to: "/admin/registers", label: "Registers & terminals", perm: "locations.manage" },
      { to: "/admin/printers", label: "Printers & kitchen", perm: "locations.manage" },
      { to: "/admin/floors", label: "Floor plan & QR", perm: "locations.manage" },
      { to: "/admin/screens", label: "Screens & signage", perm: "locations.manage" },
      { to: "/admin/fiscal", label: "Fiscal (TSE, DSFinV-K)", perm: "fiscal.manage" },
      { to: "/admin/settings", label: "Settings", perm: "settings.manage" },
      { to: "/admin/audit", label: "Audit log", perm: "settings.manage" },
    ],
  },
  {
    group: "Integrations",
    items: [
      { to: "/admin/integrations", label: "Integrations", perm: "integrations.manage" },
      { to: "/admin/delivery", label: "Delivery platforms", perm: "integrations.manage" },
      { to: "/admin/developer", label: "API & webhooks", perm: "integrations.manage" },
    ],
  },
];

const ALL_KEY = "payrio.nav.all";

/**
 * Back office shell. The menu is built from the employee's workspace (role): their own tasks
 * first; everything else they may open stays one tap away under "All functions", with the
 * groups that matter for the role on top. The owner sees the full menu. On phones a bottom
 * tab bar holds the 3-4 most used destinations of the role.
 */
export function AdminLayout() {
  const { employee, logout, can, canAny, workspace } = useSession();
  const nav = useNavigate();
  const online = useOnline();
  const [menu, setMenu] = useState(false);
  const [showAll, setShowAll] = useState(() => localStorage.getItem(ALL_KEY) === "1");
  const where = useLocation();
  useEffect(() => setMenu(false), [where.pathname]);
  const allowed = (i: NavItem) => (!i.perm || can(i.perm)) && (!i.anyPerm || canAny(i.anyPerm));
  const groups = NAV.map((g) => ({ ...g, items: g.items.filter(allowed) })).filter((g) => g.items.length);
  const everything = !workspace || workspace.navGroups.includes("*");
  const focus = everything ? groups : groups.filter((g) => workspace!.navGroups.includes(g.group));
  const rest = everything ? [] : groups.filter((g) => !workspace!.navGroups.includes(g.group));
  const toggleAll = () => {
    localStorage.setItem(ALL_KEY, showAll ? "0" : "1");
    setShowAll(!showAll);
  };
  const renderGroup = (g: (typeof groups)[number]) => (
    <div key={g.group}>
      <div className="group">{t(g.group)}</div>
      {g.items.map((i) => <NavLink key={i.to} to={i.to} end={i.to === "/admin"}>{t(i.label)}</NavLink>)}
    </div>
  );
  return (
    <div className="app has-tabs">
      <div className="mobile-bar no-print">
        <button onClick={() => setMenu(!menu)} aria-label={t("Menu")}>{menu ? "✕" : "☰"}</button>
        <div className="brand">Pay<span>rio</span></div>
        <div style={{ flex: 1 }} />
        {can("reports.view") && <NavLink to="/admin/assistant" aria-label={t("Assistant")} style={{ color: "#fff", fontSize: "1.3rem", textDecoration: "none" }}>✨</NavLink>}
      </div>
      <nav className={`sidebar no-print ${menu ? "open" : ""}`}>
        <div className="brand">Pay<span>rio</span></div>
        <NavLink to="/home">🏠 {t("Home")}</NavLink>
        {workspace && !everything && (
          <div>
            <div className="group">{workspace.icon} {t(workspace.label)}</div>
            {workspace.tiles.map((i) => <NavLink key={i.to} to={i.to} end>{i.icon} {t(i.label)}</NavLink>)}
          </div>
        )}
        {everything && (
          <>
            <NavLink to="/team">📱 {t("Team app")}</NavLink>
            {can("pos.sell") && <NavLink to="/pos">🧾 {t("POS")}</NavLink>}
            {can("kitchen.view") && <NavLink to="/kds">🍳 {t("Kitchen display")}</NavLink>}
          </>
        )}
        {everything && groups.map(renderGroup)}
        {!everything && focus.length + rest.length > 0 && (
          <>
            <button type="button" className="nav-more" onClick={toggleAll} aria-expanded={showAll}>
              {showAll ? "▾" : "▸"} {t("All functions")}
            </button>
            {showAll && [...focus, ...rest].map(renderGroup)}
          </>
        )}
        <div style={{ flex: 1 }} />
        <div className="small" style={{ padding: "0.5rem 0.75rem", color: "#9ca3af" }}>
          {employee?.first_name} {employee?.last_name ?? ""} · {t(employee?.role ?? "")}
        </div>
        <LanguagePicker className="sidebar-select" />
        <a href="#" onClick={(e) => { e.preventDefault(); logout(); nav("/login"); }}>⎋ {t("Log out")}</a>
      </nav>
      <main className="main">
        {!online && <div className="offline-banner">{t("Offline: changes are saved locally and synced later")}</div>}
        <Outlet />
      </main>
      {workspace && <BottomTabs tabs={workspace.tabs} onMenu={() => setMenu(!menu)} menuOpen={menu} />}
    </div>
  );
}

/** Phone bottom bar: the role's main destinations and the menu. */
function BottomTabs({ tabs, onMenu, menuOpen }: { tabs: { to: string; icon: string; label: string }[]; onMenu: () => void; menuOpen: boolean }) {
  const where = useLocation();
  return (
    <nav className="bottom-tabs no-print" aria-label={t("Main navigation")}>
      {tabs.slice(0, 4).map((tab) => (
        <NavLink key={tab.to} to={tab.to} end className={() => (where.pathname === tab.to && !menuOpen ? "on" : "")}>
          <span className="ico" aria-hidden>{tab.icon}</span>
          {t(tab.label)}
        </NavLink>
      ))}
      <button type="button" className={menuOpen ? "on" : ""} onClick={onMenu} aria-expanded={menuOpen}>
        <span className="ico" aria-hidden>☰</span>
        {t("Menu")}
      </button>
    </nav>
  );
}

/** Full-screen shell for POS, KDS and reservations (no sidebar). */
export function FullScreen({ children }: { children?: ReactNode }) {
  const online = useOnline();
  return (
    <>
      {!online && <div className="offline-banner">{t("Offline: changes are saved locally and synced later")}</div>}
      <HygienePrompt />
      {children ?? <Outlet />}
    </>
  );
}
