/**
 * Role based access control. Roles are configurable per merchant; these are the
 * permissions the system knows and the default roles created for a new account.
 */
export const PERMISSIONS = [
  "pos.sell",
  "pos.discount",
  "pos.void",
  "pos.refund",
  "pos.open_drawer",
  "pos.price_override",
  "pos.transfer_table",
  "pos.cash_management",
  "pos.close_day",
  "kitchen.view",
  "reservations.manage",
  "catalog.manage",
  "inventory.manage",
  "purchasing.manage",
  "customers.manage",
  "giftcards.manage",
  "employees.manage",
  "timeclock.manage",
  "reports.view",
  "settings.manage",
  "fiscal.manage",
  "locations.manage",
  "integrations.manage",
  "marketing.manage",
  // read access to everything the tax adviser / bookkeeping needs: invoices, closings, DSFinV-K and payroll exports
  "accounting.export",
  // goods receiving on phone or tablet: check deliveries, temperatures, claims
  "goods.receive",
  // loss prevention: risk scores, alerts, cash counts, control checks and management audits
  "loss.view",
  // staff training: courses, assignments, certificates and the HACCP / IfSG quota
  "training.manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * Default roles. `profile` selects the workspace (home screen and navigation) of the role,
 * see workspaces.ts.
 */
export const DEFAULT_ROLES: Record<string, { name: string; permissions: Permission[]; profile: string }> = {
  owner: { name: "Owner", permissions: [...PERMISSIONS], profile: "owner" },
  manager: {
    name: "Manager",
    permissions: PERMISSIONS.filter((p) => !["settings.manage", "fiscal.manage", "locations.manage", "integrations.manage"].includes(p)),
    profile: "manager",
  },
  cashier: { name: "Cashier", permissions: ["pos.sell", "pos.open_drawer", "pos.cash_management", "customers.manage"], profile: "cashier" },
  server: { name: "Server", permissions: ["pos.sell", "pos.transfer_table", "reservations.manage", "customers.manage"], profile: "server" },
  bartender: { name: "Bartender", permissions: ["pos.sell", "pos.open_drawer", "pos.cash_management", "goods.receive"], profile: "bartender" },
  kitchen: { name: "Kitchen", permissions: ["kitchen.view", "goods.receive"], profile: "kitchen" },
  stock: { name: "Stock & purchasing", permissions: ["inventory.manage", "purchasing.manage", "kitchen.view", "goods.receive"], profile: "stock" },
  accountant: { name: "Accountant", permissions: ["reports.view", "accounting.export"], profile: "accountant" },
};

export function hasPermission(granted: readonly string[], required: Permission): boolean {
  return granted.includes(required);
}

export function hasAnyPermission(granted: readonly string[], required: readonly Permission[]): boolean {
  return required.some((p) => granted.includes(p));
}
