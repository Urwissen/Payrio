import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { api, getToken, setToken } from "./api";

export interface Employee {
  id: string;
  first_name: string;
  last_name: string | null;
  role: string;
  permissions: string[];
  location_ids: string[];
  location_id?: string;
  register_id?: string;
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
      .then(setEmployee)
      .catch(() => {
        // offline: keep the cached employee so the POS keeps working
        const cached = localStorage.getItem("payrio.employee");
        if (cached && !navigator.onLine) setEmployee(JSON.parse(cached));
        else setToken(null);
      })
      .finally(() => setReady(true));
    const onLogout = () => setEmployee(null);
    window.addEventListener("payrio:logout", onLogout);
    return () => window.removeEventListener("payrio:logout", onLogout);
  }, []);

  const login = useCallback((token: string, e: Employee) => {
    setToken(token);
    localStorage.setItem("payrio.employee", JSON.stringify(e));
    setEmployee(e);
  }, []);
  const logout = useCallback(() => {
    setToken(null);
    localStorage.removeItem("payrio.employee");
    setEmployee(null);
  }, []);
  const setDevice = useCallback((d: Device) => {
    localStorage.setItem(DEVICE_KEY, JSON.stringify(d));
    setDeviceState(d);
  }, []);
  const can = useCallback((perm: string) => !!employee?.permissions.includes(perm), [employee]);

  return <SessionContext.Provider value={{ employee, device, setDevice, login, logout, can, ready }}>{children}</SessionContext.Provider>;
}

export const useSession = () => useContext(SessionContext);
