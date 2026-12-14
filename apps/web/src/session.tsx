import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { isLang, Lang, profileFor, ProfileId, Workspace, workspaceFor } from "@payrio/core";
import { api, getToken, setToken } from "./api";
import { deviceLang, setLang } from "./i18n";

export interface Employee {
  id: string;
  first_name: string;
  last_name: string | null;
  role: string;
  permissions: string[];
  location_ids: string[];
  location_id?: string;
  register_id?: string;
  /** Workspace of the role (home screen and navigation). */
  profile?: ProfileId;
  /** Own UI language; null = device / merchant default. */
  language?: Lang | null;
}

export interface Device {
  locationId?: string;
  registerId?: string;
  mode?: "hospitality" | "retail" | "quick_service";
  stationId?: string;
}

interface SessionValue {
  employee: Employee | null;
  device: Device;
  setDevice: (d: Device) => void;
  login: (token: string, employee: Employee) => void;
  logout: () => void;
  can: (perm: string) => boolean;
  /** True if the employee has at least one of the permissions. */
  canAny: (perms: readonly string[]) => boolean;
  /** The employee's workspace with the links they may open. */
  workspace: Workspace | null;
  /** Changes the UI language; saved on the employee when signed in. */
  changeLanguage: (l: Lang) => void;
  ready: boolean;
}

const SessionContext = createContext<SessionValue>(null as never);
const DEVICE_KEY = "payrio.device";

export function SessionProvider({ children }: { children: ReactNode }) {
  const [employee, setEmployee] = useState<Employee | null>(null);
  const [ready, setReady] = useState(false);
  const [device, setDeviceState] = useState<Device>(() => JSON.parse(localStorage.getItem(DEVICE_KEY) ?? "{}"));

  useEffect(() => {
    if (!getToken()) return setReady(true);
    api
      .get<Employee>("/api/auth/me")
      .then((e) => {
        localStorage.setItem("payrio.employee", JSON.stringify(e));
        if (isLang(e.language)) setLang(e.language, { remember: false });
        setEmployee(e);
      })
      .catch(() => {
        // offline: keep the cached employee so the POS keeps working
        const cached = localStorage.getItem("payrio.employee");
        if (cached && !navigator.onLine) setEmployee(JSON.parse(cached));
        else setToken(null);
      })
      .finally(() => setReady(true));
    const onLogout = () => {
      setEmployee(null);
      setLang(deviceLang(), { remember: false });
    };
    window.addEventListener("payrio:logout", onLogout);
    return () => window.removeEventListener("payrio:logout", onLogout);
  }, []);

  const login = useCallback((token: string, e: Employee) => {
    setToken(token);
    localStorage.setItem("payrio.employee", JSON.stringify(e));
    // the employee's own language wins over the device language (shared tills)
    if (isLang(e.language)) setLang(e.language, { remember: false });
    setEmployee(e);
  }, []);
  const logout = useCallback(() => {
    setToken(null);
    localStorage.removeItem("payrio.employee");
    setEmployee(null);
    setLang(deviceLang(), { remember: false });
  }, []);
  const setDevice = useCallback((d: Device) => {
    localStorage.setItem(DEVICE_KEY, JSON.stringify(d));
    setDeviceState(d);
  }, []);
  const can = useCallback((perm: string) => !!employee?.permissions.includes(perm), [employee]);
  const canAny = useCallback((perms: readonly string[]) => perms.some((p) => !!employee?.permissions.includes(p)), [employee]);
  const workspace = useMemo(
    () => (employee ? workspaceFor(employee.profile ?? profileFor({ profile: null }, employee.permissions), employee.permissions) : null),
    [employee],
  );
  const changeLanguage = useCallback(
    (l: Lang) => {
      if (!employee) return setLang(l);
      setLang(l, { remember: false });
      const next = { ...employee, language: l };
      localStorage.setItem("payrio.employee", JSON.stringify(next));
      setEmployee(next);
      // saved on the server so the choice follows the employee to every device
      api.patch("/api/auth/me", { language: l }).catch(() => undefined);
    },
    [employee],
  );

  return (
    <SessionContext.Provider value={{ employee, device, setDevice, login, logout, can, canAny, workspace, changeLanguage, ready }}>
      {children}
    </SessionContext.Provider>
  );
}

export const useSession = () => useContext(SessionContext);
