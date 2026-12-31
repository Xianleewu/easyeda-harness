# Installation and first run

Desktop MCP and Run API Gateway MCP both support live preflight, geometry capture,
DRC, transactions and readback. Select one using `EASYEDA_TRANSPORT=desktop` or
`EASYEDA_TRANSPORT=gateway`. Explicit targets fail closed. [API Skill v2](https://github.com/easyeda/easyeda-api-skill)
is optional development documentation.

```bash
git clone https://github.com/Xianleewu/easyeda-harness.git
cd easyeda-harness
npm ci
npm run doctor:offline
node wf.mjs status
```

## Desktop discovery

Open the target in EasyEDA Pro. The [desktop MCP](https://prodocs.lceda.cn/cn/api/guide/cli.html)
entry is `lceda-pro --mcp stdio`. Set `EASYEDA_CLI` to the executable path if needed.
Use `EASYEDA_SESSION_ID` to select one existing session. On Linux an isolated TMPDIR can
hide the running client's Unix socket. Check socket visibility if the session list is empty.

Status queries the MCP tools and command schemas, then reads identity without opening,
saving, running DRC, issuing receipts or changing agent configuration. If the default
executable is absent and no desktop target is configured, status uses Gateway MCP.
A failed call or identity mismatch stops discovery. Check the returned `transport`.
Set `EASYEDA_PROJECT_UUID` and `EASYEDA_DOCUMENT_UUID` to assert the target.

## Gateway discovery and guarded operations

Install [Run API Gateway](https://jlc-ext.com/item/oshwhub/run-api-gateway), enable External
Interaction and export the service package from Connection settings. Extract it into
`~/.easyeda-gateway` or set `EASYEDA_GATEWAY_DIR` to the directory containing `bridge.mjs`.
Connect the extension. Its MCP entry, `node bridge.mjs --mcp-stdio`, can start the local
service automatically. Use `npm run bridge` for manual startup.

```bash
export EASYEDA_TRANSPORT=gateway
node wf.mjs status
npm run doctor
```

Set `EASYEDA_WINDOW_ID` to the Gateway clientId to select a specific window. This also
selects Gateway for `wf status`. Desktop session IDs and Gateway window IDs are distinct.
Run `node wf.mjs status --verify` with both services active to compare project and document UUIDs. Missing or different UUIDs fail verification. Doctor checks Node, dependencies,
the selected MCP backend and the editor connection.

Gateway MCP offers `eda_check` for netlists, DRC and unrouted connections. The v2.1.1
structured PCB DRC summary includes at most 200 violation details. Acceptance also requires
object coverage, netlist reconciliation, geometry checks and source verification after reopening.
Use `wf lint` for schematic preflight or `wf check --pcb UUID` for PCB preflight. Bare `wf check`
requires an operation. Run `wf check --drc`, `wf check --netlist` or `wf check --unrouted`
for diagnostics without a receipt. Findings, incomplete data and document drift exit nonzero.

The client reuses MCP connections across consecutive operations. Gateway uses project,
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
