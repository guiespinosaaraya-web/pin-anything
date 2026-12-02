import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import {
  CliSurface,
  layout,
  quoteArg,
  readCase,
  runCliCase,
  type CliCaseInput,
  type CliSurface as CliSurfaceT,
} from "../src/core/index.js";

const probe = path.join(import.meta.dirname, "fixtures", "bin", "probe.mjs");
const node = `"${process.execPath}"`;
const RUN = `${node} "${probe}"`;

const surface = (over: Partial<CliSurfaceT> = {}): CliSurfaceT => CliSurface.parse({ id: "probe", kind: "cli", run: RUN, ...over });
const input = (over: Partial<CliCaseInput> = {}): CliCaseInput => ({ id: "c", args: [], env: {}, ...over });

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "pin-capture-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("quoteArg", () => {
  it("leaves simple arguments alone and quotes the rest (POSIX)", () => {
    expect(quoteArg("--name", "linux")).toBe("--name");
    expect(quoteArg("a b", "linux")).toBe("'a b'");
    expect(quoteArg("it's", "linux")).toBe("'it'\\''s'");
    expect(quoteArg("", "linux")).toBe("''");
    expect(quoteArg("$HOME", "linux")).toBe("'$HOME'");
  });

  it("quotes for cmd.exe on Windows", () => {
    expect(quoteArg("--name", "win32")).toBe("--name");
    expect(quoteArg('say "hi"', "win32")).toBe('^"say^ \\^"hi\\^"^"');
    expect(quoteArg("a&b", "win32")).toBe('^"a^&b^"');
    expect(quoteArg("C:\\dir\\", "win32")).toBe("C:\\dir\\");
    expect(quoteArg("a b\\", "win32")).toBe('^"a^ b\\\\^"');
  });
});

describe("runCliCase", () => {
  it("records stdout, stderr and the exit code", async () => {
    const ok = await runCliCase(surface(), input(), { root: dir });
    expect(ok.output).toEqual({ exit_code: 0, signal: null, stdout: "probe ok\n", stderr: "", files: [] });
    const bad = await runCliCase(surface(), input({ args: ["fail"] }), { root: dir });
    expect(bad.output).toMatchObject({ exit_code: 3, stderr: "something broke\n" });
  });

  it("passes arguments through the shell untouched", async () => {
    const args = ["args", "a b", "it's", 'q"uote', "$HOME", "*", ""];
    const r = await runCliCase(surface(), input({ args }), { root: dir });
    expect(JSON.parse(r.output.stdout as string)).toEqual(args.slice(1));
  });

  it("feeds stdin, and closes it when the case has none", async () => {
    const r = await runCliCase(surface(), input({ args: ["stdin"], stdin: "hola\n" }), { root: dir });
    expect(r.output.stdout).toBe("HOLA\n");
    const empty = await runCliCase(surface(), input({ args: ["stdin"] }), { root: dir });
    expect(empty.output.stdout).toBe("");
  });

  it("layers env: stable defaults < pin.yaml vars < case env", async () => {
    const r = await runCliCase(surface(), input({ args: ["env", "NO_COLOR", "TZ", "DB", "ONLY"], env: { ONLY: "case", TZ: "America/Santiago" } }), {
      root: dir,
      envVars: { DB: "sqlite://test", TZ: "Europe/Madrid" },
    });
    expect(r.output.stdout).toBe("NO_COLOR=1\nTZ=America/Santiago\nDB=sqlite://test\nONLY=case\n");
  });

  it("runs in the surface's cwd, relative to the project root", async () => {
    await mkdir(path.join(dir, "sub"));
    const r = await runCliCase(surface({ cwd: "sub" }), input({ args: ["cwd"] }), { root: dir });
    expect(r.output.stdout).toBe("sub\n");
  });

  it("kills a command that runs past its timeout", async () => {
    const t0 = Date.now();
    await expect(runCliCase(surface(), input({ args: ["hang"], timeout_ms: 500 }), { root: dir })).rejects.toThrow(/did not finish within 500 ms/);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("reports a missing program as a non-zero exit, like a shell would", async () => {
    const r = await runCliCase(surface({ run: "definitely-not-a-real-command-pin" }), input(), { root: dir });
    expect(r.output.exit_code).not.toBe(0);
  });
});

describe("pin capture", () => {
  it("captures CLI cases into .pin/ and skips HTTP ones for now", async () => {
    const yaml = `version: 1
environment: { name: test }
surfaces:
  - id: probe
    kind: cli
    run: ${JSON.stringify(RUN)}
    cases:
      - id: default
      - id: upper
        args: [stdin]
        stdin: "abc"
  - id: api
    kind: http
    start: npm start
    base_url: http://127.0.0.1:3000
    cases: [{ id: home, path: / }]
`;
    await writeFile(path.join(dir, "pin.yaml"), yaml);
    const out: string[] = [];
    const code = await run(["capture"], { out: (l) => out.push(l), err: (l) => out.push(l), cwd: dir });
    expect(code).toBe(0);
    expect(out.at(-1)).toBe("2 captured, 1 skipped, 0 failed.");
    const snap = await readCase(layout(dir), { surface: "probe", case: "upper" });
    expect(snap).toMatchObject({ kind: "cli", output: { stdout: "ABC", exit_code: 0 }, meta: { command: `${RUN} stdin` } });
  });

  it("can capture a single surface and rejects unknown ones", async () => {
    await writeFile(path.join(dir, "pin.yaml"), `version: 1\nenvironment: { name: test }\nsurfaces:\n  - { id: probe, kind: cli, run: ${JSON.stringify(RUN)}, cases: [{ id: a }] }\n`);
    const io = { out: () => undefined, err: () => undefined, cwd: dir };
    expect(await run(["capture", "probe"], io)).toBe(0);
    expect(await run(["capture", "nope"], io)).toBe(2);
  });

  it("exits 3 when a case cannot be captured", async () => {
    await writeFile(
      path.join(dir, "pin.yaml"),
      `version: 1\nenvironment: { name: test }\nsurfaces:\n  - { id: probe, kind: cli, run: ${JSON.stringify(RUN)}, cases: [{ id: slow, args: [hang], timeout_ms: 300 }] }\n`,
    );
    const err: string[] = [];
    expect(await run(["capture"], { out: () => undefined, err: (l) => err.push(l), cwd: dir })).toBe(3);
    expect(err[0]).toMatch(/failed\s+probe\/slow: .*did not finish/);
  });
});
