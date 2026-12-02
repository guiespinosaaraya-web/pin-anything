import path from "node:path";

/** Where pin-anything keeps things, relative to the project root. */
export const CONFIG_FILE = "pin.yaml";
export const PIN_DIR = ".pin";
export const CASES_DIR = "cases";
export const BLOBS_DIR = "blobs";
export const HISTORY_FILE = "history.jsonl";
/** Scratch space inside .pin/ (git-ignored by `pin init`). */
export const TMP_DIR = "tmp";

export interface Layout {
  root: string;
  config: string;
  pinDir: string;
  casesDir: string;
  blobsDir: string;
  history: string;
}

export function layout(root: string): Layout {
  const abs = path.resolve(root);
  const pinDir = path.join(abs, PIN_DIR);
  return {
    root: abs,
    config: path.join(abs, CONFIG_FILE),
    pinDir,
    casesDir: path.join(pinDir, CASES_DIR),
    blobsDir: path.join(pinDir, BLOBS_DIR),
    history: path.join(pinDir, HISTORY_FILE),
  };
}

/** `.pin/cases/<surface>/<case>.json` */
export function casePath(l: Layout, surfaceId: string, caseId: string): string {
  return path.join(l.casesDir, surfaceId, `${caseId}.json`);
}

/**
 * Where `pin check` keeps the new output of changed cases until they are accepted:
 * a layout of its own inside `.pin/tmp/`, so the store's functions work on it unchanged.
 */
export function pendingLayout(l: Layout): Layout {
  const pinDir = path.join(l.pinDir, TMP_DIR, "pending");
  return { ...l, pinDir, casesDir: path.join(pinDir, CASES_DIR), blobsDir: path.join(pinDir, BLOBS_DIR), history: path.join(pinDir, HISTORY_FILE) };
}
