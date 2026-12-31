# Installation and first run

Desktop MCP and Run API Gateway MCP both support live preflight, geometry capture,
DRC, transactions and readback. Select one using `EASYEDA_TRANSPORT=desktop` or
`EASYEDA_TRANSPORT=gateway`. Explicit targets fail closed. No separate API skill is required.

```bash
git clone https://github.com/Xianleewu/easyeda-harness.git
cd easyeda-harness
npm ci
npm run doctor:offline
```

Use Git and Node.js 20+. Offline work needs only the steps above. For live work run
`npm run setup:mcp` to inspect launcher paths and get official installation links or
a local stdio configuration. It does not start a server, install software, edit settings
or verify a connection. Choose one service below and rerun in the same terminal.
Examples use Bash. In PowerShell set variables with e.g. `$env:EASYEDA_TRANSPORT = "desktop"`.

## Migrating an existing installation

Follow the [official upgrade guide](https://github.com/easyeda/eext-run-api-gateway/blob/main/README.en.md).
Check each agent for `easyeda-api` and `easyeda-api-skill` directories, symlinks and legacy
bridge startup entries. Remove them when authorized, preserving any uncommitted changes.
Ask first if permission is missing. Keep the desktop client, `easyeda-gateway` skill and
Gateway service. Reload the agent and verify the selected connection below.
Use desktop MCP help or the Gateway `eda_api` tool for lookup. Skip the separate API skill.

## A. Desktop MCP (preferred)

[Install EasyEDA Pro](https://easyeda.com/page/download) **4.1.70 or later**. The CLI and
MCP server are built in. Open the target project and document.

```bash
export EASYEDA_TRANSPORT=desktop
# export EASYEDA_CLI="/absolute/path/to/easyeda-pro"
npm run setup:mcp
npm run doctor
node wf.mjs status
```

The [desktop MCP](https://prodocs.lceda.cn/cn/api/guide/cli.html)
entry is `lceda-pro --mcp stdio`. Set `EASYEDA_CLI` to the executable path if needed.
Use `EASYEDA_SESSION_ID` to select one existing session. On Linux an isolated TMPDIR can
hide the running client's Unix socket. Check socket visibility if the session list is empty.

Status queries the MCP tools and command schemas, then reads identity without opening,
saving, running DRC, issuing receipts or changing agent configuration. If the default
executable is absent and no desktop target is configured, status uses Gateway MCP.
A failed call or identity mismatch stops discovery. Check the returned `transport`.
Set `EASYEDA_PROJECT_UUID` and `EASYEDA_DOCUMENT_UUID` to assert the target.

## B. Run API Gateway MCP

Install [Run API Gateway](https://jlc-ext.com/item/oshwhub/run-api-gateway), enable External
Interaction and export the service package from Connection settings. Extract it into
`~/.easyeda-gateway` or set `EASYEDA_GATEWAY_DIR` to a permanent directory containing `bridge.mjs`
and `config.json`. The Windows default is `%USERPROFILE%\.easyeda-gateway`. Keep the
bundled scripts and setup files together. Its MCP entry, `node bridge.mjs --mcp-stdio`, can start the local
service automatically. Use `npm run bridge` for manual startup.

```bash
export EASYEDA_TRANSPORT=gateway
npm run setup:mcp
npm run bridge
# In the editor select Run API Gateway → Start Bridge. Keep the panel open or minimized.
npm run doctor
node wf.mjs status
```

If prompted, enter the current pairing code locally. Keep codes, tokens, service output and
personal configuration out of chat and Git. For `EDA_NOT_CONNECTED` check extension
permissions, panel and pairing. After upgrading the extension, export the matching package,
review the bundled `AGENT-SETUP.md` and repeat verification.

## Verify the target

Set `EASYEDA_WINDOW_ID` to the Gateway clientId to select a specific window. This also
selects Gateway for `wf status`. Desktop session IDs and Gateway window IDs are distinct.
Run `node wf.mjs status --verify` with both services active to compare project and document UUIDs. Missing or different UUIDs fail verification. Doctor checks Node, dependencies,
the selected MCP backend and the editor connection.

Check the transport, online mode, project UUID and document UUID against the requested target.
A connected editor may have no active document. Resolve missing or ambiguous identity before editing.

## Optional native tools in an agent

The harness starts MCP over stdio itself. Register a server only for direct access to the
official tools in your agent.

1. For Gateway, read the exported `AGENT-SETUP.md`. Install `AGENT-SKILL.md` as
   `~/.agents/skills/easyeda-gateway/SKILL.md` for Codex or
   `~/.claude/skills/easyeda-gateway/SKILL.md` for Claude Code. Replace service directory
   placeholders with its absolute path. Desktop MCP works without this skill.
2. Run `npm run --silent setup:mcp -- --json`. Merge the selected entry into private settings
   for clients using `mcpServers`. For Codex or Claude Code, check `codex mcp list` or
   `claude mcp list` first and reuse any matching entry. Otherwise run only the line for your
   client and service, substituting the generated command and arguments for custom paths.

```bash
# Desktop
codex mcp add easyeda-desktop -- lceda-pro --mcp stdio
claude mcp add --transport stdio --scope local easyeda-desktop -- lceda-pro --mcp stdio
# Gateway
codex mcp add easyeda-gateway -- node "$HOME/.easyeda-gateway/bridge.mjs" --mcp-stdio
claude mcp add --transport stdio --scope local easyeda-gateway -- node "$HOME/.easyeda-gateway/bridge.mjs" --mcp-stdio
```

3. Reload the agent. For desktop verify `lceda-pro.help` and `lceda-pro.call` (international
   prefix `easyeda-pro`) and look up `session.list` with `help`. For Gateway verify `eda_context`,
   `eda_project` and `eda_check`, then call `eda_context`. Confirm identity with
   `node wf.mjs status`. Keep all design writes inside harness transactions.

## Diagnostics and acceptance

Gateway MCP offers `eda_check` for netlists, DRC and unrouted connections. The v2.1.1
structured PCB DRC summary includes at most 200 violation details. Acceptance also requires
object coverage, netlist reconciliation, geometry checks and source verification after reopening.
Use `wf lint` for schematic preflight or `wf check --pcb UUID` for PCB preflight. Bare `wf check`
requires an operation. Run `wf check --drc`, `wf check --netlist` or `wf check --unrouted`
for diagnostics without a receipt. Findings, incomplete data and document drift exit nonzero.

Each `wf` process reuses its selected MCP connection across calls and editor waits.
Every operation still checks the target. Connections close when the command ends.
Subprocesses and separate commands connect independently. Run `doctor` on first use,
configuration changes or connection issues. Check `status` at session start and after
a target change or reconnect. For several API operations on one cell, use bounded
`apiBatches` in a single plan and validate each step.

Gateway uses project,
check and view tools. Atomic identity and source guards and full geometry may require
a single script invocation. Schematic saves wait for canvas consistency and applicable
file persistence before reopening and comparing source. On a Gateway timeout with a task ID,
the client queries the late result once. Use `wf task <taskId>` to check again. A timed-out
desktop invocation may still be running. Verify saved state before any further write.

## Schematic preflight

Each circuit needs a private evidence file outside this public repository:

```bash
npm run evidence:init -- "$HOME/Documents/my-board/token-evidence.json"
```

Replace every placeholder with reviewed module/cell membership, sheet and title-block bounds, and any required
connector, high-speed, and passive evidence. The template is loadable, not pre-approved; never invent a `PASS`.

Read-only audit:

```bash
export EASYEDA_TOKEN_EVIDENCE="$HOME/Documents/my-board/token-evidence.json"
export EASYEDA_ARTIFACT_DIR="$HOME/.local/share/easyeda-harness/my-board"
npm run wf -- lint
```

Guarded repair:

```bash
npm run compile -- /absolute/path/fix.mjs
npm run wf -- commit /absolute/path/fix.mjs
npm run wf -- audit
```

For a board with at most 25 fitted parts and a transform that implements `stage` and `validate`:

```bash
npm run wf -- quick /absolute/path/fix.mjs
```

Snapshot layout generation remains available through `npm run live:save`, `node bin/plexus.mjs layout`, and
`node bin/plexus.mjs deliver`. Use the guarded workflow for incremental cleanup of an existing verified design.

## Preview and acceptance

- Preview a schematic candidate and repair queue offline with `node wf.mjs watch /private/transform.mjs`.
- After deterministic checks pass, `node wf.mjs audit` captures the sheet and individual cells.
  Inspect every image, complete the external [visual review](visual-review.md) record and
  verify it with `node wf.mjs review /private/review.json`. Capture alone leaves review pending.
- If a save reply is lost, verify persistence with `node wf.mjs readback /private/candidate.txt`
  before any further edits. Never replay an uncertain write. See [PCB rules](pcb-design-rules.md)
  for PCB plans, readback and acceptance.
