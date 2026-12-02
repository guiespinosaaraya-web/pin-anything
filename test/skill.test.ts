import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";

const skill = readFileSync(path.join(import.meta.dirname, "..", "skills", "pin-anything", "SKILL.md"), "utf8");

async function help(...argv: string[]): Promise<string> {
  const out: string[] = [];
  await run([...argv, "--help"], { out: (l) => out.push(l), err: (l) => out.push(l), cwd: process.cwd() });
  return out.join("\n");
}

describe("skills/pin-anything/SKILL.md", () => {
  it("has the frontmatter agents need", () => {
    expect(skill).toMatch(/^---\nname: pin-anything\ndescription: .{50,}\n---\n/);
  });

  it("only mentions commands and flags the CLI really has", async () => {
    const uses = [...skill.matchAll(/npx pin-anything (\w+)((?: --?[a-z]+)*)/g)];
    expect(uses.length).toBeGreaterThan(5);
    for (const [, command, flags] of uses) {
      const text = await help(command!);
      expect(text, `pin ${command}`).toContain(`Usage: pin ${command}`);
      for (const flag of flags!.trim().split(/\s+/).filter(Boolean)) expect(text, `pin ${command} ${flag}`).toContain(flag);
    }
  });

  it("documents the exit codes the CLI uses", () => {
    for (const code of ["`0`", "`1`", "`2`", "`3`"]) expect(skill).toContain(code);
  });
});
