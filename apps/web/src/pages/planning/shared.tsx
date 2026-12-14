import { Fragment, ReactNode, useEffect, useState } from "react";
import { useApi } from "../../hooks";
import { t } from "../../i18n";
import { useSession } from "../../session";

/** Location chosen for planning pages (kept across pages and reloads). */
export function usePlanningLocation() {
  const { device } = useSession();
  const { data: locations } = useApi<{ id: string; name: string; kind: string; active: boolean }[]>("/api/locations");
  const [id, setId] = useState<string>(() => localStorage.getItem("payrio.planningLocation") ?? device.locationId ?? "");
  const list = (locations ?? []).filter((l) => l.active !== false);
  useEffect(() => {
    if (list.length && !list.some((l) => l.id === id)) setId((list.find((l) => l.kind !== "retail") ?? list[0]).id);
  }, [list.length, id]);
  const set = (v: string) => {
    localStorage.setItem("payrio.planningLocation", v);
    setId(v);
  };
  const picker =
    list.length > 1 ? (
      <select value={id} onChange={(e) => set(e.target.value)} aria-label={t("Location")}>
        {list.map((l) => (
          <option key={l.id} value={l.id}>{l.name}</option>
        ))}
      </select>
    ) : null;
  return { locationId: list.some((l) => l.id === id) ? id : "", picker };
}

const WEATHER_ICON: [number, string][] = [[0, "☀️"], [2, "🌤️"], [3, "☁️"], [48, "🌫️"], [67, "🌧️"], [77, "🌨️"], [82, "🌦️"], [86, "🌨️"], [99, "⛈️"]];
export const weatherIcon = (code: number | null | undefined) => (code == null ? "" : (WEATHER_ICON.find(([max]) => code <= max)?.[1] ?? "🌡️"));

export const dayLabel = (iso: string, opts: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "numeric" }) =>
  new Intl.DateTimeFormat(localStorage.getItem("payrio.lang") === "en" ? "en-GB" : "de-DE", { ...opts, timeZone: "UTC" }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));

export const SEVERITY_ICON: Record<string, string> = { warning: "⚠️", opportunity: "💡", info: "ℹ️" };

/** Small, safe Markdown renderer for assistant answers (no HTML injection). */
export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split("|").map((c) => c.trim()));
        i++;
      }
      out.push(
        <table key={out.length}>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri}>{r.map((c, ci) => (ri === 0 ? <th key={ci}>{inline(c)}</th> : <td key={ci}>{inline(c)}</td>))}</tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) {
      out.push(<h4 key={out.length}>{inline(h[1])}</h4>);
      i++;
      continue;
    }
    if (/^\s*([-*•]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*•]|\d+[.)])\s+/, ""));
      const Tag = ordered ? "ol" : "ul";
      out.push(<Tag key={out.length}>{items.map((it, k) => <li key={k}>{inline(it)}</li>)}</Tag>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*([-*•]|\d+[.)])\s+|\s*\|)/.test(lines[i])) para.push(lines[i++]);
    out.push(<p key={out.length}>{para.map((p, k) => <Fragment key={k}>{k > 0 && <br />}{inline(p)}</Fragment>)}</p>);
  }
  return <>{out}</>;
}

function inline(s: string): ReactNode[] {
  const parts = s.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g);
  return parts.map((p, i) => {
    if (p.startsWith("**") && p.endsWith("**")) return <strong key={i}>{p.slice(2, -2)}</strong>;
    if (p.startsWith("`") && p.endsWith("`")) return <code key={i}>{p.slice(1, -1)}</code>;
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(p);
    if (link && /^(https?:\/\/|\/)/.test(link[2])) return <a key={i} href={link[2]} target={link[2].startsWith("/") ? undefined : "_blank"} rel="noreferrer">{link[1]}</a>;
    return <Fragment key={i}>{p}</Fragment>;
  });
}

/** Quantity or percentage in the UI language (1 decimal at most). */
export const num = (n: number | null | undefined, digits = 1) =>
  n == null ? "–" : n.toLocaleString(localStorage.getItem("payrio.lang") === "en" ? "en-GB" : "de-DE", { maximumFractionDigits: digits });
