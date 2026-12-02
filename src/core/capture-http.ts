/**
 * HTTP capture: start the app, wait until it answers, call each case's endpoint
 * and record status, headers and body. Then stop the server and clean up.
 *
 * One server process serves all cases of a surface in order, like a real client
 * session. With `isolation: copy` (the default) it runs in a throwaway copy of the
 * project, so files it writes never touch the checkout.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { killTree, pathSpellings, replacePaths, STABLE_ENV } from "./capture-cli.js";
import { ExitCode, PinError } from "./errors.js";
import { SNAPSHOT_FORMAT, type HttpCaseInput, type HttpCaseSnapshot, type HttpOutput, type HttpSurface } from "./schema.js";
import { PIN_VERSION } from "./version.js";
import { createWorkspace, type Workspace } from "./workspace.js";

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const LOG_TAIL_BYTES = 4000;

/** Ask the OS for a free TCP port. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => (typeof addr === "object" && addr ? resolve(addr.port) : reject(new Error("no port"))));
    });
  });
}

export interface RunningServer {
  baseUrl: string;
  /** Last lines the server printed, for error messages. */
  logTail(): string;
  stop(): Promise<void>;
  /** Replace the throwaway folder's path with `<project>`. */
  clean(text: string): string;
}

export interface StartOptions {
  root: string;
  envVars?: Record<string, string>;
}

/** Start the surface's server and resolve once `ready.path` answers with any HTTP status. */
export async function startServer(surface: HttpSurface, opts: StartOptions): Promise<RunningServer> {
  const port = surface.base_url.includes("{port}") || surface.start.includes("{port}") ? await freePort() : undefined;
  const baseUrl = surface.base_url.replace("{port}", String(port)).replace(/\/$/, "");
  const ws: Workspace | undefined = surface.isolation === "copy" ? await createWorkspace(opts.root) : undefined;
  const root = ws?.dir ?? opts.root;
  const spellings = ws ? await pathSpellings(ws.dir) : [];

  const env = { ...process.env, ...STABLE_ENV, ...opts.envVars, ...(port === undefined ? {} : { PORT: String(port) }) };
  // `{port}` in the start command works on every shell, unlike $PORT or %PORT%.
  const command = surface.start.replaceAll("{port}", String(port));
  const child: ChildProcess = spawn(command, {
    cwd: path.resolve(root, surface.cwd ?? "."),
    env,
    shell: true,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  const keep = (c: Buffer) => {
    log = (log + c.toString("utf8")).slice(-LOG_TAIL_BYTES);
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  let exited: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  const exitedPromise = new Promise<void>((resolve) => {
    child.on("exit", (code, signal) => {
      exited = { code, signal };
      resolve();
    });
    child.on("error", (err) => {
      log += `\n${err.message}`;
      exited = { code: null, signal: null };
      resolve();
    });
  });

  const clean = (t: string) => replacePaths(t, spellings);
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (!exited && child.pid !== undefined) {
      killTree(child.pid);
      await Promise.race([exitedPromise, new Promise((r) => setTimeout(r, 5000))]);
    }
    await ws?.dispose();
  };
  const server: RunningServer = { baseUrl, logTail: () => clean(log).trim(), stop, clean };

  const deadline = Date.now() + surface.ready.timeout_ms;
  const readyUrl = baseUrl + surface.ready.path;
  for (;;) {
    if (exited) {
      await stop();
      throw new PinError(
        `${surface.id}: \`${surface.start}\` exited (code ${exited.code ?? exited.signal}) before answering ${readyUrl}.${tailMessage(server)}`,
        ExitCode.Internal,
      );
    }
    try {
      const res = await fetch(readyUrl, { signal: AbortSignal.timeout(2000), redirect: "manual" });
      await res.arrayBuffer();
      return server;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) {
      await stop();
      throw new PinError(
        `${surface.id}: ${readyUrl} did not answer within ${surface.ready.timeout_ms} ms. Check base_url and ready.path, or raise ready.timeout_ms.${tailMessage(server)}`,
        ExitCode.Internal,
      );
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

function tailMessage(s: RunningServer): string {
  const tail = s.logTail();
  return tail ? `\nLast server output:\n${tail.split("\n").slice(-15).join("\n")}` : "";
}

function requestBody(input: HttpCaseInput): { body?: string; contentType?: string } {
  if (input.body === undefined) return {};
  if (typeof input.body === "string") return { body: input.body };
  return { body: JSON.stringify(input.body), contentType: "application/json" };
}

/** Parse JSON bodies; keep everything else as text. */
function parseBody(text: string, contentType: string | null): unknown {
  if (contentType && /\bjson\b/i.test(contentType) && text.trim() !== "") {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
}

export interface HttpRun {
  command: string;
  output: HttpOutput;
  durationMs: number;
}

/** Call one case's endpoint on a running server. */
export async function runHttpCase(surface: HttpSurface, input: HttpCaseInput, server: RunningServer, timeoutMs?: number): Promise<HttpRun> {
  const url = server.baseUrl + input.path;
  const command = `${input.method} ${surface.base_url.replace(/\/$/, "")}${input.path}`;
  const label = `${surface.id}/${input.id}`;
  const { body, contentType } = requestBody(input);
  const headers: Record<string, string> = { ...(contentType ? { "content-type": contentType } : {}), ...input.headers };
  const limit = input.timeout_ms ?? timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const started = performance.now();
  let res: Response;
  try {
    res = await fetch(url, { method: input.method, headers, body, redirect: "manual", signal: AbortSignal.timeout(limit) });
  } catch (err) {
    const why = (err as Error).name === "TimeoutError" ? `no response within ${limit} ms` : (err as Error).message;
    throw new PinError(`${label}: ${input.method} ${url} failed (${why}).${tailMessage(server)}`, ExitCode.Internal);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > surface.max_output_bytes) {
    throw new PinError(`${label}: response body is ${buf.length} bytes, over max_output_bytes (${surface.max_output_bytes}).`, ExitCode.Internal);
  }
  const responseHeaders: Record<string, string> = {};
  res.headers.forEach((value, name) => {
    responseHeaders[name.toLowerCase()] = server.clean(value);
  });
  const text = server.clean(buf.toString("utf8"));
  return {
    command,
    durationMs: Math.round(performance.now() - started),
    output: { status: res.status, headers: responseHeaders, body: parseBody(text, res.headers.get("content-type")) },
  };
}

export function httpSnapshot(surface: HttpSurface, input: HttpCaseInput, run: HttpRun, now = new Date()): HttpCaseSnapshot {
  return {
    format: SNAPSHOT_FORMAT,
    kind: "http",
    surface: surface.id,
    case: input.id,
    input,
    output: run.output,
    meta: { pin_version: PIN_VERSION, captured_at: now.toISOString(), command: run.command },
  };
}
