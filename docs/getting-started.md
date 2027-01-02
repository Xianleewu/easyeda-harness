# 安装与首次运行

桌面原生 MCP 和 Run API Gateway MCP 都能完成几何取证、DRC、受保护写入和回读。
默认优先使用桌面端。设置 `EASYEDA_TRANSPORT=desktop` 或 `EASYEDA_TRANSPORT=gateway`
可固定整个流程的通道。指定通道失败会停止操作。
直接使用桌面 MCP 或扩展 MCP，无需单独安装 API 技能。

## 1. 安装本仓库

本地开发需要 Git 和 Node.js 20+。要连接编辑器，再按第 2 节选一个 MCP 服务。

```bash
git clone https://github.com/Xianleewu/easyeda-harness.git
cd easyeda-harness
npm ci
npm run doctor:offline
```

`doctor:offline` 必须显示 Node 和 dependencies 两项均为 `✓`。`npm ci` 是可复现安装入口；
不要用一个会改写锁文件的 `npm install` 掩盖依赖漂移。

## 2. 选择 MCP 入口

### 从旧版迁移

按[官方升级说明](https://github.com/easyeda/eext-run-api-gateway/blob/main/README.md#从旧版升级原来用过-easyeda-api-技能)
检查各 Agent 的 `easyeda-api`、`easyeda-api-skill` 目录、符号链接和旧桥接启动项。
已有授权时移除旧入口，保留本地未提交修改。缺少授权时先征得用户同意。
保留桌面客户端、`easyeda-gateway` 技能及配套服务，重载 Agent 后按下文验证连接。
本仓库不安装独立 API 技能，查询命令和接口时直接使用桌面 MCP 帮助或 Gateway 的 `eda_api`。


先运行 `npm run setup:mcp`。它只检查启动文件路径，缺少工具时给出官方安装地址和环境变量。
路径可用时输出本机 stdio 配置。它不会安装软件、启动服务、修改 Agent 设置或验证工程身份。
选择下面一个入口，安装或调整环境变量后在同一终端重新运行此命令。只用仓库命令时可以跳过原生工具注册。
示例使用 Bash，PowerShell 中用 `$env:EASYEDA_TRANSPORT = "desktop"` 等方式设置变量。

### A. 桌面原生 MCP（首选）

从[官网下载](https://easyeda.com/page/download)安装 EasyEDA Pro **4.1.70 或以上**。
[官方 CLI 和 MCP](https://prodocs.lceda.cn/cn/api/guide/cli.html) 随客户端提供，无需扩展。
打开目标工程及图页。仓库默认启动 `lceda-pro --mcp stdio`，国际版可指定 `easyeda-pro`。

```bash
export EASYEDA_TRANSPORT=desktop
# export EASYEDA_CLI="/absolute/path/to/easyeda-pro"
npm run setup:mcp
npm run doctor
node wf.mjs status
```

`status` 复用现有会话读取工程与文档 UUID。它不会打开或保存工程、运行 DRC 或生成回执。

- 可执行文件不在 PATH 时，用 `EASYEDA_CLI` 指定绝对路径。多个会话用 `EASYEDA_SESSION_ID` 选择。
- Linux 客户端通过临时目录下的 Unix 套接字发现已有窗口。隔离 TMPDIR 后若列表为空，检查该目录能否访问当前用户已运行的客户端套接字。
- 未指定客户端或会话且找不到默认可执行文件时，自动使用 Gateway MCP。会话失效、身份不符或调用失败时直接停止。
- `EASYEDA_PROJECT_UUID` 和 `EASYEDA_DOCUMENT_UUID` 可用于断言目标。输出的 `transport` 标明实际通道。

### B. Run API Gateway 扩展 MCP

1. 在编辑器安装并启用 [Run API Gateway](https://jlc-ext.com/item/oshwhub/run-api-gateway)，允许外部交互。
2. 从扩展设置的「连接」页导出服务包并解压到 `~/.easyeda-gateway`，或将 `EASYEDA_GATEWAY_DIR` 指向含 `bridge.mjs` 和 `config.json` 的固定目录。Windows 默认使用 `%USERPROFILE%\.easyeda-gateway`。保留服务包自带的启动脚本和说明。
3. 执行以下检查。扩展的 MCP 入口为 `node bridge.mjs --mcp-stdio`，可自动启动本地服务。需要手动启动时使用 `npm run bridge`。

```bash
export EASYEDA_TRANSPORT=gateway
npm run setup:mcp
npm run bridge
# 在编辑器中点 Run API Gateway → 开启桥接，保持状态面板打开或最小化
npm run doctor
node wf.mjs status
```

若弹出配对框，在本机私下查看服务显示的配对码并输入。不要把配对码、令牌、服务输出或配置文件发到聊天或仓库。
扩展升级后按新版设置页重新导出匹配的服务包，核对包内 `AGENT-SETUP.md`，再重跑上述检查。

### 验证连接和目标

多窗口时用 `EASYEDA_WINDOW_ID` 指定 Gateway 的 clientId，设置后 `wf status` 也会选择 Gateway。
桌面 sessionId 和 Gateway clientId 不能互换。用 `node wf.mjs status --verify` 同时核对两端工程和文档 UUID。两端必须可用，任一 UUID 缺失或不一致都会失败。
`doctor` 检查 Node、依赖、所选 MCP 和编辑器连接。仅检查连接无需 `wf check`。

确认 `transport`、在线模式、`projectUuid` 和 `documentUuid` 对应用户指定的工程与图页。
`doctor` 通过只说明存在连接。目标为空、有歧义或不一致时，先选择正确的会话和图页再继续。

### 可选：在 Agent 中注册官方工具

仓库命令通过 MCP SDK 自行连接。只有需要在 Agent 工具列表中直接使用官方工具时，才按以下步骤安装。

1. Gateway 用户先读所导出服务包的 `AGENT-SETUP.md`。将 `AGENT-SKILL.md` 安装为
   `~/.agents/skills/easyeda-gateway/SKILL.md`（Codex）或 `~/.claude/skills/easyeda-gateway/SKILL.md`（Claude Code）。
   将技能中的服务目录占位符替换为实际绝对路径。桌面原生 MCP 无需此技能。
2. 运行 `npm run --silent setup:mcp -- --json`，取所选服务的 `command` 和 `args`。
   支持 `mcpServers` 的客户端可把该条目合并到私有配置。Codex 或 Claude Code 可用以下命令，
   只执行符合当前客户端和通道的一行。先用 `codex mcp list` 或 `claude mcp list` 核对已有注册，复用匹配项。
   自定义路径时按 JSON 输出替换命令和参数，保留路径引号。

```bash
# 桌面
codex mcp add easyeda-desktop -- lceda-pro --mcp stdio
claude mcp add --transport stdio --scope local easyeda-desktop -- lceda-pro --mcp stdio
# Gateway
codex mcp add easyeda-gateway -- node "$HOME/.easyeda-gateway/bridge.mjs" --mcp-stdio
claude mcp add --transport stdio --scope local easyeda-gateway -- node "$HOME/.easyeda-gateway/bridge.mjs" --mcp-stdio
```

3. 重载 Agent。桌面端确认出现 `lceda-pro.help` / `lceda-pro.call`（国际版前缀为 `easyeda-pro`），
   用 `help` 查看 `session.list`。Gateway 端确认有 `eda_context`、`eda_project`、`eda_check`，调用 `eda_context`。
   再用 `node wf.mjs status` 核实目标。所有设计写入仍走仓库事务。

### 官方检查与项目验收

扩展 MCP 的 `eda_check` 提供 `get_netlist`、`run_drc` 和 `get_unrouted`。
v2.1.1 的结构化 PCB DRC 摘要最多返回 200 条违规明细。完整验收还需要对象覆盖、
网表对账、几何规则和保存重开后的源码比对，因此保留 `wf lint` 和 `wf check --pcb UUID`。
原理图预检统一使用 `wf lint`。单独执行 `wf check` 会提示选择操作。

| 命令 | 作用 |
|---|---|
| `wf check --drc` | 查询当前原理图或 PCB 的原生 DRC |
| `wf check --netlist` | 解析完整的原理图网表并显示规模 |
| `wf check --unrouted` | 查询 PCB 未布线数量 |
| `wf task <taskId>` | 查询 Gateway 任务状态，不重发写入 |

前三种诊断不生成写入回执。发现违规、数据不完整或切换图页都会返回非零退出码。
原理图保存后等待画布一致性和适用的文件落盘屏障。云端工程仍须重开并比对源码。
Gateway 报超时且有 taskId 时，客户端自动查询一次迟到结果。没有明确结果时先核验持久化状态。
桌面端超时后操作也可能仍在运行，禁止盲目重试。

一次 `wf` 命令在同一进程内复用已选通道的 MCP 连接，等待编辑器时也保留连接。
每次操作仍会核对窗口或会话。命令结束即释放连接，子进程和下一次命令独立连接。
首次安装、配置变化或连接异常时运行 `doctor`。开始会话、切换目标或断线重连后核对 `status`。
同一功能单元需要多次 API 操作时，用一份计划的 `apiBatches` 分步执行并验证，避免每步重复发起整套事务。

扩展优先使用工程、检查和视图工具，
要求同一次调用内核对身份、匹配源码、执行写入或保留完整几何时，通过受控脚本执行。

## 3. 为每个项目建立私有证据文件

模块划分、连接器针脚协议、差分对和无源件电气依据属于具体电路，不能提交到这个公共仓库。
先在仓库外生成模板：

```bash
npm run evidence:init -- "$HOME/Documents/my-board/token-evidence.json"
```

编辑所有 `REPLACE_*` 值：

- `moduleRegions`：每个装配器件恰好属于一个功能模块；
- `cellRegions`：每个装配器件恰好属于一个模块内功能单元；
- `sheetBounds` / `titleBlockKeepout`：当前图页和右下角信息栏的真实边界；
- 有连接器时填写语义、封装和跨引脚拓扑证据；
- 有差分网络时填写端点、极性和约束；
- 每个 R/C/L 都给出可追溯的数据手册依据和已核验封装源。

模板只保证文件结构可以被读取，不代表设计已经通过。禁止为了变绿而填写虚构的 `PASS`。
第一次 lint 会把缺失证据按对象列出。

## 4. 三种使用方式

### 只读审计已有原理图

```bash
export EASYEDA_TOKEN_EVIDENCE="$HOME/Documents/my-board/token-evidence.json"
export EASYEDA_ARTIFACT_DIR="$HOME/.local/share/easyeda-harness/my-board"
npm run wf -- lint
```

结果写入仓库外的 `workflow-context.json` 和 `workflow-lint.json`。lint 即使返回非零，也会在取证完整时
给出按根因排序的对象、坐标和修复队列；非零表示当前板未达标。

### 提交一个受保护的修复变换

变换文件也应放在项目私有目录。先离线编译，绿后才允许触碰 live 文档：

```bash
npm run compile -- /absolute/path/fix.mjs
npm run wf -- commit /absolute/path/fix.mjs
npm run wf -- audit
```

不超过 25 个装配件、且变换实现了 `stage` 和 `validate` 合同的板，可用一键轨道：

```bash
npm run wf -- quick /absolute/path/fix.mjs
```

它固定执行 fresh lint → offline compile → 一次提交 → 一次最终截图；任一步失败立即停止。

### 对快照生成全新布局

```bash
npm run live:save
node bin/plexus.mjs layout live.json out.png
node bin/plexus.mjs deliver live.json
```

这是布局生成路径。已有商业原理图的局部清理优先使用 `wf lint/compile/commit/audit`，以保留经过核验的
符号、封装和电气身份。

## 5. 给 AI Agent 的启动提示

```text
在 easyeda-harness 仓库工作。先逐行读取 AGENTS.md 和
docs/workflow-review-2026-09-15.md。首次连接按 docs/getting-started.md 运行 npm ci、
npm run doctor:offline 和 npm run setup:mcp，配置一个官方 MCP。用 npm run doctor 和
node wf.mjs status 核对目标。准备修改原理图时运行 wf lint，
只从 workflow-context.json 的完整根因队列形成候选。任何 live 写入前必须先通过 compile；
不得把当前电路的器件、网络或证据提交到公共仓库。
```

常见问题：

- `npm ci` 失败：锁文件与 `package.json` 不一致，是仓库缺陷，不应改用 `npm install` 绕过。
- 找不到启动文件时运行 `npm run setup:mcp`，检查路径与当前通道。
- 出现 `EDA_NOT_CONNECTED` 时检查扩展权限、桥接状态面板和配对状态。
- `EASYEDA_TOKEN_EVIDENCE is required`：先生成并填写项目私有证据文件。
- receipt stale：源码、规则或证据已变化；重新运行 `wf lint`，不要复用旧回执。

## 6. 候选预览和最终验收

- 原理图离线预览使用 `node wf.mjs watch /私有目录/transform.mjs`。修改后查看候选图和修复队列。
- `node wf.mjs audit` 在确定性检查通过后采集整页和各功能单元的画布。逐张检查后按[视觉复核说明](visual-review.md)填写外部记录，使用 `node wf.mjs review /私有目录/review.json` 验证。采集完毕仍需复核。
- 保存回复中断时，先用 `node wf.mjs readback /私有目录/候选源.txt` 核对持久化结果，禁止重复提交。PCB 的计划、回读和验收参见 [PCB 规则](pcb-design-rules.md)。

<a id="efficiency"></a>
## 7. 每次画板的效率复盘

工作流自动在本机记录主要命令。开工看 `node wf.mjs runbook` 的近 7 天建议，`audit` 和 `review` 结束时有历史数据就向 stderr 输出一条本工程提示。停滞或交接时复盘一次即可，无须每步再调用工具。以下命令都能离线使用。

```bash
node wf.mjs efficiency
node wf.mjs efficiency --days 7 --json
node wf.mjs efficiency --history /私有目录/历史工程
```

- 默认显示近 30 天。`--days` 接受 1 到 365。按工程短哈希对比上一个等长窗口，JSON 列出全部已识别工程。未识别工程的命令只计入总览。
- 顶层命令累计时间排除子进程重复计时。阶段可重叠，不能相加。同工程相邻命令间隔单列，超过 30 分钟的间隔单独计数。间隔可能包括 AI 推理、其它工具和用户等待。统一任务规模和验收条件后再比较。
- 每次写入分摊时间等于该工程命令累计时间除以成功保存且回读核验的写入次数。恢复回读、回滚和人工复核待定单列。写入成功仍需最终验收。规则次数按进程去重，多个工程都出现的规则优先改进通用原语。
- 相邻相同表示同一文档的几何与网表摘要一致，PCB 比较规范化源和几何。若写后至下次写前反复相同，考虑合并同一功能单元的操作。仍要执行实时预检、保存回读、DRC 和验收。`--history` 只读扫描指定私有目录内的旧 `judge_report.json` 及配套几何、网表，按证据父目录比较，单独统计，不推算历史耗时。
- `efficiency` 统计成功的 `brief` 查询次数、去重取证数和返回 JSON 的中位字节数，不记录查询条件。单次取证查询过多时提示批量查询。每次复盘优先选一个重复瓶颈。用通用输入复现，改进对应原语或诊断，补回归测试，再用相同门禁对比调用次数和耗时。仅将通用结论写入仓库。

默认目录为 `~/.local/share/easyeda-harness/efficiency/`，每日一个 JSONL 文件。可将 `EASYEDA_EFFICIENCY_DIR` 设为仓库外的私有目录，`EASYEDA_EFFICIENCY=0` 关闭记录和自动提示。日志包含时间、进程关联、命令类别、阶段计数、结果、规则编号以及工程、文档、目录和取证的哈希。不会保存命令参数、原始 UUID、路径、错误原文或图纸内容，也不会上传。哈希可跨次关联，请勿公开。查看天数不会清除日志，可手动删除旧日期文件。异常终止可能缺记录。

<a id="brief"></a>
## 8. Agent 局部查询与候选差异

在本仓库启动支持项目级 Skill 的 Codex 会话即可发现 `$easyeda-harness`。若会话已打开，重新加载后使用。其它 Agent 可直接读 [SKILL.md](../.agents/skills/easyeda-harness/SKILL.md)。无需全局安装 Skill 或重复注册 MCP。

继续使用同一个仓库外的 `EASYEDA_ARTIFACT_DIR`。完整运行一次原理图 `node wf.mjs lint` 或 PCB `node wf.mjs check --pcb "$PCB_UUID"` 后，根据任务选用下列命令。变量表示本次取证中的实际值，命令在仓库根目录执行。

```bash
node wf.mjs brief --ref "$REF" --ref "$PEER"
node wf.mjs brief --pcb "$PCB_UUID" --net "$NET"
node wf.mjs brief --pcb "$PCB_UUID" --rule "$RULE" --limit 8 --offset 8
node compile.mjs "$TRANSFORM" --delta
node wf.mjs pcb-compile "$PLAN" --delta
```

- `brief` 只读本地文件，输出单个 JSON。先核对 `document`、`capturedAt` 和全局 `state`。局部没有发现不能证明全板通过。旧版取证、文件变化、新取证失败或进入写事务后缺少有效绑定时，先核实目标，再按任务授权重新完整取证。离线查询不会自动启动编辑器。
- 省略筛选条件可看概况。重复 `--ref` 或 `--net` 取并集，位号与网络之间取交集。`--rule` 只过滤发现。`missing` 展示未命中项。发现按结构化字段精确匹配，原始消息或几何关系可能需要查看完整队列。`findings.items[].index` 是对应规则偏差数组的零起始下标。
- `parts`、`terminals`、`peers`、`tracks` 和 `findings` 独立分页，使用相同的 `--offset` 与 `--limit`（默认 8，范围 1 到 50）。按 `nextOffset` 补齐需要的页，遇到 `truncated` 查原始记录。原理图范围为当前页，网络来自权威网表。PCB 坐标单位为 mil，`lengthMm` 仅汇总同网线段和弧长，不包括过孔和铜皮。未知网络保留 `null`，不能推断悬空。
- `--delta` 在完整离线检查后对比每条规则的记录，`afterOnly` 是候选独有，`beforeOnly` 是基线独有，`retained` 为相同记录。位置或严重度变化可能同时出现在两侧。原理图在编译日志中输出一行 JSON，PCB 输出单个 JSON。`fullReport` 指向完整候选报告。绝不将预测当成持久化结果。

[调研来源与回归方法](eda-agent-survey.md)

<a id="folder-batch"></a>
## 9. 按阶段取证与多单元编译

先看 `node wf.mjs runbook --stage placement`。阶段可选 `schematic`、`placement`、`routing` 和 `verify`。`brief` 根据文档类型、布线证据和查询范围提示 `stage` 与 `next`。可用 `--stage` 调整视图。阶段提示不改变检查要求。

下列命令按任务选用。第一条只适用于已明确选择的文件夹工程，先设置仓库外专用的 `EASYEDA_ARTIFACT_DIR`。在线任务继续使用指定云工程和 `wf check --pcb UUID`。两种完整取证都能查询。

```bash
node wf.mjs folder-readback "$SESSION" "$PCB_UUID" --pcb --bundle
node wf.mjs brief --pcb "$PCB_UUID" --view nets --view drc
node wf.mjs brief --pcb "$PCB_UUID" --ref "$REF" --pad "$NUMBER" --view pads
node wf.mjs brief --pcb "$PCB_UUID" --net "$NET" --view tracks --view vias
node wf.mjs batch "$PLAN" --pcb "$PCB_UUID"
```

- 完整文件夹回读自动发布 `briefDir`。同时需要网表时使用 `--bundle`，也可追加 `--policy "$POLICY"`。它在同一窗口内校验首尾源码、原生 DRC、器件、封装、引脚和焊盘网络。查看 `connectivity`、`failedRules` 和 `pcb-folder-context.json`。采集成功仍可能有未连或缺少布局策略。网名相同不能证明物理导通。单独导出不会生成新回执。
- `--view` 可重复。原理图按 `--ref "$REF" --pin "$NUMBER" --view pads` 查引脚。按器件或引脚查走线和过孔时范围为关联网络。`drc` 展示原生记录，`links` 仅附加能唯一定位的对象。检查每组的 `nextOffset`，不可把筛选结果当作全板结论。旧文件夹可显式用 `brief --pcb UUID --archive` 只读复核，要求原始回读、源码和重建快照完全一致。重建有差异时保留原始证据，不生成新绑定。
- `batch` 接受正常布局计划。`cells` 中每个单元有唯一 `id`，`placements` 首项用 `ref` 和 `at` 定锚，后续用 `offset` 或 `to`、`side` 和 `gapMil` 关联同单元的先前器件。每个器件恰好分配一次。编译一次，联合检查全板，`pcb-batch.json` 提供单元边界、成员、跨单元问题及无法归属的全板问题。跨单元问题可能出现多次，汇总以 `fullReport` 和 `afterOnly` 为准。失败后勿复用上一份候选。通过后仍须按原流程为同一计划做在线预检和事务提交。

### 恢复原生布线观察

只用于明确授权的一次性 `RouteSandbox-*` 文件夹。原生布线事务启动后自动观察同一任务。轮询间隔由 1.5 秒增长到 10 秒，默认预算 1800 秒，`--timeout` 接受 1 到 86400 秒，进行中的 CLI 调用可以超过预算。超时不取消后台任务。中断后在原取证目录运行 `node wf.mjs inspect --route-sandbox "$SESSION" --wait --timeout 1800`。该命令只观察和回读。终态日志和失败线对保存在 `routing-experiment/`，`monitor.json` 记录最近一次观察。超时、失联、失败和部分完成均返回非零。不要重发原操作。

完成后查看返回的 `briefDir`、`route-report.json` 和 `copper-audit.json`。恢复时单独保存结果。旧任务缺少计划绑定时 `planBound` 为假，复查只用通用策略。若原计划要求重铺铜，`rebuildVerified` 为假时须单独核实。恢复不会重铺铜、保存或发布。用 `wf efficiency --days 7` 查看短间隔回读和轮询等待。等待时间仅统计轮询间隔。

<a id="pcb-progress"></a>
## 10. 整板进度和复读差异

确认物理叠层后，按顶层、底层顺序指定相邻内层编号，整组检查回流。重复 `--net` 可选多条信号，省略则检查所有外层线。

```bash
node wf.mjs progress --pcb "$PCB_UUID" --returns "$TOP_INNER,$BOTTOM_INNER" --net "$SIGNAL"
node wf.mjs plane-batch --pcb "$PCB_UUID" --policy "$POLICY" --out "$NEW_PRIVATE_DIR"
```

- 核对缺失网络、分组统计、开窗位置和换层点，用 `--limit`、`--offset` 翻页。仅对两面线段端点都命中过孔中心的换层点，给出最近参考过孔中心距。按完整线宽投影到原生重铺轮廓，边缘可能多报。先用 CAM 复核 `edgeBand` 再决定返工。缺少参考覆铜表示该层未捕获指定网络的 POUR，另查其他铜。回流、时延、阻抗和实际连通性仍需独立验证。
- 批量延展要求布局阶段策略、已验证的完整参考面及匹配的实体铜与端点。另有同网局部参考面时，须同时提供匹配的 referenceWindow 策略及两层重铺证据。只加局部圆角矩形，接合处容纳直径 6 mil 的圆，不加过孔。已识别的约束区双面保留。可重复 `--ref` 限定位号。用 `--reserve FILE` 补充尚未建模的信号走廊，JSON 数组每项含 `minX,minY,maxX,maxY`，单位 mil。
- 输出到仓库外的新私有目录。查 `diagnostics.json` 中的阻塞对象，只有离线门禁全绿且偏差下降才生成 `plan.json`。复核设计意图后走 `wf check --pcb UUID --plan PLAN` 和已授权的 `wf commit PLAN --pcb UUID`。板源改变后重新生成。仍需原生重铺、DRC、保存重开、同步和复读，按实际飞线减少量判断进展。

用一次 `wf progress --pcb UUID` 查看当前 `EASYEDA_ARTIFACT_DIR` 的已绑定快照。它只读离线证据。先核对工程、文档和时间。下列选项可按需要组合。

```bash
node wf.mjs progress --pcb "$PCB_UUID" --before "$BASELINE" --policy "$POLICY"
node wf.mjs brief --pcb "$PCB_UUID" --view airwires --ref "$REF" --limit 20
node wf.mjs progress --pcb "$PCB_UUID" --trial "$TRIAL" --trial-project "$TRIAL_PROJECT_UUID" --cam
```

- `--before` 指向同一工程同一 PCB 的较早完整取证目录。提前保留独立基线，写事务会使当前目录的旧绑定失效。比较器统计板框、器件、焊盘、网络、走线、过孔、铜区、标注与 DRC 的增减，并列出各网飞线数量变化。相同总数也可能有新增问题。
- `--policy` 读取布局策略里的 `cells[].members`，按飞线两端的功能区分组，省略时按器件分组。`--limit` 和 `--offset` 控制分组分页。飞线是原生程序给出的待连边，和 DRC 记录数不一定相同。`null` 表示未采集，`unresolved` 表示无法唯一定位的对象。禁止当作零错误。移动器件或缩板后先核对网络及走线变化，再判断哪些工作仍能保留。
- `--trial` 只比较已经存在且目标 PCB UUID 相同的独立副本，必须显式指定副本工程。`--cam` 另需系统 `unzip` 和两边与源码匹配的 `fabrication.zip` 及其证明文件。已有授权的文件夹可用 `wf folder-readback SESSION UUID --pcb --bundle --gerber` 一次采集。逐层保留首处差异。简单光圈重编号会附加 `sameSelectedOperations` 提示。此提示不能代替制造层几何、叠层、钻孔和电气复核。对比不签发回执。
- `pace` 从最近一天的本地日志中按同一文档统计相邻间隔不超过 30 分钟的连续工作段，合并并发命令。命令外时间含其他工具、思考、等待和人工沟通。连续 15 分钟无已验证写入且至少三次取证，或观察满一小时，采集摘要会提示复盘。目标是一小时内优先交付已验证结果，不自动停止或跳过原有门禁。关闭效率日志时不计算该字段。
