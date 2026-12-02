// A tiny HTTP app used by the HTTP capture tests. MODE picks a failure to simulate.
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";

const mode = process.argv[2] ?? "ok";
if (mode === "crash") {
  console.error("boom: missing DATABASE_URL");
  process.exit(1);
}
const users = [{ id: 1, name: "Ada" }];
const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", "x-request-id": randomUUID(), ...headers });
  res.end(JSON.stringify(body));
};
const server = createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/health") return json(res, 200, { ok: true });
  if (url.pathname === "/users" && req.method === "GET") return json(res, 200, { users, generated_at: new Date().toISOString() });
  if (url.pathname === "/users" && req.method === "POST") {
    const user = { id: users.length + 1, name: JSON.parse(raw).name, token: `tok-${Math.random()}` };
    users.push(user);
    appendFileSync("users.log", `${user.name}\n`);
    return json(res, 201, user);
  }
  if (url.pathname === "/echo") return json(res, 200, { method: req.method, auth: req.headers.authorization ?? null, body: raw, q: url.searchParams.get("q") });
  if (url.pathname === "/page") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end(`<h1>Hi</h1>\n<p>served from ${process.cwd()}</p>\n`);
  }
  if (url.pathname === "/slow") return setTimeout(() => json(res, 200, {}), 5000);
  if (url.pathname === "/big") {
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end("x".repeat(20000));
  }
  json(res, 404, { error: "not found" });
});
const port = Number(process.env.PORT ?? 0);
setTimeout(() => server.listen(port, "127.0.0.1"), mode === "slowstart" ? 400 : 0);
