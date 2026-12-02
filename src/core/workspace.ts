/**
 * Isolated workspaces: each CLI case runs in a throwaway copy of the project.
 *
 * - Files the command creates, changes or deletes are recorded by comparing a
 *   snapshot of the tree before and after the run.
 * - Your real checkout is never written to.
 * - Heavy dependency folders (node_modules, virtualenvs) are linked, not copied,
 *   so a copy stays cheap; changes inside them are not tracked.
 */
import { createHash } from "node:crypto";
import { cp, mkdtemp, readdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FileChange } from "./schema.js";

/** Never copied: version control and pin-anything's own data. */
export const SKIPPED_DIRS = new Set([".git", ".hg", ".svn", ".pin"]);
/** Linked into the copy instead of copied. */
export const LINKED_DIRS = new Set(["node_modules", ".venv", "venv", "vendor", "target", ".gradle"]);

/** File contents above this size are recorded by hash only. */
export const MAX_FILE_CONTENT_BYTES = 256 * 1024;

export interface Workspace {
  /** The copy's root, standing in for the project root. */
  dir: string;
  dispose(): Promise<void>;
}

/** Copy `root` into a fresh temp folder. */
export async function createWorkspace(root: string): Promise<Workspace> {
  const dir = await mkdtemp(path.join(tmpdir(), "pin-ws-"));
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const from = path.join(root, entry.name);
    const to = path.join(dir, entry.name);
    if (entry.isDirectory() && SKIPPED_DIRS.has(entry.name)) continue;
    if (entry.isDirectory() && LINKED_DIRS.has(entry.name)) {
      await symlink(from, to, process.platform === "win32" ? "junction" : "dir");
      continue;
    }
    await cp(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: false, force: true });
  }
  return {
    dir,
    dispose: () => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }),
  };
}

interface Entry {
  sha256: string;
  bytes: number;
}
export type Tree = Map<string, Entry>;

/** Hash every regular file under `dir` (relative paths with `/`), skipping linked dependency folders. */
export async function snapshotTree(dir: string): Promise<Tree> {
  const tree: Tree = new Map();
  const walk = async (abs: string, rel: string) => {
    for (const e of await readdir(abs, { withFileTypes: true })) {
      const childAbs = path.join(abs, e.name);
      const childRel = rel === "" ? e.name : `${rel}/${e.name}`;
      if (rel === "" && (SKIPPED_DIRS.has(e.name) || LINKED_DIRS.has(e.name))) continue;
      if (e.isDirectory()) await walk(childAbs, childRel);
      else if (e.isFile()) {
        const buf = await readFile(childAbs);
        tree.set(childRel, { sha256: createHash("sha256").update(buf).digest("hex"), bytes: buf.length });
      }
      // symlinks and special files are ignored
    }
  };
  await walk(dir, "");
  return tree;
}

function asText(buf: Buffer): string | undefined {
  if (buf.length > MAX_FILE_CONTENT_BYTES || buf.includes(0)) return undefined;
  const text = buf.toString("utf8");
  return Buffer.from(text, "utf8").equals(buf) ? text : undefined; // not valid UTF-8 → binary
}

/** What changed between two snapshots of `dir`, sorted by path. */
export async function changedFiles(dir: string, before: Tree, after: Tree): Promise<FileChange[]> {
  const out: FileChange[] = [];
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  for (const p of paths) {
    const a = before.get(p);
    const b = after.get(p);
    if (a && !b) {
      out.push({ path: p, change: "deleted" });
      continue;
    }
    if (!b || (a && a.sha256 === b.sha256)) continue;
    const change: FileChange = { path: p, change: a ? "modified" : "created", sha256: b.sha256, bytes: b.bytes };
    const text = asText(await readFile(path.join(dir, ...p.split("/"))));
    if (text !== undefined) change.content = text;
    out.push(change);
  }
  return out;
}
