/**
 * The block `pin init --agents` writes to AGENTS.md, the instructions file that
 * Codex, Cursor, OpenCode and other coding agents read. It lives between markers,
 * so running the command again updates it and leaves the rest of the file alone.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export const AGENTS_START = "<!-- pin-anything:start -->";
export const AGENTS_END = "<!-- pin-anything:end -->";

export const AGENTS_BLOCK = `${AGENTS_START}
## Behavior snapshots (pin-anything)

This repo freezes what the app does in \`pin.yaml\` and \`.pin/\`. Commands and HTTP endpoints are run from the outside and their output is compared with stored snapshots.

- Before a refactor, upgrade or migration, make sure the behavior it could break is captured: \`npx pin-anything capture\`.
- After each meaningful change, and before saying a change is done, run \`npx pin-anything check\` (or the \`pin_check\` MCP tool). Exit 1 means behavior changed.
- Fix changes nobody asked for in the code. Do not edit files in \`.pin/\` by hand.
- If a change is intended, tell the user what changed. Once they agree, record it with \`npx pin-anything accept <surface>/<case> --reason "<why>"\`.
- Never accept a change only to make the check pass.
${AGENTS_END}
`;

/** Add or update the pin-anything block in AGENTS.md. Returns what happened. */
export async function writeAgentsBlock(root: string): Promise<{ file: string; action: "created" | "updated" | "unchanged" | "appended" }> {
  const file = path.join(root, "AGENTS.md");
  const current = await readFile(file, "utf8").catch(() => undefined);
  if (current === undefined) {
    await writeFile(file, `# Agent instructions\n\n${AGENTS_BLOCK}`, "utf8");
    return { file, action: "created" };
  }
  const start = current.indexOf(AGENTS_START);
  const end = current.indexOf(AGENTS_END);
  if (start !== -1 && end > start) {
    const next = current.slice(0, start) + AGENTS_BLOCK.trimEnd() + current.slice(end + AGENTS_END.length);
    if (next === current) return { file, action: "unchanged" };
    await writeFile(file, next, "utf8");
    return { file, action: "updated" };
  }
  const sep = current === "" || current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
  await writeFile(file, `${current}${sep}${AGENTS_BLOCK}`, "utf8");
  return { file, action: "appended" };
}
