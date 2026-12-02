# pin-anything

**Freeze what your app does today, before a coding agent touches it.**

pin-anything runs your app from the outside (its commands and HTTP endpoints), stores what comes out as readable snapshots, and tells you when a change alters something that was not supposed to change. It works with any language you can run, because it never looks inside.

> **Status: early development.** The file formats and the CLI skeleton are in place; capturing and checking are being built now. Star the repo to follow along.

## How it will work

```bash
npx pin-anything init      # writes pin.yaml and .pin/
# describe your commands and endpoints in pin.yaml
npx pin-anything capture   # runs every case, stores the outputs in .pin/
# ...let the agent refactor...
npx pin-anything check     # exit 1 and a readable diff if behavior changed
npx pin-anything accept api/list-users --reason "pagination is intentional"
```

- **Black box.** Commands and HTTP endpoints, any language.
- **Readable snapshots.** One JSON file per case, made to be reviewed in a git diff. See [docs/format.md](docs/format.md).
- **Safe by default.** A test environment is mandatory in `pin.yaml`, production-like names are refused, and every command runs in a throwaway copy of your project, so it never writes to your checkout.
- **Honest accepts.** Every accepted change needs a reason and is logged, so an agent cannot quietly "make it green".

## Roadmap

- [x] File formats, JSON Schemas and CLI skeleton
- [x] Snapshot store
- [x] Semantic diff (JSON field by field, text and files line by line)
- [x] CLI capture: run, stdin, env, exit code, timeouts, isolated working copy, touched files, output limits (`pin capture` works for commands)
- [ ] Noise normalizer (dates, ids, ports) and secret redaction
- [ ] HTTP capture
- [ ] `check` and `accept`
- [ ] Surface discovery (package.json, Express, FastAPI…)
- [ ] Agent skill, Claude Code hook and MCP server

## License

MIT
