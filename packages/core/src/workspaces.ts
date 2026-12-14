/**
 * Role workspaces: what each role sees first.
 *
 * Every role is mapped to one of eight profiles. A profile defines the start screen,
 * the big task tiles on the home screen, the bottom tab bar on phones and which
 * back office groups are shown expanded. Permissions still decide what is allowed;
 * the profile only decides what is in front of the person.
 *
 * Labels are English source strings; the web app translates them with t().
 */
import type { Permission } from "./rbac.js";

export const PROFILE_IDS = ["owner", "manager", "server", "bartender", "kitchen", "cashier", "stock", "accountant"] as const;
export type ProfileId = (typeof PROFILE_IDS)[number];

export const isProfileId = (x: unknown): x is ProfileId => typeof x === "string" && (PROFILE_IDS as readonly string[]).includes(x);

export interface WorkspaceLink {
  to: string;
  icon: string;
  label: string;
  /** Short line under the label on the home tile. */
  hint?: string;
  /** Shown if the employee has any of these permissions (none = everyone). */
  perms?: Permission[];
}

export interface Workspace {
  id: ProfileId;
  label: string;
  icon: string;
  summary: string;
  /**
   * Where the employee lands after login when the device is not bound to a register
   * or kitchen station ("/home" = role home screen).
   */
  start: string;
  /** Big buttons on the home screen, most frequent task first. */
  tiles: WorkspaceLink[];
  /** Bottom tab bar on phones (max. 4, a menu button is added). */
  tabs: WorkspaceLink[];
  /** Back office groups that stay expanded in the menu; "*" = all. */
  navGroups: string[];
  /** Show today's key figures on the home screen. */
  kpis: boolean;
}

const HOME: WorkspaceLink = { to: "/home", icon: "🏠", label: "Home" };
const TEAM: WorkspaceLink = { to: "/team", icon: "📱", label: "My shifts", hint: "Check in, breaks, swaps, leave" };
const CHECKLISTS: WorkspaceLink = { to: "/pos/tasks", icon: "☑️", label: "Checklists", hint: "Opening, closing, hygiene" };
const RECEIVING: WorkspaceLink = { to: "/admin/receiving", icon: "📥", label: "Goods receiving", hint: "Scan, check and book deliveries", perms: ["goods.receive", "purchasing.manage", "inventory.manage"] };
const CHECKS: WorkspaceLink = { to: "/admin/checks", icon: "🔍", label: "Control checks", hint: "Spot checks, four-eyes principle", perms: ["goods.receive", "inventory.manage", "loss.view", "employees.manage"] };
const LOSS: WorkspaceLink = { to: "/admin/loss-prevention", icon: "🛡️", label: "Loss prevention", hint: "Risk, alerts, cash, bar", perms: ["loss.view", "employees.manage"] };
const LEARN: WorkspaceLink = { to: "/learn", icon: "🎓", label: "Training", hint: "Courses, HACCP, certificates" };
const TRAINING: WorkspaceLink = { to: "/admin/training", icon: "🎓", label: "Training & HACCP", hint: "Quota, due dates, certificates", perms: ["training.manage", "employees.manage"] };
const REGISTER: WorkspaceLink = { to: "/pos/more", icon: "💶", label: "Register & cash", hint: "Cash in/out, X and Z report", perms: ["pos.cash_management", "pos.close_day"] };

export const WORKSPACES: Record<ProfileId, Workspace> = {
  owner: {
    id: "owner",
    label: "Owner",
    icon: "👑",
    summary: "Numbers, planning and settings for the whole business",
    start: "/home",
    kpis: true,
    tiles: [
      { to: "/admin", icon: "📈", label: "Dashboard", hint: "Revenue, guests, top sellers", perms: ["reports.view"] },
      { to: "/admin/assistant", icon: "✨", label: "Assistant", hint: "Ask about your numbers", perms: ["reports.view"] },
      { to: "/admin/inbox", icon: "💬", label: "Inbox", hint: "WhatsApp, Telegram, phone, website", perms: ["reservations.manage", "purchasing.manage"] },
      { to: "/admin/forecast", icon: "🔮", label: "Forecast & staffing", hint: "Next 14 days", perms: ["reports.view"] },
      { to: "/admin/market", icon: "🧭", label: "Market & actions", hint: "Events, trends, what to do", perms: ["reports.view"] },
      { to: "/admin/social", icon: "📱", label: "Social media", hint: "Posts planned by trends", perms: ["reports.view"] },
      { to: "/admin/planner", icon: "🗓️", label: "Staff planner", hint: "Shifts and labour cost", perms: ["timeclock.manage"] },
      { to: "/admin/food-cost", icon: "🥩", label: "Food cost & recipes", perms: ["reports.view"] },
      LOSS,
      TRAINING,
      { to: "/admin/purchase-orders", icon: "🚚", label: "Purchase orders", perms: ["purchasing.manage"] },
      { to: "/admin/reports", icon: "📊", label: "Reports", perms: ["reports.view"] },
      { to: "/admin/employees", icon: "👥", label: "Employees", perms: ["employees.manage"] },
      { to: "/admin/products", icon: "🏷️", label: "Products", perms: ["catalog.manage"] },
      { to: "/pos", icon: "🧾", label: "POS", perms: ["pos.sell"] },
      { to: "/admin/settings", icon: "⚙️", label: "Settings", perms: ["settings.manage"] },
      LEARN,
    ],
    tabs: [HOME, { to: "/admin", icon: "📈", label: "Dashboard", perms: ["reports.view"] }, { to: "/admin/assistant", icon: "✨", label: "Assistant", perms: ["reports.view"] }, { to: "/admin/planner", icon: "🗓️", label: "Planner", perms: ["timeclock.manage"] }],
    navGroups: ["*"],
  },
  manager: {
    id: "manager",
    label: "Manager",
    icon: "🧭",
    summary: "Run the shift: team, guests, stock and the till",
    start: "/home",
    kpis: true,
    tiles: [
      { to: "/pos", icon: "🧾", label: "POS", hint: "Tables, orders, payment", perms: ["pos.sell"] },
      { to: "/admin/live-labour", icon: "⏱️", label: "Live labour cost", hint: "Who is in, cost vs. revenue", perms: ["reports.view"] },
      { to: "/admin/planner", icon: "🗓️", label: "Staff planner", perms: ["timeclock.manage"] },
      { to: "/admin/absences", icon: "🌴", label: "Leave & swaps", hint: "Approve requests", perms: ["timeclock.manage"] },
      { to: "/reservations", icon: "📖", label: "Reservations", perms: ["reservations.manage"] },
      { to: "/admin/inbox", icon: "💬", label: "Inbox", hint: "WhatsApp, Telegram, phone, website", perms: ["reservations.manage", "purchasing.manage"] },
      CHECKLISTS,
      TRAINING,
      { to: "/admin/haccp", icon: "🌡️", label: "HACCP log", perms: ["reports.view"] },
      { to: "/admin/reorder", icon: "🔁", label: "Automatic reorder", perms: ["purchasing.manage"] },
      { to: "/admin/waste", icon: "🗑️", label: "Waste & shrinkage", perms: ["inventory.manage"] },
      LOSS,
      CHECKS,
      RECEIVING,
      REGISTER,
      { to: "/admin", icon: "📈", label: "Dashboard", perms: ["reports.view"] },
      LEARN,
    ],
    tabs: [HOME, { to: "/pos", icon: "🧾", label: "POS", perms: ["pos.sell"] }, { to: "/admin/live-labour", icon: "⏱️", label: "Labour", perms: ["reports.view"] }, { to: "/reservations", icon: "📖", label: "Reservations", perms: ["reservations.manage"] }],
    navGroups: ["Overview", "Planning", "Staff", "Inventory", "Cost control", "Customers"],
  },
  server: {
    id: "server",
    label: "Service",
    icon: "🍽️",
    summary: "Tables, orders and payment at the table",
    start: "/pos",
    kpis: false,
    tiles: [
      { to: "/pos", icon: "🪑", label: "Tables", hint: "Floor plan, order, pay", perms: ["pos.sell"] },
      { to: "/pos/orders", icon: "🧾", label: "Open orders", perms: ["pos.sell"] },
      { to: "/reservations", icon: "📖", label: "Reservations", hint: "Today's bookings, walk-ins", perms: ["reservations.manage"] },
      CHECKLISTS,
      TEAM,
      LEARN,
      REGISTER,
    ],
    tabs: [{ to: "/pos", icon: "🪑", label: "Tables", perms: ["pos.sell"] }, { to: "/pos/orders", icon: "🧾", label: "Orders", perms: ["pos.sell"] }, { to: "/reservations", icon: "📖", label: "Reservations", perms: ["reservations.manage"] }, { to: "/team", icon: "📱", label: "Team" }],
    navGroups: [],
  },
  bartender: {
    id: "bartender",
    label: "Bar",
    icon: "🍸",
    summary: "Fast drinks, tabs and the bar till",
    start: "/pos",
    kpis: false,
    tiles: [
      { to: "/pos/quick", icon: "⚡", label: "Quick sale", hint: "Drinks to go, pay at once", perms: ["pos.sell"] },
      { to: "/pos", icon: "🪑", label: "Tables & tabs", perms: ["pos.sell"] },
      { to: "/pos/orders", icon: "🧾", label: "Open orders", perms: ["pos.sell"] },
      { to: "/kds", icon: "📺", label: "Bar display", perms: ["kitchen.view"] },
      CHECKLISTS,
      REGISTER,
      RECEIVING,
      TEAM,
      LEARN,
    ],
    tabs: [{ to: "/pos/quick", icon: "⚡", label: "Quick sale", perms: ["pos.sell"] }, { to: "/pos/orders", icon: "🧾", label: "Orders", perms: ["pos.sell"] }, { to: "/pos/more", icon: "💶", label: "Register", perms: ["pos.cash_management"] }, { to: "/team", icon: "📱", label: "Team" }],
    navGroups: [],
  },
  kitchen: {
    id: "kitchen",
    label: "Kitchen",
    icon: "👨‍🍳",
    summary: "Tickets, prep list and hygiene",
    start: "/kds",
    kpis: false,
    tiles: [
      { to: "/kds", icon: "📺", label: "Kitchen display", hint: "Open tickets", perms: ["kitchen.view"] },
      { to: "/prep", icon: "🔪", label: "Prep list", hint: "What to prepare today" },
      CHECKLISTS,
      RECEIVING,
      CHECKS,
      TEAM,
      LEARN,
    ],
    tabs: [{ to: "/kds", icon: "📺", label: "Tickets", perms: ["kitchen.view"] }, { to: "/prep", icon: "🔪", label: "Prep" }, { to: "/pos/tasks", icon: "☑️", label: "Checklists" }, { to: "/team", icon: "📱", label: "Team" }],
    navGroups: [],
  },
  cashier: {
    id: "cashier",
    label: "Cashier",
    icon: "🛍️",
    summary: "Selling, returns, customers and cash",
    start: "/pos",
    kpis: false,
    tiles: [
      { to: "/pos", icon: "🛒", label: "Sell", hint: "Scan, sell, pay", perms: ["pos.sell"] },
      { to: "/pos/orders", icon: "↩️", label: "Orders & returns", perms: ["pos.sell"] },
      { to: "/admin/customers", icon: "🙋", label: "Customers", perms: ["customers.manage"] },
      { to: "/admin/special-orders", icon: "📦", label: "Special orders", perms: ["pos.sell"] },
      { to: "/admin/layaways", icon: "🧷", label: "Layaways & deposits", perms: ["pos.sell"] },
      REGISTER,
      TEAM,
      LEARN,
    ],
    tabs: [{ to: "/pos", icon: "🛒", label: "Sell", perms: ["pos.sell"] }, { to: "/pos/orders", icon: "↩️", label: "Orders", perms: ["pos.sell"] }, { to: "/admin/customers", icon: "🙋", label: "Customers", perms: ["customers.manage"] }, { to: "/team", icon: "📱", label: "Team" }],
    navGroups: ["Orders & service", "Customers"],
  },
  stock: {
    id: "stock",
    label: "Stock & purchasing",
    icon: "📦",
    summary: "Goods in, counts, reorders and suppliers",
    start: "/home",
    kpis: false,
    tiles: [
      RECEIVING,
      { to: "/admin/stock", icon: "📦", label: "Stock", hint: "Levels, low stock, movements", perms: ["inventory.manage"] },
      { to: "/admin/purchase-orders", icon: "🚚", label: "Purchase orders", hint: "Order and book goods receipt", perms: ["purchasing.manage"] },
      { to: "/admin/inbox", icon: "💬", label: "Inbox", hint: "Supplier replies and chats", perms: ["purchasing.manage"] },
      CHECKS,
      { to: "/admin/supplier-claims", icon: "📮", label: "Supplier claims", hint: "Missing, damaged, credit notes", perms: ["purchasing.manage", "goods.receive"] },
      { to: "/admin/reorder", icon: "🔁", label: "Automatic reorder", perms: ["purchasing.manage"] },
      { to: "/admin/stock-counts", icon: "🔢", label: "Stock counts", perms: ["inventory.manage"] },
      { to: "/admin/document-imports", icon: "📄", label: "Invoice & delivery note import", perms: ["purchasing.manage"] },
      { to: "/admin/lots", icon: "⏳", label: "Lots & best-before dates", perms: ["inventory.manage"] },
      { to: "/admin/waste", icon: "🗑️", label: "Waste & shrinkage", perms: ["inventory.manage"] },
      { to: "/admin/transfers", icon: "🔀", label: "Transfers", perms: ["inventory.manage"] },
      { to: "/admin/suppliers", icon: "🏭", label: "Suppliers", perms: ["purchasing.manage"] },
      { to: "/admin/waybills", icon: "🇬🇪", label: "Waybills (RS.ge)", perms: ["inventory.manage"] },
      TEAM,
      LEARN,
    ],
    tabs: [HOME, { to: "/admin/receiving", icon: "📥", label: "Goods in", perms: ["goods.receive", "purchasing.manage", "inventory.manage"] }, { to: "/admin/stock", icon: "📦", label: "Stock", perms: ["inventory.manage"] }, { to: "/admin/stock-counts", icon: "🔢", label: "Counts", perms: ["inventory.manage"] }],
    navGroups: ["Inventory", "Cost control"],
  },
  accountant: {
    id: "accountant",
    label: "Accountant",
    icon: "📊",
    summary: "Revenue, exports and invoices for bookkeeping",
    start: "/home",
    kpis: true,
    tiles: [
      { to: "/admin/reports", icon: "📊", label: "Reports", hint: "Revenue, VAT, payment methods", perms: ["reports.view"] },
      { to: "/admin/accounting", icon: "🧮", label: "Accounting", hint: "DATEV, lexoffice, DSFinV-K", perms: ["reports.view", "accounting.export"] },
      { to: "/admin/invoices", icon: "🧾", label: "Invoices (e-invoice)", perms: ["customers.manage", "accounting.export"] },
      { to: "/admin/payroll", icon: "💼", label: "Payroll export", perms: ["timeclock.manage", "accounting.export"] },
      { to: "/admin/commissions", icon: "🏅", label: "Sales commission", perms: ["reports.view"] },
      { to: "/admin", icon: "📈", label: "Dashboard", perms: ["reports.view"] },
      LEARN,
    ],
    tabs: [HOME, { to: "/admin/reports", icon: "📊", label: "Reports", perms: ["reports.view"] }, { to: "/admin/accounting", icon: "🧮", label: "Accounting", perms: ["reports.view", "accounting.export"] }, { to: "/admin/invoices", icon: "🧾", label: "Invoices", perms: ["customers.manage", "accounting.export"] }],
    navGroups: ["Overview"],
  },
};

/**
 * The profile of a role: the role's own setting, then the default role id
 * (role_<profile>), then a best guess from the permissions.
 */
export function profileFor(role: { id?: string | null; profile?: string | null } | null | undefined, permissions: readonly string[]): ProfileId {
  if (isProfileId(role?.profile)) return role.profile;
  const key = role?.id?.replace(/^role_/, "");
  if (isProfileId(key)) return key;
  const has = (p: string) => permissions.includes(p);
  if (has("settings.manage")) return "owner";
  if (has("employees.manage") || has("timeclock.manage")) return "manager";
  if (has("pos.sell")) return has("reservations.manage") || has("pos.transfer_table") ? "server" : "cashier";
  if (has("inventory.manage") || has("purchasing.manage")) return "stock";
  if (has("reports.view") || has("accounting.export")) return "accountant";
  if (has("kitchen.view")) return "kitchen";
  return "server";
}

/** A link is shown if it needs no permission or the employee has one of its permissions. */
export const linkAllowed = (link: WorkspaceLink, permissions: readonly string[]) => !link.perms?.length || link.perms.some((p) => permissions.includes(p));

/** The workspace with only the links the employee may open. */
export function workspaceFor(profile: ProfileId, permissions: readonly string[]): Workspace {
  const w = WORKSPACES[profile];
  return { ...w, tiles: w.tiles.filter((l) => linkAllowed(l, permissions)), tabs: w.tabs.filter((l) => linkAllowed(l, permissions)) };
}

/**
 * Start screen after login. A device bound to a kitchen station or register opens the KDS or
 * the POS (shared devices). On a personal phone or office PC the role decides: the kitchen
 * starts at the KDS, everyone else on their home screen (the POS needs a register device).
 */
export function startPath(workspace: Pick<Workspace, "start"> | null, device: { stationId?: string; registerId?: string }, can: (p: string) => boolean): string {
  if (device.stationId && can("kitchen.view")) return "/kds";
  if (device.registerId && can("pos.sell")) return "/pos";
  const start = workspace?.start ?? "/home";
  if (start.startsWith("/pos")) return "/home";
  if (start === "/kds") return can("kitchen.view") ? "/kds" : "/home";
  return start;
}
