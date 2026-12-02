import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import {
  compilePathPattern,
  diffCase,
  layout,
  Normalize,
  normalizeSnapshot,
  normalizeString,
  normalizeValue,
  readCase,
  resolveRules,
  type CaseSnapshot,
  type CliCaseSnapshot,
  type Rules,
} from "../src/core/index.js";

const rules = (n: unknown = {}, surface?: unknown): Rules =>
  resolveRules(Normalize.parse(n), surface === undefined ? undefined : Normalize.parse(surface));
const meta = { pin_version: "0.0.0", captured_at: "2026-12-01T20:00:00.000Z", command: "x" };

describe("built-in text rules", () => {
  it.each([
    ["created 2026-12-01T20:00:00Z", "created <timestamp>"],
    ["at 2026-12-01 20:00:00.123+03:00 ok", "at <timestamp> ok"],
    ["2026-12-01T20:00:00.123456", "<timestamp>"],
    ["Date: Tue, 01 Dec 2026 20:00:00 GMT", "Date: <timestamp>"],
    ["id 3f2b8c1e-9d4a-4f6b-8e2a-1c5d7e9f0a3b done", "id <uuid> done"],
    ["listening on http://localhost:54321/", "listening on http://localhost:<port>/"],
    ["bound 127.0.0.1:8080 and [::1]:3000", "bound 127.0.0.1:<port> and [::1]:<port>"],
  ])("%s", (input, expected) => {
    expect(normalizeString(input, rules())).toBe(expected);
  });

  it("leaves plain dates, versions and other hosts alone", () => {
    const text = "released 2026-12-01, v1.2.3, example.com:8080, took 12ms";
    expect(normalizeString(text, rules())).toBe(text);
  });

  it("normalizes durations only when asked", () => {
    expect(normalizeString("took 12ms, then 1.5 s", rules({ builtin: { durations: true } }))).toBe(
      "took <duration>, then <duration>",
    );
  });

  it("lets a surface turn a built-in off", () => {
    expect(normalizeString("2026-12-01T20:00:00Z", rules({}, { builtin: { timestamps: false } }))).toBe("2026-12-01T20:00:00Z");
  });

  it("applies custom replacements after the built-ins, top-level then surface", () => {
    const r = rules({ replace: [{ pattern: "req-[a-z0-9]+", with: "<req>" }] }, { replace: [{ pattern: "pid=\\d+", with: "pid=<pid>" }] });
    expect(normalizeString("req-ab12 pid=4242", r)).toBe("<req> pid=<pid>");
  });

  it("rejects an invalid regular expression in pin.yaml", () => {
    expect(Normalize.safeParse({ replace: [{ pattern: "(", with: "" }] }).success).toBe(false);
  });
});

describe("line endings", () => {
  it("turns CRLF into LF by default, so Windows output matches", () => {
    expect(normalizeString("a\r\nb\r\n", rules())).toBe("a\nb\n");
    expect(normalizeString("a\r\nb", rules({ builtin: { line_endings: false } }))).toBe("a\r\nb");
  });
});

describe("path patterns", () => {
  it.each([
    ["body.meta.generated_at", "body.meta.generated_at", true],
    ["body.items[*].updated_at", "body.items[3].updated_at", true],
    ["body.items[*].updated_at", "body.items[id=7].updated_at", true],
    ["body.*.secret", "body.user.secret", true],
    ["body.*.secret", "body.user.inner.secret", false],
    ["body.**.secret", "body.user.inner.secret", true],
    ["headers.etag", "headers.etag2", false],
  ])("%s vs %s", (pattern, path, expected) => {
    expect(compilePathPattern(pattern).test(path)).toBe(expected);
  });
});

describe("normalizeValue", () => {
  it("drops ignored fields, including inside lists", () => {
    const r = rules({ ignore: ["body.meta.generated_at", "body.items[*].updated_at"] });
    const body = { meta: { generated_at: 1, v: 2 }, items: [{ id: 1, updated_at: 5, name: "a" }, { updated_at: 6 }] };
    expect(normalizeValue(body, r, ["body"])).toEqual({ meta: { v: 2 }, items: [{ id: 1, name: "a" }, {}] });
  });

  it("sorts unordered lists so order changes do not count", () => {
    const r = rules({ unordered: ["body.tags", "body.users"] });
    const a = normalizeValue({ tags: ["b", "a"], users: [{ id: 2 }, { id: 1 }], keep: ["b", "a"] }, r, ["body"]);
    expect(a).toEqual({ tags: ["a", "b"], users: [{ id: 1 }, { id: 2 }], keep: ["b", "a"] });
  });

  it("applies text rules to every string, keys untouched", () => {
    expect(normalizeValue({ "2026-12-01T20:00:00Z": "2026-12-01T20:00:00Z" }, rules())).toEqual({ "2026-12-01T20:00:00Z": "<timestamp>" });
  });
});

describe("normalizeSnapshot", () => {
  const http = (headers: Record<string, string>, body: unknown): CaseSnapshot => ({
    format: 1,
    kind: "http",
    surface: "api",
    case: "c",
    input: { id: "c", method: "GET", path: "/", headers: {} },
    output: { status: 200, headers, body },
    meta,
  });

  it("drops volatile headers and lower-cases the rest", () => {
    const s = normalizeSnapshot(http({ Date: "x", "X-Request-Id": "abc", "Content-Type": "application/json" }, null), rules());
    expect(s.output).toMatchObject({ headers: { "content-type": "application/json" } });
  });

  it("makes two noisy responses compare equal", () => {
    const r = rules({ ignore: ["body.took"] });
    const a = http({ date: "Tue, 01 Dec 2026 20:00:00 GMT" }, { id: "3f2b8c1e-9d4a-4f6b-8e2a-1c5d7e9f0a3b", at: "2026-12-01T20:00:00Z", took: 12, n: 1 });
    const b = http({ date: "Wed, 02 Dec 2026 09:00:00 GMT" }, { id: "0b7e1a2c-1111-4222-8333-944455556666", at: "2026-12-02T09:00:00Z", took: 30, n: 1 });
    expect(diffCase(normalizeSnapshot(a, r), normalizeSnapshot(b, r)).changes).toEqual([]);
    const c = http({}, { ...((b.output as { body: object }).body), n: 2 });
    expect(diffCase(normalizeSnapshot(a, r), normalizeSnapshot(c, r)).changes).toHaveLength(1);
  });

  const cli = (stdout: string, files: CliCaseSnapshot["output"]["files"] = []): CaseSnapshot => ({
    format: 1,
    kind: "cli",
    surface: "t",
    case: "c",
    input: { id: "c", args: [], env: {} },
    output: { exit_code: 0, signal: null, stdout, stderr: "", files },
    meta,
  });

  it("keeps CLI text formatting unless a path rule targets its JSON", () => {
    const raw = '{"b":1,   "at":"2026-12-01T20:00:00Z"}';
    expect(normalizeSnapshot(cli(raw), rules()).output).toMatchObject({ stdout: '{"b":1,   "at":"<timestamp>"}' });
    expect(normalizeSnapshot(cli(raw), rules({ ignore: ["stdout(json).b"] })).output).toMatchObject({
      stdout: '{\n  "at": "<timestamp>"\n}\n',
    });
  });

  it("re-hashes normalized file contents and can ignore whole files", () => {
    const s = normalizeSnapshot(
      cli("", [
        { path: "log.txt", change: "created", content: "at 2026-12-01T20:00:00Z\n", sha256: "a".repeat(64), bytes: 24 },
        { path: "cache.bin", change: "created", sha256: "b".repeat(64), bytes: 9 },
      ]),
      rules({ ignore: ["files.cache.bin"] }),
    );
    const files = s.kind === "cli" ? s.output.files : [];
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ content: "at <timestamp>\n", bytes: 15 });
    expect(files[0]?.sha256).not.toBe("a".repeat(64));
  });
});

describe("binary files in diffs", () => {
  it("compares hashes when there is no text content", () => {
    const mk = (sha: string): CaseSnapshot => ({
      format: 1,
      kind: "cli",
      surface: "t",
      case: "c",
      input: { id: "c", args: [], env: {} },
      output: { exit_code: 0, signal: null, stdout: "", stderr: "", files: [{ path: "a.bin", change: "created", sha256: sha, bytes: 1 }] },
      meta,
    });
    expect(diffCase(mk("a".repeat(64)), mk("b".repeat(64))).changes.map((c) => c.path.join("/"))).toEqual(["files/a.bin/sha256"]);
  });
});

describe("pin capture normalizes before storing", () => {
  it("stores placeholders, not the noisy values", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "pin-norm-"));
    try {
      const script = path.join(dir, "noisy.mjs");
      await writeFile(script, 'console.log(new Date().toISOString(), crypto.randomUUID(), "pid=" + process.pid);\n');
      await writeFile(
        path.join(dir, "pin.yaml"),
        `version: 1
environment: { name: test }
normalize:
  replace: [{ pattern: "pid=\\\\d+", with: "pid=<pid>" }]
surfaces:
  - { id: noisy, kind: cli, run: ${JSON.stringify(`"${process.execPath}" noisy.mjs`)}, cases: [{ id: c }] }
`,
      );
      expect(await run(["capture"], { out: () => undefined, err: () => undefined, cwd: dir })).toBe(0);
      const snap = await readCase(layout(dir), { surface: "noisy", case: "c" });
      expect(snap?.output).toMatchObject({ stdout: "<timestamp> <uuid> pid=<pid>\n" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
