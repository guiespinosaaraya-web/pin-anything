/**
 * Go discovery: `main` packages become CLI surfaces run with `go run`, and HTTP
 * routes (net/http, Gin, Echo, Chi, Fiber, gorilla/mux) become an HTTP surface
 * started from the package that serves them.
 */
import path from "node:path";
import { apiId, healthPath, MAX_FILE_BYTES, readText, routeCases, slug, sourceFiles, type Route, type SurfaceProposal } from "./discover-util.js";

const METHODS = "GET|POST|PUT|PATCH|DELETE";
// Gin, Echo (r.GET), Chi, Fiber (r.Get): a router variable, a method, then a path literal.
const METHOD_CALL = new RegExp(`\\b\\w+\\s*\\.\\s*(${METHODS}|Get|Post|Put|Patch|Delete)\\(\\s*["\`](\\/[^"\`]*)["\`]`, "g");
// net/http and gorilla/mux: HandleFunc("/x"), Handle("GET /x/{id}") (Go 1.22 patterns), .Methods("POST").
const HANDLE = new RegExp(`\\.\\s*(?:HandleFunc|Handle)\\(\\s*["\`](?:(${METHODS})\\s+)?(?:[\\w.-]+)?(\\/[^"\`]*)["\`]([^\\n]*)`, "g");

/** Find HTTP routes in Go source. */
export function findGoRoutes(text: string, file: string): Route[] {
  const out: Route[] = [];
  for (const m of text.matchAll(METHOD_CALL)) out.push({ method: m[1]!.toUpperCase(), path: m[2]!, file });
  for (const m of text.matchAll(HANDLE)) {
    // gorilla/mux: .HandleFunc("/x", h).Methods("POST", "PUT")
    const muxMethods = /\.Methods\(([^)]*)\)/.exec(m[3] ?? "")?.[1];
    const methods = m[1] ? [m[1]] : muxMethods ? [...muxMethods.matchAll(/"(\w+)"/g)].map((x) => x[1]!.toUpperCase()) : ["GET"];
    for (const method of methods) out.push({ method, path: m[2]!, file });
  }
  return out;
}

const isMain = (text: string) => /^package main\b/m.test(text) && /^func main\(\)/m.test(text);
const serves = (text: string) => /\b(?:ListenAndServe(?:TLS)?|\.Run\(|\.Start\(|\.Listen\()/.test(text);

/** `go run` target for a package directory: `.` or `./cmd/x`. */
const target = (dir: string) => (dir === "." ? "." : `./${dir}`);

export async function discoverGo(root: string, surfaces: SurfaceProposal[], notes: string[]): Promise<void> {
  const gomod = await readText(path.join(root, "go.mod"));
  if (!gomod) return;
  const module = /^module\s+(\S+)/m.exec(gomod)?.[1] ?? "app";

  const files = await sourceFiles(root, /\.go$/);
  const mains = new Map<string, { serves: boolean }>();
  const routes: Route[] = [];
  for (const file of files) {
    const text = await readText(path.join(root, file));
    if (!text || text.length > MAX_FILE_BYTES) continue;
    routes.push(...findGoRoutes(text, file));
    const dir = path.posix.dirname(file);
    if (isMain(text) || mains.has(dir)) {
      const entry = mains.get(dir) ?? { serves: false };
      if (isMain(text)) mains.set(dir, entry);
      if (serves(text)) entry.serves = true;
    }
  }
  // Files of a main package other than the one with func main() can hold ListenAndServe too.
  for (const file of files) {
    const dir = path.posix.dirname(file);
    const entry = mains.get(dir);
    if (entry && !entry.serves) {
      const text = await readText(path.join(root, file));
      if (text && serves(text)) entry.serves = true;
    }
  }

  const server = [...mains].find(([, m]) => m.serves)?.[0];
  for (const [dir] of mains) {
    if (routes.length > 0 && dir === server) continue;
    const name = dir === "." ? module.split("/").at(-1)! : path.posix.basename(dir);
    surfaces.push({
      id: slug(name),
      kind: "cli",
      description: `the \`${name}\` command`,
      run: `go run ${target(dir)}`,
      cases: [{ id: "help", args: ["--help"] }],
    });
  }
  if (mains.size > 0) notes.push("Go commands run with `go run`, which compiles on every case. For faster runs, build once and point `run:` at the binary.");

  if (routes.length === 0) return;
  if (!server) notes.push("Found Go routes but no main package that calls ListenAndServe, Run or Start: check the api surface's `start:` command.");
  surfaces.push({
    id: apiId(surfaces, "go"),
    kind: "http",
    description: "Go HTTP server",
    start: `go run ${target(server ?? ".")}`,
    base_url: "http://127.0.0.1:{port}",
    ready: { path: healthPath(routes) ?? "/" },
    cases: routeCases(routes, notes),
  });
  notes.push("The Go api surface passes the port as the PORT variable: make sure the server listens on os.Getenv(\"PORT\").");
  notes.push("Routes inside groups (r.Group(\"/api\"), r.Route, PathPrefix) are listed without the group's prefix: add it where needed.");
}
