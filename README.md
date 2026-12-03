# pin-anything

**Freeze what your app does today, before a coding agent touches it.**

[![CI](https://github.com/guiespinosaaraya-web/pin-anything/actions/workflows/ci.yml/badge.svg)](https://github.com/guiespinosaaraya-web/pin-anything/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/pin-anything)](https://www.npmjs.com/package/pin-anything)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Agents refactor fast and say "done" with confidence. pin-anything checks that claim. It runs your app from the outside (its commands and HTTP endpoints), stores what comes out as readable snapshots, and fails when a change alters behavior that was not supposed to change. It works with any language you can run, because it never looks inside.

![pin-anything finds the cent an innocent-looking refactor lost](docs/demo/demo.gif)

The demo runs the real commands on [examples/node-api](examples/node-api). The refactor looks harmless and every endpoint still answers, yet one order total is now a cent off. `pin check` finds it.

## Quick start

```bash
npx pin-anything discover --write   # find commands and endpoints, write pin.yaml
# review pin.yaml: real ids, real request bodies, error cases
npx pin-anything capture            # run every case, store what it answers in .pin/
# ...refactor, upgrade, migrate, or let the agent do it...
npx pin-anything check              # exit 1 and a readable diff if behavior changed
npx pin-anything accept api/list-users --reason "pagination is intentional"
```

Commit `pin.yaml` and `.pin/`. The snapshots are plain JSON, one file per case, so changes to them show up in code review.

## Use it from your coding agent

**Claude Code:** one line installs the plugin. It bundles the skill, an MCP server and a hook that runs `pin check` before Claude says it is done.

```
/plugin install pin-anything --marketplace guiespinosaaraya-web/pin-anything
```

**Codex, Cursor, OpenCode and others:** add the MCP server, and add the rules to `AGENTS.md`:

```bash
npx pin-anything init --agents      # writes the rules to AGENTS.md
# MCP server command for your agent's config: npx --yes pin-anything mcp
```

The MCP server gives the agent three tools: `pin_check`, `pin_diff` and `pin_accept`. The setup for each agent is in [docs/agents.md](docs/agents.md).

## Check every pull request

The GitHub Action runs `pin check` on each pull request and comments with the diff when behavior changed:

```yaml
- uses: guiespinosaaraya-web/pin-anything@v0
```

It needs `pull-requests: write` to comment. The full workflow and its options are in [docs/github-action.md](docs/github-action.md). For other CI systems, run `npx pin-anything check --markdown report.md` and post the file wherever your team reads it.

## Why it is different

- **Black box, any language.** It tests what users and other programs see: exit codes, output, files written, status codes, headers and JSON bodies. It does not care whether the code inside is Node, Python, Go or Rust, or whether you just rewrote it in another one.
- **No flaky snapshots.** Timestamps, UUIDs, ports and Windows line endings are normalized. Each case also runs twice at capture time, so values that change on their own are found and masked automatically.
- **Readable diffs.** JSON is compared field by field (`~ body.users[id=3].name: "Ada" → "Ada L."`), text line by line, and list items are matched by `id`.
- **Honest accepts.** Every accepted change needs a reason, which is logged in `.pin/history.jsonl`. An agent cannot quietly "make it green".
- **Safe by default.** A test environment is mandatory, production-like names are refused, and every command runs in a throwaway copy of your project, so it never writes to your checkout.
- **No secrets in git.** Tokens, keys, passwords, cookies and emails are redacted before anything is written to disk.

## Examples

| Example | What it shows |
| --- | --- |
| [examples/node-api](examples/node-api) | An HTTP API: discovery of routes, volatile ids and dates, a one-cent rounding regression. |
| [examples/python-cli](examples/python-cli) | A Python CLI: files and stdin, unicode, error exit codes, a "simpler" regex that breaks `don't`. |
| [examples/upgrade-json-server](examples/upgrade-json-server) | A real upgrade: json-server 0.17 → 1.0. Every request still answers `200`, and pin finds 14 behavior changes, from ids turning into strings to pages that come back empty. |

CI checks both examples on Linux and Windows against snapshots taken on Linux.

## How it works

1. **Describe** your surfaces in `pin.yaml`: commands to run with arguments, stdin and env, or an HTTP app to start and the requests to send. `pin discover` proposes them for Node, Python, Go, Rust and Ruby, and from OpenAPI files (see [docs/discovery.md](docs/discovery.md)).
2. **Capture** runs every case, normalizes the noise, redacts secrets and writes one JSON file per case to `.pin/cases/`.
3. **Check** runs every case again and compares. Exit codes: `0` unchanged, `1` changed or not captured, `2` bad usage or invalid `pin.yaml`, `3` a case could not run. `--json` gives a machine-readable report.
4. **Accept** stores the new output of an intended change, exactly as `check` showed it, with a reason.

The file formats are described in [docs/format.md](docs/format.md), and `pin.yaml` has a [JSON Schema](schemas/pin.schema.json) for editor completion.

## Roadmap

- [x] Snapshot store, semantic diff, normalizer, volatile detection, secret redaction
- [x] CLI and HTTP capture, `check` and `accept`
- [x] Discovery for Node and Python
- [x] Discovery for Go, Rust and Ruby, and cases from OpenAPI / Swagger files
- [x] Agent skill, Claude Code plugin with a Stop hook, MCP server, `AGENTS.md` setup
- [x] Example projects and demo
- [x] First npm release (0.1.0)
- [x] GitHub Action that comments on pull requests (0.2.0)
- [ ] Recording real traffic as cases

Ideas and bug reports are welcome in [issues](https://github.com/guiespinosaaraya-web/pin-anything/issues). See [CONTRIBUTING.md](CONTRIBUTING.md) to work on the code.

## License

MIT
