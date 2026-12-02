import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import { layout, readHistory } from "../src/core/index.js";
import { handleMessage, PROTOCOL_VERSIONS, serveStdio, TOOLS } from "../src/mcp/server.js";

let dir: string;
const app = (body: string) => writeFile(path.join(dir, "app.mjs"), body);
const node = JSON.stringify(`"${process.execPath}" app.mjs`);
const quiet = { out: () => {}, err: () => {}, get cwd() { return dir; } };

let nextId = 1;
async function call(method: string, params?: Record<string, unknown>) {
  return (await handleMessage({ jsonrpc: "2.0", id: nextId++, method, ...(params ? { params } : {}) }, dir)) as Record<string, any>;
}
const tool = async (name: string, args: Record<string, unknown> = {}) => (await call("tools/call", { name, arguments: args })).result;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "pin-mcp-"));
  await writeFile(
    path.join(dir, "pin.yaml"),
    `version: 1\nenvironment: { name: test }\nsurfaces:\n  - { id: tool, kind: cli, run: ${node}, cases: [{ id: total, args: [total] }] }\n`,
  );
  await app(`console.log(JSON.stringify({ total: 10 }));`);
  expect(await run(["capture"], quiet)).toBe(0);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("MCP protocol", () => {
  it("initializes with the client's protocol version when it knows it", async () => {
    const res = await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(res.result.protocolVersion).toBe("2025-06-18");
    expect(res.result.serverInfo.name).toBe("pin-anything");
    expect(res.result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(res.result.instructions).toMatch(/Never accept a change just to make the check pass/);
    const other = await call("initialize", { protocolVersion: "1999-01-01" });
    expect(other.result.protocolVersion).toBe(PROTOCOL_VERSIONS[0]);
  });

  it("lists the three tools, and pin_accept requires a reason", async () => {
    const res = await call("tools/list");
    expect(res.result.tools.map((t: { name: string }) => t.name)).toEqual(["pin_check", "pin_diff", "pin_accept"]);
    expect(TOOLS[2].inputSchema.required).toEqual(["cases", "reason"]);
  });

  it("answers ping, ignores notifications and rejects unknown methods", async () => {
    expect((await call("ping")).result).toEqual({});
    expect(await handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, dir)).toBeUndefined();
    expect((await call("resources/list")).error.code).toBe(-32601);
    expect(((await handleMessage({ hello: 1 }, dir)) as any).error.code).toBe(-32600);
  });

  it("speaks newline-delimited JSON over stdio, one response per request", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: string[] = [];
    createInterface({ input: output }).on("line", (l) => lines.push(l));
    const done = serveStdio(dir, input, output);
    input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
    input.write("not json\n");
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    input.end('{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n');
    await done;
    await new Promise((r) => setImmediate(r));
    const msgs = lines.map((l) => JSON.parse(l));
    expect(msgs.map((m) => m.id)).toEqual([1, null, 2]);
    expect(msgs[1].error.code).toBe(-32700);
  });
});

describe("MCP tools", () => {
  it("pin_check reports unchanged behavior", async () => {
    const r = await tool("pin_check");
    expect(r.isError).toBeUndefined();
    expect(r.content[0].text).toMatch(/^Behavior unchanged\./);
    expect(r.structuredContent.ok).toBe(true);
  });

  it("check, diff and accept a change, with the reason in history", async () => {
    await app(`console.log(JSON.stringify({ total: 12 }));`);
    const check = await tool("pin_check");
    expect(check.structuredContent.ok).toBe(false);
    expect(check.content[0].text).toContain("~ stdout(json).total: 10 → 12");

    const diff = await tool("pin_diff", { cases: ["tool/*"] });
    expect(diff.content[0].text).toContain("tool/total: 1 change");
    expect(diff.structuredContent.changes).toHaveLength(1);

    expect((await tool("pin_accept", { cases: ["tool/total"], reason: "" })).isError).toBe(true);
    const acc = await tool("pin_accept", { cases: ["tool/total"], reason: "totals now include tax" });
    expect(acc.structuredContent).toEqual({ accepted: ["tool/total"] });
    expect((await readHistory(layout(dir))).map((h) => h.reason)).toEqual(["totals now include tax"]);

    expect((await tool("pin_diff")).content[0].text).toMatch(/No pending changes/);
    expect((await tool("pin_check")).structuredContent.ok).toBe(true);
  });

  it("returns errors as tool results, not protocol errors", async () => {
    const r = await tool("pin_accept", { cases: ["tool/total"], reason: "why" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/no pending change for tool\/total/);
    expect((await tool("pin_check", { dir: "nowhere" })).isError).toBe(true);
    expect((await tool("pin_nope")).isError).toBe(true);
    expect((await tool("pin_diff", { cases: "tool/total" })).isError).toBe(true);
  });
});

describe("pin mcp", () => {
  it("runs as a stdio server from the built CLI entry point", async () => {
    const tsx = path.resolve("node_modules/.bin/tsx");
    const child = spawn(process.platform === "win32" ? `"${tsx}.cmd"` : tsx, [path.resolve("src/cli/main.ts"), "-C", dir, "mcp"], {
      shell: process.platform === "win32",
      stdio: ["pipe", "pipe", "inherit"],
    });
    const lines = createInterface({ input: child.stdout! });
    const first = new Promise<string>((resolve) => lines.once("line", resolve));
    child.stdin!.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}\n');
    const res = JSON.parse(await first);
    child.stdin!.end();
    const code = await new Promise((r) => child.on("exit", r));
    expect(res.result.serverInfo.name).toBe("pin-anything");
    expect(code).toBe(0);
  }, 30_000);
});
