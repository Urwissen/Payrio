import { LANGUAGE_NAMES, LANGUAGE_SHORT, LANGUAGES, Lang } from "@payrio/core";
import { lang, setLang, t } from "../i18n";
import { useSession } from "../session";

/**
 * Language switch (Deutsch / English / ქართული). Signed in, the choice is saved on the
 * employee and follows them to every device; otherwise it is the device language.
 */
export function LanguagePicker({ variant = "select", className, style, guest }: {
  variant?: "select" | "buttons";
  className?: string;
  style?: React.CSSProperties;
  /** For guests on a staff device (kiosk): only switches the screen, never the employee setting. */
  guest?: boolean;
}) {
  const session = useSession();
  const changeLanguage = (l: Lang) => (guest ? setLang(l, { remember: false }) : session.changeLanguage(l));
  const current = lang();
  if (variant === "buttons") {
    return (
      <div className={`lang-switch ${className ?? ""}`} role="group" aria-label={t("Language")} style={style}>
        {LANGUAGES.map((l) => (
          <button key={l} type="button" className={l === current ? "on" : ""} aria-pressed={l === current} title={LANGUAGE_NAMES[l]} onClick={() => changeLanguage(l)}>
            {LANGUAGE_SHORT[l]}
          </button>
        ))}
      </div>
    );
  }
  return (
    <select aria-label={t("Language")} className={className} style={style} value={current} onChange={(e) => changeLanguage(e.target.value as Lang)}>
      {LANGUAGES.map((l) => <option key={l} value={l}>🌐 {LANGUAGE_NAMES[l]}</option>)}
    </select>
  );
}
