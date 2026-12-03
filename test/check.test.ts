import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import { layout, readCase, readHistory } from "../src/core/index.js";

let dir: string;
let out: string[];
let err: string[];
const pin = async (...argv: string[]) => {
  out = [];
  err = [];
  return run(argv, { out: (l) => out.push(l), err: (l) => err.push(l), cwd: dir });
};
const app = (body: string) => writeFile(path.join(dir, "app.mjs"), body);
const node = JSON.stringify(`"${process.execPath}" app.mjs`);

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "pin-check-"));
  await writeFile(
    path.join(dir, "pin.yaml"),
    `version: 1
environment: { name: test }
surfaces:
  - id: tool
    kind: cli
    run: ${node}
    cases:
      - { id: report, args: [report] }
      - { id: version, args: [version] }
`,
  );
  await app(`const [cmd] = process.argv.slice(2);
if (cmd === "version") console.log("1.0.0");
else console.log(JSON.stringify({ total: 10, at: new Date().toISOString(), items: ["a", "b"] }));
`);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("pin check", () => {
  it("passes when nothing changed, even with noisy output", async () => {
    expect(await pin("capture")).toBe(0);
    expect(await pin("check")).toBe(0);
    expect(out).toEqual(["ok       tool/report", "ok       tool/version", "2 unchanged, 0 changed, 0 missing, 0 failed."]);
  });

  it("exits 1 and explains a behavior change", async () => {
    await pin("capture");
    await app(`console.log(JSON.stringify({ total: 12, at: new Date().toISOString(), items: ["a", "b"] }));`);
    expect(await pin("check", "tool")).toBe(1);
    const text = out.join("\n");
    expect(text).toContain("changed  tool/report: 1 change");
    expect(text).toContain("~ stdout(json).total: 10 → 12");
    expect(text).toContain("changed  tool/version");
    expect(text).toContain('pin accept tool/report --reason "<why this change is intended>"');
  });

  it("reports missing cases and orphans", async () => {
    await pin("capture");
    await writeFile(
      path.join(dir, "pin.yaml"),
      `version: 1\nenvironment: { name: test }\nsurfaces:\n  - { id: tool, kind: cli, run: ${node}, cases: [{ id: version, args: [version] }, { id: brand-new }] }\n`,
    );
    expect(await pin("check")).toBe(1);
    expect(out).toContain("missing  tool/brand-new: not captured yet, run `pin capture`");
    expect(out).toContain("orphan   tool/report: stored but no longer in pin.yaml");
  });

  it("applies a rule added to pin.yaml without recapturing", async () => {
    await pin("capture");
    await app(`const [cmd] = process.argv.slice(2);
if (cmd === "version") console.log("1.0.0");
else console.log(JSON.stringify({ total: 10, at: new Date().toISOString(), items: ["b", "a"] }));
`);
    expect(await pin("check")).toBe(1);
    const yaml = await readFile(path.join(dir, "pin.yaml"), "utf8");
    await writeFile(path.join(dir, "pin.yaml"), yaml.replace("surfaces:", 'normalize: { unordered: ["stdout(json).items"] }\nsurfaces:'));
    expect(await pin("check")).toBe(0);
  });

  it("shows the changes every changed case shares once", async () => {
    await pin("capture");
    await app(`const [cmd] = process.argv.slice(2);
console.error("deprecated: use v2");
if (cmd === "version") console.log("1.0.0");
else console.log(JSON.stringify({ total: 11, at: new Date().toISOString(), items: ["a", "b"] }));
`);
    expect(await pin("check")).toBe(1);
    const text = out.join("\n");
    expect(text).toContain("changed  all 2 changed cases: 1 shared change\n  ~ stderr:");
    expect(text.match(/deprecated: use v2/g)).toHaveLength(1);
    expect(text).toContain("changed  tool/report: 2 changes (1 shared)\n  ~ stdout(json).total: 10 → 11");
    expect(text).toContain("changed  tool/version: 1 change (1 shared)");
    const md = path.join(dir, "report.md");
    await pin("check", "--markdown", md);
    const markdown = await readFile(md, "utf8");
    expect(markdown).toContain("<summary>All 2 changed cases: 1 shared change</summary>");
    expect(markdown).toContain("<code>tool/version</code>: 1 change (1 shared), all shared");
    expect(markdown.match(/deprecated: use v2/g)).toHaveLength(1);
  });

  it("prints a JSON report for agents", async () => {
    await pin("capture");
    await app(`console.log("2.0.0")`);
    expect(await pin("check", "--json")).toBe(1);
    const report = JSON.parse(out.join("\n"));
    expect(report.ok).toBe(false);
    expect(report.results.find((r: { case: string }) => r.case === "version")).toMatchObject({
      status: "changed",
      diff: { changes: [{ kind: "changed", at: "stdout", before: "1.0.0\n", after: "2.0.0\n" }] },
    });
  });

  it("writes a Markdown report for a pull request comment", async () => {
    await pin("capture");
    await app(`console.log("2.0.0")`);
    const md = path.join(dir, "report.md");
    expect(await pin("check", "--markdown", md)).toBe(1);
    const text = await readFile(md, "utf8");
    expect(text).toMatch(/^### ⚠️ pin-anything: 2 changed\n/);
    expect(text).toContain("<details open><summary><code>tool/version</code>: 1 change</summary>");
    expect(text).toContain("```diff");
    expect(text).toContain('npx pin-anything accept tool/report --reason "<why this change is intended>"');
  });

  it("writes a short Markdown report when nothing changed", async () => {
    await pin("capture");
    const md = path.join(dir, "report.md");
    expect(await pin("check", "--markdown", md)).toBe(0);
    expect(await readFile(md, "utf8")).toBe("### ✅ pin-anything: behavior unchanged\n\n2 unchanged · 0 changed · 0 missing · 0 failed\n");
  });

  it("exits 3 when a case cannot run", async () => {
    await pin("capture");
    await app(`setInterval(() => {}, 1000)`);
    await writeFile(path.join(dir, "pin.yaml"), (await readFile(path.join(dir, "pin.yaml"), "utf8")).replace(/args: \[(\w+)\] \}/g, "args: [$1], timeout_ms: 300 }"));
    expect(await pin("check")).toBe(3);
  });
});

describe("pin accept", () => {
  it("stores exactly the reviewed output and logs the reason", async () => {
    await pin("capture");
    await app(`const [cmd] = process.argv.slice(2);
console.log(cmd === "version" ? "1.1.0" : JSON.stringify({ total: 12, at: new Date().toISOString(), items: ["a", "b"] }));
`);
    expect(await pin("check")).toBe(1);
    // the app changes again after the review: accept must not pick that up
    await app(`console.log("9.9.9")`);
    expect(await pin("accept", "tool/version", "--reason", "release 1.1.0", "--by", "agent")).toBe(0);
    expect(out).toEqual(["accepted tool/version"]);
    const l = layout(dir);
    expect((await readCase(l, { surface: "tool", case: "version" }))?.output).toMatchObject({ stdout: "1.1.0\n" });
    expect(await readHistory(l)).toEqual([{ at: expect.any(String), surface: "tool", case: "version", reason: "release 1.1.0", by: "agent" }]);
    // accepting twice is refused: nothing is pending any more
    expect(await pin("accept", "tool/version", "--reason", "again")).toBe(2);
  });

  it("accepts every pending case of a surface with surface/*", async () => {
    await pin("capture");
    await app(`console.log("changed")`);
    await pin("check");
    expect(await pin("accept", "tool/*", "-r", "rewrite of the tool")).toBe(0);
    expect(out).toEqual(["accepted tool/report", "accepted tool/version"]);
    expect(await pin("check")).toBe(0);
  });

  it("requires a reason and a pending change", async () => {
    await pin("capture");
    expect(await pin("accept", "tool/version")).toBe(2);
    expect(err.join("\n")).toMatch(/--reason/);
    expect(await pin("accept", "tool/version", "--reason", "x")).toBe(2);
    expect(err.join("\n")).toMatch(/Run `pin check` first/);
    expect(await pin("accept", "nonsense", "--reason", "x")).toBe(2);
  });

  it("refuses a blank reason", async () => {
    await pin("capture");
    await app(`console.log("changed")`);
    await pin("check");
    expect(await pin("accept", "tool/version", "--reason", "   ")).toBe(2);
  });
});
