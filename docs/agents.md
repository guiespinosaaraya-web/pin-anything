# Use pin-anything from a coding agent

pin-anything is built for coding agents. It plugs in three ways, and you can use any of them:

- **Instructions** that tell the agent when to freeze, when to check, and that it must never accept a change only to make the check pass. Claude Code gets them from the bundled skill, and other agents get them from `AGENTS.md`.
- **An MCP server** (`pin mcp`) with three tools:

  | Tool | What it does |
  | --- | --- |
  | `pin_check` | Runs every case again and reports `ok`, `changed` (with the diff), `missing` or `failed`. |
  | `pin_diff` | Shows the pending changes from the last check, without running anything. |
  | `pin_accept` | Stores the new output of changed cases, with a required reason that is logged in `.pin/history.jsonl`. |

- **A hook** (Claude Code only) that runs `pin check` before Claude says it is done.

Every snippet below starts the server with `npx --yes pin-anything mcp`. If pin-anything is a dev dependency of the project, npx uses that copy.

## Claude Code

Install the plugin. It bundles the skill, the MCP server and the hook:

```
/plugin marketplace add guiespinosaaraya-web/pin-anything
/plugin install pin-anything@pin-anything
```

On Claude Code 2.1.275 or later, one line does both:

```
/plugin install pin-anything --marketplace guiespinosaaraya-web/pin-anything
```

### The hook

When Claude is about to finish in a project that has `pin.yaml`, the hook runs `pin check`. If behavior changed, Claude is sent back with the diff, and it must either fix the regression or explain the change and ask you before accepting it. The hook:

- does nothing in projects without `pin.yaml`;
- sends Claude back at most once per answer, so it never loops;
- skips the run when the git tree is exactly as it was at the last passing check;
- never blocks Claude if pin itself cannot start (for example when you are offline). It prints a note instead.

You can control it with environment variables:

- `PIN_ANYTHING_HOOK=off` turns it off.
- `PIN_ANYTHING_BIN` sets the command that runs pin. By default it uses the project's `node_modules/.bin/pin`, or else `npx --yes pin-anything`.

### MCP server only

If you only want the MCP server, without the plugin:

```bash
claude mcp add pin-anything -- npx --yes pin-anything mcp
```

## Codex

Add the MCP server:

```bash
codex mcp add pin-anything -- npx --yes pin-anything mcp
```

Or add it to `~/.codex/config.toml` yourself:

```toml
[mcp_servers.pin-anything]
command = "npx"
args = ["--yes", "pin-anything", "mcp"]
```

Then add the instructions to the repo's `AGENTS.md`, which Codex reads:

```bash
npx pin-anything init --agents
```

## Cursor

Add the MCP server to `.cursor/mcp.json` in the project, or to `~/.cursor/mcp.json` for every project:

```json
{
  "mcpServers": {
    "pin-anything": {
      "command": "npx",
      "args": ["--yes", "pin-anything", "mcp"]
    }
  }
}
```

Then add the instructions to `AGENTS.md`, which Cursor reads:

```bash
npx pin-anything init --agents
```

## OpenCode

Add the MCP server to `opencode.json` in the project:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "pin-anything": {
      "type": "local",
      "command": ["npx", "--yes", "pin-anything", "mcp"],
      "enabled": true
    }
  }
}
```

Then add the instructions to `AGENTS.md`, which OpenCode reads:

```bash
npx pin-anything init --agents
```

## Any other agent

Any agent that reads `AGENTS.md` gets the rules from `npx pin-anything init --agents`. Any client that supports MCP over stdio can start `npx --yes pin-anything mcp`. The server works on the folder it was started in, and each tool also takes a `dir` argument that points at the folder with `pin.yaml`.

The `AGENTS.md` block sits between `<!-- pin-anything:start -->` and `<!-- pin-anything:end -->` markers. Running `init --agents` again updates the block and leaves the rest of the file alone.
