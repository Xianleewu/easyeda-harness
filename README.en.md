# EasyEDA Schematic Beautifier

[中文](README.md)

[Agent Skill](.agents/skills/easyeda-harness/SKILL.md) · [Focused queries and candidate differences](docs/getting-started.en.md#brief) · [EDA workflow survey (Chinese)](docs/eda-agent-survey.md)

New users should start with [Installation and first run](docs/getting-started.en.md).
Use `node wf.mjs efficiency` to [review timing, repeated captures and rollbacks](docs/getting-started.en.md#efficiency).

A **generic, public tool** that turns **any** EasyEDA schematic into a clean, commercial-grade 2D
layout — like a frontend design workflow, but for circuits. It carries **zero specific-circuit
content**: it adapts to any board via roles and patterns, never hardcoded devices, nets, or modules.

## How it works

1. Capture any open EasyEDA board → `live.json`.
2. Classify components into roles (`role_infer`) → render each module with role-based archetype cells
   (`circuit_packs/archetypes/`) → 2D shelf-pack the clean modules (`module_repack`, breaking the
   wide-column vs aspect-ratio deadlock) → run the commercial geometry/label gates
   (`geom_qc` / `label_qc`).
3. Deliver the clean layout back to the live EasyEDA document.

## Quick start

```bash
npm ci
npm run doctor:offline
npm run setup:mcp              # check local paths and print optional agent configuration
npm run doctor                 # selected MCP and editor readiness
node wf.mjs status             # selected MCP session, project and document
node wf.mjs check --drc        # diagnostic only, no receipt
```

EasyEDA Pro 4.1.70+ includes desktop MCP. For the extension, export the Run API Gateway
service package. The harness launches stdio itself. Native registration in Codex or Claude Code
is optional and covered in the [guide](docs/getting-started.en.md).

Desktop MCP is preferred. Set `EASYEDA_TRANSPORT=gateway` to use the extension MCP.
Use `wf status --verify` to compare project and document IDs when both are available.
Discovery requires no design evidence. For schematic preflight run `wf lint` with private
evidence, then compile offline before `wf commit` and `wf audit`. Use `wf check --pcb UUID`
for PCB preflight. Use desktop MCP help or Gateway’s `eda_api` for API lookup.

## Design language

`docs/schematic-design-rules.md` (DR1–DR18 measurable gates) and `docs/schematic_design_rulebook.md`
(the project-agnostic design language). Commercial delivery target: EasyEDA DRC `0/0/0`.

See `AGENTS.md` for the full architecture. **Never add any specific-circuit content — this is a
public tool.**
