/**
 * OpenAPI discovery: an `openapi.yaml` / `swagger.json` in the repository lists
 * every operation, often with examples. Its operations become HTTP cases, with
 * example path parameters and request bodies where the spec provides them.
 *
 * If another reader already proposed an HTTP surface (it knows how to start the
 * app), the spec's cases are merged into it. Otherwise a new surface is proposed
 * and its `start:` is left for a person to fill in.
 */
import path from "node:path";
import { parse } from "yaml";
import { apiId, readText, slug, sourceFiles, uniqueIds, type SurfaceProposal } from "./discover-util.js";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const SPEC_FILE = /(?:^|\/)(?:openapi|swagger)(?:[.-][\w.-]*)?\.(?:ya?ml|json)$/i;

export interface OpenApiCase {
  id: string;
  method: string;
  path: string;
  body?: unknown;
  /** The spec's path with its base path, parameters still in braces: `/v1/users/{id}`. */
  template: string;
  /** Parameters that had no example and were filled with 1. */
  guessed: string[];
}

/** Follow a local `$ref` (`#/components/schemas/User`), at most a few levels deep. */
function resolve(spec: Obj, v: unknown, depth = 0): unknown {
  if (!isObj(v) || typeof v.$ref !== "string" || depth > 8) return v;
  const parts = v.$ref.replace(/^#\//, "").split("/").map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur: unknown = spec;
  for (const p of parts) cur = isObj(cur) ? cur[p] : undefined;
  return resolve(spec, cur, depth + 1);
}

/** An example value for a schema: its example, default or first enum value, else one built from its properties. */
export function exampleFor(spec: Obj, schema: unknown, depth = 0): unknown {
  const s = resolve(spec, schema);
  if (!isObj(s) || depth > 6) return undefined;
  if (s.example !== undefined) return s.example;
  if (Array.isArray(s.examples) && s.examples.length > 0) return s.examples[0];
  if (s.default !== undefined) return s.default;
  if (Array.isArray(s.enum) && s.enum.length > 0) return s.enum[0];
  const all = (Array.isArray(s.allOf) ? s.allOf : []).map((x) => exampleFor(spec, x, depth + 1));
  if (all.length > 0 && all.every(isObj)) return Object.assign({}, ...all);
  const one = Array.isArray(s.oneOf) ? s.oneOf[0] : Array.isArray(s.anyOf) ? s.anyOf[0] : undefined;
  if (one) return exampleFor(spec, one, depth + 1);
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type;
  if (type === "object" || isObj(s.properties)) {
    const props = isObj(s.properties) ? s.properties : {};
    const required = Array.isArray(s.required) ? (s.required as string[]) : Object.keys(props);
    const out: Obj = {};
    for (const key of required) {
      const v = exampleFor(spec, props[key], depth + 1);
      if (v !== undefined) out[key] = v;
    }
    return out;
  }
  if (type === "array") {
    const item = exampleFor(spec, s.items, depth + 1);
    return item === undefined ? [] : [item];
  }
  if (type === "string") return s.format === "date-time" ? "2026-01-01T00:00:00Z" : s.format === "date" ? "2026-01-01" : s.format === "email" ? "ada@example.com" : "example";
  if (type === "integer" || type === "number") return typeof s.minimum === "number" ? s.minimum : 1;
  if (type === "boolean") return true;
  return undefined;
}

/** A parameter's example. Only values the spec states: a made-up "example" string is no better than 1. */
function paramExample(spec: Obj, p: Obj): unknown {
  if (p.example !== undefined) return p.example;
  if (isObj(p.examples)) {
    const first = resolve(spec, Object.values(p.examples)[0]);
    if (isObj(first) && first.value !== undefined) return first.value;
  }
  const schema = resolve(spec, p.schema ?? p);
  if (!isObj(schema)) return undefined;
  if (schema.example !== undefined) return schema.example;
  if (Array.isArray(schema.examples) && schema.examples.length > 0) return schema.examples[0];
  if (schema.default !== undefined) return schema.default;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  return undefined;
}

function bodyExample(spec: Obj, op: Obj, params: Obj[]): unknown {
  const rb = resolve(spec, op.requestBody);
  if (isObj(rb) && isObj(rb.content)) {
    const media = (rb.content["application/json"] ?? Object.values(rb.content)[0]) as unknown;
    if (isObj(media)) {
      if (media.example !== undefined) return media.example;
      if (isObj(media.examples)) {
        const first = resolve(spec, Object.values(media.examples)[0]);
        if (isObj(first) && first.value !== undefined) return first.value;
      }
      return exampleFor(spec, media.schema);
    }
  }
  // Swagger 2: a parameter `in: body`
  const body = params.find((p) => p.in === "body");
  return body ? exampleFor(spec, body.schema) : undefined;
}

/** The path prefix from `servers[0].url` (OpenAPI 3) or `basePath` (Swagger 2). */
function basePath(spec: Obj): string {
  if (typeof spec.basePath === "string") return spec.basePath.replace(/\/$/, "");
  const url = Array.isArray(spec.servers) && isObj(spec.servers[0]) ? spec.servers[0].url : undefined;
  if (typeof url !== "string") return "";
  const p = url.replace(/^[a-z]+:\/\/[^/]+/i, "").replace(/\{[^}]+\}/g, "");
  return p.startsWith("/") ? p.replace(/\/$/, "") : "";
}

/** Turn a parsed OpenAPI 3 or Swagger 2 document into cases. */
export function openApiCases(spec: Obj): OpenApiCase[] {
  if (!isObj(spec.paths)) return [];
  const prefix = basePath(spec);
  const out: OpenApiCase[] = [];
  for (const [rawPath, item] of Object.entries(spec.paths)) {
    if (!isObj(item)) continue;
    const shared = (Array.isArray(item.parameters) ? item.parameters : []).map((p) => resolve(spec, p)).filter(isObj);
    for (const method of METHODS) {
      const op = item[method];
      if (!isObj(op)) continue;
      const own = (Array.isArray(op.parameters) ? op.parameters : []).map((p) => resolve(spec, p)).filter(isObj);
      const params = [...shared.filter((s) => !own.some((o) => o.name === s.name && o.in === s.in)), ...own];
      const guessed: string[] = [];
      let p = rawPath.replace(/\{([^}]+)\}/g, (_, name: string) => {
        const decl = params.find((x) => x.in === "path" && x.name === name);
        const ex = decl ? paramExample(spec, decl) : undefined;
        if (ex === undefined || ex === null || typeof ex === "object") {
          guessed.push(name);
          return "1";
        }
        return encodeURIComponent(String(ex));
      });
      const query = params
        .filter((x) => x.in === "query" && x.required === true)
        .map((x) => [String(x.name), paramExample(spec, x)] as const)
        .filter(([, v]) => v !== undefined && typeof v !== "object")
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
      if (query.length > 0) p += `?${query.join("&")}`;
      const body = method === "get" || method === "delete" ? undefined : bodyExample(spec, op, params);
      const named = rawPath.replace(/\{([^}]+)\}/g, "$1");
      out.push({
        id: slug(typeof op.operationId === "string" ? op.operationId.replace(/([a-z0-9])([A-Z])/g, "$1-$2") : `${method} ${named}`),
        method: method.toUpperCase(),
        path: prefix + p,
        template: prefix + rawPath,
        ...(body === undefined ? {} : { body }),
        guessed,
      });
    }
  }
  return out;
}

/** Find and parse the first OpenAPI or Swagger file in the repository. */
export async function findOpenApi(root: string): Promise<{ file: string; spec: Obj } | undefined> {
  const files = (await sourceFiles(root, /\.(?:ya?ml|json)$/i, { includeTests: true })).filter((f) => SPEC_FILE.test(f));
  files.sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  for (const file of files) {
    const text = await readText(path.join(root, file));
    if (!text) continue;
    let spec: unknown;
    try {
      spec = parse(text);
    } catch {
      continue;
    }
    if (isObj(spec) && (typeof spec.openapi === "string" || spec.swagger === "2.0") && isObj(spec.paths)) return { file, spec };
  }
  return undefined;
}

export async function discoverOpenApi(root: string, surfaces: SurfaceProposal[], notes: string[]): Promise<void> {
  const found = await findOpenApi(root);
  if (!found) return;
  const cases = openApiCases(found.spec);
  if (cases.length === 0) return;
  for (const c of cases) {
    if (c.guessed.length > 0) notes.push(`${c.method} ${c.path} (${found.file}): ${c.guessed.join(", ")} has no example in the spec, filled with 1.`);
  }
  const toCase = (c: OpenApiCase) => ({
    id: c.id,
    ...(c.method === "GET" ? {} : { method: c.method as "POST" }),
    path: c.path,
    ...(c.body === undefined ? {} : { body: c.body as Obj }),
  });

  const http = surfaces.find((s) => s.kind === "http");
  if (http && http.kind === "http") {
    // The framework reader knows how to start the app; the spec knows the examples.
    const existing = http.cases ?? [];
    const remaining = new Set(cases);
    const matcher = (t: string) => new RegExp(`^${t.split(/\{[^}]+\}/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/]+")}/?$`);
    let improved = 0;
    for (const e of existing) {
      const c = [...remaining].find((x) => x.method === (e.method ?? "GET") && matcher(x.template).test(e.path.replace(/\?.*$/, "")));
      if (!c) continue;
      remaining.delete(c);
      let better = false;
      // The code reader filled parameters with 1; the spec may have real example ids.
      if (c.guessed.length === 0 && c.path !== e.path) {
        e.path = c.path;
        better = true;
      }
      if (c.body !== undefined && isObj(e.body) && Object.keys(e.body).length === 0) {
        e.body = c.body as Obj;
        delete e.description;
        better = true;
      }
      if (better) improved++;
    }
    http.cases = uniqueIds([...existing, ...[...remaining].map(toCase)]);
    notes.push(`Used ${found.file}: ${improved} cases improved with its examples, ${remaining.size} operations added that the code reader missed.`);
    return;
  }

  const title = isObj(found.spec.info) && typeof found.spec.info.title === "string" ? found.spec.info.title : "HTTP API";
  surfaces.push({
    id: apiId(surfaces, "openapi"),
    kind: "http",
    description: `${title} (from ${found.file})`,
    start: "TODO: the command that starts the API on {port}",
    base_url: "http://127.0.0.1:{port}",
    ready: { path: "/" },
    cases: uniqueIds(cases.map(toCase)),
  });
  notes.push(`Cases come from ${found.file}. Set \`start:\` to the command that starts the API, and \`ready.path\` to a cheap GET endpoint.`);
}
