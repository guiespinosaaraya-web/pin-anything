/**
 * Rust discovery: binaries from Cargo.toml become CLI surfaces run with
 * `cargo run`, and routes (Axum, Actix Web, Rocket, Poem-style attributes) become
 * an HTTP surface started from the binary that serves them.
 */
import path from "node:path";
import { apiId, closingParen, healthPath, MAX_FILE_BYTES, readText, routeCases, slug, sourceFiles, type Route, type SurfaceProposal } from "./discover-util.js";

const ATTRIBUTE = /#\[\s*(get|post|put|patch|delete)\s*\(\s*"(\/[^"]*)"/g;
const ROUTE_CALL = /\.route\(\s*"(\/[^"]*)"\s*,/g;
const HANDLER_METHOD = /\b(?:web::)?(get|post|put|patch|delete)\s*\(/g;

/** Find HTTP routes in Rust source. */
export function findRustRoutes(text: string, file: string): Route[] {
  const out: Route[] = [];
  // Actix, Rocket: #[get("/users/{id}")]
  for (const m of text.matchAll(ATTRIBUTE)) out.push({ method: m[1]!.toUpperCase(), path: m[2]!, file });
  // Axum: .route("/users/:id", get(show).delete(remove)); Actix: .route("/x", web::post().to(h))
  for (const m of text.matchAll(ROUTE_CALL)) {
    const open = m.index! + m[0].indexOf("(");
    const close = closingParen(text, open, '"');
    const handlers = text.slice(m.index! + m[0].length, close === -1 ? undefined : close);
    const methods = new Set([...handlers.matchAll(HANDLER_METHOD)].map((x) => x[1]!.toUpperCase()));
    for (const method of methods.size > 0 ? methods : ["GET"]) out.push({ method, path: m[1]!, file });
  }
  return out;
}

/** Binary names and their source files, from Cargo.toml and the src/ layout. */
export function cargoBinaries(cargoToml: string, srcFiles: string[]): { name: string; file: string }[] {
  const pkg = /^\[package\][^[]*?^name\s*=\s*"([^"]+)"/ms.exec(cargoToml)?.[1];
  const bins: { name: string; file: string }[] = [];
  for (const block of cargoToml.split(/^\[\[bin\]\]\s*$/m).slice(1)) {
    const body = block.split(/^\[/m)[0]!;
    const name = /^name\s*=\s*"([^"]+)"/m.exec(body)?.[1];
    if (name) bins.push({ name, file: /^path\s*=\s*"([^"]+)"/m.exec(body)?.[1] ?? `src/bin/${name}.rs` });
  }
  if (pkg && srcFiles.includes("src/main.rs") && !bins.some((b) => b.file === "src/main.rs")) bins.unshift({ name: pkg, file: "src/main.rs" });
  for (const f of srcFiles) {
    const m = /^src\/bin\/([^/]+?)(?:\.rs|\/main\.rs)$/.exec(f);
    if (m && !bins.some((b) => b.file === f)) bins.push({ name: m[1]!, file: f });
  }
  return bins;
}

const serves = (text: string) => /\b(?:axum::serve|HttpServer::new|rocket::build|#\[(?:rocket::)?launch\]|\.bind\(|TcpListener::bind)/.test(text);

export async function discoverRust(root: string, surfaces: SurfaceProposal[], notes: string[]): Promise<void> {
  const cargo = await readText(path.join(root, "Cargo.toml"));
  if (!cargo) return;
  if (/^\[workspace\]/m.test(cargo) && !/^\[package\]/m.test(cargo)) {
    notes.push("Cargo.toml is a workspace: run `pin discover` in each member crate, or add its binaries by hand.");
    return;
  }
  const files = await sourceFiles(root, /\.rs$/);
  const bins = cargoBinaries(cargo, files);
  const many = bins.length > 1;
  const routes: Route[] = [];
  let server: string | undefined;
  for (const file of files) {
    const text = await readText(path.join(root, file));
    if (!text || text.length > MAX_FILE_BYTES) continue;
    routes.push(...findRustRoutes(text, file));
    const bin = bins.find((b) => b.file === file);
    if (bin && !server && serves(text)) server = bin.name;
  }
  const run = (name: string) => `cargo run --quiet${many ? ` --bin ${name}` : ""}`;

  for (const b of bins) {
    if (routes.length > 0 && (b.name === server || (!server && !many))) continue;
    surfaces.push({
      id: slug(b.name),
      kind: "cli",
      description: `the \`${b.name}\` binary`,
      run: `${run(b.name)} --`,
      cases: [{ id: "help", args: ["--help"] }],
    });
  }
  if (bins.length > 0) notes.push("Rust binaries run with `cargo run`, which builds first. Run `cargo build` before capturing so the first case does not time out, or point `run:` at target/debug/<name>.");

  if (routes.length === 0) return;
  const name = server ?? bins[0]?.name;
  surfaces.push({
    id: apiId(surfaces, "rust"),
    kind: "http",
    description: "Rust HTTP server",
    start: name ? run(name) : "cargo run --quiet",
    base_url: "http://127.0.0.1:{port}",
    ready: { path: healthPath(routes) ?? "/", timeout_ms: 120_000 },
    cases: routeCases(routes, notes),
  });
  notes.push("The Rust api surface passes the port as the PORT variable: make sure the server binds to it. ready.timeout_ms is 2 minutes to leave time to compile.");
  notes.push("Routes inside nested routers (.nest(\"/api\", …), web::scope) are listed without the prefix: add it where needed.");
}
