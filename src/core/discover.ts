/**
 * Surface discovery: look at a repository and propose what to freeze.
 *
 * The result is a list of surfaces in pin.yaml shape that a person or an agent
 * edits before capturing. Discovery only reads files; it never runs anything.
 *
 * Python support: `[project.scripts]` commands, and FastAPI / Flask routes as an
 * HTTP surface started with uvicorn or flask on `{port}`.
 *
 * Node support: `bin` entries of package.json (as CLI surfaces with --help and
 * --version cases) and Express-style routes (`app.get("/users", …)`) as an HTTP
 * surface started with the project's start script.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { isMap, isSeq, parseDocument, stringify, type YAMLSeq } from "yaml";
import type { ConfigInput } from "./schema.js";

export type SurfaceProposal = NonNullable<ConfigInput["surfaces"]>[number];

export interface Inventory {
  surfaces: SurfaceProposal[];
  /** Things a person should know or decide (e.g. route parameters filled with examples). */
  notes: string[];
}

const SKIP_DIRS = new Set(["node_modules", ".git", ".pin", "dist", "build", "out", "coverage", ".next", ".venv", "venv", "env", "vendor", "target", "__pycache__", "site-packages", "migrations"]);
const SOURCE = /\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/;
const TEST_FILE = /(?:^|[./])(?:test|spec)s?\.|(?:^|\/)(?:__tests__|tests?)\//;
const MAX_FILES = 2000;
const MAX_FILE_BYTES = 512 * 1024;

/** Lowercase id safe for pin.yaml: letters, digits and dashes. */
export function slug(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return s === "" ? "root" : s;
}

function uniqueIds<T extends { id: string }>(items: T[]): T[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const n = (seen.get(item.id) ?? 0) + 1;
    seen.set(item.id, n);
    return n === 1 ? item : { ...item, id: `${item.id}-${n}` };
  });
}

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

async function sourceFiles(root: string, pattern: RegExp = SOURCE): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, rel: string) => {
    if (out.length >= MAX_FILES) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) await walk(path.join(dir, e.name), r);
      else if (e.isFile() && pattern.test(e.name) && !TEST_FILE.test(r) && !/(^|\/)test_[^/]*\.py$/.test(r) && !e.name.endsWith(".d.ts")) out.push(r);
    }
  };
  await walk(root, "");
  return out;
}

export interface Route {
  method: string;
  path: string;
  file: string;
}

const ROUTE = /\b(?:app|router|server|api|routes?)\s*\.\s*(get|post|put|patch|delete)\s*\(\s*(['"`])(\/[^'"`]*)\2/g;

/** Find Express-style route registrations in source text. */
export function findRoutes(text: string, file: string): Route[] {
  const out: Route[] = [];
  for (const m of text.matchAll(ROUTE)) out.push({ method: m[1]!.toUpperCase(), path: m[3]!, file });
  return out;
}

/** `/users/:id` → `/users/1`; Express-only syntax (`*`, `(…)`) is left for a person to fill in. */
function examplePath(p: string): { path: string; params: string[] } {
  const params: string[] = [];
  const filled = p.replace(/:([A-Za-z_][A-Za-z0-9_]*)\??/g, (_, name: string) => {
    params.push(name);
    return "1";
  });
  return { path: filled, params };
}

const WEB_FRAMEWORKS = ["express", "fastify", "koa", "@koa/router", "hono", "restify", "@hapi/hapi", "polka", "next"];

export async function discoverProject(root: string): Promise<Inventory> {
  const surfaces: SurfaceProposal[] = [];
  const notes: string[] = [];
  const pkg = await readJson(path.join(root, "package.json"));

  if (pkg) {
    // CLI surfaces from "bin"
    const bin = pkg.bin;
    const bins: [string, string][] =
      typeof bin === "string" ? [[String(pkg.name ?? "cli").replace(/^@.*\//, ""), bin]] : bin && typeof bin === "object" ? Object.entries(bin as Record<string, string>) : [];
    for (const [name, file] of bins) {
      surfaces.push({
        id: slug(name),
        kind: "cli",
        description: `the \`${name}\` command`,
        run: `node ${file.replace(/^\.\//, "")}`,
        cases: [
          { id: "help", args: ["--help"] },
          { id: "version", args: ["--version"] },
        ],
      });
    }

    // HTTP surface from routes
    const deps = { ...(pkg.dependencies as object), ...(pkg.devDependencies as object) } as Record<string, string>;
    const framework = WEB_FRAMEWORKS.find((f) => f in deps);
    const routes: Route[] = [];
    for (const file of await sourceFiles(root)) {
      let text: string;
      try {
        text = await readFile(path.join(root, file), "utf8");
      } catch {
        continue;
      }
      if (text.length > MAX_FILE_BYTES) continue;
      routes.push(...findRoutes(text, file));
    }
    if (routes.length > 0 || framework) {
      const scripts = (pkg.scripts ?? {}) as Record<string, string>;
      const start = "start" in scripts ? "npm start" : "dev" in scripts ? "npm run dev" : undefined;
      if (!start) notes.push("No `start` or `dev` script found: set `start:` for the api surface by hand.");
      const seen = new Set<string>();
      const cases = [];
      for (const r of routes) {
        const key = `${r.method} ${r.path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const ex = examplePath(r.path);
        if (ex.params.length > 0) notes.push(`${key} (${r.file}): ${ex.params.map((p) => `:${p}`).join(", ")} filled with 1; use an id that exists in your test data.`);
        const isGet = r.method === "GET";
        cases.push({
          id: slug(`${r.method} ${r.path.replace(/:/g, "")}`),
          ...(isGet ? {} : { method: r.method as "POST" }),
          path: ex.path,
          ...(isGet || r.method === "DELETE" ? {} : { body: {}, description: "TODO: fill in a realistic request body for your test data" }),
        });
      }
      const health = routes.find((r) => r.method === "GET" && /^\/(health|healthz|ping|status|ready)\b/.test(r.path));
      surfaces.push({
        id: "api",
        kind: "http",
        description: framework ? `${framework} app` : "HTTP app",
        start: start ?? "npm start",
        base_url: "http://127.0.0.1:{port}",
        ready: { path: health?.path ?? "/" },
        cases: uniqueIds(cases),
      });
      notes.push("The api surface passes the port as the PORT variable: make sure the app listens on process.env.PORT.");
      if (routes.length === 0) notes.push(`Found ${framework} but no routes like app.get("/path"): add cases by hand.`);
    }
  }

  await discoverPython(root, surfaces, notes);

  if (surfaces.length === 0) {
    notes.push("Nothing found to propose. Add surfaces to pin.yaml by hand (see docs/format.md).");
  }
  return { surfaces: uniqueIds(surfaces), notes };
}

// ---------------------------------------------------------------------------
// Python: FastAPI, Flask and [project.scripts]
// ---------------------------------------------------------------------------

const PY_DECORATOR = /^\s*@(\w+)\.(get|post|put|patch|delete|route|api_route)\(\s*(?:path\s*=\s*)?(['"])(\/[^'"]*)\3([^)\n]*)\)?/gm;

/** Find FastAPI (`@app.get("/x")`) and Flask (`@app.route("/x", methods=[...])`, `@bp.post`) routes. */
export function findPythonRoutes(text: string, file: string): Route[] {
  const out: Route[] = [];
  for (const m of text.matchAll(PY_DECORATOR)) {
    const kind = m[2]!;
    const rest = m[5] ?? "";
    if (kind === "route" || kind === "api_route") {
      const methods = /methods\s*=\s*\[([^\]]*)\]/.exec(rest)?.[1];
      const list = methods ? [...methods.matchAll(/['"](\w+)['"]/g)].map((x) => x[1]!.toUpperCase()) : ["GET"];
      for (const method of list) if (method !== "HEAD" && method !== "OPTIONS") out.push({ method, path: m[4]!, file });
    } else {
      out.push({ method: kind.toUpperCase(), path: m[4]!, file });
    }
  }
  return out;
}

/** `{item_id}` and `<int:item_id>` → `1`. */
function examplePythonPath(p: string): { path: string; params: string[] } {
  const params: string[] = [];
  const filled = p.replace(/\{([A-Za-z_]\w*)(?::[^}]*)?\}|<(?:\w+:)?([A-Za-z_]\w*)>/g, (_, a?: string, b?: string) => {
    params.push((a ?? b)!);
    return "1";
  });
  return { path: filled, params };
}

/** Very small TOML reader for `[project.scripts]` / `[tool.poetry.scripts]` tables. */
export function pyprojectScripts(text: string): string[] {
  const names: string[] = [];
  let inScripts = false;
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (header) {
      inScripts = header[1] === "project.scripts" || header[1] === "tool.poetry.scripts";
      continue;
    }
    const kv = inScripts ? /^\s*["']?([A-Za-z0-9_.-]+)["']?\s*=/.exec(line) : null;
    if (kv) names.push(kv[1]!);
  }
  return names;
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

async function discoverPython(root: string, surfaces: SurfaceProposal[], notes: string[]): Promise<void> {
  const pyproject = await readText(path.join(root, "pyproject.toml"));
  const requirements = `${pyproject ?? ""}\n${(await readText(path.join(root, "requirements.txt"))) ?? ""}`.toLowerCase();
  for (const name of pyproject ? pyprojectScripts(pyproject) : []) {
    surfaces.push({
      id: slug(name),
      kind: "cli",
      description: `the \`${name}\` command (install the project in your environment first)`,
      run: name,
      cases: [{ id: "help", args: ["--help"] }],
    });
  }

  const files = await sourceFiles(root, /\.py$/);
  const routes: Route[] = [];
  let app: { module: string; variable: string; framework: "fastapi" | "flask" } | undefined;
  for (const file of files) {
    const text = await readText(path.join(root, file));
    if (!text || text.length > MAX_FILE_BYTES) continue;
    routes.push(...findPythonRoutes(text, file));
    if (!app) {
      const m = /^(\w+)\s*=\s*(FastAPI|Flask)\(/m.exec(text);
      if (m) {
        const module = file.replace(/\.py$/, "").replace(/\/__init__$/, "").split("/").join(".");
        app = { module, variable: m[1]!, framework: m[2] === "FastAPI" ? "fastapi" : "flask" };
      }
    }
  }
  const framework = app?.framework ?? (/\bfastapi\b/.test(requirements) ? "fastapi" : /\bflask\b/.test(requirements) ? "flask" : undefined);
  if (routes.length === 0 && !framework) return;

  let start: string;
  if (app?.framework === "fastapi") start = `python -m uvicorn ${app.module}:${app.variable} --host 127.0.0.1 --port {port}`;
  else if (app?.framework === "flask") start = `python -m flask --app ${app.module}:${app.variable} run --host 127.0.0.1 --port {port}`;
  else {
    start = "python -m uvicorn main:app --host 127.0.0.1 --port {port}";
    notes.push("Could not find `app = FastAPI(...)` or `app = Flask(...)`: check the api surface's `start:` command.");
  }
  if (app?.module.includes(".")) notes.push(`The app module is \`${app.module}\`; if it is importable differently (for example from src/), adjust \`start:\`.`);

  const seen = new Set<string>();
  const cases = [];
  for (const r of routes) {
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ex = examplePythonPath(r.path);
    if (ex.params.length > 0) notes.push(`${key} (${r.file}): ${ex.params.join(", ")} filled with 1; use an id that exists in your test data.`);
    const isGet = r.method === "GET";
    cases.push({
      id: slug(`${r.method} ${r.path.replace(/<(?:\w+:)?(\w+)>/g, "$1").replace(/\{(\w+)(?::[^}]*)?\}/g, "$1")}`),
      ...(isGet ? {} : { method: r.method as "POST" }),
      path: ex.path,
      ...(isGet || r.method === "DELETE" ? {} : { body: {}, description: "TODO: fill in a realistic request body for your test data" }),
    });
  }
  const health = routes.find((r) => r.method === "GET" && /^\/(health|healthz|ping|status|ready)\b/.test(r.path));
  surfaces.push({
    id: surfaces.some((s) => s.id === "api") ? "py-api" : "api",
    kind: "http",
    description: framework ? `${framework} app` : "HTTP app",
    start,
    base_url: "http://127.0.0.1:{port}",
    ready: { path: health?.path ?? (framework === "fastapi" ? "/docs" : "/") },
    cases: uniqueIds(cases),
  });
}

/**
 * Add proposed surfaces to the text of a pin.yaml, keeping its comments and
 * skipping ids it already has. Returns the new text and the ids added.
 */
export function mergeIntoConfig(text: string, proposals: SurfaceProposal[]): { text: string; added: string[] } {
  const doc = parseDocument(text);
  let seq = doc.get("surfaces");
  if (!isSeq(seq)) {
    seq = doc.createNode([]);
    doc.set("surfaces", seq);
  }
  const s = seq as YAMLSeq;
  const existing = new Set(s.items.map((i) => (isMap(i) ? String(i.get("id")) : "")));
  const added: string[] = [];
  for (const p of proposals) {
    if (existing.has(p.id)) continue;
    s.items.push(doc.createNode(p));
    added.push(p.id);
  }
  if (s.items.length > 0) s.flow = false;
  return { text: doc.toString({ lineWidth: 0 }), added };
}

/** The proposals as a YAML snippet to paste under `surfaces:`. */
export function inventoryToYaml(inv: Inventory): string {
  const notes = inv.notes.map((n) => `# NOTE: ${n}`).join("\n");
  const body = inv.surfaces.length > 0 ? stringify({ surfaces: inv.surfaces }, { lineWidth: 0 }) : "surfaces: []\n";
  return `${notes}${notes ? "\n" : ""}${body}`;
}
