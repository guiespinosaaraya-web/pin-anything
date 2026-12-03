import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Command, CommanderError } from "commander";
import { captureProject } from "../core/capture.js";
import { acceptCases, checkProject, resolveAcceptTargets, type CheckResult } from "../core/check.js";
import { loadConfig, parseConfig } from "../core/config.js";
import { discoverProject, inventoryToYaml, mergeIntoConfig } from "../core/discover.js";
import { ExitCode, PinError } from "../core/errors.js";
import { initProject } from "../core/init.js";
import { writeAgentsBlock } from "../core/agents.js";
import { layout } from "../core/layout.js";
import { checkReportToJson, checkSummary, countStatus, formatChangedCases, formatCheckMarkdown, formatCheckResult } from "../core/report.js";
import { PIN_VERSION } from "../core/version.js";
import { serveStdio } from "../mcp/server.js";

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd: string;
}

const defaultIo: Io = {
  out: (l) => process.stdout.write(`${l}\n`),
  err: (l) => process.stderr.write(`${l}\n`),
  cwd: process.cwd(),
};

/** Ends a command with an exit code after it has already printed everything. */
class SilentExit extends Error {
  constructor(readonly exitCode: number) {
    super(`exit ${exitCode}`);
  }
}

/** Runs the CLI and returns the exit code instead of exiting, so it is testable. */
export async function run(argv: string[], io: Io = defaultIo): Promise<number> {
  const program = new Command()
    .name("pin")
    .description("Freeze what your app does today, then catch what a change breaks.")
    .version(PIN_VERSION, "-v, --version")
    .option("-C, --dir <path>", "project root (where pin.yaml lives)", ".")
    .exitOverride()
    .configureOutput({ writeOut: (s) => io.out(s.trimEnd()), writeErr: (s) => io.err(s.trimEnd()) });

  const root = () => path.resolve(io.cwd, program.opts<{ dir: string }>().dir);
  const config = async () => loadConfig(layout(root()).config);

  program
    .command("init")
    .description("create pin.yaml and the .pin/ folder")
    .option("-f, --force", "overwrite existing files")
    .option("--agents", "also add pin-anything instructions to AGENTS.md (read by Codex, Cursor, OpenCode and others)")
    .action(async (opts: { force?: boolean; agents?: boolean }) => {
      const res = await initProject(root(), opts);
      for (const f of res.created) io.out(`created ${path.relative(io.cwd, f) || f}`);
      for (const f of res.skipped) io.out(`kept    ${path.relative(io.cwd, f) || f} (already exists, use --force to overwrite)`);
      if (opts.agents) {
        const a = await writeAgentsBlock(root());
        io.out(`${a.action.padEnd(7)} ${path.relative(io.cwd, a.file) || a.file} (pin-anything instructions for coding agents)`);
      }
      io.out("Next: describe your commands or endpoints in pin.yaml, then run `pin capture`.");
    });

  program
    .command("discover")
    .description("look at the repository and propose surfaces and cases for pin.yaml")
    .option("-w, --write", "add the proposals to pin.yaml (creating it if needed), keeping what is there")
    .option("--json", "print the proposals as JSON")
    .action(async (opts: { write?: boolean; json?: boolean }) => {
      const l = layout(root());
      const inv = await discoverProject(l.root);
      if (opts.json) {
        io.out(JSON.stringify(inv, null, 2));
        return;
      }
      if (!opts.write) {
        io.out(inventoryToYaml(inv).trimEnd());
        io.out("");
        io.out("Review these, then run `pin discover --write` to add them to pin.yaml.");
        return;
      }
      await initProject(l.root);
      const before = await readFile(l.config, "utf8");
      const { text, added } = mergeIntoConfig(before, inv.surfaces);
      // Validate before writing, so --write can never leave a broken pin.yaml behind.
      parseConfig(text, l.config);
      await writeFile(l.config, text, "utf8");
      io.out(added.length > 0 ? `added to pin.yaml: ${added.join(", ")}` : "pin.yaml already has every proposed surface.");
      for (const n of inv.notes) io.out(`note: ${n}`);
      if (added.length > 0) io.out("Next: review pin.yaml, then run `pin capture`.");
    });

  program
    .command("capture")
    .description("run every case and store its output in .pin/")
    .argument("[surface]", "only this surface")
    .option("--runs <n>", "run each case n times to find values that change on their own", "2")
    .action(async (surface: string | undefined, opts: { runs: string }) => {
      const runs = Number(opts.runs);
      if (!Number.isInteger(runs) || runs < 1) throw new PinError("--runs must be a whole number of at least 1", ExitCode.Usage);
      const l = layout(root());
      const results = await captureProject(await config(), l, {
        surface,
        runs,
        onResult: (r) => {
          const name = `${r.surface}/${r.case}`;
          if (r.status === "captured") {
            const extra = r.volatile > 0 ? `, ${r.volatile} volatile value${r.volatile === 1 ? "" : "s"} masked` : "";
            io.out(`captured ${name} (${r.durationMs} ms${extra})`);
            for (const u of r.unstable) io.err(`  warning: changes on its own between runs: ${u}`);
          }
          else if (r.status === "skipped") io.out(`skipped  ${name}: ${r.reason}`);
          else io.err(`failed   ${name}: ${r.error}`);
        },
      });
      const count = (s: string) => results.filter((r) => r.status === s).length;
      if (results.length === 0) io.out("Nothing to capture yet: add surfaces and cases to pin.yaml.");
      else io.out(`${count("captured")} captured, ${count("skipped")} skipped, ${count("failed")} failed.`);
      if (count("failed") > 0) throw new PinError("some cases could not be captured", ExitCode.Internal);
    });

  program
    .command("check")
    .description("run every case again and report what changed (exit 1 on changes)")
    .argument("[surface]", "only this surface")
    .option("--json", "print a machine-readable report")
    .option("--markdown <file>", "also write the report as Markdown (for a pull request comment or CI summary)")
    .action(async (surface: string | undefined, opts: { json?: boolean; markdown?: string }) => {
      const l = layout(root());
      const report = await checkProject(await config(), l, {
        surface,
        onResult: opts.json
          ? undefined
          : (r) => {
              // Changed cases are printed together at the end, so changes they share are shown once.
              if (r.status === "changed") return;
              const line = formatCheckResult(r);
              (line.stream === "err" ? io.err : io.out)(line.text);
            },
      });
      if (!opts.json) for (const text of formatChangedCases(report.results.flatMap((r) => (r.status === "changed" ? [r.diff] : [])))) io.out(text);
      const count = (s: CheckResult["status"]) => countStatus(report, s);
      if (opts.markdown) await writeFile(path.resolve(io.cwd, opts.markdown), formatCheckMarkdown(report), "utf8");
      if (opts.json) io.out(JSON.stringify(checkReportToJson(report), null, 2));
      else for (const line of checkSummary(report)) io.out(line);
      if (count("failed") > 0) throw new SilentExit(ExitCode.Internal);
      if (count("changed") + count("missing") > 0) throw new SilentExit(ExitCode.Changed);
    });

  program
    .command("accept")
    .description("accept intentional changes found by `pin check`; a reason is required")
    .argument("<cases...>", "cases to accept, as <surface>/<case> or <surface>/*")
    .requiredOption("-r, --reason <text>", "why the change is intentional")
    .option("--by <name>", "who accepted it (recorded in .pin/history.jsonl)")
    .action(async (specs: string[], opts: { reason: string; by?: string }) => {
      await config();
      const l = layout(root());
      const keys = await resolveAcceptTargets(l, specs);
      await acceptCases(l, keys, opts.reason, opts.by);
      for (const k of keys) io.out(`accepted ${k.surface}/${k.case}`);
    });

  program
    .command("mcp")
    .description("serve pin_check, pin_diff and pin_accept to coding agents over MCP (stdio)")
    .action(async () => {
      await serveStdio(root());
    });

  try {
    await program.parseAsync(argv, { from: "user" });
    return ExitCode.Ok;
  } catch (err) {
    if (err instanceof CommanderError) {
      // --help and --version end here with exitCode 0.
      return err.exitCode === 0 ? ExitCode.Ok : ExitCode.Usage;
    }
    if (err instanceof SilentExit) return err.exitCode;
    if (err instanceof PinError) {
      io.err(`pin: ${err.message}`);
      for (const d of err.details) io.err(`  - ${d}`);
      return err.exitCode;
    }
    io.err(`pin: internal error: ${(err as Error).stack ?? String(err)}`);
    return ExitCode.Internal;
  }
}
