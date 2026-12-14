import { ReactNode, useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { lang, setLang, t } from "./i18n";
import { useOnline } from "./hooks";
import { useSession } from "./session";

interface NavItem {
  to: string;
  label: string;
  perm?: string;
}

const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: "Overview",
    items: [
      { to: "/admin", label: "Dashboard", perm: "reports.view" },
      { to: "/admin/reports", label: "Reports", perm: "reports.view" },
      { to: "/admin/saved-reports", label: "Saved & scheduled reports", perm: "reports.view" },
      { to: "/admin/accounting", label: "Accounting", perm: "reports.view" },
    ],
  },
  {
    group: "Planning",
    items: [
      { to: "/admin/assistant", label: "✨ Assistant", perm: "reports.view" },
      { to: "/admin/forecast", label: "Forecast & staffing", perm: "reports.view" },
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
      { to: "/admin/purchase-orders", label: "Purchase orders", perm: "purchasing.manage" },
      { to: "/admin/transfers", label: "Transfers", perm: "inventory.manage" },
      { to: "/admin/stock-counts", label: "Stock counts", perm: "inventory.manage" },
      { to: "/admin/suppliers", label: "Suppliers", perm: "purchasing.manage" },
      { to: "/admin/serials", label: "Serial numbers", perm: "inventory.manage" },
      { to: "/admin/supplier-returns", label: "Supplier returns", perm: "purchasing.manage" },
      { to: "/admin/document-imports", label: "Invoice & delivery note import", perm: "purchasing.manage" },
      { to: "/admin/waybills", label: "Waybills (RS.ge)", perm: "inventory.manage" },
    ],
  },
  {
    group: "Customers",
    items: [
      { to: "/admin/customers", label: "Customers", perm: "customers.manage" },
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
      { to: "/admin/timesheets", label: "Timesheets & tips", perm: "timeclock.manage" },
      { to: "/admin/shifts", label: "Shift planning", perm: "timeclock.manage" },
      { to: "/admin/task-lists", label: "Checklists", perm: "employees.manage" },
    ],
  },
  {
    group: "Setup",
    items: [
      { to: "/admin/locations", label: "Locations", perm: "locations.manage" },
      { to: "/admin/registers", label: "Registers & terminals", perm: "locations.manage" },
      { to: "/admin/printers", label: "Printers & kitchen", perm: "locations.manage" },
      { to: "/admin/floors", label: "Floor plan & QR", perm: "locations.manage" },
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

/** Back office shell with a permission-aware sidebar. */
export function AdminLayout() {
  const { employee, logout, can } = useSession();
  const nav = useNavigate();
  const online = useOnline();
  // mobile: the sidebar opens as a drawer from the top bar and closes on navigation
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setMenuOpen(false), [pathname]);
  return (
    <div className="app">
      <header className="mobile-bar no-print">
        <button className="btn" onClick={() => setMenuOpen(true)} aria-label={t("Menu")}>☰</button>
        <div className="brand">Pay<span>rio</span></div>
        <div style={{ flex: 1 }} />
        {can("reports.view") && <NavLink className="btn" to="/admin/assistant" aria-label={t("Assistant")}>✨</NavLink>}
      </header>
      <nav className={`sidebar no-print ${menuOpen ? "open" : ""}`} onClick={(e) => e.target === e.currentTarget && setMenuOpen(false)}>
        <div className="brand">Pay<span>rio</span></div>
        {can("pos.sell") && <NavLink to="/pos">🧾 {t("POS")}</NavLink>}
        {can("kitchen.view") && <NavLink to="/kds">🍳 {t("Kitchen display")}</NavLink>}
        {NAV.map((g) => {
          const items = g.items.filter((i) => !i.perm || can(i.perm));
          if (!items.length) return null;
          return (
            <div key={g.group}>
              <div className="group">{t(g.group)}</div>
              {items.map((i) => <NavLink key={i.to} to={i.to} end={i.to === "/admin"}>{t(i.label)}</NavLink>)}
            </div>
          );
        })}
        <div style={{ flex: 1 }} />
        <div className="small" style={{ padding: "0.5rem 0.75rem", color: "#9ca3af" }}>
          {employee?.first_name} {employee?.last_name ?? ""} · {t(employee?.role ?? "")}
        </div>
        <a href="#" onClick={(e) => { e.preventDefault(); setLang(lang() === "de" ? "en" : "de"); }}>🌐 {lang() === "de" ? "English" : "Deutsch"}</a>
        <a href="#" onClick={(e) => { e.preventDefault(); logout(); nav("/login"); }}>⎋ {t("Log out")}</a>
      </nav>
      <main className="main">
        {!online && <div className="offline-banner">{t("Offline: changes are saved locally and synced later")}</div>}
        <Outlet />
      </main>
    </div>
  );
}

/** Full-screen shell for POS, KDS and reservations (no sidebar). */
export function FullScreen({ children }: { children?: ReactNode }) {
  const online = useOnline();
  return (
    <>
      {!online && <div className="offline-banner">{t("Offline: changes are saved locally and synced later")}</div>}
      {children ?? <Outlet />}
    </>
  );
}
