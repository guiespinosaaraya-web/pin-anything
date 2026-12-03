import { describe, expect, it } from "vitest";
import {
  caseDiffToJson,
  diffCase,
  diffValues,
  formatCaseDiff,
  formatChange,
  formatPath,
  type CaseSnapshot,
} from "../src/core/index.js";

const lines = (before: unknown, after: unknown) => diffValues(before, after).map(formatChange);

describe("diffValues", () => {
  it("finds nothing between equal values", () => {
    expect(diffValues({ a: [1, { b: null }] }, { a: [1, { b: null }] })).toEqual([]);
  });

  it("ignores key order", () => {
    expect(diffValues({ a: 1, b: 2 }, { b: 2, a: 1 })).toEqual([]);
  });

  it("reports changed, added and removed fields with their path", () => {
    expect(lines({ total: 10, legacy: true, user: { name: "Ada" } }, { total: 12, user: { name: "Ada", age: 36 } })).toEqual([
      "- legacy: true",
      "~ total: 10 → 12",
      "+ user.age: 36",
    ]);
  });

  it("reports a type change as one change, not a cascade", () => {
    expect(lines({ v: { x: 1, y: 2 } }, { v: null })).toEqual(['~ v: {"x":1,"y":2} → null']);
    expect(lines({ n: 1 }, { n: "1" })).toEqual(['~ n: 1 → "1"']);
  });

  it("compares plain lists by position", () => {
    expect(lines([1, 2, 3], [1, 5])).toEqual(["~ [1]: 2 → 5", "- [2]: 3"]);
    expect(lines(["a"], ["a", "b"])).toEqual(['+ [1]: "b"']);
  });

  it("matches lists of objects by id, so an insert is one change", () => {
    const before = [{ id: 1, name: "Ada" }, { id: 2, name: "Linus" }];
    const after = [{ id: 3, name: "Grace" }, { id: 1, name: "Ada" }, { id: 2, name: "Linus T." }];
    expect(lines(before, after)).toEqual([
      '~ [id=2].name: "Linus" → "Linus T."',
      '+ [id=3]: {"id":3,"name":"Grace"}',
    ]);
  });

  it("reports a pure reorder of id-matched items", () => {
    expect(lines([{ id: "a" }, { id: "b" }], [{ id: "b" }, { id: "a" }])).toEqual(['~ (order): ["a","b"] → ["b","a"]']);
  });

  it("falls back to positions when ids are missing or repeated", () => {
    expect(lines([{ id: 1 }, { id: 1 }], [{ id: 1 }, { id: 2 }])).toEqual(["~ [1].id: 1 → 2"]);
    expect(lines([{ id: 1 }, { x: 1 }], [{ id: 1 }, { x: 2 }])).toEqual(["~ [1].x: 1 → 2"]);
  });

  it("matches an id that turned from a number into a string, and reports that change", () => {
    expect(lines([{ id: 1, n: "a" }, { id: 2 }], [{ id: "2" }, { id: "1", n: "a" }])).toEqual(['~ [id=1].id: 1 → "1"', '~ [id=2].id: 2 → "2"', '~ (order): [1,2] → ["2","1"]']);
  });
});

describe("formatPath", () => {
  it("renders readable paths", () => {
    expect(formatPath(["body", "users", { id: 3 }, "name"])).toBe("body.users[id=3].name");
    expect(formatPath(["headers", "content-type"])).toBe("headers.content-type");
    expect(formatPath(["body", "a b", 0])).toBe('body["a b"][0]');
    expect(formatPath(["stdout", "(json)", "items", 0])).toBe("stdout(json).items[0]");
    expect(formatPath([])).toBe("(value)");
  });

  it("truncates long values", () => {
    expect(formatChange({ kind: "added", path: ["x"], after: "y".repeat(200) })).toHaveLength("+ x: ".length + 80);
  });
});

const meta = { pin_version: "0.0.0", captured_at: "2026-12-01T20:00:00.000Z", command: "x" };

function cli(output: Partial<Extract<CaseSnapshot, { kind: "cli" }>["output"]>, capturedAt = meta.captured_at): CaseSnapshot {
  return {
    format: 1,
    kind: "cli",
    surface: "tool",
    case: "run",
    input: { id: "run", args: [], env: {} },
    output: { exit_code: 0, signal: null, stdout: "", stderr: "", files: [], ...output },
    meta: { ...meta, captured_at: capturedAt },
  };
}

function http(output: Partial<Extract<CaseSnapshot, { kind: "http" }>["output"]>): CaseSnapshot {
  return {
    format: 1,
    kind: "http",
    surface: "api",
    case: "list",
    input: { id: "list", method: "GET", path: "/", headers: {} },
    output: { status: 200, headers: {}, body: null, ...output },
    meta,
  };
}

describe("diffCase", () => {
  it("ignores metadata such as the capture time", () => {
    expect(diffCase(cli({}), cli({}, "2030-01-01T00:00:00.000Z")).changes).toEqual([]);
  });

  it("compares exit code, stdout and stderr of a CLI case", () => {
    const d = diffCase(cli({ stdout: "ok\n" }), cli({ exit_code: 1, stdout: "", stderr: "boom\n" }));
    expect(d.changes.map(formatChange)).toEqual([
      "~ exit_code: 0 → 1",
      "~ stdout: +0 -1 lines\n    @@ -1,1 +1,0 @@\n    - ok",
      "~ stderr: +1 -0 lines\n    @@ -1,0 +1,1 @@\n    + boom",
    ]);
  });

  it("diffs JSON printed on stdout field by field", () => {
    const d = diffCase(cli({ stdout: '{"total": 10, "items": []}\n' }), cli({ stdout: '{"items":[],"total":12}' }));
    expect(d.changes.map(formatChange)).toEqual(["~ stdout(json).total: 10 → 12"]);
  });

  it("says when only the JSON formatting changed", () => {
    const d = diffCase(cli({ stdout: '{"a":1}' }), cli({ stdout: '{\n  "a": 1\n}' }));
    expect(d.changes.map((c) => formatPath(c.path))).toEqual(["stdout(formatting)"]);
  });

  it("matches touched files by path", () => {
    const d = diffCase(
      cli({ files: [{ path: "a.txt", change: "created", content: "1" }, { path: "b.txt", change: "modified" }] }),
      cli({ files: [{ path: "a.txt", change: "created", content: "2" }, { path: "c.txt", change: "created" }] }),
    );
    expect(d.changes.map(formatChange)).toEqual([
      '~ files["a.txt"].content: "1" → "2"',
      '- files["b.txt"]: {"path":"b.txt","change":"modified"}',
      '+ files["c.txt"]: {"path":"c.txt","change":"created"}',
    ]);
  });

  it("compares status, headers and a JSON body of an HTTP case", () => {
    const d = diffCase(
      http({ headers: { "content-type": "application/json" }, body: { users: [{ id: 1, name: "Ada" }], total: 1 } }),
      http({ status: 201, headers: { "content-type": "application/json", "x-new": "1" }, body: { users: [{ id: 1, name: "Ada L." }], total: 1 } }),
    );
    expect(formatCaseDiff(d)).toBe(
      [
        "api/list: 3 changes",
        "  ~ status: 200 → 201",
        '  + headers.x-new: "1"',
        '  ~ body.users[id=1].name: "Ada" → "Ada L."',
      ].join("\n"),
    );
  });

  it("shows a line diff for multi-line text, indented in the case report", () => {
    const before = ["a", "b", "c", "d", "e", "f", "g", "h"].join("\n") + "\n";
    const after = before.replace("d\n", "D\n").replace("h\n", "h\ni\n");
    expect(formatCaseDiff(diffCase(cli({ stdout: before }), cli({ stdout: after })))).toBe(
      [
        "tool/run: 1 change",
        "  ~ stdout: +2 -1 lines",
        "      @@ -2,7 +2,8 @@",
        "        b",
        "        c",
        "      - d",
        "      + D",
        "        e",
        "        f",
        "        g",
        "        h",
        "      + i",
      ].join("\n"),
    );
  });

  it("diffs touched file contents line by line", () => {
    const d = diffCase(
      cli({ files: [{ path: "out.csv", change: "created", content: "id,name\n1,Ada\n" }] }),
      cli({ files: [{ path: "out.csv", change: "created", content: "id,name\n1,Ada L.\n" }] }),
    );
    expect(d.changes[0]?.kind === "changed" && d.changes[0].text?.hunks[0]?.lines).toEqual([
      { op: " ", text: "id,name" },
      { op: "-", text: "1,Ada" },
      { op: "+", text: "1,Ada L." },
    ]);
  });

  it("reports an unchanged case plainly", () => {
    expect(formatCaseDiff(diffCase(http({}), http({})))).toBe("api/list: unchanged");
  });

  it("produces a JSON report with text paths", () => {
    const d = diffCase(http({ body: { a: 1 } }), http({ body: { a: 2 } }));
    expect(caseDiffToJson(d)).toEqual({
      surface: "api",
      case: "list",
      changes: [{ kind: "changed", path: ["body", "a"], at: "body.a", before: 1, after: 2 }],
    });
  });
});
