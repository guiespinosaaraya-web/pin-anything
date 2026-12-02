/**
 * Ruby discovery: Rails routes (config/routes.rb, including resources and
 * namespaces), Sinatra routes, and gem executables in exe/.
 */
import path from "node:path";
import { readdir } from "node:fs/promises";
import { apiId, healthPath, MAX_FILE_BYTES, readText, routeCases, slug, sourceFiles, type Route, type SurfaceProposal } from "./discover-util.js";

const ACTIONS: Record<string, [string, string]> = {
  index: ["GET", ""],
  new: ["GET", "/new"],
  create: ["POST", ""],
  show: ["GET", "/:id"],
  edit: ["GET", "/:id/edit"],
  update: ["PATCH", "/:id"],
  destroy: ["DELETE", "/:id"],
};
const SINGULAR_ACTIONS = ["new", "create", "show", "edit", "update", "destroy"];

function symbols(list: string | undefined): string[] | undefined {
  if (list === undefined) return undefined;
  return [...list.matchAll(/:(\w+)|["'](\w+)["']/g)].map((m) => (m[1] ?? m[2])!);
}

const join = (prefix: string, p: string) => {
  const joined = `${prefix}/${p.replace(/^\/+/, "")}`.replace(/\/+/g, "/");
  return joined.length > 1 ? joined.replace(/\/$/, "") : joined;
};

interface Frame {
  /** Prefix for routes inside the block. */
  prefix: string;
  /** For a resources block: its collection path and member path, for `collection do` / `member do`. */
  collection?: string;
  member?: string;
}

/** Read Rails routes from config/routes.rb. Covers the common DSL; unusual constructs are skipped. */
export function findRailsRoutes(text: string, file = "config/routes.rb"): Route[] {
  const out: Route[] = [];
  const stack: Frame[] = [{ prefix: "" }];
  const top = () => stack.at(-1)!;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (line === "") continue;
    if (/^end\b/.test(line)) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const opensBlock = /\bdo(\s*\|[^|]*\|)?$/.test(line);
    const prefix = top().prefix;
    let pushed: Frame | undefined;

    let m: RegExpExecArray | null;
    if ((m = /^namespace\s+:(\w+)/.exec(line))) {
      pushed = { prefix: join(prefix, m[1]!) };
    } else if ((m = /^scope\s*\(?\s*(?:path:\s*)?["']([^"']*)["']/.exec(line))) {
      pushed = { prefix: join(prefix, m[1]!) };
    } else if ((m = /^resources?\s+:(\w+)(.*)$/.exec(line))) {
      const singular = line.startsWith("resource ");
      const name = m[1]!;
      const rest = m[2] ?? "";
      const pathOpt = /\bpath:\s*["']([^"']+)["']/.exec(rest)?.[1];
      const base = join(prefix, pathOpt ?? name);
      const only = symbols(/\bonly:\s*(\[[^\]]*\]|:\w+)/.exec(rest)?.[1]);
      const except = symbols(/\bexcept:\s*(\[[^\]]*\]|:\w+)/.exec(rest)?.[1]) ?? [];
      const all = singular ? SINGULAR_ACTIONS : Object.keys(ACTIONS);
      for (const action of all) {
        if ((only && !only.includes(action)) || except.includes(action)) continue;
        const [method, suffix] = ACTIONS[action]!;
        out.push({ method, path: base + (singular ? suffix.replace("/:id", "") : suffix), file });
      }
      const member = singular ? base : `${base}/:id`;
      pushed = { prefix: singular ? base : `${base}/:${name.replace(/ies$/, "y").replace(/s$/, "")}_id`, collection: base, member };
    } else if (/^member\b/.test(line)) {
      const r = [...stack].reverse().find((f) => f.member);
      pushed = { prefix: r?.member ?? prefix };
    } else if (/^collection\b/.test(line)) {
      const r = [...stack].reverse().find((f) => f.collection);
      pushed = { prefix: r?.collection ?? prefix };
    } else if ((m = /^root\b/.exec(line))) {
      out.push({ method: "GET", path: prefix || "/", file });
    } else if ((m = /^(get|post|put|patch|delete)\s*\(?\s*(?:["']([^"']+)["']|:(\w+))/.exec(line))) {
      out.push({ method: m[1]!.toUpperCase(), path: join(prefix, (m[2] ?? m[3])!), file });
    } else if ((m = /^match\s+["']([^"']+)["'].*\bvia:\s*(\[[^\]]*\]|:\w+)/.exec(line))) {
      for (const v of symbols(m[2]) ?? []) if (v !== "all") out.push({ method: v.toUpperCase(), path: join(prefix, m[1]!), file });
    }
    if (opensBlock) stack.push(pushed ?? { prefix });
  }
  return out;
}

const SINATRA_ROUTE = /^\s*(get|post|put|patch|delete)\s*\(?\s*["'](\/[^"']*)["']\s*\)?\s*(?:do\b|\{)/gm;

/** Find Sinatra routes (`get "/hello/:name" do`). */
export function findSinatraRoutes(text: string, file: string): Route[] {
  return [...text.matchAll(SINATRA_ROUTE)].map((m) => ({ method: m[1]!.toUpperCase(), path: m[2]!, file }));
}

export async function discoverRuby(root: string, surfaces: SurfaceProposal[], notes: string[]): Promise<void> {
  const gemfile = (await readText(path.join(root, "Gemfile"))) ?? "";
  const gemspec = (await readdir(root).catch(() => [] as string[])).find((f) => f.endsWith(".gemspec"));
  if (!gemfile && !gemspec) return;

  // Gem executables in exe/
  if (gemspec) {
    const exes = await readdir(path.join(root, "exe")).catch(() => [] as string[]);
    for (const name of exes.sort()) {
      if (name.startsWith(".")) continue;
      surfaces.push({
        id: slug(name),
        kind: "cli",
        description: `the \`${name}\` executable`,
        run: `ruby -Ilib exe/${name}`,
        cases: [{ id: "help", args: ["--help"] }],
      });
    }
  }

  // Rails
  const routesRb = await readText(path.join(root, "config", "routes.rb"));
  if (routesRb && /\bgem\s+["']rails["']/.test(gemfile)) {
    const routes = findRailsRoutes(routesRb);
    if (routes.length === 0) return;
    surfaces.push({
      id: apiId(surfaces, "rails"),
      kind: "http",
      description: "Rails app",
      start: "bin/rails server -b 127.0.0.1 -p {port}",
      base_url: "http://127.0.0.1:{port}",
      ready: { path: healthPath(routes) ?? "/", timeout_ms: 60_000 },
      cases: routeCases(routes, notes),
    });
    notes.push("Rails: add `RAILS_ENV: test` under environment.vars and prepare that database (bin/rails db:prepare) before capturing.");
    notes.push("Rails routes come from config/routes.rb. Routes from engines, concerns and constraints are not listed.");
    return;
  }

  // Sinatra
  const files = await sourceFiles(root, /\.rb$/);
  const routes: Route[] = [];
  let appFile: string | undefined;
  for (const file of files) {
    const text = await readText(path.join(root, file));
    if (!text || text.length > MAX_FILE_BYTES || !/\bsinatra\b|Sinatra::Base/i.test(text)) continue;
    const found = findSinatraRoutes(text, file);
    if (found.length > 0 && !appFile) appFile = file;
    routes.push(...found);
  }
  if (routes.length === 0) return;
  const rackup = await readText(path.join(root, "config.ru"));
  const bundle = gemfile ? "bundle exec " : "";
  surfaces.push({
    id: apiId(surfaces, "ruby"),
    kind: "http",
    description: "Sinatra app",
    start: rackup ? `${bundle}rackup -o 127.0.0.1 -p {port}` : `${bundle}ruby ${appFile} -o 127.0.0.1 -p {port}`,
    base_url: "http://127.0.0.1:{port}",
    ready: { path: healthPath(routes) ?? "/" },
    cases: routeCases(routes, notes),
  });
}
