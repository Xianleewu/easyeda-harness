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

<a id="efficiency"></a>
## Learn from each board

The workflow records core commands locally. Read the seven-day hints in `node wf.mjs runbook` at startup. When history is available, `audit` and `review` print one project hint to stderr. Review once at a stall or handoff. These commands run offline.

```bash
node wf.mjs efficiency
node wf.mjs efficiency --days 7 --json
node wf.mjs efficiency --history /private/project
```

- The default window is 30 days. `--days` accepts 1 through 365. Compare each short project hash with the preceding equal window. JSON lists all identified projects. Unbound commands contribute only to the overview.
- Top-level command time excludes double counting child processes. Stages can overlap. Gaps between commands in one project can include reasoning, other tools and user pauses. Gaps over 30 minutes count as breaks. Compare equivalent tasks and gates.
- Cost per write divides cumulative project command time by successful writes verified by readback. Recovery reads, rollbacks and pending reviews are separate. Final acceptance is still required. Each failing rule counts once per process. Prioritize recurring rules across projects.
- Adjacent captures compare geometry and netlist fingerprints on one document, or canonical source and geometry on PCB. Repeated identical captures between writes suggest batching work on the same cell. Keep live preflight, save, readback, DRC and acceptance intact. `--history` reads legacy `judge_report.json` files and adjacent geometry and netlists. It groups by evidence parent directory and reports separately without guessing elapsed time.
- `efficiency` counts successful `brief` queries, distinct captures and median JSON response size in bytes. Filters are excluded. Reproduce one recurring bottleneck on generic inputs, improve the primitive or diagnostic, add a regression test and compare calls and timing with unchanged gates. Publish only generic findings.

The default directory is `~/.local/share/easyeda-harness/efficiency/` with one JSONL file per UTC day. Set `EASYEDA_EFFICIENCY_DIR` to a private directory outside the repository or `EASYEDA_EFFICIENCY=0` to disable recording and automatic hints. The log contains timestamps, process relationships, command categories, stage counts, outcomes, rule IDs and hashes of project, document, workspace and evidence. Raw UUIDs, paths, arguments, error text and design content are excluded. No uploads occur. Hashes are linkable across runs, so keep the files private. The reporting window does not delete files. Remove old daily files manually as needed. Abrupt exits may leave gaps.

<a id="brief"></a>
## Focused queries and candidate differences

Start or reload a Codex session supporting repository skills in this checkout to discover `$easyeda-harness`. Other agents can read [SKILL.md](../.agents/skills/easyeda-harness/SKILL.md) directly. This needs no global install or extra MCP registration.

Keep the same private `EASYEDA_ARTIFACT_DIR` outside Git. After a complete schematic `node wf.mjs lint` or PCB `node wf.mjs check --pcb "$PCB_UUID"`, run only the needed commands from the repository root. Substitute actual selectors from that capture.

```bash
node wf.mjs brief --ref "$REF" --ref "$PEER"
node wf.mjs brief --pcb "$PCB_UUID" --net "$NET"
node wf.mjs brief --pcb "$PCB_UUID" --rule "$RULE" --limit 8 --offset 8
node compile.mjs "$TRANSFORM" --delta
node wf.mjs pcb-compile "$PLAN" --delta
```

- `brief` reads local files and emits one JSON object. Check `document`, `capturedAt` and global `state` first. An empty local view proves nothing about delivery. Older captures, changed files, failed captures and writes can leave the binding unavailable. Confirm the target before a new authorized capture. The query never starts an editor.
- Omit filters for an overview. Repeat `--ref` or `--net` for a union. Combining references with nets intersects terminals. `--rule` filters findings only. Inspect `missing`. Structured matches can omit free-text or geometric relationships. Use `findings.items[].index` as the zero-based deviation index for that rule in the full queue.
- `parts`, `terminals`, `peers`, `tracks` and `findings` have separate pages using the same `--offset` and `--limit` (default 8, range 1 to 50). Follow `nextOffset` and read original evidence where `truncated` appears. Schematic terminals use the authoritative netlist for the current sheet. PCB coordinates use mil. `lengthMm` sums lines and arcs only, excluding vias and pours. A `null` net remains unknown.
- `--delta` compares complete offline rule findings. `afterOnly` is unique to the candidate, `beforeOnly` unique to the baseline and `retained` unchanged. A moved finding can appear on both sides. The schematic compiler logs a JSON line and the PCB compiler returns one JSON object. `fullReport` points to the complete candidate result. Always check actual persisted state separately.

<a id="folder-batch"></a>
## 9. Stage context and placement batches

Choose `node wf.mjs runbook --stage placement` or one of `schematic`, `routing` and `verify`. Each `brief` suggests a stage and next action based on document type, routing evidence and selectors. Override with `--stage`. Stage selection only changes presentation.

Choose the commands that fit the task. The first command applies to an explicitly selected folder project with its own private `EASYEDA_ARTIFACT_DIR`. For online work stay in the requested cloud project and capture with `wf check --pcb UUID`. Both full capture paths support queries.

```bash
node wf.mjs folder-readback "$SESSION" "$PCB_UUID" --pcb --bundle
node wf.mjs brief --pcb "$PCB_UUID" --view nets --view drc
node wf.mjs brief --pcb "$PCB_UUID" --ref "$REF" --pad "$NUMBER" --view pads
node wf.mjs brief --pcb "$PCB_UUID" --net "$NET" --view tracks --view vias
node wf.mjs batch "$PLAN" --pcb "$PCB_UUID"
```

- A full folder capture publishes a `briefDir`. Add `--bundle` when the netlist is also needed. Optionally append `--policy "$POLICY"`. The capture checks the same tab and stable source around geometry, detailed DRC and export, then compares every footprint and pad net. Inspect `connectivity`, `failedRules` and `pcb-folder-context.json`. A successful capture can have open connections or missing policy. Equal net names alone cannot establish physical continuity.
- Repeat `--view` for more sections. Schematic pins use `--ref "$REF" --pin "$NUMBER" --view pads`. Track and via lookups by part or pad follow the selected nets. Native DRC records include `links` only for identifiable objects. Follow each `nextOffset`. For historical unbound folders only, `brief --pcb UUID --archive` compares the raw readback and source to the entire reconstructed snapshot. Any mismatch blocks the query. This mode creates no binding.
- `batch` accepts the same placement plan as the normal compiler. Give each cell in `cells` a unique `id`. Start `placements` with an anchor using `ref` and `at`. Use `offset` or attach subsequent members to preceding members of that cell with `to`, `side` and `gapMil`. Cover every part exactly once. One compilation evaluates all interactions. `pcb-batch.json` lists cell boxes, members, shared issues and unassigned global issues. Shared findings can occur under multiple cells. Check `fullReport` and `afterOnly` before a fresh live preflight and guarded commit of this same plan. Discard prior candidates on failure.

### Observe an existing native routing job

Only use an authorized disposable `RouteSandbox-*` folder. Native routing transactions monitor the original job automatically. Polling grows from 1.5 to 10 seconds with a default budget of 1800 seconds. `--timeout` accepts 1 to 86400 seconds. An in-flight CLI call can exceed the budget. A timeout leaves the worker alone. After interruption use `node wf.mjs inspect --route-sandbox "$SESSION" --wait --timeout 1800` in the original artifact directory. See `routing-experiment/monitor.json` for the last observation and the adjacent terminal logs and pair failures. Timeout, lost identity, partial completion and failure exit nonzero. Never resubmit an uncertain operation.

On completion inspect the returned `briefDir`, `route-report.json` and `copper-audit.json`. Recovery collects a separate observation without rebuilding copper, saving or publishing. For old jobs with `planBound: false` only generic checks apply. If the plan required a rebuild, investigate any missing rebuild confirmation. `wf efficiency --days 7` reports closely spaced folder reads and the time spent sleeping between polls.

<a id="pcb-progress"></a>
## 10. Board progress and readback differences

After confirming the physical stack, review a bus and its return paths together. Supply the adjacent inner layer IDs in top, bottom order. Repeat `--net` for individual signals or omit it for all outer tracks.

```bash
node wf.mjs progress --pcb "$PCB_UUID" --returns "$TOP_INNER,$BOTTOM_INNER" --net "$SIGNAL"
node wf.mjs plane-batch --pcb "$PCB_UUID" --policy "$POLICY" --out "$NEW_PRIVATE_DIR"
```

- Review missing nets, counts, paged findings and transitions (`--limit`, `--offset`). The nearest reference via is measured center to center for transitions with endpoints on both faces. A full-width projection against native refill contours can over-report openings near the contour edge. Check `edgeBand` against CAM before rework. A missing pour means no captured pour of the reference net on that layer. Check other copper separately. Confirm physical return, delays, impedance and continuity independently.
- Plane batching needs placement policy, a proven full reference pour and its exact prior solids and terminals. A secondary same-net return window requires the matching referenceWindow policy and both measured refills. It adds local rounded rectangles with a 6 mil joint and no vias. It reserves supported constraint fields on both faces. Repeat `--ref` to scope contacts. Supply additional keepouts as `--reserve FILE`, a JSON array of mil boxes with `minX,minY,maxX,maxY`. Reserve unmodeled signal corridors explicitly.
- Choose a new private directory outside the checkout. Read `diagnostics.json` for blocked pads and obstacles. Only a passing, improving candidate produces `plan.json`. Check functional intent, then run `wf check --pcb UUID --plan PLAN` and the authorized `wf commit PLAN --pcb UUID`. Require native refill, DRC, saved readback, sync and measured airwire reduction. Regenerate on changes. Offline contact counts cannot establish connectivity.

Run `wf progress --pcb UUID` against a bound capture in `EASYEDA_ARTIFACT_DIR`. Verify the project, board and timestamp. The following offline options can be combined.

```bash
node wf.mjs progress --pcb "$PCB_UUID" --before "$BASELINE" --policy "$POLICY"
node wf.mjs brief --pcb "$PCB_UUID" --view airwires --ref "$REF" --limit 20
node wf.mjs progress --pcb "$PCB_UUID" --trial "$TRIAL" --trial-project "$TRIAL_PROJECT_UUID" --cam
```

- `--before` requires an earlier bound capture of the same board in the same project. Preserve a separate baseline before starting a transaction, which invalidates the old binding in its working directory. Review changes to board geometry, placement, pads, pin nets, copper, legends, DRC and per-net airwire counts. Equal totals can hide regressions.
- `--policy` groups native airwires by `cells[].members` in a placement policy. Without a policy the groups use component references. Page groups with `--limit` and `--offset`. Use a brief for individual endpoints. Airwire and DRC counts measure different things. `null` denotes missing evidence. Investigate `unresolved` endpoints separately.
- `--trial` compares an existing independent capture of the same board UUID in an explicitly named project. `--cam` also needs system `unzip` and source-bound `fabrication.zip` exports with their proofs on both sides. For authorized folder work use `wf folder-readback SESSION UUID --pcb --bundle --gerber` in a fresh directory. Each changed layer retains a first difference. `sameSelectedOperations` helps diagnose simple aperture renumbering. It cannot prove physical equivalence or replace layer, drill, stack and electrical checks.
- `pace` uses up to one day of local same-document events, splitting at 30-minute inactivity and merging overlapping commands. Time outside workflow commands includes other tools, waits and human input. Three captures with no verified write for 15 minutes or an hour of observed work prompt a checkpoint. The one-hour target never stops verification or changes gates. Disabling local efficiency logs disables this timing.
