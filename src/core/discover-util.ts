/**
 * Shared helpers for surface discovery: walking source files, ids, and turning
 * routes into HTTP cases. Language-specific readers live in discover-*.ts.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { ConfigInput } from "./schema.js";

export type SurfaceProposal = NonNullable<ConfigInput["surfaces"]>[number];
type HttpProposal = Extract<SurfaceProposal, { kind: "http" }>;
type HttpCaseProposal = HttpProposal["cases"] extends (infer C)[] | undefined ? C : never;

export const SKIP_DIRS = new Set(["node_modules", ".git", ".pin", "dist", "build", "out", "coverage", ".next", ".venv", "venv", "env", "vendor", "target", "__pycache__", "site-packages", "migrations"]);
export const SOURCE = /\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/;
const TEST_FILE = /(?:^|[./])(?:test|spec)s?\.|_(?:test|spec)\.(?:go|rb)$|(?:^|\/)(?:__tests__|tests?|spec)\//;
const MAX_FILES = 2000;
export const MAX_FILE_BYTES = 512 * 1024;

/** Lowercase id safe for pin.yaml: letters, digits and dashes. */
export function slug(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return s === "" ? "root" : s;
}

export function uniqueIds<T extends { id: string }>(items: T[]): T[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const n = (seen.get(item.id) ?? 0) + 1;
    seen.set(item.id, n);
    return n === 1 ? item : { ...item, id: `${item.id}-${n}` };
  });
}

export async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** Source files under `root` that match `pattern`, skipping dependencies, build output and tests (unless `includeTests`). */
export async function sourceFiles(root: string, pattern: RegExp = SOURCE, opts: { includeTests?: boolean } = {}): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, rel: string) => {
    if (out.length >= MAX_FILES) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) await walk(path.join(dir, e.name), r);
      else if (e.isFile() && pattern.test(e.name) && (opts.includeTests || (!TEST_FILE.test(r) && !/(^|\/)test_[^/]*\.py$/.test(r))) && !e.name.endsWith(".d.ts")) out.push(r);
    }
  };
  await walk(root, "");
  return out;
}

export interface Route {
  method: string;
  path: string;
  file: string;
}

export async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}


/**
 * Fill route parameters with `1`, whatever the framework's syntax:
 * `:id`, `{id}`, `{id...}`, `{id:[0-9]+}`, `<id>`, `<int:id>`, `<path..>`, `*rest`.
 * Returns the example path, the parameter names, and the path with names only (for ids).
 */
export function fillParams(p: string): { path: string; params: string[]; named: string } {
  const params: string[] = [];
  const PARAM = /:([A-Za-z_]\w*)\??|\{([A-Za-z_]\w*)(?:\.\.\.|:[^}]*)?\}|<(?:\w+:)?([A-Za-z_]\w*)(?:\.\.)?>|\*([A-Za-z_]\w*)/g;
  const filled = p.replace(PARAM, (_, a?: string, b?: string, c?: string, d?: string) => {
    params.push((a ?? b ?? c ?? d)!);
    return "1";
  });
  const named = p.replace(PARAM, (_, a?: string, b?: string, c?: string, d?: string) => (a ?? b ?? c ?? d)!);
  return { path: filled, params, named };
}

const HEALTH = /^\/(health|healthz|ping|status|ready|up)\b/;

/** HTTP cases for a list of routes: one per method and path, parameters filled, notes for what a person must check. */
export function routeCases(routes: Route[], notes: string[]): HttpCaseProposal[] {
  const seen = new Set<string>();
  const cases: HttpCaseProposal[] = [];
  for (const r of routes) {
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ex = fillParams(r.path);
    if (ex.params.length > 0) notes.push(`${key} (${r.file}): ${ex.params.join(", ")} filled with 1; use an id that exists in your test data.`);
    const isGet = r.method === "GET";
    cases.push({
      id: slug(`${r.method} ${ex.named}`),
      ...(isGet ? {} : { method: r.method as "POST" }),
      path: ex.path,
      ...(isGet || r.method === "DELETE" ? {} : { body: {}, description: "TODO: fill in a realistic request body for your test data" }),
    });
  }
  return uniqueIds(cases);
}

/** A GET route that looks like a health check, to wait on before calling the cases. */
export function healthPath(routes: Route[]): string | undefined {
  return routes.find((r) => r.method === "GET" && HEALTH.test(r.path))?.path;
}

/** `api` for the first HTTP surface, then `<prefix>-api`. */
export function apiId(surfaces: SurfaceProposal[], prefix: string): string {
  return surfaces.some((s) => s.id === "api") ? `${prefix}-api` : "api";
}

/** Index of the parenthesis that closes the one at `open`, skipping strings in `quotes`; -1 if none. */
export function closingParen(text: string, open: number, quotes = "\"'`"): number {
  let depth = 0;
  let quote: string | undefined;
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (quotes.includes(ch)) quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return i;
  }
  return -1;
}
