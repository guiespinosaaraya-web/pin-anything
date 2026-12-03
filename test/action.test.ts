import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { formatCheckMarkdown } from "../src/core/index.js";

const root = path.join(import.meta.dirname, "..");

describe("GitHub Action", () => {
  it("action.yml is a valid composite action", async () => {
    const action = parse(await readFile(path.join(root, "action.yml"), "utf8"));
    expect(action.runs.using).toBe("composite");
    expect(Object.keys(action.inputs)).toEqual(["working-directory", "version", "pin-command", "comment", "fail-on-change", "github-token"]);
    for (const step of action.runs.steps) expect(step.shell).toBe("bash");
    expect(action.runs.steps[0].run).toContain("check --markdown");
  });

  it("keeps a huge report under GitHub's comment limit", () => {
    const changes = (c: string) => Array.from({ length: 2000 }, (_, i) => ({ kind: "changed", path: ["body", "items", i], before: "x".repeat(20), after: c.repeat(20) }));
    const results = ["a", "b", "c"].map((c) => ({ surface: "api", case: c, status: "changed", diff: { surface: "api", case: c, changes: changes(c) } }));
    const md = formatCheckMarkdown({ results, orphans: [] } as never, { marker: "pin-anything:." });
    expect(md.startsWith("<!-- pin-anything:. -->\n")).toBe(true);
    expect(md.length).toBeLessThan(65_536);
    expect(md).toContain("the report is too long for a comment");
    expect(md).toContain("… (cut)");
    // Every code block that opens also closes.
    expect(md.split("```").length % 2).toBe(1);
  });
});
