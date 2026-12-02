# What `pin discover` finds

`pin discover` reads the repository. It never runs anything. It proposes surfaces in `pin.yaml` shape: commands with a `--help` case, and HTTP apps with one case per route. Review them before you capture. Discovery finds entry points, but you choose the inputs: real ids, real request bodies, and error cases.

| Language | Commands | HTTP routes | How the app is started |
| --- | --- | --- | --- |
| Node | `bin` in package.json | Express-style `app.get("/x")`, `router.post(…)` (Express, Fastify, Koa, Hono…) | `npm start` (or `npm run dev`) |
| Python | `[project.scripts]`, `[tool.poetry.scripts]` | FastAPI (`@app.get`), Flask (`@app.route`, blueprints) | `python -m uvicorn` / `python -m flask` |
| Go | every `package main` (`go run ./cmd/x`) | net/http (including Go 1.22 `"GET /users/{id}"` patterns), Gin, Echo, Chi, Fiber, gorilla/mux | `go run` on the main package that calls `ListenAndServe`, `Run` or `Start` |
| Rust | `src/main.rs`, `src/bin/*`, `[[bin]]` (`cargo run --bin x`) | Axum `.route("/x", get(h).post(h))`, Actix and Rocket attributes (`#[get("/x")]`), Actix `web::get()` | `cargo run` on the binary that serves |
| Ruby | gem executables in `exe/` | Rails `config/routes.rb` (resources, member, collection, namespace, scope, match), Sinatra | `bin/rails server`, or `ruby app.rb` / `rackup` |
| OpenAPI | | Every operation in `openapi.*` or `swagger.*` (OpenAPI 3 and Swagger 2) | From the code readers above, or a `start:` for you to fill in |

## Parameters and examples

Route parameters in any syntax (`:id`, `{id}`, `<id>`, `<int:id>`, `*rest`) are filled with `1`, and a note asks you to use an id that exists in your test data. Request bodies start as `{}` with a `TODO`.

An OpenAPI file makes this better. Its examples fill path parameters, required query parameters and request bodies. Where it has none, an example is built from the schema: `example`, `default`, the first `enum` value, `$ref`, `allOf`, and the required properties. When a code reader already found the app, the spec's examples are merged into its cases, and operations the code reader missed are added.

## Limits

- Routes registered under a prefix (`r.Group("/api")`, Axum `.nest`, Actix `web::scope`, Express `app.use("/api", router)`) are listed without the prefix. For Go and Rust, a note says so.
- Rails routes from engines, concerns and constraints are not listed.
- Go and Rust commands run through `go run` and `cargo run`, which compile first. Build once before capturing, or point `run:` at the built binary.
