/**
 * CLI capture: run one command-line case from the outside and record what it did.
 *
 * The surface's `run` is a shell command (so `npm run x`, `python -m tool` and
 * `./bin/tool` all work); case arguments are quoted and appended. Every run gets
 * a stable environment (no colors, UTC, C.UTF-8 locale) so the same program gives
 * the same output on every machine, unless pin.yaml overrides those variables.
 */
import { spawn } from "node:child_process";
import { realpath as realpathCb } from "node:fs";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";
import path from "node:path";
import { ExitCode, PinError } from "./errors.js";
import { SNAPSHOT_FORMAT, type CliCaseInput, type CliCaseSnapshot, type CliOutput, type CliSurface } from "./schema.js";
import { PIN_VERSION } from "./version.js";
import { changedFiles, createWorkspace, snapshotTree } from "./workspace.js";

export const DEFAULT_CASE_TIMEOUT_MS = 30_000;

/** Variables that make most programs deterministic. pin.yaml can override any of them. */
export const STABLE_ENV: Readonly<Record<string, string>> = {
  NO_COLOR: "1",
  FORCE_COLOR: "0",
  CLICOLOR: "0",
  TERM: "dumb",
  TZ: "UTC",
  LANG: "C.UTF-8",
  LC_ALL: "C.UTF-8",
  PYTHONIOENCODING: "utf-8",
  PIN_ANYTHING: "1",
};

/** Quote one argument for the shell that will run it. */
export function quoteArg(arg: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    if (arg !== "" && /^[\w@+=:,./\\-]+$/.test(arg)) return arg;
    // Same approach as cross-spawn: quote for the program's argv parser (MSVC rules),
    // then caret-escape every cmd.exe metacharacter, quotes included.
    const msvc = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
    return msvc.replace(/[()%!^"<>&|;, ]/g, "^$&");
  }
  if (arg !== "" && /^[\w@%+=:,./-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function commandLine(surface: CliSurface, input: CliCaseInput, platform: NodeJS.Platform = process.platform): string {
  return [surface.run, ...input.args.map((a) => quoteArg(a, platform))].join(" ");
}

export interface RunCliOptions {
  /** Project root; the surface's `cwd` is resolved against it. */
  root: string;
  /** `environment.vars` from pin.yaml. */
  envVars?: Record<string, string>;
  timeoutMs?: number;
}

export interface CliRun {
  command: string;
  output: CliOutput;
  durationMs: number;
}

export function killTree(pid: number): void {
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } else {
      process.kill(-pid, "SIGKILL"); // the whole process group: the shell and what it started
    }
  } catch {
    // already gone
  }
}

interface Exec {
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdin: string;
  timeoutMs: number;
  maxOutputBytes: number;
  label: string;
}

/** Spawn through the shell; resolve with the raw result, or reject with a PinError. */
function execute(x: Exec): Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(x.command, {
      cwd: x.cwd,
      env: x.env,
      shell: true,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = { stdout: 0, stderr: 0 };
    let failure: string | undefined;

    const stop = (why: string) => {
      if (failure) return;
      failure = why;
      if (child.pid !== undefined) killTree(child.pid);
    };
    const timer = setTimeout(
      () => stop(`\`${x.command}\` did not finish within ${x.timeoutMs} ms. Raise timeout_ms in pin.yaml if it is just slow.`),
      x.timeoutMs,
    );
    const collect = (name: "stdout" | "stderr", into: Buffer[]) => (c: Buffer) => {
      size = { ...size, [name]: size[name] + c.length };
      if (size[name] > x.maxOutputBytes) {
        stop(`\`${x.command}\` wrote more than ${x.maxOutputBytes} bytes to ${name}. Raise max_output_bytes in pin.yaml if that is expected.`);
        return;
      }
      into.push(c);
    };

    child.stdout.on("data", collect("stdout", stdout));
    child.stderr.on("data", collect("stderr", stderr));
    child.stdin.on("error", () => undefined); // the program may exit without reading stdin
    child.stdin.end(x.stdin);

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new PinError(`${x.label}: could not start \`${x.command}\` (${err.message})`, ExitCode.Internal));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (failure) reject(new PinError(`${x.label}: ${failure}`, ExitCode.Internal));
      else resolve({ code, signal, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") });
    });
  });
}

/** Every spelling of a temp folder path that a program might print. */
export async function pathSpellings(dir: string): Promise<string[]> {
  const all = new Set([dir]);
  for (const resolve of [realpath, promisify(realpathCb.native)]) {
    try {
      all.add(await resolve(dir));
    } catch {
      // ignore
    }
  }
  for (const p of [...all]) all.add(p.replace(/\\/g, "/"));
  return [...all].sort((a, b) => b.length - a.length); // longest first
}

/** Placeholder for the throwaway copy's path, so outputs do not change from run to run. */
export const PROJECT_PLACEHOLDER = "<project>";

export function replacePaths(text: string, spellings: string[]): string {
  return spellings.reduce((t, s) => t.split(s).join(PROJECT_PLACEHOLDER), text);
}

/** Run one case. Throws a PinError when the command cannot start, times out or floods its output. */
export async function runCliCase(surface: CliSurface, input: CliCaseInput, opts: RunCliOptions): Promise<CliRun> {
  const command = commandLine(surface, input);
  const label = `${surface.id}/${input.id}`;
  const env = { ...process.env, ...STABLE_ENV, ...opts.envVars, ...input.env };
  const exec = (cwd: string): Exec => ({
    command,
    cwd,
    env,
    stdin: input.stdin ?? "",
    timeoutMs: input.timeout_ms ?? opts.timeoutMs ?? DEFAULT_CASE_TIMEOUT_MS,
    maxOutputBytes: surface.max_output_bytes,
    label,
  });
  const started = performance.now();

  if (surface.isolation === "none") {
    const r = await execute(exec(path.resolve(opts.root, surface.cwd ?? ".")));
    return {
      command,
      durationMs: Math.round(performance.now() - started),
      output: { exit_code: r.code, signal: r.signal, stdout: r.stdout, stderr: r.stderr, files: [] },
    };
  }

  const ws = await createWorkspace(opts.root);
  try {
    const before = await snapshotTree(ws.dir);
    const r = await execute(exec(path.resolve(ws.dir, surface.cwd ?? ".")));
    const durationMs = Math.round(performance.now() - started);
    const files = await changedFiles(ws.dir, before, await snapshotTree(ws.dir));
    const spellings = await pathSpellings(ws.dir);
    const clean = (t: string) => replacePaths(t, spellings);
    return {
      command,
      durationMs,
      output: {
        exit_code: r.code,
        signal: r.signal,
        stdout: clean(r.stdout),
        stderr: clean(r.stderr),
        files: files.map((f) => (typeof f.content === "string" ? { ...f, content: clean(f.content) } : f)),
      },
    };
  } finally {
    await ws.dispose();
  }
}

/** Turn a run into the snapshot that the store writes. */
export function cliSnapshot(surface: CliSurface, input: CliCaseInput, run: CliRun, now = new Date()): CliCaseSnapshot {
  return {
    format: SNAPSHOT_FORMAT,
    kind: "cli",
    surface: surface.id,
    case: input.id,
    input,
    output: run.output,
    meta: { pin_version: PIN_VERSION, captured_at: now.toISOString(), command: run.command },
  };
}
