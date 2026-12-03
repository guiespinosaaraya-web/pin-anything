import { describe, expect, it } from "vitest";
import { isSecretName, redactSnapshot, redactText, redactValue, secretVars, type CaseSnapshot } from "../src/core/index.js";

const meta = { pin_version: "0.0.0", captured_at: "2026-12-01T20:00:00.000Z", command: "x" };

describe("isSecretName", () => {
  it.each(["password", "DB_PASSWORD", "apiKey", "api_key", "X-Api-Key", "auth_token", "Authorization", "client_secret", "sessionId", "set-cookie", "PRIVATE_KEY"])(
    "%s is secret",
    (n) => expect(isSecretName(n)).toBe(true),
  );
  it.each(["author", "tokens_used", "token_count", "password_hint_shown", "sessions", "passport_country", "keyboard", "id", "monkey", "Access-Control-Allow-Credentials"])("%s is not", (n) =>
    expect(isSecretName(n)).toBe(false),
  );
});

describe("redactText", () => {
  // Built at runtime so this file never contains a real-looking secret.
  const gh = `ghp_${"a1B2".repeat(9)}`;
  const aws = `AKIA${"ABCD2345".repeat(2)}`;
  const jwt = `eyJ${"x".repeat(20)}.eyJ${"y".repeat(20)}.${"z".repeat(20)}`;
  const stripe = `sk_live_${"9".repeat(24)}`;

  it.each([
    [`token=${gh}`, "token=<redacted>"],
    [`key ${aws} end`, "key <redacted> end"],
    [`jwt ${jwt}`, "jwt <redacted>"],
    [`stripe ${stripe}`, "stripe <redacted>"],
    ["Authorization: Bearer abcdef1234567890xyz", "Authorization: Bearer <redacted>"],
    ["postgres://app:hunter22@db:5432/app", "postgres://app:<redacted>@db:5432/app"],
    ["mail ada@example.com now", "mail <email> now"],
  ])("%s", (input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  it("removes private key blocks", () => {
    const block = "-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nabc\n-----END RSA PRIVATE KEY-----";
    expect(redactText(`before\n${block}\nafter`)).toBe("before\n<redacted>\nafter");
  });

  it("can keep emails", () => {
    expect(redactText("ada@example.com", { emails: false })).toBe("ada@example.com");
  });

  it("hides known secret values from pin.yaml wherever they appear", () => {
    const known = secretVars({ STRIPE_KEY: "s3cr3t-value", NAME: "public-value", DATABASE_URL: "mysql://u:pa55word@h/db" });
    expect(Object.keys(known).sort()).toEqual(["DATABASE_URL:password", "STRIPE_KEY"]);
    expect(redactText("using s3cr3t-value and public-value; pw pa55word", { knownSecrets: known })).toBe(
      "using <redacted:STRIPE_KEY> and public-value; pw <redacted:DATABASE_URL:password>",
    );
  });
});

describe("redactValue", () => {
  it("blanks secret-named fields and scans every string", () => {
    expect(
      redactValue({ user: { name: "Ada", email: "ada@example.com", password: "x", apiKey: 1234 }, token_count: 3, session: { id: 1 } }),
    ).toEqual({ user: { name: "Ada", email: "<email>", password: "<redacted>", apiKey: "<redacted>" }, token_count: 3, session: { id: 1 } });
  });
});

describe("redactSnapshot", () => {
  it("redacts HTTP inputs, headers and bodies", () => {
    const s: CaseSnapshot = {
      format: 1,
      kind: "http",
      surface: "api",
      case: "login",
      input: { id: "login", method: "POST", path: "/login?api_key=abc", headers: { Authorization: "Bearer xyz" }, body: { user: "ada", password: "pw" } },
      output: { status: 200, headers: { "set-cookie": "sid=1", "content-type": "application/json" }, body: { token: "t0k3n", ok: true } },
      meta,
    };
    const r = redactSnapshot(s);
    expect(r.input).toMatchObject({ headers: { Authorization: "<redacted>" }, body: { user: "ada", password: "<redacted>" } });
    expect(r.output).toMatchObject({ headers: { "set-cookie": "<redacted>", "content-type": "application/json" }, body: { token: "<redacted>", ok: true } });
  });

  it("redacts CLI env, JSON text and KEY=value lines without reformatting", () => {
    const s: CaseSnapshot = {
      format: 1,
      kind: "cli",
      surface: "t",
      case: "c",
      input: { id: "c", args: [], env: { API_TOKEN: "abc", MODE: "dev" } },
      output: {
        exit_code: 0,
        signal: null,
        stdout: '{"user": "ada",  "password": "hunter2"}\n',
        stderr: "export DB_PASSWORD=hunter2\nMODE=dev\n",
        files: [{ path: ".env", change: "created", content: "SECRET_KEY=abc\n", sha256: "a".repeat(64), bytes: 15 }],
      },
      meta,
    };
    const r = redactSnapshot(s);
    expect(r.input).toMatchObject({ env: { API_TOKEN: "<redacted>", MODE: "dev" } });
    expect(r.output).toMatchObject({
      stdout: '{"user": "ada",  "password": "<redacted>"}\n',
      stderr: "export DB_PASSWORD=<redacted>\nMODE=dev\n",
      files: [{ content: "SECRET_KEY=<redacted>\n", bytes: 22 }],
    });
  });
});
