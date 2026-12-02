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
  for (const r of changed) {
    let text = formatCaseDiff(r.diff).split("\n").slice(1).map((l) => l.replace(/^ {2}/, "")).join("\n");
    if (text.length > MAX_MARKDOWN / 2) text = `${text.slice(0, MAX_MARKDOWN / 2).replace(/\n[^\n]*$/, "")}\n… (cut)`;
    const count = r.diff.changes.length;
    sections.push(`\n<details open><summary><code>${r.surface}/${r.case}</code>: ${count} change${count === 1 ? "" : "s"}</summary>\n\n\`\`\`diff\n${text.replaceAll("```", "ʼʼʼ")}\n\`\`\`\n</details>\n`);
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
