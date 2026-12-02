// A tiny Express-style router, so the example runs without `npm install`.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

export function createApp() {
  const routes = [];
  const add = (method) => (path, handler) => {
    const names = [];
    const pattern = new RegExp(`^${path.replace(/:(\w+)/g, (_, n) => (names.push(n), "([^/]+)"))}$`);
    routes.push({ method, pattern, names, handler });
  };
  const app = { get: add("GET"), post: add("POST"), delete: add("DELETE") };

  app.listen = (port, cb) =>
    createServer(async (req, res) => {
      const url = new URL(req.url, "http://localhost");
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const send = (status, body) => {
        res.writeHead(status, { "content-type": "application/json; charset=utf-8", "x-request-id": randomUUID() });
        res.end(JSON.stringify(body));
      };
      for (const r of routes) {
        const m = r.method === req.method && r.pattern.exec(url.pathname);
        if (!m) continue;
        const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
        let body;
        try {
          body = raw ? JSON.parse(raw) : undefined;
        } catch {
          return send(400, { error: "body is not valid JSON" });
        }
        return r.handler({ params, query: Object.fromEntries(url.searchParams), body }, send);
      }
      send(404, { error: `no route for ${req.method} ${url.pathname}` });
    }).listen(port, "127.0.0.1", cb);
  return app;
}
