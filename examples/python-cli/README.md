# Example: a Python CLI

`textstats` counts lines and words and finds the most common words (`textstats/`, no dependencies). `pin.yaml` and `.pin/` freeze what it prints today, from files and from standard input. The cases cover unicode, empty input, a missing file and a bad option.

Run the check from this folder:

```bash
npx pin-anything check
```

The cases run `python -m textstats`, so there is nothing to install. `pin discover` proposed `textstats`, the installed script from `[project.scripts]`. Either works.

## Try a refactor that looks harmless

In `textstats/stats.py`, swap the word pattern for the "simpler" `\w+`:

```diff
-WORD = re.compile(r"[^\W\d_]+(?:'[^\W\d_]+)?")
+WORD = re.compile(r"\w+")
```

`pin check` shows what that breaks (output shortened):

```
changed  textstats/count-json: 1 change
  ~ stdout(json).words: 36 → 38
changed  textstats/top-unicode: 1 change
  ~ stdout: +2 -1 lines
      @@ -1,3 +1,4 @@
        café   3
      - don't  2
      + don    2
      + t      2
        ñandú  2
4 unchanged, 5 changed, 0 missing, 0 failed.
```

`don't` and `rain's` are now split in two, so the word counts and the top words change with them. Unicode words still work, which is why `\w+` looked safe.

These snapshots were taken on Linux, and CI checks them on Linux, macOS and Windows. pin-anything turns Windows line endings into plain newlines before it compares, so the same snapshots pass everywhere.
