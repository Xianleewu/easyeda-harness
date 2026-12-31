# EasyEDA 原理图美化工具

[English](README.en.md)

[Agent Skill](.agents/skills/easyeda-harness/SKILL.md) · [局部查询与候选差异](docs/getting-started.md#brief) · [KiCad、EasyEDA、Altium 等工作流调研](docs/eda-agent-survey.md)

[安装与首次运行](docs/getting-started.md)介绍桌面 MCP、Run API Gateway 和项目私有证据。
用 `node wf.mjs efficiency` [复盘画板耗时、重复取证和回滚](docs/getting-started.md#efficiency)。

一个**通用、公共的工具**:把**任意** EasyEDA 原理图变成干净、商用级的 2D 布局——像前端设计工作流,
但面向电路图。**零特定电路内容**——它通过角色与模式适配任意板,绝不硬编码任何特定电路的器件、网名或模块。

## 原理

1. 从 EasyEDA 捕获任意打开的板 → `live.json`。
2. 把器件分类到角色(`role_infer`)→ 用角色化原型单元(`circuit_packs/archetypes/`)渲染各模块
   → 2D 装箱排列干净模块(`module_repack`,破解"宽列式 vs 纵横比"死锁)→ 跑商用几何/标签门
   (`geom_qc` / `label_qc`)。
3. 把干净布局投回 live EasyEDA。

## 快速开始

```bash
npm ci
npm run doctor:offline
npm run setup:mcp              # 检查官方工具路径，输出可选的 Agent 配置
npm run doctor                 # 检查选中的 MCP 和编辑器连接
node wf.mjs status             # 所选 MCP 读取已有会话、工程和文档
node wf.mjs check --drc        # 当前图页或 PCB 的单项诊断，不签发回执
```

首次接入请按[安装指南](docs/getting-started.md)选择官方工具。桌面版 4.1.70+ 内置 MCP，
扩展用户从 Run API Gateway 导出服务包。仓库自行启动 stdio，Codex / Claude Code 原生工具注册可选。
默认优先使用桌面原生 MCP。也可设置 `EASYEDA_TRANSPORT=gateway` 使用扩展 MCP。
`wf status --verify` 比对两端的工程和文档。已有原理图的受保护实时工作流使用 `wf.mjs`。`lint` 只读并生成绑定当前文档、源码、规则和证据的
上下文；`compile` 在本地拒绝红候选；不超过 25 个装配器件的小板可用一键轨道：

```bash
EASYEDA_TOKEN_EVIDENCE=/absolute/evidence.json npm run wf -- lint
npm run compile -- /private/transform.mjs
npm run wf -- quick /private/transform.mjs     # lint → compile → 一次提交 → 一次最终截图审计
```

只查连接和工程身份时，`status` 无需图纸证据。完整原理图检查用 `wf lint`，PCB 用
`wf check --pcb UUID`。API 查询使用桌面 MCP 帮助或 Gateway 的 `eda_api`。

## 设计语言

`docs/schematic-design-rules.md`(DR1–DR18 可测门)与 `docs/schematic_design_rulebook.md`
(项目无关的设计语言:对象/连通、布局拓扑、布线策略、几何门、角色化电路原型、验证流)。
商用交付目标:EasyEDA DRC `0 error / 0 warning / 0 info`。

完整架构见 `AGENTS.md`。**绝不在本工程加入任何特定电路内容——这是公共工具。**
