import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import { pathToFileURL } from "node:url";
import { discoverProject, findRoutes, mergeIntoConfig, parseConfig, pyprojectScripts, slug, CONFIG_TEMPLATE } from "../src/core/index.js";

const fixture = path.join(import.meta.dirname, "fixtures", "express-app");

describe("slug and findRoutes", () => {
  it("makes ids safe for pin.yaml", () => {
    expect(slug("GET /users/:id")).toBe("get-users-id");
    expect(slug("@@@")).toBe("root");
  });

  it("finds app.* and router.* routes with any quotes", () => {
    const text = `app.get('/a', h); router.post("/b", h); api.put(\`/c\`, h); foo.get("/nope", h); app.use("/x", r)`;
    expect(findRoutes(text, "f.js").map((r) => `${r.method} ${r.path}`)).toEqual(["GET /a", "POST /b", "PUT /c"]);
  });
});

describe("discoverProject (Node)", () => {
  it("proposes CLI and HTTP surfaces from package.json and Express routes", async () => {
    const inv = await discoverProject(fixture);
    expect(inv.surfaces).toEqual([
      {
        id: "shop-admin",
        kind: "cli",
        description: "the `shop-admin` command",
        run: "node bin/admin.js",
        cases: [
          { id: "help", args: ["--help"] },
          { id: "version", args: ["--version"] },
        ],
      },
      {
        id: "api",
        kind: "http",
        description: "express app",
        start: "npm start",
        base_url: "http://127.0.0.1:{port}",
        ready: { path: "/health" },
        cases: [
          { id: "get-users", path: "/users" },
          { id: "post-users", method: "POST", path: "/users", body: {}, description: "TODO: fill in a realistic request body for your test data" },
          { id: "delete-users-id", method: "DELETE", path: "/users/1" },
          { id: "get-health", path: "/health" },
          { id: "get-products-productid-reviews", path: "/products/1/reviews" },
        ],
      },
    ]);
    expect(inv.notes.join("\n")).toMatch(/DELETE \/users\/:id .*:id filled with 1/);
    expect(inv.notes.join("\n")).toMatch(/process\.env\.PORT/);
  });

  it("proposes nothing for an empty folder, and says so", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "pin-disc-"));
    try {
      expect(await discoverProject(dir)).toEqual({ surfaces: [], notes: [expect.stringMatching(/Nothing found/)] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("mergeIntoConfig", () => {
  it("adds new surfaces, keeps existing ones and comments, and stays valid", async () => {
    const inv = await discoverProject(fixture);
    const first = mergeIntoConfig(CONFIG_TEMPLATE, inv.surfaces);
    expect(first.added).toEqual(["shop-admin", "api"]);
    expect(first.text).toContain("# Capturing runs your app for real.");
    expect(parseConfig(first.text).surfaces.map((s) => s.id)).toEqual(["shop-admin", "api"]);
    const again = mergeIntoConfig(first.text, inv.surfaces);
    expect(again.added).toEqual([]);
  });
});

describe("pin discover", () => {
  it("prints proposals, and --write creates a valid pin.yaml", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "pin-disc-"));
    try {
      await cp(fixture, dir, { recursive: true });
      const out: string[] = [];
      const io = { out: (l: string) => out.push(l), err: (l: string) => out.push(l), cwd: dir };
      expect(await run(["discover"], io)).toBe(0);
      expect(out.join("\n")).toContain("id: shop-admin");
      out.length = 0;
      expect(await run(["discover", "--write"], io)).toBe(0);
      expect(out[0]).toBe("added to pin.yaml: shop-admin, api");
      const cfg = parseConfig(await readFile(path.join(dir, "pin.yaml"), "utf8"));
      expect(cfg.surfaces).toHaveLength(2);
      await writeFile(path.join(dir, "keep.txt"), "");
      out.length = 0;
      expect(await run(["discover", "--write"], io)).toBe(0);
      expect(out[0]).toBe("pin.yaml already has every proposed surface.");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("discoverProject (Python)", () => {
  it("finds FastAPI routes, the app module and [project.scripts]", async () => {
    const inv = await discoverProject(path.join(fixture, "..", "fastapi-app"));
    expect(inv.surfaces).toEqual([
      { id: "inventory", kind: "cli", description: expect.stringContaining("`inventory`"), run: "inventory", cases: [{ id: "help", args: ["--help"] }] },
      { id: "inv-admin", kind: "cli", description: expect.any(String), run: "inv-admin", cases: [{ id: "help", args: ["--help"] }] },
      {
        id: "api",
        kind: "http",
        description: "fastapi app",
        start: "python -m uvicorn app.main:app --host 127.0.0.1 --port {port}",
        base_url: "http://127.0.0.1:{port}",
        ready: { path: "/health" },
        cases: [
          { id: "get-health", path: "/health" },
          { id: "get-items-item-id", path: "/items/1" },
          { id: "post-items", method: "POST", path: "/items", body: {}, description: expect.stringMatching(/^TODO/) },
        ],
      },
    ]);
    expect(inv.notes.join("\n")).toMatch(/GET \/items\/\{item_id\} .*item_id filled with 1/);
  });

  it("finds Flask routes with methods lists and converters", async () => {
    const inv = await discoverProject(path.join(fixture, "..", "flask-app"));
    expect(inv.surfaces).toEqual([
      {
        id: "api",
        kind: "http",
        description: "flask app",
        start: "python -m flask --app app:app run --host 127.0.0.1 --port {port}",
        base_url: "http://127.0.0.1:{port}",
        ready: { path: "/" },
        cases: [
          { id: "get", path: "/" },
          { id: "get-login", path: "/login" },
          { id: "post-login", method: "POST", path: "/login", body: {}, description: expect.any(String) },
          { id: "delete-users-user-id", method: "DELETE", path: "/users/1" },
        ],
      },
    ]);
  });

  it("reads only script tables from pyproject.toml", () => {
    expect(pyprojectScripts('[project.scripts]\na = "x:y"\n[tool.poetry.scripts]\nb = "z:w"\n[tool.x]\nc = 1\n')).toEqual(["a", "b"]);
  });
});

describe("{port} in the start command", () => {
  it("is replaced by the chosen port", async () => {
    const { startServer, HttpSurface } = await import("../src/core/index.js");
    const server = path.join(import.meta.dirname, "fixtures", "bin", "server.mjs");
    const dir = await mkdtemp(path.join(tmpdir(), "pin-port-"));
    try {
      // the fixture server reads PORT; here we pass it through the command line instead
      const s = HttpSurface.parse({
        id: "api",
        kind: "http",
        start: `"${process.execPath}" -e "process.env.PORT=process.argv[1]; import(process.argv[2])" {port} "${pathToFileURL(server).href}"`,
        base_url: "http://127.0.0.1:{port}",
        ready: { path: "/health", timeout_ms: 10_000 },
      });
      const running = await startServer(s, { root: dir });
      await running.stop();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
