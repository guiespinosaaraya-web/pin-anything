/**
 * Semantic diff: explains how a new output differs from the stored one.
 *
 * Instead of "line 14 changed", it says "body.total: 10 → 12". Each difference is
 * one of three kinds:
 *  - `changed`: the value at a path is different (including a different type);
 *  - `added`:   a field or list item exists now and did not before;
 *  - `removed`: a field or list item existed before and is gone now.
 *
 * Lists of objects that all carry a unique `id` are matched by that id, so
 * inserting one user at the top of a list reports one added user, not every
 * user as changed.
 */
import type { CaseSnapshot } from "./schema.js";
import { diffText as diffLinesOfText, formatTextDiff, type TextDiff } from "./text-diff.js";

/** A step into a value: an object key, a list index, or a list item matched by id. */
export type PathSegment = string | number | { id: string | number };
export type Path = PathSegment[];

export type Change =
  | { kind: "changed"; path: Path; before: unknown; after: unknown; text?: TextDiff }
  | { kind: "added"; path: Path; after: unknown }
  | { kind: "removed"; path: Path; before: unknown };

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

function idOf(v: unknown): string | number | undefined {
  if (!isObject(v)) return undefined;
  const id = v.id;
  return typeof id === "string" || typeof id === "number" ? id : undefined;
}

/** Ids usable for matching: every item has one, and they are unique on each side. */
function matchableById(a: unknown[], b: unknown[]): boolean {
  if (a.length === 0 && b.length === 0) return false;
  for (const list of [a, b]) {
    const seen = new Set<string>();
    for (const item of list) {
      const id = idOf(item);
      if (id === undefined) return false;
      const k = `${typeof id}:${id}`;
      if (seen.has(k)) return false;
      seen.add(k);
    }
  }
  return true;
}

function walk(before: unknown, after: unknown, path: Path, out: Change[]): void {
  if (before === after) return;

  if (isObject(before) && isObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const k of keys) {
      const inBefore = Object.hasOwn(before, k);
      const inAfter = Object.hasOwn(after, k);
      if (inBefore && !inAfter) out.push({ kind: "removed", path: [...path, k], before: before[k] });
      else if (!inBefore && inAfter) out.push({ kind: "added", path: [...path, k], after: after[k] });
      else walk(before[k], after[k], [...path, k], out);
    }
    return;
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    if (matchableById(before, after)) {
      const afterById = new Map(after.map((item) => [`${typeof idOf(item)}:${idOf(item)}`, item]));
      const beforeIds = new Set<string>();
      for (const item of before) {
        const id = idOf(item)!;
        const k = `${typeof id}:${id}`;
        beforeIds.add(k);
        if (afterById.has(k)) walk(item, afterById.get(k), [...path, { id }], out);
        else out.push({ kind: "removed", path: [...path, { id }], before: item });
      }
      for (const item of after) {
        const id = idOf(item)!;
        if (!beforeIds.has(`${typeof id}:${id}`)) out.push({ kind: "added", path: [...path, { id }], after: item });
      }
      const order = (list: unknown[]) => list.map((i) => `${typeof idOf(i)}:${idOf(i)}`).filter((k) => afterById.has(k) && beforeIds.has(k));
      const orderBefore = order(before);
      const orderAfter = order(after);
      if (orderBefore.join("\u0000") !== orderAfter.join("\u0000")) {
        out.push({ kind: "changed", path: [...path, "(order)"], before: orderBefore.map(stripType), after: orderAfter.map(stripType) });
      }
      return;
    }
    const common = Math.min(before.length, after.length);
    for (let i = 0; i < common; i++) walk(before[i], after[i], [...path, i], out);
    for (let i = common; i < before.length; i++) out.push({ kind: "removed", path: [...path, i], before: before[i] });
    for (let i = common; i < after.length; i++) out.push({ kind: "added", path: [...path, i], after: after[i] });
    return;
  }

  // Different scalars, or different types (e.g. number → string, object → null).
  out.push({ kind: "changed", path, before, after });
}

function stripType(k: string): string | number {
  const [t, ...rest] = k.split(":");
  const v = rest.join(":");
  return t === "number" ? Number(v) : v;
}

/** Every difference between two JSON-like values, in a stable order. */
export function diffValues(before: unknown, after: unknown, path: Path = []): Change[] {
  const out: Change[] = [];
  walk(before, after, path, out);
  return out;
}

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

export interface CaseDiff {
  surface: string;
  case: string;
  changes: Change[];
}

/** Parse text as JSON when it clearly is JSON (an object or a list). */
export function tryParseJson(text: string): { ok: true; value: Json } | { ok: false } {
  const t = text.trim();
  if (!(t.startsWith("{") || t.startsWith("["))) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(t) as Json };
  } catch {
    return { ok: false };
  }
}

/** Text slots whose content is JSON on both sides are compared field by field. */
function diffText(before: unknown, after: unknown, path: Path): Change[] {
  if (typeof before === "string" && typeof after === "string" && before !== after) {
    const a = tryParseJson(before);
    const b = tryParseJson(after);
    if (a.ok && b.ok) {
      const inner = diffValues(a.value, b.value, [...path, "(json)"]);
      // Same data, only formatting changed: still a change, but say so plainly.
      return inner.length > 0 ? inner : [{ kind: "changed", path: [...path, "(formatting)"], before, after }];
    }
    if (before.includes("\n") || after.includes("\n")) {
      return [{ kind: "changed", path, before, after, text: diffLinesOfText(before, after) }];
    }
  }
  return diffValues(before, after, path);
}

/**
 * Compare the outputs of two snapshots of the same case. Inputs and metadata
 * (capture time, pin version) are ignored: only behavior counts.
 * Blob references must already be resolved (see `readCase`).
 */
export function diffCase(before: CaseSnapshot, after: CaseSnapshot): CaseDiff {
  const id = { surface: after.surface, case: after.case };
  if (before.kind !== after.kind) {
    return { ...id, changes: [{ kind: "changed", path: ["kind"], before: before.kind, after: after.kind }] };
  }
  const changes: Change[] = [];
  if (before.kind === "cli" && after.kind === "cli") {
    const a = before.output;
    const b = after.output;
    changes.push(...diffValues(a.exit_code, b.exit_code, ["exit_code"]));
    changes.push(...diffValues(a.signal, b.signal, ["signal"]));
    changes.push(...diffText(a.stdout, b.stdout, ["stdout"]));
    changes.push(...diffText(a.stderr, b.stderr, ["stderr"]));
    const files = (list: typeof a.files) => Object.fromEntries(list.map((f) => [f.path, f]));
    const fa = files(a.files);
    const fb = files(b.files);
    for (const p of [...new Set([...Object.keys(fa), ...Object.keys(fb)])].sort()) {
      const x = fa[p];
      const y = fb[p];
      if (x && !y) changes.push({ kind: "removed", path: ["files", p], before: x });
      else if (!x && y) changes.push({ kind: "added", path: ["files", p], after: y });
      else if (x && y) {
        changes.push(...diffValues(x.change, y.change, ["files", p, "change"]));
        if (x.content === undefined && y.content === undefined) {
          // Binary or large files: only the hash tells us whether they changed.
          changes.push(...diffValues(x.sha256, y.sha256, ["files", p, "sha256"]));
        } else {
          changes.push(...diffText(x.content, y.content, ["files", p, "content"]));
        }
      }
    }
  } else if (before.kind === "http" && after.kind === "http") {
    const a = before.output;
    const b = after.output;
    changes.push(...diffValues(a.status, b.status, ["status"]));
    changes.push(...diffValues(a.headers, b.headers, ["headers"]));
    changes.push(...(typeof a.body === "string" ? diffText(a.body, b.body, ["body"]) : diffValues(a.body, b.body, ["body"])));
  }
  return { ...id, changes };
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

const IDENT = /^[A-Za-z_$][\w$-]*$/;

/** `body.users[id=3].name`, `headers["content-type"]`, `stdout(json).items[0]` */
export function formatPath(path: Path): string {
  let out = "";
  for (const seg of path) {
    if (typeof seg === "number") out += `[${seg}]`;
    else if (typeof seg === "object") out += `[id=${JSON.stringify(seg.id)}]`;
    else if (seg.startsWith("(") && seg.endsWith(")")) out += seg;
    else if (IDENT.test(seg)) out += out === "" ? seg : `.${seg}`;
    else out += `[${JSON.stringify(seg)}]`;
  }
  return out === "" ? "(value)" : out;
}

export function formatValue(v: unknown, max = 80): string {
  const s = v === undefined ? "undefined" : JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** One human line per change: `~ body.total: 10 → 12`, `+ body.note: "hi"`, `- body.legacy: true`. */
export function formatChange(c: Change): string {
  const p = formatPath(c.path);
  switch (c.kind) {
    case "changed":
      if (c.text) {
        const summary = c.text.trailingNewline ? "" : ` +${c.text.added} -${c.text.removed} lines`;
        return [`~ ${p}:${summary}`, ...formatTextDiff(c.text, "    ")].join("\n");
      }
      return `~ ${p}: ${formatValue(c.before)} → ${formatValue(c.after)}`;
    case "added":
      return `+ ${p}: ${formatValue(c.after)}`;
    case "removed":
      return `- ${p}: ${formatValue(c.before)}`;
  }
}

export function formatCaseDiff(d: CaseDiff): string {
  if (d.changes.length === 0) return `${d.surface}/${d.case}: unchanged`;
  const n = d.changes.length;
  return [`${d.surface}/${d.case}: ${n} change${n === 1 ? "" : "s"}`, ...d.changes.map((c) => `  ${formatChange(c).replaceAll("\n", "\n  ")}`)].join("\n");
}

/** Machine-readable report; paths are kept as arrays and also given as text. */
export function caseDiffToJson(d: CaseDiff): unknown {
  return { ...d, changes: d.changes.map((c) => ({ ...c, at: formatPath(c.path) })) };
}
