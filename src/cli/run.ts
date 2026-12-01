import path from "node:path";
import { Command, CommanderError } from "commander";
import { loadConfig } from "../core/config.js";
import { ExitCode, PinError } from "../core/errors.js";
import { initProject } from "../core/init.js";
import { layout } from "../core/layout.js";
import { PIN_VERSION } from "../core/version.js";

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

function notYet(command: string, module: string): never {
  throw new PinError(`\`pin ${command}\` is not implemented yet (planned in ${module}).`, ExitCode.Usage);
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
    .action(async (opts: { force?: boolean }) => {
      const res = await initProject(root(), opts);
      for (const f of res.created) io.out(`created ${path.relative(io.cwd, f) || f}`);
      for (const f of res.skipped) io.out(`kept    ${path.relative(io.cwd, f) || f} (already exists, use --force to overwrite)`);
      io.out("Next: describe your commands or endpoints in pin.yaml, then run `pin capture`.");
    });

  program
    .command("capture")
    .description("run every case and store its output in .pin/")
    .argument("[surface]", "only this surface")
    .action(async () => {
      await config();
      notYet("capture", "M3/M5");
    });

  program
    .command("check")
    .description("run every case again and report what changed (exit 1 on changes)")
    .argument("[surface]", "only this surface")
    .action(async () => {
      await config();
      notYet("check", "M6");
    });

  program
    .command("accept")
    .description("accept an intentional change; a reason is required")
    .argument("<case>", "case to accept, as <surface>/<case>")
    .requiredOption("-r, --reason <text>", "why the change is intentional")
    .action(async () => {
      await config();
      notYet("accept", "M6");
    });

  try {
    await program.parseAsync(argv, { from: "user" });
    return ExitCode.Ok;
  } catch (err) {
    if (err instanceof CommanderError) {
      // --help and --version end here with exitCode 0.
      return err.exitCode === 0 ? ExitCode.Ok : ExitCode.Usage;
    }
    if (err instanceof PinError) {
      io.err(`pin: ${err.message}`);
      for (const d of err.details) io.err(`  - ${d}`);
      return err.exitCode;
    }
    io.err(`pin: internal error: ${(err as Error).stack ?? String(err)}`);
    return ExitCode.Internal;
  }
}
