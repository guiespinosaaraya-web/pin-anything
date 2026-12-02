import { cliSnapshot, runCliCase } from "./capture-cli.js";
import { httpSnapshot, runHttpCase, startServer } from "./capture-http.js";
import { ExitCode, PinError } from "./errors.js";
import { pendingLayout, type Layout } from "./layout.js";
import { normalizeSnapshot, rulesFor, withVolatile, type Rules } from "./normalize.js";
import type { CaseSnapshot, CliSurface, Config, HttpSurface, Surface } from "./schema.js";
import { deleteCase, writeCase } from "./store.js";
import { detectVolatility } from "./volatile.js";

export type CaseResult =
  | {
      surface: string;
      case: string;
      status: "captured";
      file: string;
      durationMs: number;
      /** Values masked because they changed between identical runs. */
      volatile: number;
      /** Changes between identical runs that could not be masked: the snapshot may be flaky. */
      unstable: string[];
    }
  | { surface: string; case: string; status: "failed"; error: string }
  | { surface: string; case: string; status: "skipped"; reason: string };

export interface CaptureOptions {
  /** Only capture this surface. */
  surface?: string;
  /** How many times to run each case to detect volatile values (default 2; 1 disables detection). */
  runs?: number;
  onResult?: (r: CaseResult) => void;
}

/** Raw (not yet normalized) runs of each case of a surface, or why the case failed. */
export type Runs = Map<string, { runs: CaseSnapshot[]; durationMs: number } | { error: string }>;

async function runCli(surface: CliSurface, config: Config, l: Layout, passes: number): Promise<Runs> {
  const out: Runs = new Map();
  for (const input of surface.cases) {
    try {
      const runs: CaseSnapshot[] = [];
      let durationMs = 0;
      for (let i = 0; i < passes; i++) {
        const r = await runCliCase(surface, input, { root: l.root, envVars: config.environment.vars });
        durationMs += r.durationMs;
        runs.push(cliSnapshot(surface, input, r));
      }
      out.set(input.id, { runs, durationMs });
    } catch (err) {
      if (!(err instanceof PinError)) throw err;
      out.set(input.id, { error: err.message });
    }
  }
  return out;
}

/**
 * Each pass starts a fresh server and runs every case in order, so a second pass
 * sees the same starting state as the first and only true noise differs.
 */
async function runHttp(surface: HttpSurface, config: Config, l: Layout, passes: number): Promise<Runs> {
  const out: Runs = new Map();
  const acc = new Map(surface.cases.map((c) => [c.id, { runs: [] as CaseSnapshot[], durationMs: 0 }]));
  for (let pass = 0; pass < passes; pass++) {
    let server;
    try {
      server = await startServer(surface, { root: l.root, envVars: config.environment.vars });
    } catch (err) {
      if (!(err instanceof PinError)) throw err;
      for (const c of surface.cases) if (!out.has(c.id)) out.set(c.id, { error: err.message });
      return out;
    }
    try {
      for (const input of surface.cases) {
        if (out.has(input.id)) continue; // already failed in an earlier pass
        try {
          const r = await runHttpCase(surface, input, server);
          const a = acc.get(input.id)!;
          a.durationMs += r.durationMs;
          a.runs.push(httpSnapshot(surface, input, r));
        } catch (err) {
          if (!(err instanceof PinError)) throw err;
          out.set(input.id, { error: err.message });
        }
      }
    } finally {
      await server.stop();
    }
  }
  for (const [id, a] of acc) if (!out.has(id)) out.set(id, a);
  return out;
}

export function runSurface(surface: Surface, config: Config, l: Layout, passes: number): Promise<Runs> {
  return surface.kind === "cli" ? runCli(surface, config, l, passes) : runHttp(surface, config, l, passes);
}

/** Normalize the runs, learn what is volatile, and store the first run with masks applied. */
async function storeCase(l: Layout, rules: Rules, raw: CaseSnapshot[]) {
  const { volatile, unstable } = detectVolatility(raw.map((r) => normalizeSnapshot(r, rules)));
  const count = volatile.mask.length + volatile.replace.length;
  const snapshot = normalizeSnapshot(raw[0]!, withVolatile(rules, volatile));
  if (count > 0) snapshot.volatile = volatile;
  const file = await writeCase(l, snapshot);
  await deleteCase(pendingLayout(l), { surface: snapshot.surface, case: snapshot.case }); // a fresh capture supersedes it
  return { file, volatile: count, unstable };
}

/** Run every case in pin.yaml (or one surface) and store what came out. */
export async function captureProject(config: Config, l: Layout, opts: CaptureOptions = {}): Promise<CaseResult[]> {
  const surfaces = opts.surface ? config.surfaces.filter((s) => s.id === opts.surface) : config.surfaces;
  if (opts.surface && surfaces.length === 0) {
    const known = config.surfaces.map((s) => s.id).join(", ") || "none";
    throw new PinError(`no surface '${opts.surface}' in pin.yaml (known: ${known})`, ExitCode.Usage);
  }
  const passes = Math.max(1, opts.runs ?? 2);
  const results: CaseResult[] = [];
  const report = (r: CaseResult) => {
    results.push(r);
    opts.onResult?.(r);
  };
  for (const surface of surfaces) {
    const rules = rulesFor(config, surface);
    const runs = await runSurface(surface, config, l, passes);
    for (const input of surface.cases) {
      const id = { surface: surface.id, case: input.id };
      const r = runs.get(input.id)!;
      if ("error" in r) {
        report({ ...id, status: "failed", error: r.error });
        continue;
      }
      const stored = await storeCase(l, rules, r.runs);
      report({ ...id, status: "captured", durationMs: r.durationMs, ...stored });
    }
  }
  return results;
}
