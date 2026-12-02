import { ExitCode, PinError } from "./errors.js";
import { cliSnapshot, runCliCase } from "./capture-cli.js";
import type { Layout } from "./layout.js";
import type { Config } from "./schema.js";
import { normalizeSnapshot, rulesFor } from "./normalize.js";
import { writeCase } from "./store.js";

export type CaseResult =
  | { surface: string; case: string; status: "captured"; file: string; durationMs: number }
  | { surface: string; case: string; status: "failed"; error: string }
  | { surface: string; case: string; status: "skipped"; reason: string };

export interface CaptureOptions {
  /** Only capture this surface. */
  surface?: string;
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
        const run = await runCliCase(surface, input, { root: l.root, envVars: config.environment.vars });
        const file = await writeCase(l, normalizeSnapshot(cliSnapshot(surface, input, run), rulesFor(config, surface)));
        report({ ...id, status: "captured", file, durationMs: run.durationMs });
      } catch (err) {
        if (!(err instanceof PinError)) throw err;
        report({ ...id, status: "failed", error: err.message });
      }
    }
  }
  return results;
}
