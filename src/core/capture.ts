import { ExitCode, PinError } from "./errors.js";
import { cliSnapshot, runCliCase } from "./capture-cli.js";
import type { Layout } from "./layout.js";
import type { CaseSnapshot, Config } from "./schema.js";
import { normalizeSnapshot, rulesFor, withVolatile } from "./normalize.js";
import { detectVolatility } from "./volatile.js";
import { writeCase } from "./store.js";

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

/** Run every case in pin.yaml (or one surface) and store what came out. */
export async function captureProject(config: Config, l: Layout, opts: CaptureOptions = {}): Promise<CaseResult[]> {
  const surfaces = opts.surface ? config.surfaces.filter((s) => s.id === opts.surface) : config.surfaces;
  if (opts.surface && surfaces.length === 0) {
    const known = config.surfaces.map((s) => s.id).join(", ") || "none";
    throw new PinError(`no surface '${opts.surface}' in pin.yaml (known: ${known})`, ExitCode.Usage);
  }
  const results: CaseResult[] = [];
  const report = (r: CaseResult) => {
    results.push(r);
    opts.onResult?.(r);
  };
  for (const surface of surfaces) {
    if (surface.kind === "http") {
      for (const input of surface.cases) {
        report({ surface: surface.id, case: input.id, status: "skipped", reason: "HTTP capture is not implemented yet" });
      }
      continue;
    }
    for (const input of surface.cases) {
      const id = { surface: surface.id, case: input.id };
      try {
        const rules = rulesFor(config, surface);
        const raw: CaseSnapshot[] = [];
        let durationMs = 0;
        for (let i = 0; i < Math.max(1, opts.runs ?? 2); i++) {
          const run = await runCliCase(surface, input, { root: l.root, envVars: config.environment.vars });
          durationMs += run.durationMs;
          raw.push(cliSnapshot(surface, input, run));
        }
        const { volatile, unstable } = detectVolatility(raw.map((r) => normalizeSnapshot(r, rules)));
        const hasVolatile = volatile.mask.length + volatile.replace.length > 0;
        const snapshot = normalizeSnapshot(raw[0]!, withVolatile(rules, volatile));
        if (hasVolatile) snapshot.volatile = volatile;
        const file = await writeCase(l, snapshot);
        report({
          ...id,
          status: "captured",
          file,
          durationMs,
          volatile: volatile.mask.length + volatile.replace.length,
          unstable,
        });
      } catch (err) {
        if (!(err instanceof PinError)) throw err;
        report({ ...id, status: "failed", error: err.message });
      }
    }
  }
  return results;
}
