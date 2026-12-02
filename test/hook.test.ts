import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";

const HOOK = path.resolve("hooks/pin-stop.mjs");
const TSX = path.resolve("node_modules/.bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
const REAL_PIN = `"${TSX}" "${path.resolve("src/cli/main.ts")}"`;

let dir: string;
const quiet = { out: () => {}, err: () => {}, get cwd() { return dir; } };

function hook(input: Record<string, unknown>, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ hook_event_name: "Stop", cwd: dir, ...input }),
    encoding: "utf8",
    env: { ...process.env, PIN_ANYTHING_BIN: REAL_PIN, ...env },
  });
  return { code: r.status, stderr: r.stderr, stdout: r.stdout };
}

/** A stand-in for `pin` that counts its runs and exits as told. */
async function fakePin(exit: number, print: string) {
  const file = path.join(dir, "fake-pin.mjs");
  await writeFile(
    file,
    `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(path.join(dir, "runs.txt"))}, "x");\nconsole.log(${JSON.stringify(print)});\nprocess.exit(${exit});\n`,
  );
  return `"${process.execPath}" "${file}"`;
}
const runs = async () => (await readFile(path.join(dir, "runs.txt"), "utf8").catch(() => "")).length;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "pin-hook-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("Claude Code Stop hook", () => {
  it("does nothing without pin.yaml", async () => {
    const bin = await fakePin(1, "x");
    expect(hook({}, { PIN_ANYTHING_BIN: bin })).toMatchObject({ code: 0, stderr: "" });
    expect(await runs()).toBe(0);
  });

  it("lets Claude stop when it is already continuing because of the hook, or when turned off", async () => {
    await writeFile(path.join(dir, "pin.yaml"), "version: 1\n");
    const bin = await fakePin(1, "0 unchanged, 1 changed, 0 missing, 0 failed.");
    expect(hook({ stop_hook_active: true }, { PIN_ANYTHING_BIN: bin }).code).toBe(0);
    expect(hook({}, { PIN_ANYTHING_BIN: bin, PIN_ANYTHING_HOOK: "off" }).code).toBe(0);
    expect(await runs()).toBe(0);
  });

  it("finds pin.yaml above the session folder", async () => {
    await writeFile(path.join(dir, "pin.yaml"), "version: 1\n");
    await mkdir(path.join(dir, "src", "deep"), { recursive: true });
    const bin = await fakePin(0, "1 unchanged, 0 changed, 0 missing, 0 failed.");
    expect(hook({ cwd: path.join(dir, "src", "deep") }, { PIN_ANYTHING_BIN: bin }).code).toBe(0);
    expect(await runs()).toBe(1);
  });

  it("does not block when pin itself cannot start", async () => {
    await writeFile(path.join(dir, "pin.yaml"), "version: 1\n");
    const bin = await fakePin(1, "npm ERR! 404 Not Found");
    const r = hook({}, { PIN_ANYTHING_BIN: bin });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("could not run `pin check`");
  });

  it("skips the run when the git tree is as it was at the last pass", async () => {
    await writeFile(path.join(dir, "pin.yaml"), "version: 1\n");
    await writeFile(path.join(dir, ".gitignore"), "fake-pin.mjs\nruns.txt\n.pin/\n");
    expect(spawnSync("git", ["init", "-q"], { cwd: dir }).status).toBe(0);
    const bin = await fakePin(0, "1 unchanged, 0 changed, 0 missing, 0 failed.");
    expect(hook({}, { PIN_ANYTHING_BIN: bin }).code).toBe(0);
    expect(hook({}, { PIN_ANYTHING_BIN: bin }).code).toBe(0);
    expect(await runs()).toBe(1);
    await writeFile(path.join(dir, "app.js"), "changed\n");
    expect(hook({}, { PIN_ANYTHING_BIN: bin }).code).toBe(0);
    expect(await runs()).toBe(2);
  });

  it("sends Claude back with the diff when behavior changed (real pin)", async () => {
    const node = JSON.stringify(`"${process.execPath}" app.mjs`);
    await writeFile(
      path.join(dir, "pin.yaml"),
      `version: 1\nenvironment: { name: test }\nsurfaces:\n  - { id: tool, kind: cli, run: ${node}, cases: [{ id: total }] }\n`,
    );
    await writeFile(path.join(dir, "app.mjs"), `console.log("total: 10");`);
    expect(await run(["capture"], quiet)).toBe(0);

    expect(hook({}).code).toBe(0);

    await writeFile(path.join(dir, "app.mjs"), `console.log("total: 12");`);
    const r = hook({});
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("behavior changed");
    expect(r.stderr).toContain("changed  tool/total");
    expect(r.stderr).toContain("Never accept a change only to make the check pass");
  }, 60_000);
});
