import { useCallback, useEffect, useState } from "react";
import { api } from "../../api";
import { useRealtime } from "../../hooks";

export interface Product {
  id: string;
  name: string;
  kind: string;
  parent_id: string | null;
  category_id: string | null;
  price: number;
  takeaway_price: number | null;
  vat_in_house: number;
  vat_takeaway: number;
  open_price: boolean;
  serial_tracking: boolean;
  sold_out: boolean;
  color: string | null;
  barcode: string | null;
  sku: string | null;
  kitchen_station_id: string | null;
  default_course: number | null;
  on_hand: number | null;
  attributes: Record<string, string>;
  min_age?: number | null;
  is_deposit?: boolean;
  deposit_product_id?: string | null;
}
export interface Category {
  id: string;
  name: string;
  color: string | null;
  parent_id: string | null;
  default_course: number | null;
  kitchen_station_id: string | null;
}
export interface Modifier {
  id: string;
  group_id: string;
  name: string;
  price: number;
  is_default: boolean;
}
export interface ModifierGroup {
  id: string;
  name: string;
  min_select: number;
  max_select: number | null;
}
export interface Catalog {
  categories: Category[];
  products: Product[];
  modifierGroups: ModifierGroup[];
  modifiers: Modifier[];
  productModifierGroups: { product_id: string; group_id: string; sort: number }[];
  discounts: { id: string; name: string; type: "percent" | "amount"; value: number; requires_manager: boolean; scope: string }[];
}

const KEY = (loc?: string) => `payrio.catalog.${loc ?? "all"}`;

/** POS catalog, cached locally so selling works offline. Refreshes on catalog.updated events. */
export function useCatalog(locationId?: string) {
  const [catalog, setCatalog] = useState<Catalog | null>(() => {
    const cached = localStorage.getItem(KEY(locationId));
    return cached ? JSON.parse(cached) : null;
  });
  const load = useCallback(async () => {
    try {
      const c = await api.get<Catalog>(`/api/pos/catalog${locationId ? `?location_id=${locationId}` : ""}`);
      localStorage.setItem(KEY(locationId), JSON.stringify(c));
      setCatalog(c);
    } catch {
      /* offline: keep cache */
    }
  }, [locationId]);
  useEffect(() => void load(), [load]);
  useRealtime((e) => e.type === "catalog.updated" && void load());
  return { catalog, reload: load };
}

export function groupsFor(catalog: Catalog, productId: string) {
  const ids = catalog.productModifierGroups.filter((p) => p.product_id === productId).sort((a, b) => a.sort - b.sort).map((p) => p.group_id);
  return ids.map((id) => ({ group: catalog.modifierGroups.find((g) => g.id === id)!, modifiers: catalog.modifiers.filter((m) => m.group_id === id) })).filter((g) => g.group);
}
