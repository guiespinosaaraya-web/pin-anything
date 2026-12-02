# GitHub Action

The action runs `pin check` on every pull request. When behavior changed, it comments on the pull request with a diff per case and fails the job. The comment is updated on every push, so there is only ever one.

```yaml
# .github/workflows/pin.yml
name: pin-anything
on: pull_request

permissions:
  contents: read
  pull-requests: write   # to comment

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      # ...install whatever your app needs to run (Python, Go, a database)...
      - uses: guiespinosaaraya-web/pin-anything@v0
```

The comment looks like this:

> ### ⚠️ pin-anything: 1 changed
>
> 3 unchanged · 1 changed · 0 missing · 0 failed
>
> **`api/get-order`: 1 change**
> ```diff
> ~ body.total: 64.25 → 64.24
> ```

The same report is written to the job summary, so it is also visible on pushes that have no pull request.

## Inputs

| Input | Default | What it does |
| --- | --- | --- |
| `working-directory` | `.` | The folder that holds `pin.yaml`. Use one step per folder in a monorepo; each gets its own comment. |
| `version` | `latest` | The pin-anything version from npm. Pin it (`0.2.0`) for reproducible runs. |
| `pin-command` | | A command that runs pin instead of the npm package, for example `node dist/cli/main.js`. |
| `comment` | `true` | Comment on the pull request. The first comment is only posted when something changed; after that it is kept up to date. |
| `fail-on-change` | `true` | Fail the job when behavior changed, a case is not captured, or a case could not run. Set it to `false` to only report. |
| `github-token` | `github.token` | The token used to comment. |

The output `result` is `unchanged`, `changed` or `error`.

## Accepting a change

When a change is intended, accept it locally and push the updated snapshots:

```bash
npx pin-anything accept api/get-order --reason "rounding now happens per line, as finance asked"
git add .pin && git commit -m "Accept the new order totals"
```

The reason is stored in `.pin/history.jsonl`, so reviewers see why the snapshot changed.

## Pull requests from forks

GitHub gives pull requests from forks a read-only token, so the action cannot comment there. It still writes the job summary and fails the job, and it prints a warning instead of the comment.
