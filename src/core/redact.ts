/**
 * Secret redaction. Runs on every snapshot before it touches disk, inputs included,
 * and cannot be turned off: snapshots are committed to git.
 *
 * Three layers:
 *  1. known token formats anywhere in text (GitHub, AWS, Slack, Stripe, JWT, private keys…);
 *  2. values under secret-looking names (`password`, `api_key`, `Authorization`…) in JSON,
 *     headers and environment variables;
 *  3. the actual values of secret-looking variables from pin.yaml, wherever they show up.
 */
import { createHash } from "node:crypto";
import type { CaseSnapshot } from "./schema.js";

export const REDACTED = "<redacted>";

const SECRET_WORDS = new Set([
  "password", "passwd", "pwd", "pass", "passphrase", "secret", "secrets", "token", "apikey", "auth", "authorization",
  "credential", "credentials", "cookie", "cookies", "signature", "bearer", "dsn", "privatekey", "jwt", "otp",
]);
/** Standard names that end in a secret word but hold no secret. */
const NOT_SECRET = new Set(["access-control-allow-credentials"]);
const SECRET_PAIRS = [["api", "key"], ["private", "key"], ["access", "key"], ["secret", "key"], ["session", "id"], ["client", "secret"]];

/**
 * Does a name (JSON key, header, env var) hold a secret? Matches whole words, so
 * `auth_token`, `apiKey` and `DB_PASSWORD` count but `author`, `token_count` and `tokens_used` do not.
 */
export function isSecretName(name: string): boolean {
  if (NOT_SECRET.has(name.toLowerCase())) return false;
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  // The secret word must be the last one: `auth_token` is secret, `token_count` is not.
  if (words.length > 0 && SECRET_WORDS.has(words[words.length - 1]!)) return true;
  return SECRET_PAIRS.some(([a, b]) => words.some((w, i) => w === a && words[i + 1] === b));
}

const TOKEN_PATTERNS: [string, RegExp][] = [
  ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g],
  ["github", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g],
  ["aws-access-key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ["slack", /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g],
  ["stripe", /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g],
  ["anthropic", /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g],
  ["openai", /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g],
  ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ["bearer", /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{12,}/g],
  ["url-credentials", /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+):[^\s@/]+@/gi],
];

const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

export interface RedactOptions {
  /** Replace email addresses with `<email>` (default true). */
  emails?: boolean;
  /** Secret values to hide wherever they appear, e.g. from `environment.vars`. */
  knownSecrets?: Record<string, string>;
}

/** Variables from pin.yaml whose names look secret, and whose values are long enough to match safely. */
export function secretVars(...sources: (Record<string, string> | undefined)[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const vars of sources) {
    for (const [name, value] of Object.entries(vars ?? {})) {
      // For environment variables, `*_KEY` (STRIPE_KEY, ENCRYPTION_KEY) is a secret too.
      if ((isSecretName(name) || /(^|_)KEY$/i.test(name)) && value.length >= 6) out[name] = value;
      // A URL with a password inside counts too, whatever the variable is called.
      const m = /:\/\/[^\s:/@]+:([^\s@/]{4,})@/.exec(value);
      if (m?.[1]) out[`${name}:password`] = m[1];
    }
  }
  return out;
}

export function redactText(text: string, opts: RedactOptions = {}): string {
  let out = text;
  // Exact known values first, longest first, so a longer secret is not half-replaced by a shorter one.
  const known = Object.entries(opts.knownSecrets ?? {}).sort((a, b) => b[1].length - a[1].length);
  for (const [name, value] of known) out = out.split(value).join(`<redacted:${name}>`);
  for (const [name, re] of TOKEN_PATTERNS) {
    if (name === "bearer") out = out.replace(re, `$1 ${REDACTED}`);
    else if (name === "url-credentials") out = out.replace(re, `$1:${REDACTED}@`);
    else out = out.replace(re, REDACTED);
  }
  if (opts.emails !== false) out = out.replace(EMAIL, "<email>");
  return out;
}

/** Redact a JSON-like value: secret-named keys lose their value, every string is scanned. */
export function redactValue(value: unknown, opts: RedactOptions = {}): unknown {
  if (typeof value === "string") return redactText(value, opts);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, opts));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = isSecretName(k) && v !== null && v !== "" && typeof v !== "object" && typeof v !== "boolean" ? REDACTED : redactValue(v, opts);
    }
    return out;
  }
  return value;
}

function redactMap(map: Record<string, string>, opts: RedactOptions): Record<string, string> {
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [k, isSecretName(k) ? REDACTED : redactText(v, opts)]));
}

/** Text that is JSON is redacted structurally (so `"password": "…"` is caught) without changing its formatting otherwise. */
function redactSlot(text: string, opts: RedactOptions): string {
  let out = redactText(text, opts);
  // "key": "value" pairs with a secret-looking key, in JSON or JSON-like text
  out = out.replace(/("([^"\\]*)"\s*:\s*)"((?:[^"\\]|\\.)*)"/g, (all, prefix: string, key: string, val: string) =>
    isSecretName(key) && val !== "" ? `${prefix}"${REDACTED}"` : all,
  );
  // KEY=value lines (env dumps, .env files, logs)
  out = out.replace(/^(\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*)(.+)$/gm, (all, prefix: string, key: string, val: string) =>
    isSecretName(key) && val.trim() !== "" ? `${prefix}${REDACTED}` : all,
  );
  return out;
}

/** Redact a whole snapshot, inputs included. */
export function redactSnapshot<T extends CaseSnapshot>(s: T, opts: RedactOptions = {}): T {
  const meta = { ...s.meta, command: redactText(s.meta.command, opts) };
  if (s.kind === "cli") {
    const o = s.output;
    const slot = (v: typeof o.stdout) => (typeof v === "string" ? redactSlot(v, opts) : v);
    return {
      ...s,
      meta,
      input: {
        ...s.input,
        args: s.input.args.map((a) => redactText(a, opts)),
        env: redactMap(s.input.env, opts),
        ...(s.input.stdin === undefined ? {} : { stdin: redactSlot(s.input.stdin, opts) }),
      },
      output: {
        ...o,
        stdout: slot(o.stdout),
        stderr: slot(o.stderr),
        files: o.files.map((f) => {
          if (typeof f.content !== "string") return f;
          const content = redactSlot(f.content, opts);
          if (content === f.content) return f;
          return { ...f, content, sha256: createHash("sha256").update(content, "utf8").digest("hex"), bytes: Buffer.byteLength(content, "utf8") };
        }),
      },
    };
  }
  const o = s.output;
  return {
    ...s,
    meta,
    input: {
      ...s.input,
      path: redactText(s.input.path, opts),
      headers: redactMap(s.input.headers, opts),
      ...(s.input.body === undefined ? {} : { body: typeof s.input.body === "string" ? redactSlot(s.input.body, opts) : redactValue(s.input.body, opts) }),
    },
    output: {
      ...o,
      headers: redactMap(o.headers, opts),
      body: typeof o.body === "string" ? redactSlot(o.body, opts) : redactValue(o.body, opts),
    },
  };
}
