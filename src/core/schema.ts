/**
 * The pin-anything contract.
 *
 * Everything else in the project reads or writes these shapes:
 *  - `Config` is what lives in `pin.yaml` (what to run and with which inputs).
 *  - `Surface` is one thing we freeze from the outside: a CLI command or an HTTP app.
 *  - `CaseInput` is one concrete input for a surface.
 *  - `CaseSnapshot` is one stored case in `.pin/cases/`: the input plus the output we observed.
 *
 * Bump `CONFIG_VERSION` / `SNAPSHOT_FORMAT` on any breaking change to these shapes.
 */
import { z } from "zod";

export const CONFIG_VERSION = 1 as const;
export const SNAPSHOT_FORMAT = 1 as const;

/** Ids become folder and file names, so keep them portable across OSes. */
export const Id = z
  .string()
  .min(1)
  .max(80)
  .regex(
    /^[a-z0-9][a-z0-9._-]*$/,
    "use lowercase letters, digits, '.', '_' or '-', starting with a letter or digit",
  )
  .refine((s) => !s.endsWith("."), "must not end with '.'");

const StringMap = z.record(z.string(), z.string());

// ---------------------------------------------------------------------------
// Inputs (pin.yaml)
// ---------------------------------------------------------------------------

export const CliCaseInput = z
  .object({
    id: Id,
    description: z.string().optional(),
    /** Extra arguments appended to the surface's `run` command. */
    args: z.array(z.string()).default([]),
    /** Text written to the process's stdin. */
    stdin: z.string().optional(),
    /** Extra environment variables for this case only. */
    env: StringMap.default({}),
    timeout_ms: z.number().int().positive().optional(),
  })
  .strict();

export const HttpMethod = z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

export const HttpCaseInput = z
  .object({
    id: Id,
    description: z.string().optional(),
    method: HttpMethod.default("GET"),
    /** Path relative to the surface's `base_url`, including any query string. */
    path: z.string().startsWith("/", "must start with '/'"),
    headers: StringMap.default({}),
    /** JSON-serializable request body. Strings are sent as-is. */
    body: z.unknown().optional(),
    timeout_ms: z.number().int().positive().optional(),
  })
  .strict();

/**
 * How to remove noise that changes on every run, so snapshots only fail on real changes.
 * Set at the top of pin.yaml and/or per surface; a surface's settings add to the top-level ones.
 */
export const Normalize = z
  .object({
    /** Built-in rules; each can be turned off. */
    builtin: z
      .object({
        /** ISO 8601 and HTTP dates → `<timestamp>`. */
        timestamps: z.boolean().default(true),
        /** UUIDs → `<uuid>`. */
        uuids: z.boolean().default(true),
        /** Ports on localhost / 127.0.0.1 / 0.0.0.0 / [::1] → `<port>`. */
        ports: z.boolean().default(true),
        /** Durations such as `12ms` or `1.5s` → `<duration>`. Off by default: often meaningful. */
        durations: z.boolean().default(false),
        /** Drop HTTP headers that change on every request (date, x-request-id, …). */
        volatile_headers: z.boolean().default(true),
        /** Windows line endings (CRLF) → LF, so a snapshot taken on one OS passes on another. */
        line_endings: z.boolean().default(true),
      })
      .strict()
      .prefault({}),
    /** Extra text replacements, applied to every string. `pattern` is a JavaScript regular expression. */
    replace: z
      .array(
        z
          .object({
            pattern: z.string().min(1).refine((p) => {
              try {
                new RegExp(p, "g");
                return true;
              } catch {
                return false;
              }
            }, "not a valid regular expression"),
            with: z.string(),
          })
          .strict(),
      )
      .default([]),
    /** Paths to drop before comparing, e.g. `body.meta.generated_at`, `body.items[*].updated_at`, `headers.etag`. */
    ignore: z.array(z.string().min(1)).default([]),
    /** Lists whose order does not matter, e.g. `body.tags`. They are sorted before comparing. */
    unordered: z.array(z.string().min(1)).default([]),
    /** Secrets are always redacted; this only controls the optional extras. */
    redact: z
      .object({
        /** Replace email addresses with `<email>`. */
        emails: z.boolean().default(true),
      })
      .strict()
      .optional(),
  })
  .strict();

export const CliSurface = z
  .object({
    id: Id,
    kind: z.literal("cli"),
    description: z.string().optional(),
    /** Shell command that runs the program, e.g. `node bin/tool.js` or `python -m tool`. */
    run: z.string().min(1),
    /** Working directory, relative to pin.yaml. Defaults to the project root. */
    cwd: z.string().optional(),
    /**
     * `copy` (default): each case runs in a fresh copy of the project, so files it
     * writes are recorded and never touch your checkout. `none`: run in place.
     */
    isolation: z.enum(["copy", "none"]).default("copy"),
    /** A case fails if stdout or stderr grows past this many bytes. */
    max_output_bytes: z.number().int().positive().default(5 * 1024 * 1024),
    normalize: Normalize.optional(),
    cases: z.array(CliCaseInput).default([]),
  })
  .strict();

export const HttpSurface = z
  .object({
    id: Id,
    kind: z.literal("http"),
    description: z.string().optional(),
    /** Shell command that starts the server, e.g. `npm start`. `{port}` is replaced by the chosen port. */
    start: z.string().min(1),
    cwd: z.string().optional(),
    /**
     * Where the server listens. Write `{port}` (e.g. `http://127.0.0.1:{port}`) to let
     * pin-anything pick a free port; it is passed to the server as the PORT variable.
     */
    base_url: z.string().refine((u) => {
      try {
        const url = new URL(u.replace("{port}", "1"));
        return url.protocol === "http:" || url.protocol === "https:";
      } catch {
        return false;
      }
    }, "must be an http(s) URL, optionally with {port}"),
    /** `copy` (default): the server runs in a fresh copy of the project for each pass. */
    isolation: z.enum(["copy", "none"]).default("copy"),
    /** A response body larger than this fails the case. */
    max_output_bytes: z.number().int().positive().default(5 * 1024 * 1024),
    ready: z
      .object({
        /** Path polled until it answers before any case runs. */
        path: z.string().startsWith("/").default("/"),
        timeout_ms: z.number().int().positive().default(30_000),
      })
      .strict()
      .prefault({}),
    normalize: Normalize.optional(),
    cases: z.array(HttpCaseInput).default([]),
  })
  .strict();

export const Surface = z.discriminatedUnion("kind", [CliSurface, HttpSurface]);

/** Names that suggest a real environment. Capturing may write data, so we refuse them. */
const UNSAFE_ENVIRONMENT = /\b(prod|production|live)\b/i;

export const Environment = z
  .object({
    /**
     * Required on purpose: capturing runs your app for real, which may write to a
     * database or send email. Point everything at a test environment.
     */
    name: z
      .string()
      .min(1)
      .refine((s) => !UNSAFE_ENVIRONMENT.test(s), "refusing to run against a production-like environment"),
    /** Environment variables applied to every surface (e.g. a test DATABASE_URL). */
    vars: StringMap.default({}),
  })
  .strict();

export const Config = z
  .object({
    version: z.literal(CONFIG_VERSION),
    environment: Environment,
    normalize: Normalize.prefault({}),
    surfaces: z.array(Surface).default([]),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    const seen = new Set<string>();
    cfg.surfaces.forEach((s, i) => {
      if (seen.has(s.id)) {
        ctx.addIssue({ code: "custom", path: ["surfaces", i, "id"], message: `duplicate surface id '${s.id}'` });
      }
      seen.add(s.id);
      const caseIds = new Set<string>();
      s.cases.forEach((c, j) => {
        if (caseIds.has(c.id)) {
          ctx.addIssue({
            code: "custom",
            path: ["surfaces", i, "cases", j, "id"],
            message: `duplicate case id '${c.id}' in surface '${s.id}'`,
          });
        }
        caseIds.add(c.id);
      });
    });
  });

// ---------------------------------------------------------------------------
// Outputs (.pin/cases/<surface>/<case>.json)
// ---------------------------------------------------------------------------

/** Large payloads are stored next to the case file and referenced by path + hash. */
export const BlobRef = z
  .object({
    $blob: z.string().min(1),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    bytes: z.number().int().nonnegative(),
  })
  .strict();

export const TextOrBlob = z.union([z.string(), BlobRef]);

export const FileChange = z
  .object({
    path: z.string().min(1),
    change: z.enum(["created", "modified", "deleted"]),
    /** Text content, when the file is UTF-8 text and not too large. */
    content: TextOrBlob.optional(),
    /** Hash and size of the new content, so binary or large files are still compared. */
    sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    bytes: z.number().int().nonnegative().optional(),
  })
  .strict();

export const CliOutput = z
  .object({
    exit_code: z.number().int().nullable(),
    signal: z.string().nullable().default(null),
    stdout: TextOrBlob,
    stderr: TextOrBlob,
    files: z.array(FileChange).default([]),
  })
  .strict();

export const HttpOutput = z
  .object({
    status: z.number().int().min(100).max(599),
    headers: StringMap.default({}),
    /** Parsed JSON when the response is JSON, otherwise text. */
    body: z.unknown(),
  })
  .strict();

export const SnapshotMeta = z
  .object({
    pin_version: z.string(),
    captured_at: z.iso.datetime(),
    /** The exact command line that produced the output. */
    command: z.string(),
  })
  .strict();

/** Values found to change between identical runs at capture time; masked on every later run too. */
export const Volatile = z
  .object({
    /** Paths whose value is replaced by `<volatile>`, e.g. `body.token`, `stdout(json).run_id`. */
    mask: z.array(z.string().min(1)).default([]),
    /** Whole-line replacements for text output (regular expressions, multiline). */
    replace: z.array(z.object({ pattern: z.string().min(1), with: z.string() }).strict()).default([]),
  })
  .strict();

const snapshotBase = {
  format: z.literal(SNAPSHOT_FORMAT),
  surface: Id,
  case: Id,
  meta: SnapshotMeta,
  volatile: Volatile.optional(),
};

export const CliCaseSnapshot = z
  .object({ ...snapshotBase, kind: z.literal("cli"), input: CliCaseInput, output: CliOutput })
  .strict();

export const HttpCaseSnapshot = z
  .object({ ...snapshotBase, kind: z.literal("http"), input: HttpCaseInput, output: HttpOutput })
  .strict();

export const CaseSnapshot = z.discriminatedUnion("kind", [CliCaseSnapshot, HttpCaseSnapshot]);

// ---------------------------------------------------------------------------
// Accept history (.pin/history.jsonl)
// ---------------------------------------------------------------------------

export const AcceptEntry = z
  .object({
    at: z.iso.datetime(),
    surface: Id,
    case: Id,
    /** Why the change was intentional. Mandatory: no silent "make it green". */
    reason: z.string().trim().min(1),
    by: z.string().optional(),
  })
  .strict();

export type Config = z.infer<typeof Config>;
export type ConfigInput = z.input<typeof Config>;
export type Surface = z.infer<typeof Surface>;
export type CliSurface = z.infer<typeof CliSurface>;
export type HttpSurface = z.infer<typeof HttpSurface>;
export type CliCaseInput = z.infer<typeof CliCaseInput>;
export type HttpCaseInput = z.infer<typeof HttpCaseInput>;
export type CaseSnapshot = z.infer<typeof CaseSnapshot>;
export type CliCaseSnapshot = z.infer<typeof CliCaseSnapshot>;
export type HttpCaseSnapshot = z.infer<typeof HttpCaseSnapshot>;
export type CliOutput = z.infer<typeof CliOutput>;
export type HttpOutput = z.infer<typeof HttpOutput>;
export type BlobRef = z.infer<typeof BlobRef>;
export type AcceptEntry = z.infer<typeof AcceptEntry>;
export type FileChange = z.infer<typeof FileChange>;
export type Normalize = z.infer<typeof Normalize>;
export type Volatile = z.infer<typeof Volatile>;
