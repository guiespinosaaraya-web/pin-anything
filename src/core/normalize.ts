/**
 * The normalizer: removes noise that changes on every run (timestamps, UUIDs,
 * ports, request ids) so a snapshot only fails when behavior really changed.
 *
 * It runs on every captured output before it is stored, and on every new output
 * before it is compared, so both sides always go through the same rules.
 */
import { createHash } from "node:crypto";
import { formatPath, tryParseJson, type Path } from "./diff.js";
import { redactSnapshot, secretVars, type RedactOptions } from "./redact.js";
import type { CaseSnapshot, Normalize, Surface, Volatile } from "./schema.js";

export const VOLATILE = "<volatile>";

/** Escape text for use inside a regular expression. */
export const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Add what capture learned about a case's volatile values to its rules. */
export function withVolatile(rules: Rules, v: Volatile | undefined): Rules {
  if (!v) return rules;
  return {
    ...rules,
    mask: [...rules.mask, ...v.mask.map((p) => new RegExp(`^${escapeRegExp(p)}$`))],
    replace: [...rules.replace, ...v.replace.map((r) => ({ pattern: new RegExp(r.pattern, "gm"), with: r.with }))],
  };
}

/** Rules after merging pin.yaml's top-level and per-surface settings. */
export interface Rules {
  timestamps: boolean;
  uuids: boolean;
  ports: boolean;
  durations: boolean;
  volatileHeaders: boolean;
  lineEndings: boolean;
  replace: { pattern: RegExp; with: string }[];
  ignore: RegExp[];
  unordered: RegExp[];
  /** Paths whose value becomes `<volatile>` (learned at capture time). */
  mask: RegExp[];
  /** Applied last, always: secrets never reach disk. */
  redact: RedactOptions;
}

/** Headers that differ on every request and say nothing about behavior. */
export const VOLATILE_HEADERS = new Set([
  "date",
  "age",
  "expires",
  "last-modified",
  "etag",
  "x-request-id",
  "x-correlation-id",
  "x-trace-id",
  "traceparent",
  "tracestate",
  "x-response-time",
  "x-runtime",
  "server-timing",
  "keep-alive",
  "connection",
  // transport details: the body itself is compared
  "content-length",
  "transfer-encoding",
  "x-powered-by",
]);

const BUILTIN = {
  // 2026-12-01T20:00:00Z, 2026-12-01 20:00:00.123+03:00, 2026-12-01T20:00:00.123456
  timestamps: [
    /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?\b/g,
    // Tue, 01 Dec 2026 20:00:00 GMT
    /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT\b/g,
  ],
  uuids: [/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g],
  ports: [/(?<![\w.-])(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{2,5}\b/g],
  durations: [/\b\d+(?:\.\d+)?\s?(?:ns|µs|us|ms|s)\b/g],
} as const;

/**
 * Compile a path pattern such as `body.items[*].updated_at` into a regex over
 * `formatPath` output. `*` matches one key, `[*]` one list item (by index or id),
 * `**` any number of steps.
 */
export function compilePathPattern(pattern: string): RegExp {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const rest = pattern.slice(i);
    if (rest.startsWith("[*]")) {
      re += "\\[[^\\]]+\\]";
      i += 2;
    } else if (rest.startsWith("**")) {
      re += ".*";
      i += 1;
    } else if (pattern[i] === "*") {
      re += "[^.\\[]+";
    } else {
      re += pattern[i]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`);
}

export function resolveRules(top: Normalize, surface?: Normalize): Rules {
  const b = { ...top.builtin, ...(surface ? surface.builtin : {}) };
  const all = <K extends "replace" | "ignore" | "unordered">(k: K) => [...top[k], ...(surface?.[k] ?? [])] as Normalize[K];
  return {
    timestamps: b.timestamps,
    uuids: b.uuids,
    ports: b.ports,
    durations: b.durations,
    volatileHeaders: b.volatile_headers,
    lineEndings: b.line_endings,
    replace: all("replace").map((r) => ({ pattern: new RegExp(r.pattern, "g"), with: r.with })),
    ignore: all("ignore").map(compilePathPattern),
    unordered: all("unordered").map(compilePathPattern),
    mask: [],
    redact: { emails: surface?.redact?.emails ?? top.redact?.emails ?? true },
  };
}

export function rulesFor(config: { normalize: Normalize; environment: { vars: Record<string, string> } }, surface: Surface): Rules {
  const rules = resolveRules(config.normalize, surface.normalize);
  const caseEnvs = surface.kind === "cli" ? surface.cases.map((c) => c.env) : [];
  rules.redact.knownSecrets = secretVars(config.environment.vars, ...caseEnvs);
  return rules;
}

/** Apply the text rules (built-ins, then custom replacements) to one string. */
export function normalizeString(text: string, rules: Rules): string {
  let out = rules.lineEndings ? text.replace(/\r\n/g, "\n") : text;
  if (rules.timestamps) for (const re of BUILTIN.timestamps) out = out.replace(re, "<timestamp>");
  if (rules.uuids) for (const re of BUILTIN.uuids) out = out.replace(re, "<uuid>");
  if (rules.ports) for (const re of BUILTIN.ports) out = out.replace(re, "$1:<port>");
  if (rules.durations) for (const re of BUILTIN.durations) out = out.replace(re, "<duration>");
  for (const r of rules.replace) out = out.replace(r.pattern, r.with);
  return out;
}

/** Paths are matched as `formatPath` prints them and as plain dotted text (`files.out/report.txt`). */
const matches = (patterns: RegExp[], path: Path) => {
  if (patterns.length === 0) return false;
  const quoted = formatPath(path);
  const plain = path.map((seg) => (typeof seg === "string" ? seg : formatPath([seg]))).join(".").replace(/\.\[/g, "[");
  return patterns.some((re) => re.test(quoted) || re.test(plain));
};

function idOf(v: unknown): string | number | undefined {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined;
  const id = (v as Record<string, unknown>).id;
  return typeof id === "string" || typeof id === "number" ? id : undefined;
}

/** Stable ordering for unordered lists: by canonical JSON text. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** Normalize a JSON-like value: strings get text rules, ignored paths are dropped, unordered lists sorted. */
export function normalizeValue(value: unknown, rules: Rules, path: Path = []): unknown {
  if (matches(rules.mask, path)) return VOLATILE;
  if (typeof value === "string") return normalizeString(value, rules);
  if (Array.isArray(value)) {
    const items = value.map((item, i) => {
      const id = idOf(item);
      return { item, step: id === undefined ? i : { id } };
    });
    const kept = items
      .filter(({ step }) => !matches(rules.ignore, [...path, step]))
      .map(({ item, step }) => normalizeValue(item, rules, [...path, step]));
    return matches(rules.unordered, path) ? kept.sort((a, b) => (canonical(a) < canonical(b) ? -1 : canonical(a) > canonical(b) ? 1 : 0)) : kept;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (matches(rules.ignore, [...path, k])) continue;
      out[k] = normalizeValue(v, rules, [...path, k]);
    }
    return out;
  }
  return value;
}

/** Do any ignore/unordered patterns point inside `prefix`? Then text there must be treated as JSON. */
function pathRulesUnder(rules: Rules, prefix: Path): boolean {
  const p = formatPath(prefix);
  const probe = (re: RegExp) => re.source.slice(1).startsWith(p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return rules.ignore.some(probe) || rules.unordered.some(probe) || rules.mask.some(probe);
}

/**
 * Text that is JSON is normalized structurally when path rules target it
 * (e.g. `stdout(json).generated_at`), then written back as stable, indented JSON.
 * Otherwise only the text rules run, so the original formatting is kept.
 */
function normalizeText(text: string, rules: Rules, path: Path): string {
  const jsonPath: Path = [...path, "(json)"];
  if (pathRulesUnder(rules, jsonPath)) {
    const parsed = tryParseJson(text);
    if (parsed.ok) return `${JSON.stringify(normalizeValue(parsed.value, rules, jsonPath), null, 2)}\n`;
  }
  return normalizeString(text, rules);
}

function normalizeHeaders(headers: Record<string, string>, rules: Rules): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (rules.volatileHeaders && VOLATILE_HEADERS.has(key)) continue;
    if (matches(rules.ignore, ["headers", key])) continue;
    out[key] = normalizeString(value, rules);
  }
  return out;
}

/** Replace a file's text and keep its hash and size consistent with the new text. */
function withContent<F extends { content?: unknown; sha256?: string; bytes?: number }>(f: F, content: string): F {
  if (content === f.content) return f;
  return { ...f, content, sha256: createHash("sha256").update(content, "utf8").digest("hex"), bytes: Buffer.byteLength(content, "utf8") };
}

/**
 * Normalize the output of a snapshot. Blob references must be resolved first.
 * Inputs and metadata are left as they are.
 */
function normalizeOutput<T extends CaseSnapshot>(snapshot: T, rules: Rules): T {
  if (snapshot.kind === "cli") {
    const o = snapshot.output;
    return {
      ...snapshot,
      output: {
        ...o,
        stdout: typeof o.stdout === "string" ? normalizeText(o.stdout, rules, ["stdout"]) : o.stdout,
        stderr: typeof o.stderr === "string" ? normalizeText(o.stderr, rules, ["stderr"]) : o.stderr,
        files: o.files
          .filter((f) => !matches(rules.ignore, ["files", f.path]))
          .map((f) =>
            typeof f.content === "string"
              ? withContent(f, normalizeText(f.content, rules, ["files", f.path, "content"]))
              : f,
          ),
      },
    };
  }
  const o = snapshot.output;
  const body = typeof o.body === "string" ? normalizeText(o.body, rules, ["body"]) : normalizeValue(o.body, rules, ["body"]);
  return { ...snapshot, output: { ...o, headers: normalizeHeaders(o.headers, rules), body } };
}

/**
 * Normalize a snapshot's output (blob references must be resolved first), then
 * redact secrets from the whole snapshot, inputs included.
 */
export function normalizeSnapshot<T extends CaseSnapshot>(snapshot: T, rules: Rules): T {
  return redactSnapshot(normalizeOutput(snapshot, rules), rules.redact);
}
