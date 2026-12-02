# pin-anything

**Freeze what your app does today, before a coding agent touches it.**

pin-anything runs your app from the outside (its commands and HTTP endpoints), stores what comes out as readable snapshots, and tells you when a change alters something that was not supposed to change. It works with any language you can run, because it never looks inside.

> **Status: early development.** `discover`, `capture`, `check` and `accept` work for commands and HTTP APIs, and coding agents can use them through a Claude Code plugin, an MCP server and `AGENTS.md`. The first npm release is next. Star the repo to follow along.

## How it works

```bash
npx pin-anything discover --write   # proposes commands and endpoints in pin.yaml
# review pin.yaml
npx pin-anything capture   # runs every case, stores the outputs in .pin/
# ...let the agent refactor...
npx pin-anything check     # exit 1 and a readable diff if behavior changed
npx pin-anything accept api/list-users --reason "pagination is intentional"
```

- **Black box.** Commands and HTTP endpoints, any language.
- **Readable snapshots.** One JSON file per case, made to be reviewed in a git diff. See [docs/format.md](docs/format.md).
- **Safe by default.** A test environment is mandatory in `pin.yaml`, production-like names are refused, and every command runs in a throwaway copy of your project, so it never writes to your checkout.
- **No flaky snapshots.** Timestamps, UUIDs and ports are normalized, and each case runs twice at capture time so values that change on their own are found and masked automatically.
- **No secrets in git.** Tokens, keys, passwords, cookies and emails are redacted before anything is written to disk.
- **Honest accepts.** Every accepted change needs a reason and is logged, so an agent cannot quietly "make it green".

## Use it from your coding agent

**Claude Code:** the plugin bundles the skill, an MCP server and a hook that runs `pin check` before Claude says it is done.

```
/plugin install pin-anything --marketplace guiespinosaaraya-web/pin-anything
```

**Codex, Cursor, OpenCode and others:** add the MCP server (`npx --yes pin-anything mcp`), and add the rules to `AGENTS.md` with `npx pin-anything init --agents`.

The MCP server gives the agent three tools: `pin_check`, `pin_diff` and `pin_accept`. The setup for each agent is in [docs/agents.md](docs/agents.md).

## Roadmap

- [x] File formats, JSON Schemas and CLI skeleton
- [x] Snapshot store
- [x] Semantic diff (JSON field by field, text and files line by line)
- [x] CLI capture: run, stdin, env, exit code, timeouts, isolated working copy, touched files, output limits (`pin capture` works for commands)
- [x] Noise normalizer (dates, UUIDs, ports, custom rules), volatile value detection and secret redaction
- [x] HTTP capture: start the app on a free port, wait until it answers, call each endpoint, stop and clean up
- [x] `check` (exit 1 with a readable diff, `--json` for agents) and `accept` (reason required, logged)
- [x] Surface discovery for Node: `bin` commands and Express-style routes (`pin discover`)
- [x] Surface discovery for Python: FastAPI and Flask routes, `[project.scripts]` commands
- [x] Agent skill (`skills/pin-anything/SKILL.md`): when to freeze, how to pick cases, how to read a diff, never accept to go green
- [x] Claude Code plugin with a Stop hook, MCP server (`pin mcp`), `AGENTS.md` setup for Codex, Cursor and OpenCode
- [ ] Example projects, demo, first npm release

## License

MIT
