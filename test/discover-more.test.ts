import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  cargoBinaries,
  discoverProject,
  exampleFor,
  fillParams,
  findGoRoutes,
  findRailsRoutes,
  findRustRoutes,
  findSinatraRoutes,
  openApiCases,
  parseConfig,
  inventoryToYaml,
} from "../src/core/index.js";

const fixture = (name: string) => path.join(import.meta.dirname, "fixtures", name);
const routes = (rs: { method: string; path: string }[]) => rs.map((r) => `${r.method} ${r.path}`);

/** Proposals must always be valid pin.yaml. */
function assertValid(inv: Awaited<ReturnType<typeof discoverProject>>) {
  expect(() => parseConfig(`version: 1\nenvironment: { name: test }\n${inventoryToYaml(inv)}`, "pin.yaml")).not.toThrow();
}

describe("fillParams", () => {
  it("fills every framework's parameter syntax with 1", () => {
    expect(fillParams("/a/:id/b/{slug}/c/{rest...}/d/{n:[0-9]+}/e/<name>/f/<int:pk>/g/<path..>/h/*wild")).toEqual({
      path: "/a/1/b/1/c/1/d/1/e/1/f/1/g/1/h/1",
      params: ["id", "slug", "rest", "n", "name", "pk", "path", "wild"],
      named: "/a/id/b/slug/c/rest/d/n/e/name/f/pk/g/path/h/wild",
    });
  });
});

describe("Go", () => {
  it("reads net/http 1.22 patterns, Gin, Echo, Chi, Fiber and gorilla/mux", () => {
    const src = `
      mux.HandleFunc("GET /users/{id}", show)
      http.HandleFunc("/legacy", legacy)
      mux.Handle("POST /users", create)
      r.GET("/gin/:id", h)
      e.POST("/echo", h)
      r.Get("/chi/{id}", h)
      app.Delete("/fiber/:id", h)
      router.HandleFunc("/mux/{id}", h).Methods("PUT", "PATCH")
      resp, _ := http.Get("https://example.com/not-a-route")
    `;
    expect(routes(findGoRoutes(src, "main.go"))).toEqual([
      "GET /gin/:id",
      "POST /echo",
      "GET /chi/{id}",
      "DELETE /fiber/:id",
      "GET /users/{id}",
      "GET /legacy",
      "POST /users",
      "PUT /mux/{id}",
      "PATCH /mux/{id}",
    ]);
  });

  it("proposes `go run` commands and the server that ListenAndServes, skipping tests", async () => {
    const inv = await discoverProject(fixture("go-app"));
    assertValid(inv);
    expect(inv.surfaces.map((s) => s.id)).toEqual(["greet", "api"]);
    const [greet, api] = inv.surfaces as any[];
    expect(greet.run).toBe("go run ./cmd/greet");
    expect(api.start).toBe("go run .");
    expect(api.ready.path).toBe("/health");
    expect(api.cases.map((c: any) => `${c.method ?? "GET"} ${c.path}`)).toEqual(["GET /health", "GET /users/1", "POST /users"]);
  });
});

describe("Rust", () => {
  it("reads Axum chains, Actix and Rocket attributes", () => {
    const src = `
      Router::new()
        .route("/users", get(list).post(create))
        .route("/users/{id}", get(show).delete(remove))
        .route("/health", get(|| async { "ok" }));
      App::new().route("/actix", web::post().to(handler));
      #[get("/rocket/<name>")]
      fn hello(name: &str) -> String { format!("{name}") }
      #[delete("/items/{id}")]
      async fn delete_item() {}
    `;
    expect(routes(findRustRoutes(src, "main.rs"))).toEqual([
      "GET /rocket/<name>",
      "DELETE /items/{id}",
      "GET /users",
      "POST /users",
      "GET /users/{id}",
      "DELETE /users/{id}",
      "GET /health",
      "POST /actix",
    ]);
  });

  it("lists binaries from Cargo.toml and src/bin", () => {
    const toml = `[package]\nname = "shop"\n\n[[bin]]\nname = "admin"\npath = "tools/admin.rs"\n`;
    expect(cargoBinaries(toml, ["src/main.rs", "src/bin/report.rs", "src/bin/sync/main.rs", "src/lib.rs"])).toEqual([
      { name: "shop", file: "src/main.rs" },
      { name: "admin", file: "tools/admin.rs" },
      { name: "report", file: "src/bin/report.rs" },
      { name: "sync", file: "src/bin/sync/main.rs" },
    ]);
  });

  it("proposes the server binary as the api and the others as commands", async () => {
    const inv = await discoverProject(fixture("rust-app"));
    assertValid(inv);
    const [report, api] = inv.surfaces as any[];
    expect(report).toMatchObject({ id: "report", run: "cargo run --quiet --bin report --" });
    expect(api).toMatchObject({ id: "api", start: "cargo run --quiet --bin shop", ready: { path: "/health" } });
    expect(api.cases.map((c: any) => c.id)).toEqual(["get-health", "get-users", "post-users", "get-users-id", "delete-users-id"]);
  });
});

describe("Ruby", () => {
  it("expands Rails resources, members, collections, namespaces and scopes", async () => {
    const text = await readFile(path.join(fixture("rails-app"), "config", "routes.rb"), "utf8");
    expect(routes(findRailsRoutes(text))).toEqual([
      "GET /up",
      "GET /",
      "GET /users",
      "POST /users",
      "GET /users/:id",
      "GET /users/:user_id/posts",
      "POST /users/:id/activate",
      "GET /users/search",
      "GET /profile",
      "PATCH /profile",
      "GET /api/v1/categories",
      "POST /api/v1/categories",
      "GET /api/v1/categories/:id",
      "PATCH /api/v1/categories/:id",
      "GET /api/v1/ping",
      "POST /api/v1/ping",
    ]);
  });

  it("proposes a Rails server that waits on /up", async () => {
    const inv = await discoverProject(fixture("rails-app"));
    assertValid(inv);
    expect(inv.surfaces[0]).toMatchObject({ id: "api", start: "bin/rails server -b 127.0.0.1 -p {port}", ready: { path: "/up" } });
    expect(inv.notes.join("\n")).toContain("RAILS_ENV: test");
  });

  it("reads Sinatra routes and starts the app file", async () => {
    expect(routes(findSinatraRoutes(`get '/a/:x' do\nend\npost("/b") { 1 }\n  delete "/c" do`, "app.rb"))).toEqual(["GET /a/:x", "POST /b", "DELETE /c"]);
    const inv = await discoverProject(fixture("sinatra-app"));
    assertValid(inv);
    expect(inv.surfaces[0]).toMatchObject({ start: "bundle exec ruby app.rb -o 127.0.0.1 -p {port}", ready: { path: "/health" } });
  });
});

describe("OpenAPI", () => {
  it("builds cases with the spec's examples, base path and required query parameters", async () => {
    const inv = await discoverProject(fixture("openapi-app"));
    assertValid(inv);
    const api = inv.surfaces[0] as any;
    expect(api.description).toBe("Shop API (from docs/openapi.yaml)");
    expect(api.start).toMatch(/^TODO/);
    expect(api.cases).toEqual([
      { id: "list-users", path: "/v1/users?limit=10" },
      { id: "create-user", method: "POST", path: "/v1/users", body: { name: "Ada", email: "ada@example.com", role: "admin" } },
      { id: "get-user", path: "/v1/users/42" },
      { id: "delete-user", method: "DELETE", path: "/v1/users/42" },
      { id: "post-orders-orderid-items", method: "POST", path: "/v1/orders/1/items", body: { sku: "PEN-1", quantity: 2 } },
    ]);
    expect(inv.notes.join("\n")).toContain("orderId has no example in the spec");
  });

  it("reads Swagger 2 with basePath and body parameters", () => {
    const cases = openApiCases({
      swagger: "2.0",
      basePath: "/api",
      paths: { "/pets": { post: { parameters: [{ in: "body", name: "pet", schema: { type: "object", properties: { name: { type: "string", example: "Rex" } } } }] } } },
    });
    expect(cases).toEqual([{ id: "post-pets", method: "POST", path: "/api/pets", template: "/api/pets", body: { name: "Rex" }, guessed: [] }]);
  });

  it("makes examples from schemas, following $ref and allOf", () => {
    const spec = { components: { schemas: { Base: { type: "object", properties: { id: { type: "integer", minimum: 5 } } } } } };
    expect(exampleFor(spec, { allOf: [{ $ref: "#/components/schemas/Base" }, { type: "object", properties: { tags: { type: "array", items: { type: "string" } } } }] })).toEqual({ id: 5, tags: ["example"] });
  });

  it("fills request bodies of code-found routes and adds the operations the code reader missed", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "pin-openapi-"));
    try {
      await cp(fixture("express-app"), dir, { recursive: true });
      await writeFile(
        path.join(dir, "openapi.json"),
        JSON.stringify({
          openapi: "3.0.3",
          info: { title: "x", version: "1" },
          paths: {
            "/users": { post: { requestBody: { content: { "application/json": { example: { name: "Grace" } } } } } },
            "/users/{id}": { delete: { parameters: [{ name: "id", in: "path", example: 7 }] } },
            "/reports": { get: { operationId: "getReports" } },
          },
        }),
      );
      const inv = await discoverProject(dir);
      assertValid(inv);
      const api = inv.surfaces.find((s) => s.kind === "http") as any;
      expect(api.start).toBe("npm start");
      expect(api.cases.find((c: any) => c.method === "POST")).toEqual({ id: "post-users", method: "POST", path: "/users", body: { name: "Grace" } });
      expect(api.cases.find((c: any) => c.method === "DELETE").path).toBe("/users/7");
      expect(api.cases.at(-1)).toEqual({ id: "get-reports", path: "/reports" });
      expect(inv.notes.join("\n")).toContain("2 cases improved with its examples, 1 operations added");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
