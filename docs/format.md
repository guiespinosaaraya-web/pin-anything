# File formats

pin-anything keeps two things in your repo: `pin.yaml`, which says what to run, and `.pin/`, which holds what came out. Both are plain text and meant to be committed and reviewed in diffs.

JSON Schemas for every format live in [`schemas/`](../schemas). Add this first line to `pin.yaml` for autocompletion in editors that support it:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/guiespinosaaraya-web/pin-anything/main/schemas/pin.schema.json
```

## `pin.yaml`

```yaml
version: 1

environment:          # required: capturing runs your app for real
  name: test          # names like prod, production or live are refused
  vars:               # applied to every surface
    DATABASE_URL: sqlite://tmp/test.db

surfaces:
  - id: greet         # a command-line surface
    kind: cli
    run: node bin/greet.js
    cases:
      - id: default
      - id: with-name
        args: ["--name", "Ada"]
        stdin: "hello\n"
        env: { LANG: C }

  - id: api           # an HTTP surface
    kind: http
    start: npm start
    base_url: http://127.0.0.1:3000
    ready: { path: /health, timeout_ms: 30000 }
    cases:
      - id: list-users
        path: /users
      - id: create-user
        method: POST
        path: /users
        body: { name: Ada }
```

A **surface** is one thing frozen from the outside: a command (`kind: cli`) or a running HTTP app (`kind: http`). A **case** is one concrete input to it. Ids become file names, so they use lowercase letters, digits, `.`, `_` and `-`, and must be unique (case ids only within their surface). Unknown keys are errors, so typos never pass silently.

## `.pin/`

```
.pin/
  cases/<surface>/<case>.json   one file per case: input + observed output
  blobs/                        large outputs, referenced from case files by hash
  history.jsonl                 every `pin accept`, with its reason
  .gitignore                    ignores tmp/ scratch space
```

Case files are written with sorted keys, two-space indentation and a trailing newline, so the same output always produces the same bytes on every OS. Writes are atomic: an interrupted capture never leaves half a file. Text outputs larger than 8 KiB go to `.pin/blobs/` and are checked against their hash when read, so a hand-edited blob is caught instead of silently trusted.

A stored case looks like this:

```json
{
  "format": 1,
  "kind": "cli",
  "surface": "greet",
  "case": "with-name",
  "input": { "id": "with-name", "args": ["--name", "Ada"], "env": {} },
  "output": {
    "exit_code": 0,
    "signal": null,
    "stdout": "Hello, Ada\n",
    "stderr": "",
    "files": [{ "path": "out/report.txt", "change": "created", "content": "ok\n" }]
  },
  "meta": {
    "pin_version": "0.1.0",
    "captured_at": "2026-12-01T20:00:00.000Z",
    "command": "node bin/greet.js --name Ada"
  }
}
```

For HTTP cases, `output` is `{ "status", "headers", "body" }`, with `body` parsed when the response is JSON. Any text output can be replaced by a blob reference, `{ "$blob": "blobs/<sha256>.txt", "sha256": "...", "bytes": 120000 }`.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Everything matched, or the command succeeded |
| 1 | `pin check` found behavior changes |
| 2 | Bad usage or invalid `pin.yaml` |
| 3 | pin-anything itself failed, or the app could not be started |
