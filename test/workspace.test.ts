import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CliSurface, createWorkspace, PROJECT_PLACEHOLDER, runCliCase, type CliCaseInput } from "../src/core/index.js";

const probe = path.join(import.meta.dirname, "fixtures", "bin", "probe.mjs");
const RUN = `"${process.execPath}" "${probe}"`;
const surface = (over: Record<string, unknown> = {}) => CliSurface.parse({ id: "probe", kind: "cli", run: RUN, ...over });
const input = (args: string[]): CliCaseInput => ({ id: "c", args, env: {} });

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "pin-ws-test-"));
  await writeFile(path.join(dir, "existing.txt"), "start\n");
  await writeFile(path.join(dir, "gone.txt"), "bye\n");
  await mkdir(path.join(dir, "node_modules", "dep"), { recursive: true });
  await writeFile(path.join(dir, "node_modules", "dep", "index.js"), "");
  await mkdir(path.join(dir, ".git"));
  await writeFile(path.join(dir, ".git", "HEAD"), "ref");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const pinWorkspaces = async () => (await readdir(tmpdir())).filter((n) => n.startsWith("pin-ws-") && !n.startsWith("pin-ws-test-"));

// Each test file runs in its own worker; give this one a private temp folder so
// workspaces created by other test files cannot make the cleanup check flaky.
const sharedTmp = tmpdir();
let privateTmp: string;
beforeAll(async () => {
  privateTmp = await mkdtemp(path.join(sharedTmp, "pin-private-"));
  for (const k of ["TMPDIR", "TEMP", "TMP"]) process.env[k] = privateTmp;
});
afterAll(async () => {
  await rm(privateTmp, { recursive: true, force: true });
});

describe("isolated CLI runs", () => {
  it("records created, modified and deleted files without touching the checkout", async () => {
    const r = await runCliCase(surface(), input(["write"]), { root: dir });
    expect(r.output.files).toEqual([
      { path: "existing.txt", change: "modified", content: "start\nmore\n", sha256: expect.any(String), bytes: 11 },
      { path: "gone.txt", change: "deleted" },
      { path: "image.bin", change: "created", sha256: expect.stringMatching(/^[a-f0-9]{64}$/), bytes: 4 },
      { path: "out/new.txt", change: "created", content: "fresh\n", sha256: expect.any(String), bytes: 6 },
    ]);
    expect(await readFile(path.join(dir, "existing.txt"), "utf8")).toBe("start\n");
    expect(existsSync(path.join(dir, "gone.txt"))).toBe(true);
    expect(existsSync(path.join(dir, "out"))).toBe(false);
  });

  it("links dependency folders instead of copying them, and does not track them", async () => {
    const r = await runCliCase(surface(), input(["write"]), { root: dir });
    expect(r.output.files.map((f) => f.path)).not.toContain("node_modules/cache.txt");
    // the write went through the link, to the real folder
    expect(existsSync(path.join(dir, "node_modules", "cache.txt"))).toBe(true);
  });

  it("replaces the throwaway folder's path so output is stable", async () => {
    const r = await runCliCase(surface(), input(["pwd"]), { root: dir });
    expect(r.output.stdout).toBe(`${PROJECT_PLACEHOLDER}\n`);
    await mkdir(path.join(dir, "sub"));
    const sub = await runCliCase(surface({ cwd: "sub" }), input(["pwd"]), { root: dir });
    expect((sub.output.stdout as string).trim().replace(/\\/g, "/")).toBe(`${PROJECT_PLACEHOLDER}/sub`);
  });

  it("cleans up the throwaway folder, even when the case fails", async () => {
    const before = await pinWorkspaces();
    await runCliCase(surface(), input(["write"]), { root: dir });
    await expect(runCliCase(surface(), { ...input(["hang"]), timeout_ms: 300 }, { root: dir })).rejects.toThrow();
    expect(await pinWorkspaces()).toEqual(before);
  });

  it("runs in place with isolation: none", async () => {
    const r = await runCliCase(surface({ isolation: "none" }), input(["write"]), { root: dir });
    expect(r.output.files).toEqual([]);
    expect(await readFile(path.join(dir, "out", "new.txt"), "utf8")).toBe("fresh\n");
  });

  it("does not copy .git or .pin", async () => {
    await mkdir(path.join(dir, ".pin"));
    const ws = await createWorkspace(dir);
    try {
      expect((await readdir(ws.dir)).sort()).toEqual(["existing.txt", "gone.txt", "node_modules"]);
    } finally {
      await ws.dispose();
    }
  });
});

describe("output limits", () => {
  it("fails a case that floods stdout", async () => {
    await expect(runCliCase(surface({ max_output_bytes: 1000 }), input(["flood", "5000"]), { root: dir })).rejects.toThrow(
      /more than 1000 bytes to stdout/,
    );
  });

  it("keeps output right at the limit", async () => {
    const r = await runCliCase(surface({ max_output_bytes: 1000 }), input(["flood", "1000"]), { root: dir });
    expect(r.output.stdout).toHaveLength(1000);
  });
});
