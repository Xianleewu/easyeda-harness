# EDA Agent 工作流调研与本仓库的改动

调研日期为 2026-12-31。按 KiCad、EasyEDA、Altium 和通用 PCB Agent 搜索公开项目，核对了下表链接指向的源码或 Skill。链接固定到本次读取的版本。比较范围限于工作流设计，没有运行第三方插件或采用其性能宣传。未引入外部依赖，也未上传图纸。

| 公开实现 | 可复用做法 | 在本仓库中的应用 |
| --- | --- | --- |
| [mixelpixx/KiCAD-MCP-Server](https://github.com/mixelpixx/KiCAD-MCP-Server/blob/2d1e88b5641b0dfed2a75c5a216168710fce3c2d/python/utils/component_query.py) | 按区域或焊盘筛元件，把筛选留在工具侧。 | 按位号、网络批量查端点，保留焊盘实测坐标和包围盒。 |
| [aklofas/kicad-happy](https://github.com/aklofas/kicad-happy/blob/84dd153ff6bb4f9489d8d2d1876bdc94b338bda1/skills/kicad/scripts/kicad_core/netquery.py) | 用引脚和网络索引回答局部连接问题。 | 用权威网表按位号和脚号关联当前页几何。未知网络保留空值。 |
| [hminhphi/kicad-pcb-workflow](https://github.com/hminhphi/kicad-pcb-workflow/blob/7d457ccd2f8246f9cb9e9ef71db79e9de0bae45d/skills/pcb-design-workflow/SKILL.md) | 入口按原理图、布局、布线、验收阶段分发。 | 增加仓库级 Skill，先区分离线提问、安装和实时画板。 |
| [BackplaneWorks/kistack](https://github.com/BackplaneWorks/kistack/blob/58081a5bdfb6513918524bbd16a42a7d13b6b1ca/skills/layout-placement/SKILL.md) | 布局阶段考虑器件间连接的优先级和布线空间。 | 提供同网对端和坐标，供现有功能单元规划使用。电气优先级仍需实际约束。 |
| [zhoushoujianwork/easyeda-agent](https://github.com/zhoushoujianwork/easyeda-agent/blob/568b54373ee99efe3813911213ef2f5a879b81ef/.agents/skills/easyeda-agent/scripts/diff.py) | 对两次完整检查结果找差异，突出新增问题。 | 比较每条规则的完整记录，处理同数量替换和重复记录。 |
| [easyeda/easyeda-api-skill](https://github.com/easyeda/easyeda-api-skill/blob/1f841b5c931da104c0428385c14e9ec7c2f28b8d/SKILL.md) | 官方 API 参考与实时执行服务分开。 | 沿用官方 MCP 及仓库写事务，局部查询直接读取本地取证。 |
| [coffeenmusic/altium-mcp](https://github.com/coffeenmusic/altium-mcp/blob/428f9b05fbd87a3e25e6c8cbf4a217fa4a4ad8e3/server/eco_preview.py) | 写入前展示工程变更的类别和对象。 | 在现有候选编译阶段呈现检查差异，保留完整报告路径。此处只比较检查记录。 |
| [salitronic/eda-agent](https://github.com/salitronic/eda-agent/blob/4c31f8eca6064ff6dd8c6c3d65b79b02ecf9de43/src/eda_agent/briefings.py) | 按后端和文档类型提供针对性说明。 | 分开原理图与 PCB 的查询、编译命令和坐标单位。 |
| [hridaya423/kelvin](https://github.com/hridaya423/kelvin/blob/8e0aad40d6108176d2525fcdfcea404ab8726738/.claude/skills/verify-incremental-drc/SKILL.md) | 要求增量输出与全量基准对照验证。 | 回归测试对比完整输出、精简输出、退出码和保留的报告。 |
| [daishuge/pcb-skill](https://github.com/daishuge/pcb-skill/blob/f94a2e9453aee1442a2965805b3e8f33a91c6a04/skills/pcb/SKILL.md) | 分阶段定义产出与通过条件。 | 区分局部取证、离线候选和最终验收，提示下一步所需证据。 |

## 怎么判断省了时间

一次完整检查后，挑一个真实功能单元，用 `wf brief` 取回相关端点和发现。对照源快照和权威网表核对坐标及网络，对照完整队列核对全局计数。分开记录返回字节数、编辑器往返次数和命令耗时。精简输出可能减少阅读量，不能据此推算整板设计耗时。

用同一基线和候选分别运行默认编译与 `--delta`。核对退出码、完整报告、每条规则的记录数。对同一规则，基线记录数应等于 `beforeOnly + retained`，候选记录数应等于 `afterOnly + retained`。原理图的加权偏差值可能与记录数不同。比较发生在完整检查之后，所有写入仍由原事务裁决。

可复现的通用回归测试如下。

```bash
node --test engine/design_brief.test.mjs engine/candidate_delta.test.mjs engine/pcb_layout_compile.test.mjs
```

[中文使用指南](getting-started.md#brief) · [Agent Skill](../.agents/skills/easyeda-harness/SKILL.md)
