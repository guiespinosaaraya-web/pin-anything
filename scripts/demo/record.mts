/**
 * Record the README demo: run the real commands on a copy of examples/node-api
 * and save what they print to docs/demo/cast.json. `render.py` turns that into
 * docs/demo/demo.gif. Nothing in the cast is typed by hand except the comments.
 *
 *   npm run build && npx tsx scripts/demo/record.mts && python3 scripts/demo/render.py
 */
import { execFileSync, spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const repo = path.resolve(import.meta.dirname, "../..");
const pinBin = path.join(repo, "dist/cli/main.js");
const dir = await mkdtemp(path.join(tmpdir(), "pin-demo-"));

type Step = { comment: string } | { command: string; output: string; exit: number };
const steps: Step[] = [];

const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: dir, encoding: "utf8" });
const comment = (text: string) => steps.push({ comment: text });
/** Run a command and record it as the user would type it. */
function run(shown: string, cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  const output = `${r.stdout}${r.stderr}`.replaceAll(dir, "~/shop-api").trimEnd();
  steps.push({ command: shown, output, exit: r.status ?? 1 });
}
const pin = (...args: string[]) => run(`pin ${args.join(" ")}`, process.execPath, [pinBin, ...args]);

try {
  // A copy of the example without its pin.yaml and snapshots: start from zero.
  await cp(path.join(repo, "examples/node-api"), dir, {
    recursive: true,
    filter: (src) => !/[\\/](pin\.yaml|\.pin|README\.md)$/.test(src),
  });
  sh("git", ["init", "-q"]);
  sh("git", ["-c", "user.name=demo", "-c", "user.email=demo@example.com", "add", "."]);
  sh("git", ["-c", "user.name=demo", "-c", "user.email=demo@example.com", "commit", "-qm", "shop api"]);

  comment("# 1. Find the endpoints and freeze what they answer today");
  pin("discover", "--write");
  // The demo skips the review step on screen, but uses the reviewed cases.
  await writeFile(path.join(dir, "pin.yaml"), await readFile(path.join(repo, "examples/node-api/pin.yaml"), "utf8"));
  comment("# (reviewed pin.yaml: real ids, order bodies, error cases)");
  pin("capture");

  comment("# 2. An agent \"simplifies\" the order total");
  const server = path.join(dir, "server.mjs");
  const before = await readFile(server, "utf8");
  const after = before.replace("    total: priceWithTax(subtotal),", "    total: lines.reduce((sum, l) => sum + priceWithTax(l.price), 0),");
  if (after === before) throw new Error("demo edit did not apply: update record.mts");
  await writeFile(server, after);
  run("git diff -U0", "git", ["--no-pager", "diff", "--no-color", "-U0"]);
  // Keep the hunk only: the file headers add nothing on screen.
  const diff = steps.at(-1) as { output: string };
  diff.output = diff.output
    .split("\n")
    .filter((l) => !/^(diff --git|index |--- |\+\+\+ )/.test(l))
    .join("\n");

  comment("# 3. Check before calling it done");
  pin("check");

  await writeFile(
    path.join(repo, "docs/demo/cast.json"),
    `${JSON.stringify({ title: "pin-anything", steps }, null, 2)}\n`,
  );
  console.log(`recorded ${steps.length} steps to docs/demo/cast.json`);
} finally {
  await rm(dir, { recursive: true, force: true });
}
