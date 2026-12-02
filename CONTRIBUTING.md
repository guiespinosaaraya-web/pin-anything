# Contributing

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug

Open an [issue](https://github.com/guiespinosaaraya-web/pin-anything/issues/new/choose) with the `pin.yaml` (or the part that matters), the command you ran and what it printed. Remove tokens and private data first: pin-anything redacts its snapshots, but your terminal output may not be.

## Working on the code

You need Node 22.12 or newer. Python 3 is used by one example.

```bash
npm ci
npm test            # vitest
npm run typecheck
npm run build       # dist/, used by the examples and the plugin
node dist/cli/main.js -C examples/node-api check
```

Some guidelines:

- **Black box first.** pin-anything never imports or instruments the app under test. A feature that needs to look inside belongs in a separate tool.
- **No flaky snapshots.** Anything that can differ between two runs of the same code (time, ids, ports, paths, platform) must be normalized or masked, and covered by a test.
- **Readable output.** Errors say what to do next. Diffs show the path to the value, not a wall of JSON.
- **Small dependencies.** Ask in an issue before adding a runtime dependency.
- **Tests with every change.** Discovery readers get a fixture under `test/fixtures/` and a test that checks the proposal is valid `pin.yaml`.

## Adding discovery for a framework

Discovery readers live in `src/core/discover-*.ts`. Each one reads source files as text, finds commands and routes, and proposes surfaces. See [docs/discovery.md](docs/discovery.md) for what exists, and [discover-go.ts](src/core/discover-go.ts) for a compact example.

## Releasing

See [docs/releasing.md](docs/releasing.md).
