import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import { CONFIG_TEMPLATE, PIN_VERSION } from "../src/core/index.js";

let dir: string;
let out: string[];
let err: string[];

async function pin(...argv: string[]) {
  out = [];
  err = [];
  const code = await run(argv, { out: (l) => out.push(l), err: (l) => err.push(l), cwd: dir });
  return code;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "pin-cli-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("pin CLI", () => {
  it("prints its version", async () => {
    expect(await pin("--version")).toBe(0);
    expect(out).toEqual([PIN_VERSION]);
  });

  it("lists the four commands in --help", async () => {
    expect(await pin("--help")).toBe(0);
    const help = out.join("\n");
    for (const cmd of ["init", "capture", "check", "accept"]) expect(help).toContain(cmd);
  });

  it("exits 2 on an unknown command", async () => {
    expect(await pin("frobnicate")).toBe(2);
  });

  it("init creates pin.yaml and .pin/, and never overwrites without --force", async () => {
    expect(await pin("init")).toBe(0);
    expect(await readFile(path.join(dir, "pin.yaml"), "utf8")).toBe(CONFIG_TEMPLATE);
    expect(await readFile(path.join(dir, ".pin", ".gitignore"), "utf8")).toContain("tmp/");

    await writeFile(path.join(dir, "pin.yaml"), "# mine\n");
    expect(await pin("init")).toBe(0);
    expect(out.join("\n")).toMatch(/kept\s+pin\.yaml/);
    expect(await readFile(path.join(dir, "pin.yaml"), "utf8")).toBe("# mine\n");

    expect(await pin("init", "--force")).toBe(0);
    expect(await readFile(path.join(dir, "pin.yaml"), "utf8")).toBe(CONFIG_TEMPLATE);
  });

  it("honors -C to pick the project folder", async () => {
    expect(await pin("-C", "sub", "init")).toBe(0);
    expect(await readFile(path.join(dir, "sub", "pin.yaml"), "utf8")).toBe(CONFIG_TEMPLATE);
  });

  it("check without pin.yaml tells you to run init", async () => {
    expect(await pin("check")).toBe(2);
    expect(err[0]).toMatch(/Run `pin init` first/);
  });

  it("check with an invalid pin.yaml lists the problems", async () => {
    await writeFile(path.join(dir, "pin.yaml"), "version: 1\n");
    expect(await pin("check")).toBe(2);
    expect(err).toEqual([expect.stringMatching(/does not match/), "  - environment: is required"]);
  });

  it("accept requires a reason", async () => {
    expect(await pin("init")).toBe(0);
    expect(await pin("accept", "api/list-users")).toBe(2);
    expect(err.join("\n")).toMatch(/--reason/);
  });
});
