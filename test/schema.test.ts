import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CaseSnapshot,
  CONFIG_TEMPLATE,
  parseConfig,
  PinError,
  SNAPSHOT_FORMAT,
  type CaseSnapshot as CaseSnapshotT,
} from "../src/core/index.js";
import { renderSchemas } from "../src/core/json-schema.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

function configError(text: string): string[] {
  try {
    parseConfig(text);
  } catch (err) {
    expect(err).toBeInstanceOf(PinError);
    return (err as PinError).details;
  }
  throw new Error("expected parseConfig to throw");
}

describe("pin.yaml", () => {
  it("parses a full config and fills defaults", () => {
    const cfg = parseConfig(fixture("valid.pin.yaml"));
    expect(cfg.surfaces.map((s) => s.id)).toEqual(["greet", "api"]);
    const [cli, http] = cfg.surfaces;
    expect(cli?.kind === "cli" && cli.cases[0]).toEqual({ id: "default", args: [], env: {} });
    expect(http?.kind === "http" && http.cases[0]?.method).toBe("GET");
    expect(http?.kind === "http" && http.ready).toEqual({ path: "/health", timeout_ms: 30_000 });
  });

  it("accepts the template written by `pin init`", () => {
    expect(parseConfig(CONFIG_TEMPLATE).surfaces).toEqual([]);
  });

  it("requires an environment", () => {
    expect(configError("version: 1\nsurfaces: []\n")).toEqual(["environment: is required"]);
  });

  it.each(["prod", "production", "Live", "eu-prod"])("refuses environment '%s'", (name) => {
    expect(configError(`version: 1\nenvironment: { name: ${name} }\n`)[0]).toMatch(/production-like/);
  });

  it("rejects unknown keys so typos do not pass silently", () => {
    expect(configError("version: 1\nenvironment: { name: test }\nsurfacs: []\n")[0]).toMatch(/surfacs/);
  });

  it("rejects ids that are not safe as file names", () => {
    const details = configError(
      "version: 1\nenvironment: { name: test }\nsurfaces:\n  - { id: 'My Tool', kind: cli, run: x }\n",
    );
    expect(details[0]).toMatch(/^surfaces\.0\.id: use lowercase/);
  });

  it("rejects duplicate surface and case ids", () => {
    const details = configError(`version: 1
environment: { name: test }
surfaces:
  - { id: a, kind: cli, run: x, cases: [{ id: c }, { id: c }] }
  - { id: a, kind: cli, run: y }
`);
    expect(details).toEqual([
      "surfaces.0.cases.1.id: duplicate case id 'c' in surface 'a'",
      "surfaces.1.id: duplicate surface id 'a'",
    ]);
  });

  it("reports invalid YAML as a usage error", () => {
    expect(() => parseConfig("version: [1\n")).toThrow(/not valid YAML/);
  });

  it("rejects HTTP paths without a leading slash", () => {
    const details = configError(`version: 1
environment: { name: test }
surfaces:
  - id: api
    kind: http
    start: npm start
    base_url: http://127.0.0.1:3000
    cases: [{ id: x, path: users }]
`);
    expect(details).toEqual(["surfaces.0.cases.0.path: must start with '/'"]);
  });
});

describe("stored case", () => {
  const cli: CaseSnapshotT = {
    format: SNAPSHOT_FORMAT,
    kind: "cli",
    surface: "greet",
    case: "with-name",
    input: { id: "with-name", args: ["--name", "Ada"], env: {} },
    output: {
      exit_code: 0,
      signal: null,
      stdout: "Hello, Ada\n",
      stderr: { $blob: "blobs/ab.txt", sha256: "a".repeat(64), bytes: 120_000 },
      files: [{ path: "out/report.txt", change: "created", content: "ok\n" }],
    },
    meta: { pin_version: "0.0.0", captured_at: "2026-12-01T20:00:00.000Z", command: "node bin/greet.js --name Ada" },
  };

  it("round-trips a CLI case", () => {
    expect(CaseSnapshot.parse(JSON.parse(JSON.stringify(cli)))).toEqual(cli);
  });

  it("round-trips an HTTP case", () => {
    const http = {
      format: 1,
      kind: "http",
      surface: "api",
      case: "list-users",
      input: { id: "list-users", method: "GET", path: "/users", headers: {} },
      output: { status: 200, headers: { "content-type": "application/json" }, body: [{ id: 1 }] },
      meta: cli.meta,
    };
    expect(CaseSnapshot.parse(http)).toEqual(http);
  });

  it("rejects a case from a newer format", () => {
    expect(CaseSnapshot.safeParse({ ...cli, format: 2 }).success).toBe(false);
  });
});

describe("schemas/", () => {
  it("matches the zod contract (run `npm run schemas` if this fails)", () => {
    for (const [file, content] of Object.entries(renderSchemas())) {
      const onDisk = readFileSync(new URL(`../schemas/${file}`, import.meta.url), "utf8");
      expect(onDisk, file).toBe(content);
    }
  });
});
