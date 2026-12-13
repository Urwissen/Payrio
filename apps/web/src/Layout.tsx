import { ReactNode } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { lang, setLang, t } from "./i18n";
import { useOnline } from "./hooks";
import { useSession } from "./session";

interface NavItem {
  to: string;
  label: string;
  perm?: string;
}

const NAV: { group: string; items: NavItem[] }[] = [
  { group: "Overview", items: [{ to: "/admin", label: "Dashboard", perm: "reports.view" }, { to: "/admin/reports", label: "Reports", perm: "reports.view" }] },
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
    group: "Staff",
    items: [
      { to: "/admin/employees", label: "Employees", perm: "employees.manage" },
      { to: "/admin/roles", label: "Roles & permissions", perm: "employees.manage" },
      { to: "/admin/timesheets", label: "Timesheets & tips", perm: "timeclock.manage" },
      { to: "/admin/shifts", label: "Shift planning", perm: "timeclock.manage" },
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
];

/** Back office shell with a permission-aware sidebar. */
export function AdminLayout() {
  const { employee, logout, can } = useSession();
  const nav = useNavigate();
  const online = useOnline();
  return (
    <div className="app">
      <nav className="sidebar no-print">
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
