import { describe, expect, it } from "vitest";
import { diffLines, diffText, formatTextDiff, splitLines, type LineOp } from "../src/core/index.js";

/** Reference: length of the longest common subsequence, by dynamic programming. */
function lcs(a: string[], b: string[]): number {
  const t = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      t[i]![j] = a[i - 1] === b[j - 1] ? t[i - 1]![j - 1]! + 1 : Math.max(t[i - 1]![j]!, t[i]![j - 1]!);
  return t[a.length]![b.length]!;
}

function apply(ops: LineOp[]) {
  return {
    before: ops.filter((o) => o.op !== "insert").map((o) => o.line),
    after: ops.filter((o) => o.op !== "delete").map((o) => o.line),
  };
}

/** Small deterministic PRNG so failures are reproducible. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

describe("diffLines (Myers)", () => {
  it("handles empty inputs", () => {
    expect(diffLines([], [])).toEqual([]);
    expect(diffLines([], ["a"])).toEqual([{ op: "insert", line: "a" }]);
    expect(diffLines(["a"], [])).toEqual([{ op: "delete", line: "a" }]);
  });

  it("finds a minimal edit script on 500 random cases", () => {
    const r = rng(42);
    for (let t = 0; t < 500; t++) {
      const gen = () => Array.from({ length: Math.floor(r() * 12) }, () => "abcd"[Math.floor(r() * 4)]!);
      const a = gen();
      const b = gen();
      const ops = diffLines(a, b);
      expect(apply(ops)).toEqual({ before: a, after: b });
      expect(ops.filter((o) => o.op === "equal")).toHaveLength(lcs(a, b));
    }
  });

  it("stays fast on large outputs with few changes", () => {
    const a = Array.from({ length: 50_000 }, (_, i) => `line ${i}`);
    const b = [...a];
    b[100] = "changed";
    b.splice(40_000, 0, "inserted");
    const t0 = performance.now();
    const ops = diffLines(a, b);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(ops.filter((o) => o.op !== "equal")).toHaveLength(3);
  });
});

describe("diffText", () => {
  it("splits lines without inventing a last empty one", () => {
    expect(splitLines("")).toEqual([]);
    expect(splitLines("a\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("a\nb")).toEqual(["a", "b"]);
  });

  it("names a change in the final newline instead of showing a confusing hunk", () => {
    expect(diffText("a\nb", "a\nb\n").trailingNewline).toBe("added");
    expect(formatTextDiff(diffText("a\n", "a"))).toEqual(["(final newline removed)"]);
  });

  it("keeps distant changes in separate hunks", () => {
    const a = Array.from({ length: 20 }, (_, i) => `${i}`);
    const b = [...a];
    b[1] = "x";
    b[18] = "y";
    const d = diffText(a.join("\n"), b.join("\n"));
    expect(d.hunks.map((h) => [h.beforeStart, h.afterStart])).toEqual([[1, 1], [17, 17]]);
    expect(d).toMatchObject({ added: 2, removed: 2 });
  });

  it("makes whitespace-only changes visible", () => {
    expect(formatTextDiff(diffText("a\nb\n", "a \nb\r\n"))).toEqual(["@@ -1,2 +1,2 @@", "- a", "- b", "+ a·", "+ b\\r"]);
  });

  it("summarizes very long diffs", () => {
    const a = Array.from({ length: 400 }, (_, i) => `${i}`);
    const b = a.map((l, i) => (i % 10 === 0 ? `${l}!` : l));
    const out = formatTextDiff(diffText(a.join("\n"), b.join("\n")), "", 20);
    expect(out.at(-1)).toMatch(/^… \d+ more hunk\(s\)$/);
  });
});
