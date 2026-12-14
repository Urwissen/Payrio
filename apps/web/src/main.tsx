import { ReactNode, StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ToastProvider } from "./components/ui";
import { SessionProvider } from "./session";
import { deviceLang, lang, onLangChange, setLang } from "./i18n";
import { applyTaxCountry, setCurrency, type TaxCountry } from "@payrio/core";
import "./styles.css";

document.documentElement.lang = lang();

// The service worker caches the app shell and catalog so the POS starts and sells while offline.
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js"));
}

/** Currency and tax rates come from the server's locale settings (Germany or Georgia). */
async function loadLocale() {
  try {
    const res = await fetch("/api/public/config");
    if (!res.ok) return;
    const cfg = (await res.json()) as { locale?: { country?: TaxCountry; currency?: string } };
    if (cfg.locale?.country) applyTaxCountry(cfg.locale.country);
    if (cfg.locale?.currency) setCurrency(cfg.locale.currency);
    localStorage.setItem("payrio.locale", JSON.stringify(cfg.locale ?? {}));
  } catch {
    // offline: use the last known locale
    const cached = JSON.parse(localStorage.getItem("payrio.locale") ?? "{}") as { country?: TaxCountry; currency?: string };
    if (cached.country) applyTaxCountry(cached.country);
    if (cached.currency) setCurrency(cached.currency);
  }
}

/** Re-renders the app when the language changes (no reload, the URL and session stay). */
function LangRoot({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState(lang());
  useEffect(() => onLangChange(setCurrent), []);
  return <div key={current} style={{ display: "contents" }}>{children}</div>;
}

void loadLocale().finally(() => {
  // first visit: the merchant default language is known only now
  if (!localStorage.getItem("payrio.lang") && !localStorage.getItem("payrio.token")) setLang(deviceLang(), { remember: false });
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <ToastProvider>
        <SessionProvider>
          <LangRoot>
            <App />
          </LangRoot>
        </SessionProvider>
      </ToastProvider>
    </StrictMode>,
  );
});
