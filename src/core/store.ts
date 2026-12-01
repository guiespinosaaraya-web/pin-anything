/**
 * The snapshot store: reads and writes `.pin/`.
 *
 * Files are written so that a git diff of `.pin/` is the review:
 *  - one JSON file per case, keys sorted, two-space indent, trailing newline;
 *  - text outputs above a size threshold go to `.pin/blobs/<sha256>.txt`, so a
 *    huge stdout does not bury the interesting part of the diff;
 *  - every write is atomic (temp file + rename), so an interrupted capture never
 *    leaves a half-written snapshot behind.
 */
import { createHash, randomBytes } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";
import { ExitCode, PinError } from "./errors.js";
import { BLOBS_DIR, casePath, type Layout } from "./layout.js";
import { formatIssues } from "./config.js";
import {
  AcceptEntry,
  BlobRef,
  CaseSnapshot,
  SNAPSHOT_FORMAT,
  type AcceptEntry as AcceptEntryT,
  type BlobRef as BlobRefT,
  type CaseSnapshot as CaseSnapshotT,
} from "./schema.js";

/** Text larger than this (in UTF-8 bytes) is stored as a blob. */
export const DEFAULT_BLOB_THRESHOLD = 8 * 1024;

const BLOB_PATH = /^blobs\/([a-f0-9]{64})\.txt$/;

export interface CaseKey {
  surface: string;
  case: string;
}

export interface WriteOptions {
  blobThreshold?: number;
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}

/** Deterministic JSON: same value, same bytes, on every OS. */
export function stableStringify(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Write via a temp file in the same folder and rename, so readers never see half a file. */
async function atomicWrite(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, content, "utf8");
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

function blobFile(l: Layout, ref: BlobRefT): string {
  const m = BLOB_PATH.exec(ref.$blob);
  if (!m || m[1] !== ref.sha256) {
    throw new PinError(`invalid blob reference '${ref.$blob}'`, ExitCode.Usage);
  }
  return path.join(l.pinDir, ref.$blob);
}

// ---------------------------------------------------------------------------
// Blobs
// ---------------------------------------------------------------------------

/** Store text as a content-addressed blob (identical outputs share one file). */
export async function writeBlob(l: Layout, text: string): Promise<BlobRefT> {
  const hash = sha256(text);
  const ref: BlobRefT = { $blob: `${BLOBS_DIR}/${hash}.txt`, sha256: hash, bytes: Buffer.byteLength(text, "utf8") };
  const file = blobFile(l, ref);
  try {
    if (sha256(await readFile(file, "utf8")) === hash) return ref;
  } catch {
    // missing: write it below
  }
  await atomicWrite(file, text);
  return ref;
}

export async function readBlob(l: Layout, ref: BlobRefT): Promise<string> {
  const file = blobFile(l, ref);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new PinError(`missing blob .pin/${ref.$blob}. Capture the case again.`, ExitCode.Usage);
    }
    throw err;
  }
  if (sha256(text) !== ref.sha256) {
    throw new PinError(`blob .pin/${ref.$blob} does not match its hash (edited or corrupted). Capture the case again.`, ExitCode.Usage);
  }
  return text;
}

function isBlobRef(v: unknown): v is BlobRefT {
  return BlobRef.safeParse(v).success;
}

async function externalize(l: Layout, v: unknown, threshold: number): Promise<unknown> {
  if (typeof v === "string" && Buffer.byteLength(v, "utf8") > threshold) return writeBlob(l, v);
  return v;
}

async function internalize(l: Layout, v: unknown): Promise<unknown> {
  return isBlobRef(v) ? readBlob(l, v) : v;
}

/** Apply `fn` to every text slot of an output that may hold a blob. */
async function mapTextSlots(s: CaseSnapshotT, fn: (v: unknown) => Promise<unknown>): Promise<CaseSnapshotT> {
  if (s.kind === "cli") {
    const o = s.output;
    return {
      ...s,
      output: {
        ...o,
        stdout: (await fn(o.stdout)) as string,
        stderr: (await fn(o.stderr)) as string,
        files: await Promise.all(
          o.files.map(async (f) => (f.content === undefined ? f : { ...f, content: (await fn(f.content)) as string })),
        ),
      },
    };
  }
  return { ...s, output: { ...s.output, body: await fn(s.output.body) } };
}

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

function parseSnapshot(raw: unknown, where: string): CaseSnapshotT {
  const format = (raw as { format?: unknown } | null)?.format;
  if (typeof format === "number" && format > SNAPSHOT_FORMAT) {
    throw new PinError(`${where} was written by a newer pin-anything (format ${format}). Upgrade pin-anything.`, ExitCode.Usage);
  }
  const result = CaseSnapshot.safeParse(raw);
  if (!result.success) {
    throw new PinError(`${where} is not a valid pin-anything case`, ExitCode.Usage, formatIssues(result.error));
  }
  return result.data;
}

/** Validate and store a case. Large text outputs become blobs. Returns the case file path. */
export async function writeCase(l: Layout, snapshot: CaseSnapshotT, opts: WriteOptions = {}): Promise<string> {
  const valid = parseSnapshot(snapshot, `case ${snapshot.surface}/${snapshot.case}`);
  const threshold = opts.blobThreshold ?? DEFAULT_BLOB_THRESHOLD;
  const stored = await mapTextSlots(valid, (v) => externalize(l, v, threshold));
  const file = casePath(l, valid.surface, valid.case);
  await atomicWrite(file, stableStringify(stored));
  return file;
}

/**
 * Read a stored case. By default blob references are replaced by their text
 * (checking the hash); pass `{ resolveBlobs: false }` to keep the references.
 * Returns `undefined` when the case was never captured.
 */
export async function readCase(
  l: Layout,
  key: CaseKey,
  opts: { resolveBlobs?: boolean } = {},
): Promise<CaseSnapshotT | undefined> {
  const file = casePath(l, key.surface, key.case);
  const rel = path.relative(l.root, file);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new PinError(`${rel} is not valid JSON (${(err as Error).message})`, ExitCode.Usage);
  }
  const snapshot = parseSnapshot(raw, rel);
  if (snapshot.surface !== key.surface || snapshot.case !== key.case) {
    throw new PinError(`${rel} says it is ${snapshot.surface}/${snapshot.case}; its path says ${key.surface}/${key.case}`, ExitCode.Usage);
  }
  return opts.resolveBlobs === false ? snapshot : mapTextSlots(snapshot, (v) => internalize(l, v));
}

async function listDir(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

/** Every stored case, sorted by surface then case. */
export async function listCases(l: Layout): Promise<CaseKey[]> {
  const keys: CaseKey[] = [];
  for (const s of await listDir(l.casesDir)) {
    if (!s.isDirectory()) continue;
    for (const c of await listDir(path.join(l.casesDir, s.name))) {
      if (c.isFile() && c.name.endsWith(".json")) keys.push({ surface: s.name, case: c.name.slice(0, -".json".length) });
    }
  }
  return keys.sort((a, b) => a.surface.localeCompare(b.surface) || a.case.localeCompare(b.case));
}

/** Remove a stored case. Returns false when there was nothing to remove. */
export async function deleteCase(l: Layout, key: CaseKey): Promise<boolean> {
  try {
    await unlink(casePath(l, key.surface, key.case));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
  await rmdir(path.join(l.casesDir, key.surface)).catch(() => undefined); // only succeeds when empty
  return true;
}

/** Delete blobs no stored case points to. Returns the removed blob paths (relative to .pin/). */
export async function gcBlobs(l: Layout): Promise<string[]> {
  const used = new Set<string>();
  for (const key of await listCases(l)) {
    const s = await readCase(l, key, { resolveBlobs: false });
    if (!s) continue;
    await mapTextSlots(s, async (v) => {
      if (isBlobRef(v)) used.add(v.$blob);
      return v;
    });
  }
  const removed: string[] = [];
  for (const b of await listDir(l.blobsDir)) {
    const rel = `${BLOBS_DIR}/${b.name}`;
    if (b.isFile() && !used.has(rel)) {
      await unlink(path.join(l.blobsDir, b.name));
      removed.push(rel);
    }
  }
  return removed.sort();
}

// ---------------------------------------------------------------------------
// Accept history
// ---------------------------------------------------------------------------

export async function appendHistory(l: Layout, entry: AcceptEntryT): Promise<void> {
  const valid = AcceptEntry.parse(entry);
  await mkdir(l.pinDir, { recursive: true });
  await appendFile(l.history, `${JSON.stringify(sortKeys(valid))}\n`, "utf8");
}

export async function readHistory(l: Layout): Promise<AcceptEntryT[]> {
  let text: string;
  try {
    text = await readFile(l.history, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, i) => {
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        throw new PinError(`.pin/history.jsonl line ${i + 1} is not valid JSON`, ExitCode.Usage);
      }
      const result = AcceptEntry.safeParse(raw);
      if (!result.success) {
        throw new PinError(`.pin/history.jsonl line ${i + 1} is not a valid entry`, ExitCode.Usage, formatIssues(result.error));
      }
      return result.data;
    });
}
