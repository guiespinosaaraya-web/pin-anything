import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appendHistory,
  deleteCase,
  gcBlobs,
  layout,
  listCases,
  PinError,
  readCase,
  readHistory,
  sha256,
  stableStringify,
  writeCase,
  type CaseSnapshot,
  type Layout,
} from "../src/core/index.js";

const meta = { pin_version: "0.0.0", captured_at: "2026-12-01T20:00:00.000Z", command: "node greet.js" };

function cliCase(over: Partial<{ surface: string; case: string; stdout: string; stderr: string }> = {}): CaseSnapshot {
  const id = over.case ?? "default";
  return {
    format: 1,
    kind: "cli",
    surface: over.surface ?? "greet",
    case: id,
    input: { id, args: [], env: {} },
    output: { exit_code: 0, signal: null, stdout: over.stdout ?? "hi\n", stderr: over.stderr ?? "", files: [] },
    meta,
  };
}

let dir: string;
let l: Layout;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "pin-store-"));
  l = layout(dir);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const rel = (f: string) => path.relative(dir, f).split(path.sep).join("/");

describe("stableStringify", () => {
  it("sorts keys at every depth, keeps array order and drops undefined", () => {
    expect(stableStringify({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: undefined } })).toBe(
      '{\n  "a": {\n    "d": [\n      3,\n      {\n        "y": 2,\n        "z": 1\n      }\n    ]\n  },\n  "b": 1\n}\n',
    );
  });
});

describe("cases", () => {
  it("writes one sorted JSON file per case and reads it back", async () => {
    const file = await writeCase(l, cliCase());
    expect(rel(file)).toBe(".pin/cases/greet/default.json");
    const text = await readFile(file, "utf8");
    expect(text).toBe(stableStringify(cliCase()));
    expect(await readCase(l, { surface: "greet", case: "default" })).toEqual(cliCase());
  });

  it("returns undefined for a case that was never captured", async () => {
    expect(await readCase(l, { surface: "greet", case: "nope" })).toBeUndefined();
  });

  it("writes the same bytes for the same snapshot, whatever the key order", async () => {
    const a = await readFile(await writeCase(l, cliCase()), "utf8");
    const reverse = (v: unknown): unknown =>
      Array.isArray(v) ? v.map(reverse)
      : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reverse(x)]))
      : v;
    const shuffled = reverse(cliCase()) as CaseSnapshot;
    expect(Object.keys(shuffled)[0]).toBe("meta");
    const b = await readFile(await writeCase(l, shuffled), "utf8");
    expect(b).toBe(a);
  });

  it("leaves no temp files behind", async () => {
    await writeCase(l, cliCase());
    expect(await readdir(path.join(l.casesDir, "greet"))).toEqual(["default.json"]);
  });

  it("refuses to write an invalid snapshot", async () => {
    const bad = { ...cliCase(), surface: "Bad Id" } as CaseSnapshot;
    await expect(writeCase(l, bad)).rejects.toBeInstanceOf(PinError);
  });

  it("lists cases sorted, and deletes them", async () => {
    await writeCase(l, cliCase({ surface: "b", case: "x" }));
    await writeCase(l, cliCase({ surface: "a", case: "z" }));
    await writeCase(l, cliCase({ surface: "a", case: "y" }));
    expect(await listCases(l)).toEqual([
      { surface: "a", case: "y" },
      { surface: "a", case: "z" },
      { surface: "b", case: "x" },
    ]);
    expect(await deleteCase(l, { surface: "b", case: "x" })).toBe(true);
    expect(await deleteCase(l, { surface: "b", case: "x" })).toBe(false);
    expect(await readdir(l.casesDir)).toEqual(["a"]);
  });

  it("lists nothing when .pin/ does not exist", async () => {
    expect(await listCases(l)).toEqual([]);
  });

  it("explains a hand-broken case file", async () => {
    const file = await writeCase(l, cliCase());
    await writeFile(file, "{ nope");
    await expect(readCase(l, { surface: "greet", case: "default" })).rejects.toThrow(/not valid JSON/);
    await writeFile(file, JSON.stringify({ ...cliCase(), output: {} }));
    await expect(readCase(l, { surface: "greet", case: "default" })).rejects.toThrow(/not a valid pin-anything case/);
  });

  it("asks for an upgrade when the case comes from a newer format", async () => {
    const file = await writeCase(l, cliCase());
    await writeFile(file, JSON.stringify({ ...cliCase(), format: 2 }));
    await expect(readCase(l, { surface: "greet", case: "default" })).rejects.toThrow(/newer pin-anything/);
  });

  it("notices a case file moved to the wrong path", async () => {
    await writeCase(l, cliCase());
    await cp(path.join(l.casesDir, "greet", "default.json"), path.join(l.casesDir, "greet", "other.json"));
    await expect(readCase(l, { surface: "greet", case: "other" })).rejects.toThrow(/its path says greet\/other/);
  });
});

describe("blobs", () => {
  const big = "line\n".repeat(5000); // 25 KB

  it("moves large text to a content-addressed blob and resolves it on read", async () => {
    await writeCase(l, cliCase({ stdout: big }));
    const raw = JSON.parse(await readFile(path.join(l.casesDir, "greet", "default.json"), "utf8"));
    expect(raw.output.stdout).toEqual({ $blob: `blobs/${sha256(big)}.txt`, sha256: sha256(big), bytes: 25_000 });
    expect(raw.output.stderr).toBe("");
    expect(await readFile(path.join(l.pinDir, raw.output.stdout.$blob), "utf8")).toBe(big);

    expect((await readCase(l, { surface: "greet", case: "default" }))?.output).toMatchObject({ stdout: big });
    const unresolved = await readCase(l, { surface: "greet", case: "default" }, { resolveBlobs: false });
    expect(unresolved?.output).toMatchObject({ stdout: { sha256: sha256(big) } });
  });

  it("respects a custom threshold", async () => {
    await writeCase(l, cliCase({ stdout: "0123456789" }), { blobThreshold: 4 });
    expect(await readdir(l.blobsDir)).toHaveLength(1);
  });

  it("externalizes file contents and string HTTP bodies too", async () => {
    const withFile = cliCase();
    if (withFile.kind === "cli") withFile.output.files = [{ path: "out.txt", change: "created", content: big }];
    await writeCase(l, withFile);
    await writeCase(l, {
      format: 1,
      kind: "http",
      surface: "api",
      case: "page",
      input: { id: "page", method: "GET", path: "/", headers: {} },
      output: { status: 200, headers: {}, body: `${big}<html>` },
      meta,
    });
    expect(await readdir(l.blobsDir)).toHaveLength(2);
    expect((await readCase(l, { surface: "api", case: "page" }))?.output).toMatchObject({ body: `${big}<html>` });
  });

  it("shares one blob between identical outputs", async () => {
    await writeCase(l, cliCase({ case: "a", stdout: big }));
    await writeCase(l, cliCase({ case: "b", stdout: big }));
    expect(await readdir(l.blobsDir)).toHaveLength(1);
  });

  it("detects an edited or missing blob", async () => {
    await writeCase(l, cliCase({ stdout: big }));
    const [blob] = await readdir(l.blobsDir);
    await writeFile(path.join(l.blobsDir, blob!), "tampered");
    await expect(readCase(l, { surface: "greet", case: "default" })).rejects.toThrow(/does not match its hash/);
    await rm(path.join(l.blobsDir, blob!));
    await expect(readCase(l, { surface: "greet", case: "default" })).rejects.toThrow(/missing blob/);
  });

  it("refuses blob references that point outside .pin/blobs", async () => {
    const file = await writeCase(l, cliCase());
    const evil = cliCase();
    (evil.output as { stdout: unknown }).stdout = { $blob: "../../etc/passwd", sha256: "a".repeat(64), bytes: 1 };
    await writeFile(file, JSON.stringify(evil));
    await expect(readCase(l, { surface: "greet", case: "default" })).rejects.toThrow(/invalid blob reference/);
  });

  it("garbage-collects blobs no case uses", async () => {
    await writeCase(l, cliCase({ case: "a", stdout: big }));
    await writeCase(l, cliCase({ case: "b", stdout: `${big}!` }));
    await writeCase(l, cliCase({ case: "b", stdout: "small now" }));
    expect(await gcBlobs(l)).toEqual([`blobs/${sha256(`${big}!`)}.txt`]);
    expect(await readdir(l.blobsDir)).toEqual([`${sha256(big)}.txt`]);
  });
});

describe("history", () => {
  it("appends accept entries as JSON lines and reads them back", async () => {
    expect(await readHistory(l)).toEqual([]);
    const e1 = { at: "2026-12-01T20:00:00.000Z", surface: "api", case: "list", reason: "new field is intended" };
    const e2 = { ...e1, case: "get", reason: "renamed", by: "agent" };
    await appendHistory(l, e1);
    await appendHistory(l, e2);
    expect(await readHistory(l)).toEqual([e1, e2]);
    expect((await readFile(l.history, "utf8")).split("\n")).toHaveLength(3);
  });

  it("refuses an accept without a reason", async () => {
    await expect(appendHistory(l, { at: "2026-12-01T20:00:00.000Z", surface: "a", case: "b", reason: "  " })).rejects.toThrow();
  });

  it("points at the broken line", async () => {
    await appendHistory(l, { at: "2026-12-01T20:00:00.000Z", surface: "a", case: "b", reason: "ok" });
    await writeFile(l.history, `${await readFile(l.history, "utf8")}oops\n`);
    await expect(readHistory(l)).rejects.toThrow(/line 2 is not valid JSON/);
  });
});

describe("committed fixture (format 1 must stay readable)", () => {
  it("reads a project written by an earlier version", async () => {
    const fixture = layout(path.join(import.meta.dirname, "fixtures", "project-v1"));
    expect(await listCases(fixture)).toEqual([
      { surface: "api", case: "list-users" },
      { surface: "greet", case: "long-help" },
    ]);
    const api = await readCase(fixture, { surface: "api", case: "list-users" });
    expect(api?.output).toEqual({
      status: 200,
      headers: { "content-type": "application/json" },
      body: [{ id: 1, name: "Ada" }],
    });
    const help = await readCase(fixture, { surface: "greet", case: "long-help" });
    expect(help?.kind === "cli" && help.output.stdout).toBe("usage: greet [--name NAME]\n".repeat(400));
    expect(await readHistory(fixture)).toHaveLength(1);
  });
});
