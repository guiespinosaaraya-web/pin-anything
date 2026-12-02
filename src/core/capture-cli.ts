/**
 * CLI capture: run one command-line case from the outside and record what it did.
 *
 * The surface's `run` is a shell command (so `npm run x`, `python -m tool` and
 * `./bin/tool` all work); case arguments are quoted and appended. Every run gets
 * a stable environment (no colors, UTC, C.UTF-8 locale) so the same program gives
 * the same output on every machine, unless pin.yaml overrides those variables.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { ExitCode, PinError } from "./errors.js";
import { SNAPSHOT_FORMAT, type CliCaseInput, type CliCaseSnapshot, type CliOutput, type CliSurface } from "./schema.js";
import { PIN_VERSION } from "./version.js";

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

function killTree(pid: number): void {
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

/** Run one case. Throws a PinError when the command cannot start or times out. */
export async function runCliCase(surface: CliSurface, input: CliCaseInput, opts: RunCliOptions): Promise<CliRun> {
  const command = commandLine(surface, input);
  const cwd = path.resolve(opts.root, surface.cwd ?? ".");
  const timeoutMs = input.timeout_ms ?? opts.timeoutMs ?? DEFAULT_CASE_TIMEOUT_MS;
  const env = { ...process.env, ...STABLE_ENV, ...opts.envVars, ...input.env };
  const started = performance.now();

  return new Promise<CliRun>((resolve, reject) => {
    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) killTree(child.pid);
    }, timeoutMs);

    child.stdout.on("data", (c: Buffer) => stdout.push(c));
    child.stderr.on("data", (c: Buffer) => stderr.push(c));
    child.stdin.on("error", () => undefined); // the program may exit without reading stdin
    child.stdin.end(input.stdin ?? "");

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new PinError(`${surface.id}/${input.id}: could not start \`${command}\` (${err.message})`, ExitCode.Internal));
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(
          new PinError(
            `${surface.id}/${input.id}: \`${command}\` did not finish within ${timeoutMs} ms. Raise timeout_ms in pin.yaml if it is just slow.`,
            ExitCode.Internal,
          ),
        );
        return;
      }
      resolve({
        command,
        durationMs: Math.round(performance.now() - started),
        output: {
          exit_code: code,
          signal: signal ?? null,
          stdout: Buffer.concat(stdout).toString("utf8"),
          stderr: Buffer.concat(stderr).toString("utf8"),
          files: [],
        },
      });
    });
  });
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
