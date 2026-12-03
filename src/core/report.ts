/**
 * Text and JSON forms of a `pin check` report, shared by the CLI and the MCP server
 * so people and agents read the same thing.
 */
import type { CheckReport, CheckResult } from "./check.js";
import { caseDiffToJson, formatCaseDiff, formatChange, type CaseDiff } from "./diff.js";

/** One result as the CLI prints it. Failures go to stderr. */
export function formatCheckResult(r: CheckResult): { stream: "out" | "err"; text: string } {
  const name = `${r.surface}/${r.case}`;
  if (r.status === "unchanged") return { stream: "out", text: `ok       ${name}` };
  if (r.status === "missing") return { stream: "out", text: `missing  ${name}: not captured yet, run \`pin capture\`` };
  if (r.status === "failed") return { stream: "err", text: `failed   ${name}: ${r.error}` };
  return { stream: "out", text: formatCaseDiff(r.diff).replace(/^/, "changed  ") };
}

/**
 * Changes that every changed case has, when at least two cases changed. An upgrade
 * often changes the same headers on every endpoint; they are shown once.
 */
export function sharedChanges(diffs: CaseDiff[]): string[] {
  if (diffs.length < 2) return [];
  const [first, ...rest] = diffs.map((d) => d.changes.map(formatChange));
  const others = rest.map((lines) => new Set(lines));
  return first!.filter((line) => others.every((set) => set.has(line)));
}

const indent = (line: string) => `  ${line.replaceAll("\n", "\n  ")}`;

/** The changed cases as text, with the changes they all share listed once, first. */
export function formatChangedCases(diffs: CaseDiff[]): string[] {
  const shared = sharedChanges(diffs);
  if (shared.length === 0) return diffs.map((d) => `changed  ${formatCaseDiff(d)}`);
  const skip = new Set(shared);
  const out = [`changed  all ${diffs.length} changed cases: ${shared.length} shared change${shared.length === 1 ? "" : "s"}`, ...shared.map(indent)];
  for (const d of diffs) {
    const own = d.changes.map(formatChange).filter((line) => !skip.has(line));
    const n = d.changes.length;
    out.push([`changed  ${d.surface}/${d.case}: ${n} change${n === 1 ? "" : "s"} (${shared.length} shared)`, ...own.map(indent)].join("\n"));
  }
  return out;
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

const changedDiffs = (report: CheckReport) => report.results.flatMap((r) => (r.status === "changed" ? [r.diff] : []));

/** The whole report as text: other results first, then the changed cases, then the summary. */
export function formatCheckReport(report: CheckReport): string {
  return [
    ...report.results.filter((r) => r.status !== "changed").map((r) => formatCheckResult(r).text),
    ...formatChangedCases(changedDiffs(report)),
    ...checkSummary(report),
  ].join("\n");
}

export function checkReportToJson(report: CheckReport): { ok: boolean; results: unknown[]; orphans: string[] } {
  return {
    ok: checkOk(report),
    results: report.results.map((r) => (r.status === "changed" ? { ...r, diff: caseDiffToJson(r.diff) } : r)),
    orphans: report.orphans.map((o) => `${o.surface}/${o.case}`),
  };
}

const MAX_MARKDOWN = 60_000; // GitHub comments hold 65,536 characters.

/**
 * The report as Markdown, for a pull request comment or a CI job summary.
 * `marker` is an HTML comment that lets a bot find and update its own comment.
 */
export function formatCheckMarkdown(report: CheckReport, opts: { marker?: string; title?: string } = {}): string {
  const n = (s: CheckResult["status"]) => countStatus(report, s);
  const ok = checkOk(report);
  const changed = report.results.filter((r) => r.status === "changed");
  const title = opts.title ? ` (${opts.title})` : "";
  const lines: string[] = [];
  if (opts.marker) lines.push(`<!-- ${opts.marker} -->`);
  lines.push(
    ok
      ? `### ✅ pin-anything${title}: behavior unchanged`
      : `### ⚠️ pin-anything${title}: ${[
          n("changed") && `${n("changed")} changed`,
          n("missing") && `${n("missing")} not captured`,
          n("failed") && `${n("failed")} could not run`,
        ]
          .filter(Boolean)
          .join(", ")}`,
  );
  lines.push("", `${n("unchanged")} unchanged · ${n("changed")} changed · ${n("missing")} missing · ${n("failed")} failed`);

  const sections: string[] = [];
  const diffBlock = (summary: string, lines: string[]) => {
    let text = lines.join("\n");
    if (text.length > MAX_MARKDOWN / 2) text = `${text.slice(0, MAX_MARKDOWN / 2).replace(/\n[^\n]*$/, "")}\n… (cut)`;
    return `\n<details open><summary>${summary}</summary>\n\n\`\`\`diff\n${text.replaceAll("```", "ʼʼʼ")}\n\`\`\`\n</details>\n`;
  };
  const shared = sharedChanges(changed.map((r) => r.diff));
  const skip = new Set(shared);
  if (shared.length > 0) sections.push(diffBlock(`All ${changed.length} changed cases: ${shared.length} shared change${shared.length === 1 ? "" : "s"}`, shared));
  for (const r of changed) {
    const count = r.diff.changes.length;
    const own = r.diff.changes.map(formatChange).filter((l) => !skip.has(l));
    const summary = `<code>${r.surface}/${r.case}</code>: ${count} change${count === 1 ? "" : "s"}${shared.length > 0 ? ` (${shared.length} shared)` : ""}`;
    sections.push(own.length > 0 ? diffBlock(summary, own) : `\n${summary}, all shared\n`);
  }
  const missing = report.results.filter((r) => r.status === "missing");
  if (missing.length > 0) sections.push(`\n**Not captured yet** (run \`pin capture\`): ${missing.map((r) => `\`${r.surface}/${r.case}\``).join(", ")}\n`);
  for (const r of report.results) if (r.status === "failed") sections.push(`\n**Could not run** \`${r.surface}/${r.case}\`: ${r.error.split("\n")[0]}\n`);
  if (report.orphans.length > 0) sections.push(`\n**Stored but no longer in pin.yaml:** ${report.orphans.map((o) => `\`${o.surface}/${o.case}\``).join(", ")}\n`);
  // Whole sections only, so a cut never leaves a code block open.
  let body = "";
  for (const s of sections) {
    if (body.length + s.length > MAX_MARKDOWN) {
      body += "\n… the report is too long for a comment. Run `pin check` locally for the rest.\n";
      break;
    }
    body += s;
  }
  lines.push(body);

  if (changed.length > 0) {
    lines.push(
      "If a change is intended, accept it with a reason and commit `.pin/`:",
      "",
      "```bash",
      `npx pin-anything accept ${changed[0]!.surface}/${changed[0]!.case} --reason "<why this change is intended>"`,
      "```",
    );
  }
  return `${lines.join("\n").trim()}\n`;
}
