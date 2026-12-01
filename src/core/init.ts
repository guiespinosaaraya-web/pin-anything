import { access, mkdir, writeFile } from "node:fs/promises";
import { layout } from "./layout.js";

export const CONFIG_TEMPLATE = `# yaml-language-server: $schema=https://raw.githubusercontent.com/guiespinosaaraya-web/pin-anything/main/schemas/pin.schema.json
# pin-anything: freeze what your app does today.
# Docs: https://github.com/guiespinosaaraya-web/pin-anything
version: 1

# Capturing runs your app for real. Point it at a test environment:
# a throwaway database, fake API keys, no real emails.
environment:
  name: test
  vars:
    NODE_ENV: test

surfaces: []
# Example of a command-line surface:
#  - id: greet
#    kind: cli
#    run: node bin/greet.js
#    cases:
#      - id: default
#      - id: with-name
#        args: ["--name", "Ada"]
#
# Example of an HTTP surface:
#  - id: api
#    kind: http
#    start: npm start
#    base_url: http://127.0.0.1:3000
#    ready: { path: /health }
#    cases:
#      - id: list-users
#        path: /users
#      - id: create-user
#        method: POST
#        path: /users
#        body: { name: Ada }
`;

const PIN_GITIGNORE = `# Scratch space used while capturing. Snapshots in cases/ and blobs/ are meant to be committed.
tmp/
`;

export interface InitResult {
  created: string[];
  skipped: string[];
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/** Create pin.yaml and the .pin/ folder. Never overwrites unless `force` is set. */
export async function initProject(root: string, opts: { force?: boolean } = {}): Promise<InitResult> {
  const l = layout(root);
  const result: InitResult = { created: [], skipped: [] };

  const writeIfMissing = async (file: string, content: string) => {
    if (!opts.force && (await exists(file))) {
      result.skipped.push(file);
      return;
    }
    await writeFile(file, content, "utf8");
    result.created.push(file);
  };

  await mkdir(l.root, { recursive: true });
  await writeIfMissing(l.config, CONFIG_TEMPLATE);
  await mkdir(l.casesDir, { recursive: true });
  await writeIfMissing(`${l.pinDir}/.gitignore`, PIN_GITIGNORE);
  return result;
}
