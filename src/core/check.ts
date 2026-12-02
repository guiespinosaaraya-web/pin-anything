/**
 * `pin check` and `pin accept`.
 *
 * check runs every case once, normalizes the new output with the same rules (and
 * the volatile masks learned at capture time), and compares it with the stored
 * snapshot. Changed outputs are kept in `.pin/tmp/pending/` so `accept` stores
 * exactly what was reviewed, never a fresh run that might differ.
 */
import { runSurface } from "./capture.js";
import { diffCase, type CaseDiff } from "./diff.js";
import { ExitCode, PinError } from "./errors.js";
import { pendingLayout, type Layout } from "./layout.js";
import { normalizeSnapshot, resolveRules, rulesFor, withVolatile } from "./normalize.js";
import type { Config } from "./schema.js";
import { appendHistory, deleteCase, gcBlobs, listCases, readCase, writeCase, type CaseKey } from "./store.js";

export type CheckResult =
  | { surface: string; case: string; status: "unchanged" }
  | { surface: string; case: string; status: "changed"; diff: CaseDiff }
  | { surface: string; case: string; status: "missing" }
  | { surface: string; case: string; status: "failed"; error: string };

export interface CheckReport {
  results: CheckResult[];
  /** Stored cases that pin.yaml no longer lists. */
  orphans: CaseKey[];
}

export interface CheckOptions {
  surface?: string;
  onResult?: (r: CheckResult) => void;
}

export async function checkProject(config: Config, l: Layout, opts: CheckOptions = {}): Promise<CheckReport> {
  const surfaces = opts.surface ? config.surfaces.filter((s) => s.id === opts.surface) : config.surfaces;
  if (opts.surface && surfaces.length === 0) {
    const known = config.surfaces.map((s) => s.id).join(", ") || "none";
    throw new PinError(`no surface '${opts.surface}' in pin.yaml (known: ${known})`, ExitCode.Usage);
  }
  const pending = pendingLayout(l);
  const results: CheckResult[] = [];
  const report = (r: CheckResult) => {
    results.push(r);
    opts.onResult?.(r);
  };

  for (const surface of surfaces) {
    const stored = new Map<string, Awaited<ReturnType<typeof readCase>>>();
    for (const c of surface.cases) stored.set(c.id, await readCase(l, { surface: surface.id, case: c.id }));
    // Only run what has something to compare against.
    const toRun = { ...surface, cases: surface.cases.filter((c) => stored.get(c.id)) } as typeof surface;
    const runs = toRun.cases.length > 0 ? await runSurface(toRun, config, l, 1) : new Map();
    const base = rulesFor(config, surface);

    for (const c of surface.cases) {
      const id = { surface: surface.id, case: c.id };
      const before = stored.get(c.id);
      if (!before) {
        report({ ...id, status: "missing" });
        continue;
      }
      const r = runs.get(c.id);
      if (!r || "error" in r) {
        report({ ...id, status: "failed", error: r && "error" in r ? r.error : "not run" });
        continue;
      }
      const rules = withVolatile(base, before.volatile);
      // Re-normalize the stored side too, so a rule added to pin.yaml applies without recapturing.
      const oldSide = normalizeSnapshot(before, rules);
      const newSide = normalizeSnapshot(r.runs[0]!, rules);
      if (before.volatile) newSide.volatile = before.volatile;
      const diff = diffCase(oldSide, newSide);
      if (diff.changes.length === 0) {
        await deleteCase(pending, id);
        report({ ...id, status: "unchanged" });
      } else {
        await writeCase(pending, newSide);
        report({ ...id, status: "changed", diff });
      }
    }
  }

  const listed = new Set(config.surfaces.flatMap((s) => s.cases.map((c) => `${s.id}/${c.id}`)));
  const orphans = (await listCases(l)).filter((k) => !listed.has(`${k.surface}/${k.case}`));
  return { results, orphans };
}

/** Parse `surface/case`, or `surface/*` for every pending case of a surface. */
export async function resolveAcceptTargets(l: Layout, specs: string[]): Promise<CaseKey[]> {
  const pending = await listCases(pendingLayout(l));
  const out: CaseKey[] = [];
  for (const spec of specs) {
    const m = /^([^/]+)\/([^/]+)$/.exec(spec);
    if (!m) throw new PinError(`'${spec}' is not a case. Use <surface>/<case>, or <surface>/* for all its changed cases.`, ExitCode.Usage);
    const [, surface, kase] = m as unknown as [string, string, string];
    const matches = kase === "*" ? pending.filter((p) => p.surface === surface) : pending.filter((p) => p.surface === surface && p.case === kase);
    if (matches.length === 0) {
      throw new PinError(`no pending change for ${spec}. Run \`pin check\` first; only cases it reported as changed can be accepted.`, ExitCode.Usage);
    }
    for (const k of matches) if (!out.some((o) => o.surface === k.surface && o.case === k.case)) out.push(k);
  }
  return out;
}

/** Store the reviewed new output of each case and log why. */
export async function acceptCases(l: Layout, keys: CaseKey[], reason: string, by?: string, now = new Date()): Promise<void> {
  if (reason.trim() === "") throw new PinError("a reason is required: say why this change is intentional.", ExitCode.Usage);
  const pending = pendingLayout(l);
  for (const key of keys) {
    const snapshot = await readCase(pending, key);
    if (!snapshot) throw new PinError(`no pending change for ${key.surface}/${key.case}. Run \`pin check\` first.`, ExitCode.Usage);
    await writeCase(l, snapshot);
    await appendHistory(l, { at: now.toISOString(), surface: key.surface, case: key.case, reason: reason.trim(), ...(by ? { by } : {}) });
    await deleteCase(pending, key);
  }
  await gcBlobs(pending);
  await gcBlobs(l);
}

export interface PendingDiff {
  surface: string;
  case: string;
  diff: CaseDiff;
}

/**
 * The changes the last `pin check` left pending, compared with the stored
 * snapshots. Nothing is run, so this is cheap and shows exactly what `accept` would store.
 */
export async function pendingDiffs(config: Config, l: Layout, keys?: CaseKey[]): Promise<PendingDiff[]> {
  const pending = pendingLayout(l);
  const all = await listCases(pending);
  const wanted = keys ? all.filter((k) => keys.some((w) => w.surface === k.surface && w.case === k.case)) : all;
  const out: PendingDiff[] = [];
  for (const key of wanted) {
    const before = await readCase(l, key);
    const after = await readCase(pending, key);
    if (!before || !after) continue;
    const surface = config.surfaces.find((s) => s.id === key.surface);
    const base = surface ? rulesFor(config, surface) : resolveRules(config.normalize);
    const rules = withVolatile(base, before.volatile);
    out.push({ ...key, diff: diffCase(normalizeSnapshot(before, rules), normalizeSnapshot(after, rules)) });
  }
  return out;
}
