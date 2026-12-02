/**
 * Text and JSON forms of a `pin check` report, shared by the CLI and the MCP server
 * so people and agents read the same thing.
 */
import type { CheckReport, CheckResult } from "./check.js";
import { caseDiffToJson, formatCaseDiff } from "./diff.js";

/** One result as the CLI prints it. Failures go to stderr. */
export function formatCheckResult(r: CheckResult): { stream: "out" | "err"; text: string } {
  const name = `${r.surface}/${r.case}`;
  if (r.status === "unchanged") return { stream: "out", text: `ok       ${name}` };
  if (r.status === "missing") return { stream: "out", text: `missing  ${name}: not captured yet, run \`pin capture\`` };
  if (r.status === "failed") return { stream: "err", text: `failed   ${name}: ${r.error}` };
  return { stream: "out", text: formatCaseDiff(r.diff).replace(/^/, "changed  ") };
}

export function countStatus(report: CheckReport, status: CheckResult["status"]): number {
  return report.results.filter((r) => r.status === status).length;
}

/** Did behavior stay the same, with every case captured and runnable? */
export function checkOk(report: CheckReport): boolean {
  return countStatus(report, "changed") + countStatus(report, "missing") + countStatus(report, "failed") === 0;
}

/** Lines printed after the results: orphans, totals, and how to accept. */
export function checkSummary(report: CheckReport): string[] {
  const n = (s: CheckResult["status"]) => countStatus(report, s);
  const lines = report.orphans.map((o) => `orphan   ${o.surface}/${o.case}: stored but no longer in pin.yaml`);
  lines.push(`${n("unchanged")} unchanged, ${n("changed")} changed, ${n("missing")} missing, ${n("failed")} failed.`);
  const changed = report.results.find((r) => r.status === "changed");
  if (changed) {
    lines.push("If a change is intended, accept it with a reason:");
    lines.push(`  pin accept ${changed.surface}/${changed.case} --reason "<why this change is intended>"`);
  }
  return lines;
}

/** The whole report as text, results first. */
export function formatCheckReport(report: CheckReport): string {
  return [...report.results.map((r) => formatCheckResult(r).text), ...checkSummary(report)].join("\n");
}

export function checkReportToJson(report: CheckReport): { ok: boolean; results: unknown[]; orphans: string[] } {
  return {
    ok: checkOk(report),
    results: report.results.map((r) => (r.status === "changed" ? { ...r, diff: caseDiffToJson(r.diff) } : r)),
    orphans: report.orphans.map((o) => `${o.surface}/${o.case}`),
  };
}
