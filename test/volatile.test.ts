import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import {
  detectVolatility,
  diffCase,
  layout,
  lineMask,
  Normalize,
  normalizeSnapshot,
  readCase,
  resolveRules,
  withVolatile,
  type CaseSnapshot,
} from "../src/core/index.js";

const meta = { pin_version: "0.0.0", captured_at: "2026-12-01T20:00:00.000Z", command: "x" };
const cli = (stdout: string, exit_code = 0): CaseSnapshot => ({
  format: 1,
  kind: "cli",
  surface: "t",
  case: "c",
  input: { id: "c", args: [], env: {} },
  output: { exit_code, signal: null, stdout, stderr: "", files: [] },
  meta,
});
const http = (body: unknown): CaseSnapshot => ({
  format: 1,
  kind: "http",
  surface: "api",
  case: "c",
  input: { id: "c", method: "GET", path: "/", headers: {} },
  output: { status: 200, headers: {}, body },
  meta,
});
const rules = resolveRules(Normalize.parse({}));

describe("lineMask", () => {
  it("masks only the words that differ", () => {
    const m = lineMask("served 17 requests in run abc", "served 17 requests in run xyz");
    expect(m.with).toBe("served 17 requests in run <volatile>");
    expect(new RegExp(m.pattern).test("served 17 requests in run anything")).toBe(true);
    expect(new RegExp(m.pattern).test("served 18 requests in run abc")).toBe(false);
  });

  it("falls back to common start and end when the shape differs", () => {
    const m = lineMask("cache: a b c (ok)", "cache: d (ok)");
    expect(m.with).toBe("cache: <volatile> (ok)");
  });

  it("escapes $ in the replacement", () => {
    expect(lineMask("cost $5 id 1", "cost $5 id 2").with).toBe("cost $$5 id <volatile>");
  });
});

describe("detectVolatility", () => {
  it("masks JSON fields that change between identical runs", () => {
    const v = detectVolatility([http({ n: 1, seed: 0.1, items: [{ id: 1, nonce: "a" }] }), http({ n: 1, seed: 0.7, items: [{ id: 1, nonce: "b" }] })]);
    expect(v).toEqual({ volatile: { mask: ["body.items[id=1].nonce", "body.seed"], replace: [] }, unstable: [] });
    // the same mask makes later runs equal, while real changes still show
    const r = withVolatile(rules, v.volatile);
    const later = normalizeSnapshot(http({ n: 1, seed: 0.3, items: [{ id: 1, nonce: "z" }] }), r);
    expect(diffCase(normalizeSnapshot(http({ n: 1, seed: 0.1, items: [{ id: 1, nonce: "a" }] }), r), later).changes).toEqual([]);
    const changed = normalizeSnapshot(http({ n: 2, seed: 0.3, items: [{ id: 1, nonce: "z" }] }), r);
    expect(diffCase(later, changed).changes.map((c) => c.path.join("."))).toEqual(["body.n"]);
  });

  it("masks changing words in text lines", () => {
    const v = detectVolatility([cli("start\nworker pid 101 ready\nend\n"), cli("start\nworker pid 202 ready\nend\n")]);
    expect(v.unstable).toEqual([]);
    expect(v.volatile.replace).toHaveLength(1);
    const r = withVolatile(rules, v.volatile);
    expect(normalizeSnapshot(cli("start\nworker pid 303 ready\nend\n"), r).output).toMatchObject({ stdout: "start\nworker pid <volatile> ready\nend\n" });
  });

  it("masks JSON on stdout by path", () => {
    const v = detectVolatility([cli('{"run": 1, "ok": true}'), cli('{"run": 2, "ok": true}')]);
    expect(v.volatile.mask).toEqual(["stdout(json).run"]);
  });

  it("reports what it cannot mask", () => {
    const v = detectVolatility([cli("a\n", 0), cli("a\nb\n", 1)]);
    expect(v.unstable).toEqual(["~ exit_code: 0 → 1", "~ stdout: +1 -0 lines"]);
  });

  it("finds nothing in stable runs", () => {
    expect(detectVolatility([cli("same\n"), cli("same\n")])).toEqual({ volatile: { mask: [], replace: [] }, unstable: [] });
  });
});

describe("pin capture with volatile output", () => {
  it("runs twice, masks what changed and stores the mask", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "pin-vol-"));
    try {
      await writeFile(path.join(dir, "rand.mjs"), 'console.log("lucky " + Math.random() + " stable");\nconsole.log(JSON.stringify({ n: Math.random() }));\n');
      await writeFile(
        path.join(dir, "pin.yaml"),
        `version: 1\nenvironment: { name: test }\nsurfaces:\n  - { id: r, kind: cli, run: ${JSON.stringify(`"${process.execPath}" rand.mjs`)}, cases: [{ id: c }] }\n`,
      );
      const out: string[] = [];
      expect(await run(["capture"], { out: (l) => out.push(l), err: (l) => out.push(l), cwd: dir })).toBe(0);
      expect(out[0]).toMatch(/captured r\/c \(\d+ ms, 2 volatile values masked\)/);
      const snap = await readCase(layout(dir), { surface: "r", case: "c" });
      expect(snap?.output).toMatchObject({ stdout: 'lucky <volatile> stable\n{"n":<volatile>}\n' });
      expect(snap?.volatile?.replace).toHaveLength(2);

      expect(await run(["capture", "--runs", "1"], { out: () => undefined, err: () => undefined, cwd: dir })).toBe(0);
      expect((await readCase(layout(dir), { surface: "r", case: "c" }))?.volatile).toBeUndefined();
      expect(await run(["capture", "--runs", "0"], { out: () => undefined, err: () => undefined, cwd: dir })).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
