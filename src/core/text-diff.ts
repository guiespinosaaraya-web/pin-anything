/**
 * Line diff for plain text (stdout, stderr, file contents, HTML bodies).
 *
 * Uses Myers' O(ND) algorithm, so two large outputs that differ in a few lines
 * stay fast, and groups the result into hunks with a little context, like
 * `git diff`.
 */

export type LineOp = { op: "equal" | "delete" | "insert"; line: string };

export interface Hunk {
  /** 1-based first line of the hunk in the old and new text. */
  beforeStart: number;
  afterStart: number;
  lines: { op: " " | "-" | "+"; text: string }[];
}

export interface TextDiff {
  hunks: Hunk[];
  added: number;
  removed: number;
  /** Set when the only difference is a final newline. */
  trailingNewline?: "added" | "removed";
}

export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Myers diff over two line arrays. Returns the edit script in order. */
export function diffLines(a: string[], b: string[]): LineOp[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];

  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) x = v[offset + k + 1]!;
      else x = v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        trace.push(v.slice());
        break outer;
      }
    }
  }

  // Walk the trace backwards to recover the script.
  const ops: LineOp[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 2; d >= 0 && (x > 0 || y > 0); d--) {
    const vd = trace[d]!;
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && vd[offset + k - 1]! < vd[offset + k + 1]!)) prevK = k + 1;
    else prevK = k - 1;
    const prevX = d === 0 ? 0 : vd[offset + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ op: "equal", line: a[--x]! });
      y--;
    }
    if (d === 0) break;
    if (x === prevX) ops.push({ op: "insert", line: b[--y]! });
    else ops.push({ op: "delete", line: a[--x]! });
  }
  while (x > 0 && y > 0) {
    ops.push({ op: "equal", line: a[--x]! });
    y--;
  }
  return ops.reverse();
}

/** Group an edit script into hunks with `context` unchanged lines around each change. */
export function toHunks(ops: LineOp[], context = 2): Hunk[] {
  const hunks: Hunk[] = [];
  let i = 0;
  let aLine = 1;
  let bLine = 1;
  const pos: { a: number; b: number }[] = ops.map((o) => {
    const p = { a: aLine, b: bLine };
    if (o.op !== "insert") aLine++;
    if (o.op !== "delete") bLine++;
    return p;
  });
  while (i < ops.length) {
    if (ops[i]!.op === "equal") {
      i++;
      continue;
    }
    const start = Math.max(0, i - context);
    let end = i;
    // Extend while the next change is within 2*context equal lines.
    while (end < ops.length) {
      if (ops[end]!.op !== "equal") {
        end++;
        continue;
      }
      let run = 0;
      while (end + run < ops.length && ops[end + run]!.op === "equal") run++;
      if (end + run >= ops.length || run > 2 * context) {
        end = Math.min(ops.length, end + context);
        break;
      }
      end += run;
    }
    const slice = ops.slice(start, end);
    hunks.push({
      beforeStart: pos[start]!.a,
      afterStart: pos[start]!.b,
      lines: slice.map((o) => ({ op: o.op === "equal" ? " " : o.op === "delete" ? "-" : "+", text: o.line })),
    });
    i = end;
  }
  return hunks;
}

export function diffText(before: string, after: string, context = 2): TextDiff {
  if (before === after) return { hunks: [], added: 0, removed: 0 };
  if (`${before}\n` === after) return { hunks: [], added: 0, removed: 0, trailingNewline: "added" };
  if (before === `${after}\n`) return { hunks: [], added: 0, removed: 0, trailingNewline: "removed" };
  const ops = diffLines(splitLines(before), splitLines(after));
  return {
    hunks: toHunks(ops, context),
    added: ops.filter((o) => o.op === "insert").length,
    removed: ops.filter((o) => o.op === "delete").length,
  };
}

/** Make invisible characters visible so a whitespace-only change can be seen. */
function visible(line: string): string {
  return line.replace(/\r/g, "\\r").replace(/\t/g, "→").replace(/ +$/, (s) => "·".repeat(s.length));
}

/** `git diff`-style text, indented by `indent`. Hunks after `maxLines` printed lines are summarized. */
export function formatTextDiff(d: TextDiff, indent = "", maxLines = 60): string[] {
  if (d.trailingNewline) return [`${indent}(final newline ${d.trailingNewline})`];
  const out: string[] = [];
  let printed = 0;
  for (const [i, h] of d.hunks.entries()) {
    if (printed >= maxLines) {
      out.push(`${indent}… ${d.hunks.length - i} more hunk(s)`);
      break;
    }
    const aLen = h.lines.filter((l) => l.op !== "+").length;
    const bLen = h.lines.filter((l) => l.op !== "-").length;
    out.push(`${indent}@@ -${h.beforeStart},${aLen} +${h.afterStart},${bLen} @@`);
    for (const l of h.lines) {
      out.push(`${indent}${l.op} ${l.op === " " ? l.text : visible(l.text)}`);
      printed++;
    }
  }
  return out;
}
