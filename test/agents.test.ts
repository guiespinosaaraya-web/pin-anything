import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import { AGENTS_BLOCK, AGENTS_END, AGENTS_START, PIN_VERSION, writeAgentsBlock } from "../src/core/index.js";

let dir: string;
let out: string[];
const pin = async (...argv: string[]) => {
  out = [];
  return run(argv, { out: (l) => out.push(l), err: () => {}, cwd: dir });
};
const agentsMd = () => readFile(path.join(dir, "AGENTS.md"), "utf8");

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "pin-agents-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("AGENTS.md block", () => {
  it("pin init --agents creates AGENTS.md with the rules", async () => {
    expect(await pin("init", "--agents")).toBe(0);
    expect(out.join("\n")).toMatch(/created AGENTS\.md/);
    const text = await agentsMd();
    expect(text).toContain(AGENTS_START);
    expect(text).toContain("npx pin-anything check");
    expect(text).toContain("Never accept a change only to make the check pass.");
  });

  it("appends to an existing file and updates its own block in place", async () => {
    await writeFile(path.join(dir, "AGENTS.md"), "# Rules\n\nUse tabs.");
    expect((await writeAgentsBlock(dir)).action).toBe("appended");
    expect(await agentsMd()).toBe(`# Rules\n\nUse tabs.\n\n${AGENTS_BLOCK}`);
    expect((await writeAgentsBlock(dir)).action).toBe("unchanged");

    await writeFile(path.join(dir, "AGENTS.md"), `# Rules\n\n${AGENTS_START}\nold text\n${AGENTS_END}\n\nMore rules.\n`);
    expect((await writeAgentsBlock(dir)).action).toBe("updated");
    const text = await agentsMd();
    expect(text).not.toContain("old text");
    expect(text).toMatch(/^# Rules\n\n<!-- pin-anything:start -->/);
    expect(text.endsWith(`${AGENTS_END}\n\nMore rules.\n`)).toBe(true);
  });
});

describe("Claude Code plugin", () => {
  const json = async (p: string) => JSON.parse(await readFile(p, "utf8"));

  it("has a manifest that matches the package", async () => {
    const plugin = await json(".claude-plugin/plugin.json");
    expect(plugin.name).toBe("pin-anything");
    expect(plugin.version).toBe(PIN_VERSION);
    expect(plugin.mcpServers["pin-anything"].args.at(-1)).toBe("mcp");
    const market = await json(".claude-plugin/marketplace.json");
    expect(market.plugins.map((p: { name: string }) => p.name)).toEqual(["pin-anything"]);
  });

  it("points its hook at a script that exists, and ships the skill", async () => {
    const hooks = await json("hooks/hooks.json");
    const command: string = hooks.hooks.Stop[0].hooks[0].command;
    const script = /\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)/.exec(command)![1]!;
    expect(existsSync(script)).toBe(true);
    expect(existsSync("skills/pin-anything/SKILL.md")).toBe(true);
  });

  it("is included in the npm package", async () => {
    const pkg = await json("package.json");
    for (const f of [".claude-plugin", "hooks", "skills"]) expect(pkg.files).toContain(f);
  });
});
