/**
 * MCP server over stdio (`pin mcp`): lets any coding agent check behavior,
 * read a diff and accept an intended change, without parsing CLI output.
 *
 * Transport: newline-delimited JSON-RPC 2.0 on stdin/stdout, as the MCP stdio
 * transport defines it. Nothing else may be written to stdout. Requests are
 * handled one at a time, so two checks never race over `.pin/`.
 */
import path from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { acceptCases, checkProject, pendingDiffs, resolveAcceptTargets } from "../core/check.js";
import { loadConfig } from "../core/config.js";
import { caseDiffToJson, formatCaseDiff } from "../core/diff.js";
import { PinError } from "../core/errors.js";
import { layout } from "../core/layout.js";
import { checkOk, checkReportToJson, formatCheckReport } from "../core/report.js";
import { PIN_VERSION } from "../core/version.js";

/** Protocol versions this server speaks, newest first. */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = [
  "pin-anything freezes what an app does (its commands and HTTP endpoints) and reports what a code change altered.",
  "Call pin_check after each meaningful change and before saying a change is done.",
  "When it reports changes, read them with pin_diff. Fix unintended changes in the code.",
  "Call pin_accept only for changes the user asked for or confirmed. Never accept a change just to make the check pass.",
].join(" ");

const dirProp = {
  type: "string",
  description: "Project folder that holds pin.yaml. Defaults to the folder the server was started in.",
};

export const TOOLS = [
  {
    name: "pin_check",
    title: "Check behavior",
    description:
      "Run every case in pin.yaml again and compare with the frozen snapshots. Reports each case as ok, changed (with a diff), missing (never captured) or failed (could not run). Changed outputs are kept so pin_diff and pin_accept can use them. This runs the app, so it can take a while.",
    inputSchema: {
      type: "object",
      properties: { surface: { type: "string", description: "Only check this surface." }, dir: dirProp },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "pin_diff",
    title: "Show pending changes",
    description:
      "Show the differences the last pin_check found, without running anything. Paths point into the output, e.g. body.users[id=3].name or stdout.",
    inputSchema: {
      type: "object",
      properties: {
        cases: {
          type: "array",
          items: { type: "string" },
          description: "Cases as <surface>/<case> or <surface>/*. Omit to show every pending change.",
        },
        dir: dirProp,
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "pin_accept",
    title: "Accept intended changes",
    description:
      "Store the new output of cases that pin_check reported as changed, and record why in .pin/history.jsonl. Only use this when the user asked for the change or confirmed it is intended. Never use it to make a failing check pass.",
    inputSchema: {
      type: "object",
      properties: {
        cases: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          description: "Cases as <surface>/<case>, or <surface>/* for every changed case of a surface.",
        },
        reason: { type: "string", minLength: 1, description: "Why this change is intended, in a sentence a reviewer will read." },
        by: { type: "string", description: "Who accepted it." },
        dir: dirProp,
      },
      required: ["cases", "reason"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
] as const;

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}
export interface ToolResult {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

const text = (t: string, extra: Partial<ToolResult> = {}): ToolResult => ({ content: [{ type: "text", text: t }], ...extra });

class BadArguments extends Error {}

function stringArg(args: Record<string, unknown>, name: string, required = false): string | undefined {
  const v = args[name];
  if (v === undefined && !required) return undefined;
  if (typeof v !== "string" || (required && v.trim() === "")) throw new BadArguments(`'${name}' must be a non-empty string`);
  return v;
}

function listArg(args: Record<string, unknown>, name: string, required = false): string[] | undefined {
  const v = args[name];
  if (v === undefined && !required) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string") || (required && v.length === 0)) {
    throw new BadArguments(`'${name}' must be a list of cases like "api/list-users"`);
  }
  return v as string[];
}

/** Run one tool. Expected failures (bad pin.yaml, app did not start) come back as isError results. */
export async function callTool(name: string, args: Record<string, unknown>, defaultRoot: string): Promise<ToolResult> {
  try {
    const dir = stringArg(args, "dir");
    const l = layout(dir ? path.resolve(defaultRoot, dir) : defaultRoot);
    if (name === "pin_check") {
      const surface = stringArg(args, "surface");
      const report = await checkProject(await loadConfig(l.config), l, { surface });
      const json = checkReportToJson(report);
      const lead = checkOk(report)
        ? "Behavior unchanged."
        : "Behavior differs from the frozen snapshots. Fix unintended changes; accept only what the user confirmed.";
      return text(`${lead}\n\n${formatCheckReport(report)}`, { structuredContent: json });
    }
    if (name === "pin_diff") {
      const specs = listArg(args, "cases");
      const config = await loadConfig(l.config);
      const keys = specs ? await resolveAcceptTargets(l, specs) : undefined;
      const diffs = await pendingDiffs(config, l, keys);
      if (diffs.length === 0) return text("No pending changes. Run pin_check first.", { structuredContent: { changes: [] } });
      return text(diffs.map((d) => formatCaseDiff(d.diff)).join("\n\n"), {
        structuredContent: { changes: diffs.map((d) => caseDiffToJson(d.diff)) },
      });
    }
    if (name === "pin_accept") {
      const specs = listArg(args, "cases", true)!;
      const reason = stringArg(args, "reason", true)!;
      const by = stringArg(args, "by");
      await loadConfig(l.config);
      const keys = await resolveAcceptTargets(l, specs);
      await acceptCases(l, keys, reason, by);
      const names = keys.map((k) => `${k.surface}/${k.case}`);
      return text(`Accepted ${names.join(", ")}. Reason recorded in .pin/history.jsonl.`, { structuredContent: { accepted: names } });
    }
    return text(`Unknown tool '${name}'. Available: ${TOOLS.map((t) => t.name).join(", ")}.`, { isError: true });
  } catch (err) {
    if (err instanceof BadArguments) return text(`Invalid arguments: ${err.message}.`, { isError: true });
    if (err instanceof PinError) return text([err.message, ...err.details.map((d) => `  - ${d}`)].join("\n"), { isError: true });
    return text(`Internal error: ${(err as Error).message}`, { isError: true });
  }
}

const rpcError = (id: Request["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/** Handle one JSON-RPC message. Returns the response, or undefined for notifications. */
export async function handleMessage(msg: unknown, root: string): Promise<Json | undefined> {
  if (msg === null || typeof msg !== "object" || Array.isArray(msg) || (msg as Request).jsonrpc !== "2.0") {
    return rpcError(null, -32600, "Invalid Request");
  }
  const req = msg as Request;
  // Notifications (no id) and responses to our own requests need no answer.
  if (req.id === undefined || req.method === undefined) return undefined;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: req.id!, result }) as Json;
  switch (req.method) {
    case "initialize": {
      const asked = req.params?.protocolVersion;
      const version = typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
      return ok({
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "pin-anything", title: "pin-anything", version: PIN_VERSION },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call": {
      const name = req.params?.name;
      const args = req.params?.arguments ?? {};
      if (typeof name !== "string") return rpcError(req.id, -32602, "Invalid params: 'name' is required");
      if (typeof args !== "object" || args === null || Array.isArray(args)) return rpcError(req.id, -32602, "Invalid params: 'arguments' must be an object");
      return ok(await callTool(name, args as Record<string, unknown>, root));
    }
    default:
      return rpcError(req.id, -32601, `Method not found: ${req.method}`);
  }
}

/** Serve until the input closes. */
export async function serveStdio(root: string, input: Readable = process.stdin, output: Writable = process.stdout): Promise<void> {
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === "") continue;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      output.write(`${JSON.stringify(rpcError(null, -32700, "Parse error"))}\n`);
      continue;
    }
    const res = await handleMessage(msg, root);
    if (res !== undefined) output.write(`${JSON.stringify(res)}\n`);
  }
}
