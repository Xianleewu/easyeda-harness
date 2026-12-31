# Claude Code Instructions

**永远不要在本工程中包含任何特定电路图的信息。** 这是一个**通用、公共的工具**:用户安装后,
它帮助用户**设计 / 美化任意电路图**——像前端设计工作流,但面向原理图。一切用**角色 / 模式**
泛化,绝不硬编码任何特定电路的器件名、网名、模块标题或项目夹具。任何与单一电路绑定的字面量都是缺陷。

使用[仓库 Skill](.agents/skills/easyeda-harness/SKILL.md)选择工作路径。完整取证后先用
`node wf.mjs brief`（PCB 加 `--pcb UUID`）按位号、网络或规则查局部证据，离线编译加 `--delta`
检查新增问题。核对全局指标、遗漏项和分页，保留完整门禁。

## 每次画板都复盘

开工看 `node wf.mjs runbook` 的近期建议，停滞或交接时用 `node wf.mjs efficiency --days 7` 定位瓶颈。
区分编辑器耗时、命令间隔、重复取证与反复卡住的规则。把重复问题变成通用复现、原语或诊断改进和回归测试，
用相同门禁对比调用次数和耗时，并向用户说明验证范围。证据只留本机，任何统计都不能替代实时预检、回读和验收。
详见[复盘与隐私](docs/getting-started.md#efficiency)。

## 产品愿景 / 工作流(我们到底在造什么)

工具服务"从构想到 EDA 成图"的整条旅程,按**用户已经提供了多少**排成一条谱,对应三种入口:

1. **端到端(新手)**:用户丢出一个**项目构想** → 借 AI(brainstorming 类能力)把它设计成电路
   (选器件 + 确定谁连谁)→ 工具在 EDA 上**放器件 + 布局 + 连线**,走完整条流程,产出商用级原理图。
2. **补全(半成品)**:用户**已经放了部分器件、心里有想法** → 工具**补全**剩余的器件 / 布局 / 连线,
   并与已有部分自洽。
3. **规范化(美化)**:单纯把一张**已有的原理图规范化 / 美化**成商用级整洁布局。

三种入口是**同一个工具的不同起点**,共享同一套角色化 / 模式化的引擎与设计语言;无论从哪进,
都**绝不引入任何特定电路内容**,且最终以真实 EDA(DRC `0/0/0/0` + 真实画布)为唯一裁判。

Use `AGENTS.md` as the source of truth.

In short:

1. 首次安装运行 `npm ci` 和 `npm run doctor:offline`。需要连接编辑器时运行 `npm run setup:mcp`，
   按[中文安装指南](docs/getting-started.md)配置桌面 MCP 或 Gateway。仓库可自行启动 stdio。
   只有需要在 Claude Code 直接调用原生工具时才注册 MCP。扩展模式使用 `easyeda-gateway`，不安装独立 API 技能。
2. Use `node wf.mjs status` for desktop MCP discovery. Use `node wf.mjs status --gateway`
   to inspect a Gateway window. Pin the backend with `EASYEDA_TRANSPORT=desktop` or `gateway`. See [installation](docs/getting-started.en.md).
3. Run `npm run doctor` on first use, after configuration changes or for connection faults. For schematic work, use `wf lint`,
   offline compile, `wf commit` and `wf audit` as specified in AGENTS.md.
4. Run `npm test` for the generic test suite.

## Generic engines (zero specific-circuit content)

`engine/role_infer.mjs` (role classification) · `circuit_packs/archetypes/` (role-based cells) ·
`engine/cell_helpers.mjs` (orthogonal primitives, fail-fast) · `engine/cluster_generate.mjs`
(auto-cluster + schematic-aware layout) · `engine/module_repack.mjs` (2D commercial arrangement) ·
`engine/geom_qc.mjs` / `engine/label_qc.mjs` (gates) · `engine/sheet_renderer.mjs` (render).

## Design language

`docs/schematic-design-rules.md` (DR1–DR18 measurable gates) and `docs/schematic_design_rulebook.md`
(the project-agnostic design language). Commercial delivery target: EasyEDA DRC `0/0/0/0`.

When a gate fails, fix the generic engine / archetype / cell-helper — **never** by adding any
circuit-specific content.
