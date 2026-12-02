import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import { freePort, HttpSurface, layout, readCase, runHttpCase, startServer, type HttpCaseInput } from "../src/core/index.js";

const server = path.join(import.meta.dirname, "fixtures", "bin", "server.mjs");
const START = `"${process.execPath}" "${server}"`;
const surface = (over: Record<string, unknown> = {}) =>
  HttpSurface.parse({ id: "api", kind: "http", start: START, base_url: "http://127.0.0.1:{port}", ready: { path: "/health", timeout_ms: 10_000 }, ...over });
const input = (over: Partial<HttpCaseInput>): HttpCaseInput => ({ id: "c", method: "GET", path: "/", headers: {}, ...over });

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "pin-http-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("startServer and runHttpCase", () => {
  it("starts the app on a free port, calls endpoints and stops it", async () => {
    const s = await startServer(surface(), { root: dir });
    try {
      const list = await runHttpCase(surface(), input({ path: "/users" }), s);
      expect(list.output.status).toBe(200);
      expect(list.output.body).toMatchObject({ users: [{ id: 1, name: "Ada" }] });
      expect(list.output.headers["content-type"]).toBe("application/json");
      expect(list.command).toBe("GET http://127.0.0.1:{port}/users");

      const created = await runHttpCase(surface(), input({ method: "POST", path: "/users", body: { name: "Grace" } }), s);
      expect(created.output).toMatchObject({ status: 201, body: { id: 2, name: "Grace" } });

      const echo = await runHttpCase(surface(), input({ method: "PUT", path: "/echo?q=1", headers: { authorization: "x" }, body: "raw" }), s);
      expect(echo.output.body).toEqual({ method: "PUT", auth: "x", body: "raw", q: "1" });

      const page = await runHttpCase(surface(), input({ path: "/page" }), s);
      expect(page.output.body).toBe("<h1>Hi</h1>\n<p>served from <project></p>\n");

      expect((await runHttpCase(surface(), input({ path: "/nope" }), s)).output.status).toBe(404);
    } finally {
      await s.stop();
    }
    const port = Number(new URL(s.baseUrl).port);
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
  });

  it("waits for a server that is slow to start", async () => {
    const s = await startServer(surface({ start: `${START} slowstart` }), { root: dir });
    await s.stop();
  });

  it("explains a server that crashes on start, with its last output", async () => {
    await expect(startServer(surface({ start: `${START} crash` }), { root: dir })).rejects.toThrow(/exited .*\n.*boom: missing DATABASE_URL/s);
  });

  it("gives up when the ready path never answers", async () => {
    const port = await freePort();
    const s = surface({ start: `"${process.execPath}" -e "setInterval(()=>{},1000)"`, base_url: `http://127.0.0.1:${port}`, ready: { path: "/", timeout_ms: 500 } });
    await expect(startServer(s, { root: dir })).rejects.toThrow(/did not answer within 500 ms/);
  });

  it("fails a request that times out or returns a body that is too big", async () => {
    const s = await startServer(surface({ max_output_bytes: 1000 }), { root: dir });
    try {
      await expect(runHttpCase(surface(), input({ path: "/slow", timeout_ms: 300 }), s)).rejects.toThrow(/no response within 300 ms/);
      await expect(runHttpCase(surface({ max_output_bytes: 1000 }), input({ path: "/big" }), s)).rejects.toThrow(/over max_output_bytes/);
    } finally {
      await s.stop();
    }
  });
});

describe("pin capture for HTTP", () => {
  it("captures, normalizes, redacts and masks volatile values, without touching the checkout", async () => {
    await writeFile(
      path.join(dir, "pin.yaml"),
      `version: 1
environment: { name: test }
surfaces:
  - id: api
    kind: http
    start: ${JSON.stringify(START)}
    base_url: "http://127.0.0.1:{port}"
    ready: { path: /health }
    cases:
      - { id: list, path: /users }
      - { id: create, method: POST, path: /users, body: { name: Grace } }
      - { id: login, method: POST, path: /echo, headers: { Authorization: "Bearer abcdefghijklmnop" } }
`,
    );
    const out: string[] = [];
    const code = await run(["capture"], { out: (l) => out.push(l), err: (l) => out.push(l), cwd: dir });
    expect(code, out.join("\n")).toBe(0);
    expect(out.at(-1)).toBe("3 captured, 0 skipped, 0 failed.");

    const l = layout(dir);
    const list = await readCase(l, { surface: "api", case: "list" });
    expect(list?.output).toEqual({
      status: 200,
      headers: { "content-type": "application/json" },
      body: { users: [{ id: 1, name: "Ada" }], generated_at: "<timestamp>" },
    });
    // a fresh server per pass: the created user is id 2 both times, and only the random token is volatile
    const create = await readCase(l, { surface: "api", case: "create" });
    expect(create?.output).toMatchObject({ status: 201, body: { id: 2, name: "Grace", token: "<redacted>" } });
    const login = await readCase(l, { surface: "api", case: "login" });
    expect(login?.input).toMatchObject({ headers: { Authorization: "<redacted>" } });
    expect(login?.output).toMatchObject({ body: { auth: "<redacted>", method: "POST" } });
    expect(existsSync(path.join(dir, "users.log"))).toBe(false);
  });

  it("reports every case as failed when the server cannot start", async () => {
    await writeFile(
      path.join(dir, "pin.yaml"),
      `version: 1\nenvironment: { name: test }\nsurfaces:\n  - { id: api, kind: http, start: ${JSON.stringify(`${START} crash`)}, base_url: "http://127.0.0.1:{port}", cases: [{ id: a, path: / }, { id: b, path: / }] }\n`,
    );
    const err: string[] = [];
    expect(await run(["capture"], { out: () => undefined, err: (l) => err.push(l), cwd: dir })).toBe(3);
    expect(err.filter((l) => l.startsWith("failed"))).toHaveLength(2);
  });
});
