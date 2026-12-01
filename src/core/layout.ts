import path from "node:path";

/** Where pin-anything keeps things, relative to the project root. */
export const CONFIG_FILE = "pin.yaml";
export const PIN_DIR = ".pin";
export const CASES_DIR = "cases";
export const BLOBS_DIR = "blobs";
export const HISTORY_FILE = "history.jsonl";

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
