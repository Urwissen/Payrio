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
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const DEFAULT_ROLES: Record<string, { name: string; permissions: Permission[] }> = {
  owner: { name: "Owner", permissions: [...PERMISSIONS] },
  manager: {
    name: "Manager",
    permissions: PERMISSIONS.filter((p) => !["settings.manage", "fiscal.manage", "locations.manage", "integrations.manage"].includes(p)),
  },
  cashier: { name: "Cashier", permissions: ["pos.sell", "pos.open_drawer", "pos.cash_management", "customers.manage"] },
  server: { name: "Server", permissions: ["pos.sell", "pos.transfer_table", "reservations.manage", "customers.manage"] },
  bartender: { name: "Bartender", permissions: ["pos.sell", "pos.open_drawer", "pos.cash_management"] },
  kitchen: { name: "Kitchen", permissions: ["kitchen.view"] },
};

export function hasPermission(granted: readonly string[], required: Permission): boolean {
  return granted.includes(required);
}
