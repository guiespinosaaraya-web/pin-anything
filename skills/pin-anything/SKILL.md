---
name: pin-anything
description: Freeze what an app does before changing it, then prove the change kept that behavior. Use before any refactor, dependency or framework upgrade, migration, or cleanup of code that has commands or HTTP endpoints, and whenever pin.yaml or a .pin/ folder exists in the repo.
---

# pin-anything

pin-anything runs the app from the outside (its commands and HTTP endpoints), stores what comes out in `.pin/`, and reports anything a change altered. Use it to show the user that a refactor or upgrade did not change behavior, or exactly how it did.

Run it with `npx pin-anything <command>` (or `pin <command>` if it is installed).

## When to use it

- **Before** a refactor, an upgrade (language, framework, dependency), a migration or a large cleanup: freeze first, change second.
- **After** every meaningful step of that change: run `pin check`.
- If the repo already has `pin.yaml`, run `pin check` before saying any change is done.

Do not use it as a replacement for the project's own tests. Run those too.

## Freeze the current behavior

1. If there is no `pin.yaml`, propose surfaces:
   ```bash
   npx pin-anything discover            # read the proposals and notes
   npx pin-anything discover --write    # add them to pin.yaml
   ```
2. Edit `pin.yaml` so the cases cover the behavior the change could break. Discovery only finds entry points; you choose the inputs. For each command or endpoint, add:
   - the normal case;
   - edge cases: empty input, missing or invalid arguments, unknown ids (404s), large values, unicode, special characters;
   - error paths: the exit code and message of a failure matter as much as success.

   Use ids that exist in the test data, and fill in realistic request bodies where discovery left a `TODO`.
3. Make sure `environment` points at test resources: a throwaway database, fake keys, no real emails or payments. Capturing runs the app for real.
4. Capture, **before touching any code**:
   ```bash
   npx pin-anything capture
   ```
   Read the output. A `warning: changes on its own between runs` line means that case is flaky. Fix it with a `normalize` rule in `pin.yaml` (`ignore`, `unordered` or `replace`) and capture again. Do not start the change with flaky cases.
5. Commit `pin.yaml` and `.pin/` so the frozen behavior is part of the history.

## Check after each change

```bash
npx pin-anything check          # human-readable diff, exit 1 if anything changed
npx pin-anything check --json   # the same, for you to parse
```

If the `pin_check`, `pin_diff` and `pin_accept` MCP tools are available, you can use them instead of the commands. They do the same thing and follow the same rules.

Exit codes: `0` nothing changed, `1` behavior changed or a case was never captured, `2` bad usage or invalid `pin.yaml`, `3` a case could not run (the app did not start, a timeout).

## Read a diff

Each line is one difference, with a path into the output:

```
api/list-users: 2 changes
  ~ body.users[id=3].name: "Ada" → "Ada L."     changed value
  + body.users[id=9]: {"id":9,"name":"Grace"}    new field or item
  - headers.x-total-count: "42"                  lost field
  ~ stdout: +1 -1 lines                          text diff follows, like git diff
```

For every change, decide which kind it is:

- **Regression**: the change broke something. Fix the code, not the snapshot.
- **Intended**: the user asked for this behavior change. Accept it (below).
- **Noise**: a value that changes on its own (a timestamp format, a random id the normalizer missed). Add a `normalize` rule to `pin.yaml` and run `check` again. Do not accept noise.

If you are unsure which it is, it is not intended. Ask the user.

## Accept an intended change

```bash
npx pin-anything accept api/list-users --reason "users now sorted by name, as requested"
```

`accept` stores exactly the output that `check` showed you, and logs the reason in `.pin/history.jsonl`, which the user reviews.

**Hard rule: never accept a change to make the check pass.** Accept only a change that the user asked for, or that you have explained to them and they have agreed to. The reason must say what changed and why it is correct, never "update snapshot" or "fix test". When in doubt, stop and show the user the diff.

Never edit or delete files in `.pin/` by hand, and never remove cases from `pin.yaml` to make a check pass.

## Reporting to the user

When you finish a change, say:

- that `pin check` passed, with the number of cases; or
- which cases changed, what changed, and whether you accepted them (and why) or are asking the user.
