/**
 * Dictionary coverage: every UI string (t("...") literals, menu labels, role workspaces,
 * permission names and server error messages) has a German and a Georgian translation,
 * and translations keep the {placeholders} of the English source.
 */
import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_ROLES, PERMISSIONS, WORKSPACES } from "@payrio/core";
import { DE } from "../src/i18n.de";
import { KA } from "../src/i18n.ka";

const root = join(import.meta.dir, "../../..");
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((f) => {
    const p = join(d, f);
    return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) && !/i18n\.(de|ka)\.ts$/.test(p) ? [p] : [];
  });
const unquote = (s: string) => (s.startsWith("`") ? s.slice(1, -1) : (JSON.parse(s.startsWith("'") ? `"${s.slice(1, -1).replace(/"/g, '\\"')}"` : s) as string));

function uiKeys(): Set<string> {
  const keys = new Set<string>();
  for (const f of walk(join(root, "apps/web/src")))
    for (const m of readFileSync(f, "utf8").matchAll(/\bt\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`$]*`)/g)) keys.add(unquote(m[1]));
  for (const m of readFileSync(join(root, "apps/web/src/Layout.tsx"), "utf8").matchAll(/(?:label|group): ("(?:[^"\\]|\\.)*")/g)) keys.add(JSON.parse(m[1]));
  for (const w of Object.values(WORKSPACES)) {
    keys.add(w.label);
    keys.add(w.summary);
    for (const l of [...w.tiles, ...w.tabs]) {
      keys.add(l.label);
      if (l.hint) keys.add(l.hint);
    }
  }
  for (const r of Object.values(DEFAULT_ROLES)) keys.add(r.name);
  for (const p of PERMISSIONS) keys.add(p);
  return keys;
}

function serverMessages(): Set<string> {
  const keys = new Set<string>();
  for (const f of walk(join(root, "apps/server/src"))) {
    const s = readFileSync(f, "utf8");
    for (const m of s.matchAll(/(?:HttpError\(\s*\d+\s*,\s*|badRequest\(\s*|conflict\(\s*|notFound\(\s*|forbidden\(\s*)("(?:[^"\\]|\\.)*")/g)) keys.add(JSON.parse(m[1]));
  }
  return keys;
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");

describe("translations", () => {
  const keys = [...uiKeys(), ...serverMessages()].filter((k) => k.trim());

  it("covers every UI string in German", () => {
    expect(keys.filter((k) => !(k in DE))).toEqual([]);
  });

  it("covers every UI string in Georgian", () => {
    expect(keys.filter((k) => !(k in KA))).toEqual([]);
  });

  it("has Georgian for every German entry", () => {
    expect(Object.keys(DE).filter((k) => !(k in KA))).toEqual([]);
  });

  it("keeps the {placeholders}", () => {
    for (const dict of [DE, KA]) {
      const broken = Object.entries(dict).filter(([k, v]) => placeholders(k) !== placeholders(v));
      expect(broken).toEqual([]);
    }
  });

  it("translates the generic error patterns", () => {
    expect(KA["{what} not found"]).toContain("{what}");
    expect(DE["Missing permission: {perm}"]).toContain("{perm}");
  });
});
