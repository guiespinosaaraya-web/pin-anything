/**
 * Volatile value detection: run the same case more than once at capture time and
 * see what changes on its own. Those values are noise, not behavior.
 *
 * - A changing JSON value (HTTP body, JSON on stdout) is masked by its path.
 * - A changing line of text is masked token by token, and saved as a line
 *   pattern, so the same mask applies to every later run.
 * - Anything else that changes on its own (exit code, a file appearing, lines
 *   added or removed) cannot be masked safely and is reported as unstable.
 */
import { diffCase, formatChange, formatPath, type Change } from "./diff.js";
import { escapeRegExp, VOLATILE } from "./normalize.js";
import type { CaseSnapshot, Volatile } from "./schema.js";

export interface Volatility {
  volatile: Volatile;
  /** Human-readable differences that could not be masked. */
  unstable: string[];
}

const SEPARATORS = /(\s+|[,;:=()[\]{}"'<>|/\\])/;

/** Build a full-line pattern that matches both lines, and the masked line to replace them with. */
export function lineMask(a: string, b: string): { pattern: string; with: string } {
  const ta = a.split(SEPARATORS);
  const tb = b.split(SEPARATORS);
  if (ta.length === tb.length && ta.every((t, i) => (i % 2 === 1 ? t === tb[i] : true))) {
    // Same shape: only some words differ.
    const pattern = ta.map((t, i) => (t === tb[i] ? escapeRegExp(t) : ".+?")).join("");
    const masked = ta.map((t, i) => (t === tb[i] ? t : VOLATILE)).join("");
    return { pattern: `^${pattern}$`, with: masked.replace(/\$/g, "$$$$") };
  }
  // Different shape: keep the common start and end, mask the middle.
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const start = a.slice(0, pre);
  const end = a.slice(a.length - suf);
  return { pattern: `^${escapeRegExp(start)}.*?${escapeRegExp(end)}$`, with: `${start}${VOLATILE}${end}`.replace(/\$/g, "$$$$") };
}

function isStructured(c: Change, kind: CaseSnapshot["kind"]): boolean {
  if (c.path.includes("(json)")) return true;
  return kind === "http" && (c.path[0] === "body" || c.path[0] === "headers");
}

/** Compare normalized runs of one case; the first run is the reference. */
export function detectVolatility(runs: CaseSnapshot[]): Volatility {
  const mask = new Set<string>();
  const replace = new Map<string, string>();
  const unstable = new Set<string>();
  const [first, ...rest] = runs;
  if (!first) return { volatile: { mask: [], replace: [] }, unstable: [] };

  for (const other of rest) {
    for (const c of diffCase(first, other).changes) {
      const last = c.path.at(-1);
      if (c.kind === "changed" && isStructured(c, first.kind) && last !== "(order)" && last !== "(formatting)") {
        mask.add(formatPath(c.path));
        continue;
      }
      if (c.kind === "changed" && c.text && !c.text.trailingNewline) {
        let ok = true;
        for (const h of c.text.hunks) {
          const removed = h.lines.filter((l) => l.op === "-").map((l) => l.text);
          const added = h.lines.filter((l) => l.op === "+").map((l) => l.text);
          if (removed.length !== added.length) {
            ok = false;
            break;
          }
          removed.forEach((line, i) => {
            const m = lineMask(line, added[i]!);
            replace.set(m.pattern, m.with);
          });
        }
        if (ok) continue;
      }
      if (c.kind === "changed" && typeof c.before === "string" && typeof c.after === "string" && !c.text && !isStructured(c, first.kind)) {
        // A single-line text slot (e.g. stdout without newline).
        const m = lineMask(c.before, c.after);
        replace.set(m.pattern, m.with);
        continue;
      }
      unstable.add(formatChange(c).split("\n")[0]!);
    }
  }
  return {
    volatile: { mask: [...mask].sort(), replace: [...replace].map(([pattern, w]) => ({ pattern, with: w })) },
    unstable: [...unstable],
  };
}
