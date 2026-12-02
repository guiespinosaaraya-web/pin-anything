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

### How a CLI case runs

`run` is a shell command, so `npm run x`, `python -m tool` and `./bin/tool` all work. The case's `args` are quoted and appended, `stdin` is written to the program (stdin is closed when the case has none) and each case has a 30 s timeout unless it sets `timeout_ms`.

To keep output stable across machines, every run gets `NO_COLOR=1`, `FORCE_COLOR=0`, `CLICOLOR=0`, `TERM=dumb`, `TZ=UTC`, `LANG=C.UTF-8`, `LC_ALL=C.UTF-8`, `PYTHONIOENCODING=utf-8` and `PIN_ANYTHING=1`. Environment variables are layered in this order, later wins: your shell, those defaults, `environment.vars`, then the case's `env`.

By default (`isolation: copy`) every case runs in a fresh throwaway copy of the project. `.git` and `.pin` are not copied; `node_modules`, `.venv`, `venv`, `vendor`, `target` and `.gradle` are linked rather than copied, so they stay cheap and changes inside them are not tracked. Files the command creates, modifies or deletes are recorded in `output.files` with their hash and size, and with their text when they are UTF-8 and at most 256 KiB. The copy's path is replaced by `<project>` in stdout, stderr and file contents, so output does not change from run to run. Set `isolation: none` to run in place instead (nothing is recorded under `files`).

A case fails, rather than being stored, if it runs past its timeout or writes more than `max_output_bytes` (5 MiB by default) to stdout or stderr.

On Windows, `%` in an argument is still expanded by `cmd.exe`; avoid it in case arguments.

### How an HTTP case runs

`pin capture` starts the app with `start` (in a throwaway copy of the project unless `isolation: none`), polls `ready.path` until it answers with any status, then sends each case's request in order to the same server, like a real client session. When everything is recorded the server's whole process tree is stopped and the copy removed.

Write `{port}` in `base_url` (and, if the server takes the port as an argument, in `start` too, e.g. `python -m uvicorn main:app --port {port}`) (for example `http://127.0.0.1:{port}`) and pin-anything picks a free port and passes it to the server as `PORT`, so captures never collide with something already running. Object bodies are sent as JSON with `content-type: application/json`; string bodies are sent as they are. JSON responses are stored parsed, anything else as text. If the server exits early or never answers, the error shows the last lines it printed.

To find values that change on their own, each pass starts a fresh server, so a request that creates something returns the same result on both passes and only true noise is masked.

## Noise and secrets

Snapshots only help if they fail on real changes, so every output is normalized before it is stored and before it is compared.

```yaml
normalize:                       # top level; a surface can add its own `normalize:` too
  builtin:
    timestamps: true             # ISO 8601 and HTTP dates → <timestamp>
    uuids: true                  # → <uuid>
    ports: true                  # localhost:54321 → localhost:<port>
    durations: false             # 12ms → <duration> (off: often meaningful)
    volatile_headers: true       # drop date, etag, x-request-id, server-timing…
    line_endings: true           # CRLF → LF, so snapshots taken on one OS pass on another
  replace:
    - { pattern: "req-[a-z0-9]+", with: "<request-id>" }
  ignore:                        # paths dropped before comparing
    - body.meta.generated_at
    - body.items[*].updated_at   # [*] = any list item, * = any key, ** = any depth
    - headers.x-cache
    - files.logs/debug.log
  unordered:                     # lists whose order does not matter
    - body.tags
  redact:
    emails: true                 # ada@example.com → <email>
```

Paths use the same notation as the diff: `body.users[id=3].name`, `stdout(json).total` for JSON printed on stdout.

**Volatile values.** `pin capture` runs each case twice (`--runs n` to change it, `--runs 1` to skip). A JSON value that differs between the runs is masked by its path; a line of text that differs is masked word by word. The masks are saved in the case file under `volatile` and applied to every later run. Differences that cannot be masked safely, such as a different exit code or extra lines, are printed as warnings.

**Secrets** are redacted from inputs and outputs before anything is written, and this cannot be turned off: known token formats (GitHub, AWS, Slack, Stripe, Anthropic, OpenAI, Google, JWT, private keys, `Bearer …`, passwords inside URLs), values under secret-looking names (`password`, `api_key`, `Authorization`, `Cookie`, `client_secret`…) in JSON, headers, environment variables and `KEY=value` lines, and the actual values of secret-looking variables from `pin.yaml` wherever they appear.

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
