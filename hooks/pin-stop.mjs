#!/usr/bin/env node
/**
 * Claude Code Stop hook: before Claude says it is done, run `pin check` in a
 * project that has pin.yaml. If behavior changed, Claude is sent back with the
 * diff (exit 2), so it fixes the change or asks the user whether it is intended.
 *
 * Cheap when there is nothing to do:
 * - no pin.yaml in the folder or above it: exits at once;
 * - Claude is already continuing because of this hook: lets it stop, so it never loops;
 * - the git tree is exactly as it was at the last passing check: skips the run.
 *
 * Settings (environment variables):
 * - PIN_ANYTHING_HOOK=off disables the hook.
 * - PIN_ANYTHING_BIN sets the command that runs pin (default: the project's
 *   node_modules/.bin/pin, else `npx --yes pin-anything`).
 *
 * Plain JavaScript with no dependencies: it runs straight from the plugin folder.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const MAX_REPORT = 12_000;
const TIMEOUT_MS = 15 * 60 * 1000;

function readInput() {
  try {
    return JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

/** The nearest folder at or above `start` that holds pin.yaml. */
function findRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(dir, "pin.yaml"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : undefined;
}

/** A hash of the working tree's state, or undefined outside git. */
function fingerprint(root) {
  if (git(root, ["rev-parse", "--is-inside-work-tree"])?.trim() !== "true") return undefined;
  const h = createHash("sha256");
  h.update(git(root, ["rev-parse", "-q", "--verify", "HEAD"]) ?? "no-head");
  h.update(git(root, ["diff", "HEAD", "--binary"]) ?? git(root, ["diff", "--binary"]) ?? "");
  for (const f of (git(root, ["ls-files", "--others", "--exclude-standard", "-z"]) ?? "").split("\0").filter(Boolean)) {
    try {
      const s = statSync(path.join(root, f));
      h.update(`${f}\0${s.size}\0${s.mtimeMs}\0`);
    } catch {
      h.update(`${f}\0gone\0`);
    }
  }
  return h.digest("hex");
}

function pinCommand(root) {
  if (process.env.PIN_ANYTHING_BIN) return process.env.PIN_ANYTHING_BIN;
  const local = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "pin.cmd" : "pin");
  return existsSync(local) ? `"${local}"` : "npx --yes pin-anything";
}

const tail = (text) => (text.length > MAX_REPORT ? `[…]\n${text.slice(-MAX_REPORT)}` : text).trim();

function main() {
  const input = readInput();
  if (process.env.PIN_ANYTHING_HOOK === "off" || input.stop_hook_active) return 0;
  const root = findRoot(input.cwd || process.cwd());
  if (!root) return 0;

  const stamp = path.join(root, ".pin", "tmp", "hook-last-pass");
  const before = fingerprint(root);
  if (before && existsSync(stamp) && readFileSync(stamp, "utf8").trim() === before) return 0;

  const r = spawnSync(`${pinCommand(root)} check`, {
    cwd: root,
    shell: true,
    encoding: "utf8",
    timeout: TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const output = `${r.stdout ?? ""}${r.stderr ? `\n${r.stderr}` : ""}`.trim();
  const ranCheck = /\d+ unchanged, \d+ changed, \d+ missing, \d+ failed\./.test(output) || /^pin: /m.test(output);

  if (r.status === 0) {
    // Only remember a pass for the tree it passed on.
    if (before && fingerprint(root) === before) {
      mkdirSync(path.dirname(stamp), { recursive: true });
      writeFileSync(stamp, `${before}\n`);
    }
    return 0;
  }
  if (r.error || !ranCheck) {
    // pin itself could not start (not installed, offline): say so, but do not block.
    process.stderr.write(`pin-anything hook: could not run \`pin check\` (${r.error?.message ?? `exit ${r.status}`}).\n${tail(output)}\n`);
    return 0;
  }
  const lead =
    r.status === 1
      ? "pin check: the app's behavior changed compared with the frozen snapshots (or a case was never captured)."
      : "pin check: some cases could not run, or pin.yaml is invalid.";
  process.stderr.write(
    `${lead}\n\n${tail(output)}\n\n` +
      "Before finishing: fix changes the user did not ask for. If a change is intended, tell the user what changed and, once they agree, " +
      'record it with `pin accept <surface>/<case> --reason "<why>"`. Never accept a change only to make the check pass.\n',
  );
  return 2;
}

process.exitCode = main();
