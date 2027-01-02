#!/usr/bin/env node
// wf.mjs — 原理图商业化工作流唯一入口(源级管线)。
//   node wf.mjs status [--gateway | --verify]  MCP 只读会话与工程身份，不取证
//   node wf.mjs lint               读源 → 完整确定性 token + DRC + 根因队列（不截图）
//   node wf.mjs check              --drc | --netlist | --unrouted（不签发回执）
//   node wf.mjs audit              最终取证：确定性门禁 + 独立整图/功能单元画布矩阵
//   node wf.mjs render [out.png]   源→模型→渲染(对齐感知真标签)
//   node wf.mjs watch <t.mjs>      候选 twin + 修复队列实时预览(零 live 写入)
//   node wf.mjs commit <t.mjs>     srccommit(写前/复读双断言已内建)
//   node wf.mjs readback <源.txt>   只重载并核验已保存候选，不重复写入
//   node wf.mjs api <p.mjs>        API 图元事务(同样备份/重载/棘轮/回滚)
//   node wf.mjs quick <t.mjs>      ≤25件板 lint→compile→单次提交→单次最终截图
//   node wf.mjs fix --category flag-orientation  参数化功能单元修复+最终审计+计时
//   node wf.mjs catalog <C编号...> 只读解析立创商城器件到官方库身份
//   node wf.mjs catalog --keyword <关键词> [--page N] 按页查询，每页最多 25 件
//   node wf.mjs runbook            打印 SOP
import {startTracking,trackBrief,trackDocument,trackRules,trackOutcome,trackFailure,timed} from './engine/efficiency.mjs';
import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync, mkdirSync, realpathSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import {withEditorWorkflow} from './engine/editor_mcp.mjs';
import { executeCode,listEdaWindows } from './engine/bridge_client.mjs';
import {invalidateBrief,publishBrief,readBrief} from './engine/design_brief.mjs';
import {candidateDelta} from './engine/candidate_delta.mjs';
import {checkSourceIdentity} from './engine/source_transaction.mjs';
import {readInventory} from './engine/bridge_windows.mjs';
import { assertSource } from './assert_source.mjs';
import { evaluateSourceAudit, parseDrcDiagnosticRows, attributeDrcRows, currentPageDrcMagnitude } from './engine/drc_result.mjs';
import { runLiveJudge } from './engine/commercial_judge.mjs';
import { summarizeWorkflowAudit, loadDeliveryEvidence } from './engine/delivery_gate.mjs';
import { buildWorkflowContext, formatActionableQueue } from './engine/actionable_report.mjs';
import { createWorkflowReceipt, resolveTokenEvidencePath } from './engine/workflow_receipt.mjs';
import {visualBinding,applyVisualReview,reconcilePriorAcceptance} from './engine/visual_review.mjs';
import {readAcrossReconnect,reloadSavedSource,recoverClosedSavedSource,bindReloadedSource} from './engine/reload_binding.mjs';
import {publishRollbackReadback,publishSavedReadback} from './engine/rollback_checkpoint.mjs';

const repo = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(process.env.EASYEDA_ARTIFACT_DIR || path.join(homedir(), '.local/share/easyeda-harness/workflow'));
const receiptPath = path.join(outDir, 'workflow-preflight-receipt.json');
const contextPath = path.join(outDir, 'workflow-context.json');
const [cmd, ...args] = process.argv.slice(2);
let workflowWindowId = process.env.EASYEDA_WINDOW_ID || '';
let readBinding=null;
// A read-only check may outlive its extension socket. A following transaction
// can recover only the same document/project and exact captured source, never
// the bridge's active window (which may be a read-only reference project).
if(!['status','task','efficiency','runbook','brief','batch','progress','plane-batch'].includes(cmd)&&workflowWindowId&&process.env.EASYEDA_DOCUMENT_UUID){
  try{
    const context=JSON.parse(readFileSync(contextPath,'utf8'));
    if(context.document?.uuid===process.env.EASYEDA_DOCUMENT_UUID)
      readBinding={document:context.document,expectedSource:readFileSync(context.artifacts.source,'utf8')};
  }catch{}
}
async function runCode(code, options = {}) {
  const read=windowId=>executeCode(code,{...options,windowId});
  const bound=readBinding?await readAcrossReconnect({windowId:workflowWindowId,...readBinding,read}):null;
  if(bound){workflowWindowId=bound.windowId;process.env.EASYEDA_WINDOW_ID=bound.windowId;}
  const response = bound?bound.value:await read(workflowWindowId);
  const actual = String(response.body?.windowId || '');
  if (!workflowWindowId) {
    if (!actual) throw new Error('bridge 回包缺少 windowId，无法锁定 EasyEDA 窗口');
    workflowWindowId = actual;
    process.env.EASYEDA_WINDOW_ID = actual;
  } else if (actual !== workflowWindowId) throw new Error(`EasyEDA 窗口漂移: ${workflowWindowId} -> ${actual || '<missing>'}`);
  return response;
}
function prepareArtifacts() {
  const guard = dir => {
    const rel = path.relative(realpathSync(repo), dir);
    if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)))
      throw new Error('EASYEDA_ARTIFACT_DIR 必须位于公共仓库之外');
  };
  guard(outDir);
  mkdirSync(outDir, { recursive: true });
  guard(realpathSync(outDir));
  process.env.EASYEDA_ARTIFACT_DIR=outDir;
}

async function activate() {
  const d = await runCode('return await eda.dmt_SelectControl.getCurrentDocumentInfo();', { timeoutMs: 15000 });
  if (!d.result?.uuid || d.result.documentType !== 1)
    throw new Error(d.result?.documentType===3 ?
      '当前是 PCB。查看身份用 wf status，完整检查用 wf check --pcb UUID。' :
      '请打开目标原理图页，或用 wf status 查看当前窗口。');
  if (process.env.EASYEDA_PROJECT_UUID && d.result.parentProjectUuid!==process.env.EASYEDA_PROJECT_UUID)
    throw Error('Active schematic project mismatch');
  if (process.env.EASYEDA_DOCUMENT_UUID && d.result.uuid !== process.env.EASYEDA_DOCUMENT_UUID)
    throw new Error('活动文档与指定 EASYEDA_DOCUMENT_UUID 不一致');
  trackDocument(d.result);
  return d.result;
}
async function readSrc(doc) {
  doc ??= await activate();
  const {schematicSnapshotCode}=await import('./engine/schematic_snapshot.mjs');
  const {source,types,owners}=await readInventory(schematicSnapshotCode(doc),{timeoutMs:25000},runCode);
  checkSourceIdentity(source,doc.uuid);
  if (!Array.isArray(types) || !Array.isArray(owners)) throw new Error('无法核验组件和引脚归属');
  readBinding={document:doc,expectedSource:source};
  return {src:source,doc,componentTypes:Object.fromEntries(types),pinOwners:Object.fromEntries(owners)};
}

const RUNBOOK = `原理图商业化工作流 SOP(源级管线)
只读定位：wf status 通过所选 MCP 查看当前会话；wf status --gateway 查扩展窗口。wf status --verify 比对双端工程和文档 UUID。状态命令不签发写入回执。
Gateway 空在线窗口新建工程（指定 EASYEDA_WINDOW_ID）：独立取证目录，wf check --new-project plan.json → 读上下文 → wf api --new-project plan.json。计划字段为 teamUuid、name、description。建成后另取图页回执。
单项诊断：wf check --drc | --netlist | --unrouted。仅 wf lint 做原理图预检。wf task <id> 只查 Gateway 迟到结果。
================================
0. 铁律: 已有电路修改走 \`wf commit\`。未载入库的新器件仅经 \`wf seed\` 添加；仅当源格式不能实例化图元时走 \`wf api\`。直接 bridge 写入被程序阻断。
1. 首次对一个文档运行时设置 \`EASYEDA_TOKEN_EVIDENCE=/绝对路径/evidence.json\`；成功 lint 后路径绑定到外部回执和上下文，后续命令自动恢复。证据必须声明完整模块、子区、图框和标题栏几何。
2. 一次完整取证后按模块批量形成修复计划；同一批内不重复运行全套检查，修复提交只跑确定性源码/网表/bbox/token/DRC。
3. 定位缺陷 → 调用通用参数化单元生成变换；写前门从编译后的完整候选源自动构造 source twin，裸 recs/私有 pass:true 不能绕过裁判。
4. \`node wf.mjs render\`    —— 源模型预览；live 硬门禁仍以完整真实几何为准。
5. \`node wf.mjs watch t_xxx.mjs\` —— 后台监视变换文件；每次保存自动离线编译，浏览器实时刷新候选 twin、偏差向量和对象级修复队列。红候选可见但不写 live。
6. \`node wf.mjs commit t_xxx.mjs\` —— 写盘前先核对候选源/几何/网表覆盖并跑完整 token 棘轮；红候选不碰 live。写后只做 save/reload、原生 DRC 和最终验收；失败自动回滚并复读。
7. \`node wf.mjs lint\`      —— 每个修复批次读完整实时几何、权威网表、实时绑定封装并运行 DRC；只输出根因队列，不截图。
8. \`node wf.mjs audit\`     —— 确定性项全绿后一次捕获整图和各功能单元的新画布矩阵，核对区域哈希防冻结；取图成功仍是“待视觉复核”。检查每张图后用 \`node wf.mjs review /私有路径/review.json\` 记录五项结论，重新核对活动文档、源码、规则、图像哈希及原生 DRC；未复核或任一项失败禁止商业验收。
9. 新教训 → 通用断言或 token 检查加一条测试(棘轮,只增不减)。
10. \`node wf.mjs quick t.mjs\` —— ≤25 件小板的一键轨道；允许红 lint 作为修复基线，compile 红则零写入，提交后只在最终 audit 取画布矩阵；分阶段耗时和 300 秒预算写入 quick-performance.json，候选编写时间不在该测量范围内。
11. \`node wf.mjs fix --category flag-orientation|annotation-overlap|module-alignment|bias-orientation|support-bridge|divider-junction|local-clamp|resonator-cell|cell-flow|supply-return\` —— 从新鲜根因队列选择功能单元，参数化修复→compile→check→commit→复读；写前失败立即停，所有单元收敛后一次 audit；fix-performance.json 及各 attempt/batch 文件保留成功与失败耗时。模块对齐按已声明阅读轴刚体平移；偏置朝向修复固定完整支路的外部端点；本地支撑电容按编号引脚接入芯片两端真实导线根；分压支路先构造两电阻的实体公共节点；本地续流支路接入真实开关节点及输出回流；晶振单元构造完整互补信号及壳体地走廊并保持阅读轴；单元反序按已声明功能流整块修正并保持模块阅读轴；供电旁路构造上方电源/开关走廊和下方公共回流。
12. \`node wf.mjs fix --category auto\` —— 按完整队列优先级连续选择已验证的构造式类目；先建立本地支撑连接，再整理供电回流。每批仍离线编译、保存重载、精确复读并严格降低偏差；未知缺陷不跳过，红候选不写入。全页清零后统一 audit，逐批记录实际类目与累计耗时。
13. \`node wf.mjs readback saved-candidate.txt\` —— 保存后连接切换的恢复路径：要求唯一同工程/文档/精确源码，关闭重开并复读，不重复写源或保存；随后 lint 核验当前门禁。
14. \`node wf.mjs fix --category local-names|support-partition\` —— 本地两信号支撑桥完整命名走廊，或有明确上下服务关系的核心/支撑子区分隔；所有候选仍经完整离线编译和单次持久化。
15. \`node wf.mjs fix --category inline-names|clamp-escape|parallel-annotations|bank-supply|resonator-compact\` —— 去除本地网名专用冒头支线，必要时整体拓宽偏置列；把已证明的续流支路移出服务芯片引脚线区域；统一同一实体母线的并联电容标注和实测文字走廊；把多转向的旁路供电旗标接入已有上方支路；缩短独占主控回流短桩释放晶振走廊，并保持服务端不动、整体收紧信号/壳体地/标注。auto 同样调度，真实 NET 属性保留；不支持的角色/共享支路写前拒绝。
16. PCB: 先用 \`wf inspect --pcb-last-drc UUID\` 读取客户端上次检查，避免新检查覆盖报错。\`wf inspect\` 只读列出工程/文档/已安装原生布线能力；\`wf check --pcb UUID\` 取完整源码、封装、焊盘、丝印和原生 DRC，读取 pcb-context.json。
17. PCB: \`wf pcb-compile plan.json\` 离线编译参数化功能单元；\`wf watch plan.json --pcb\` 后台刷新红/绿候选及对象队列。候选全绿后 \`wf check --pcb UUID --plan plan.json\` → 读上下文 → \`wf commit plan.json --pcb\`，回执失效或候选红即零写入；保存重开后要求源码、几何和网络精确复读。
18. PCB: \`wf audit --pcb UUID --policy policy.json\` 确定性收敛后捕获完整新画布矩阵；检查每张图后 \`wf review review.json --pcb UUID --policy policy.json\` 绑定源码/规则/实现/图片。布局阶段仍保留未布线项，只有 routed 阶段且原生 DRC 零发现才允许整板验收。
19. PCB 保存回复丢失: \`wf readback candidate.txt --pcb UUID --plan plan.json\` 只读重开并验证精确候选、几何和策略；禁止重复写源或保存，未知源变化禁止覆盖回滚。
20. PCB 原生布线交接: \`wf pcb-export --pcb UUID\` 只读导出 DSN 并核对板框包络、全焊盘实测位置和逐焊盘网络；完整性通过仍不代表电流/布线规则已核定或整板已交付。
21. PCB 工艺复核使用 \`wf pcb-export --pcb UUID --gerber\` 或 \`--placement\`。只读导出至空闲的私有文件路径，绑定当前 PCB 源。生产前另核铜层、孔位、阻焊、钢网和坐标方向。
布局语法基线: 同侧单列标签坐短桩上方、文字朝电路;电源密集列=支线+轨名,轨源端用旗标。`;

const commandStarted=performance.now();
async function main() {
  if(cmd==='plane-batch'){
    const {planeBatch}=await import('./engine/pcb_plane_batch.mjs');
    const result=planeBatch(outDir,args,repo);
    console.log(JSON.stringify(result));
    if(!result.ready)process.exitCode=1;
    return;
  }
  if(cmd==='progress'){
    const {boardProgress}=await import('./engine/pcb_progress.mjs');
    console.log(JSON.stringify(await boardProgress(outDir,args)));
    return;
  }
  if(cmd==='brief'){
    const view=args.includes('--archive')?
      (await import('./engine/folder_evidence.mjs')).archiveBrief(outDir,args.filter(a=>a!=='--archive')):
      readBrief(outDir,args);
    const json=JSON.stringify(view);
    trackBrief(view,json);
    console.log(json);
    return;
  }
  if(cmd==='efficiency'){
    const {efficiencyReport}=await import('./engine/efficiency_report.mjs');
    console.log(efficiencyReport(args));
    return;
  }
  if(['commit','api','seed','quick','fix'].includes(cmd)&&process.env.REPAIR_STAGE!==undefined)
    throw new Error('Unknown REPAIR_STAGE; use EASYEDA_REPAIR_STAGE=1 for a bounded repair transaction');
  if(['commit','api'].includes(cmd)&&process.env.EASYEDA_REPAIR_STAGE!==undefined&&!['0','1'].includes(process.env.EASYEDA_REPAIR_STAGE))
    throw new Error('EASYEDA_REPAIR_STAGE must be 0 or 1');
  const pcbTarget=cmd==='pcb-check'||args.includes('--pcb');
  const capturing=['lint','audit','review','pcb-check'].includes(cmd)||cmd==='check'&&(pcbTarget||args[0]==='--rollback-source');
  if(capturing||['commit','seed','api','pcb-sync','readback'].includes(cmd)){
    prepareArtifacts();
    invalidateBrief(outDir,pcbTarget);
    if(cmd==='pcb-sync')invalidateBrief(outDir,!pcbTarget);
  }
  if(['lint','check'].includes(cmd)&&args[0]==='--rollback-source'){
    const context=JSON.parse(readFileSync(contextPath,'utf8'));
    const rollback=JSON.parse(readFileSync(path.join(outDir,'last-rollback-verification.json'),'utf8'));
    if(!workflowWindowId||!process.env.EASYEDA_DOCUMENT_UUID||context.document?.uuid!==process.env.EASYEDA_DOCUMENT_UUID||rollback.verification?.pass!==true)
      throw new Error('Rollback checkpoint recovery needs the exact document and a verified rollback');
    const expectedSource=readFileSync(path.resolve(args[1]),'utf8');
    const binding=await bindReloadedSource({windowId:workflowWindowId,document:context.document,expectedSource});
    publishRollbackReadback({expectedSource,restoredSource:binding.sourceContent,documentUuid:context.document.uuid,
      binding,artifactDir:outDir,receiptPath});
    workflowWindowId=binding.windowId;process.env.EASYEDA_WINDOW_ID=binding.windowId;
    readBinding={document:binding.document,expectedSource:binding.sourceContent};
  }
  const quickCheck=cmd==='check' && !['--pcb','--rollback-source','--new-project','--route-sandbox'].some(flag=>args.includes(flag));
  if (!capturing && !quickCheck && ['check', 'render', 'watch', 'pcb-compile', 'pcb-export', 'quick', 'fix', 'catalog', 'compare'].includes(cmd)) prepareArtifacts();
  if(cmd==='task'){
    if(args.length!==1) throw Error('Usage: wf task <taskId>');
    const {taskStatus}=await import('./engine/editor_checks.mjs');
    console.log(JSON.stringify(await taskStatus(args[0])));
  }else if(quickCheck){
    if(args.length!==1) throw Error('Use wf status for discovery, wf lint for preflight or wf check --drc | --netlist | --unrouted');
    const {diagnostic}=await import('./engine/editor_checks.mjs');
    const report=await diagnostic(args[0]);
    console.log(JSON.stringify(report,null,2));
    if(!report.pass) process.exitCode=1;
  }else if(cmd==='status'){
    const {readMcpStatus}=await import('./engine/mcp_status.mjs');
    const status=await readMcpStatus(args);
    trackDocument({uuid:status.documentUuid,parentProjectUuid:status.projectUuid,documentType:status.documentType});
    console.log(JSON.stringify(status,null,2));
  }else if(['check','api'].includes(cmd)&&args[0]==='--new-project'){
    if(args.length!==2)throw Error('Expected one new project plan');
    const {newProject}=await import('./engine/new_project.mjs');
    console.log(JSON.stringify(await newProject({cmd,repo,outDir,windowId:workflowWindowId,file:args[1]})));
  }else if(cmd==='inspect'&&args.includes('--route-sandbox')){
    prepareArtifacts();
    const {inspectRouteSandbox,resumeRouteSandbox}=await import('./engine/folder_readback.mjs');
    const session=args[args.indexOf('--route-sandbox')+1];
    console.log(JSON.stringify(args.includes('--wait')?await resumeRouteSandbox(outDir,session,args):inspectRouteSandbox(outDir,session)));
  }else if(['check','api'].includes(cmd)&&args.includes('--route-sandbox')){
    const {nativeRouteSandbox}=await import('./engine/folder_readback.mjs');
    console.log(JSON.stringify(await nativeRouteSandbox({cmd,args,repo,outDir})));
  }else if(cmd==='folder-readback'&&args[2]==='--pcb'){
    prepareArtifacts();
    const {readFolderPcb}=await import('./engine/folder_readback.mjs');
    const bundle=args[3]==='--bundle';
    const gerber=bundle&&args[4]==='--gerber';
    const rest=args.slice(gerber?5:4);
    if(bundle?(rest.length&&!(rest.length===2&&rest[0]==='--policy')):
      (args.length!==3&&!(args.length===4&&['--netlist-only','--ratlines-only','--gerber'].includes(args[3]))))
      throw Error('Expected --pcb [--bundle [--gerber] [--policy file] | --netlist-only | --ratlines-only | --gerber]');
    if(bundle)invalidateBrief(outDir,true);
    const policy=rest.length?JSON.parse(readFileSync(rest[1],'utf8')):{};
    console.log(JSON.stringify(await readFolderPcb(args[0],args[1],outDir,{bundle,gerber,policy,
      netlistOnly:args[3]==='--netlist-only',ratlinesOnly:args[3]==='--ratlines-only',gerberOnly:args[3]==='--gerber'})));
  }else if(cmd==='api'&&args[0]==='--reopen-current-pcb'&&args.length===1){
    const {reopenCheckpoint}=await import('./engine/pcb_checkpoint.mjs');
    console.log(JSON.stringify(await reopenCheckpoint(outDir,process.env)));
  }else if(cmd==='api'&&args[0]==='--save-current-pcb'&&args.length===1){
    const {saveCheckpoint}=await import('./engine/pcb_checkpoint.mjs');
    console.log(JSON.stringify(await saveCheckpoint(outDir,process.env,runCode)));
  }else if(cmd==='open-folder'||cmd==='folder-readback'){
    const {folderCommand}=await import('./engine/folder_readback.mjs');
    if(cmd==='folder-readback')prepareArtifacts();
    console.log(JSON.stringify(folderCommand(cmd,args,outDir)));
  }else if(cmd==='watch'&&args.includes('--pcb')){
    const {startPreviewWatch}=await import('./engine/preview_watch.mjs');
    const watcher=await startPreviewWatch({repo,artifactDir:outDir,transformPath:args[0],domain:'pcb',port:4174});
    console.log('PCB candidate preview: '+watcher.url);
  }else if(cmd==='pcb-export'){
    const {exportPcbRoute,exportPcbManufacturing}=await import('./engine/pcb_route_export.mjs');
    if(!args.includes('--pcb'))throw Error('PCB export requires --pcb UUID');
    const options={outDir,pcbUuid:args[args.indexOf('--pcb')+1]};
    const modes=args.filter(a=>['--gerber','--placement'].includes(a));
    if(modes.length>1)throw Error('Select a single native PCB export format');
    console.log(JSON.stringify(modes.length?await exportPcbManufacturing(options,modes[0].slice(2)):await exportPcbRoute(options),null,2));
  }else if(cmd==='readback'&&args.includes('--pcb')){
    const {recoverPcbLayout}=await import('./engine/pcb_layout_transaction.mjs');
    if(!args.includes('--plan'))throw Error('PCB readback requires the recorded candidate and --plan');
    const context=JSON.parse(readFileSync(path.join(outDir,'pcb-context.json'),'utf8'));
    if(context.document.uuid!==args[args.indexOf('--pcb')+1])throw Error('PCB readback context identity mismatch');
    const result=await recoverPcbLayout({repo,outDir,candidatePath:path.resolve(args[0]),rollbackPath:args.includes('--rollback-diff')?path.resolve(args[args.indexOf('--rollback-diff')+1]):null,planPath:path.resolve(args[args.indexOf('--plan')+1])});
    console.log(JSON.stringify({document:result.document,persisted:result.persisted,deviationCount:result.report.deviationCount,recovery:result.recovery},null,2));
  }else if(cmd==='commit'&&args.includes('--pcb')){
    const {commitPcbLayout}=await import('./engine/pcb_layout_transaction.mjs');
    const result=await commitPcbLayout({repo,outDir,planPath:path.resolve(args[0]),restoreLocked:args.includes('--restore-locked')?args[args.indexOf('--restore-locked')+1]:null});
    if(result.restored){console.log(JSON.stringify(result));}else
    console.log(JSON.stringify({document:result.document,persisted:result.persisted,baselineDeviation:result.baselineDeviation,deviationCount:result.report.deviationCount,nativeDrc:result.report.results.find(r=>r.id==='PCB-NATIVE-DRC').detail,artifacts:result.artifacts},null,2));
  }else if(cmd==='pcb-compile'||cmd==='batch'){
    const {compilePcbLayout}=await import('./engine/pcb_layout_compile.mjs');
    const batch=cmd==='batch'?await import('./engine/pcb_batch.mjs'):null;
    if(batch)prepareArtifacts();
    const plan=JSON.parse(readFileSync(args[0],'utf8'));
    const input=batch?batch.batchInput(outDir,args,plan):{snapshot:JSON.parse(readFileSync(path.join(outDir,'pcb-snapshot.json'),'utf8')),plan};
    if(!batch)input.source=readFileSync(input.snapshot.sourceArtifact,'utf8');
    trackDocument(input.snapshot.document);
    const compiled=compilePcbLayout(input);
    trackRules(compiled.report);
    if(!compiled.report.deterministicPass)trackOutcome('blocked');
    writeFileSync(path.join(outDir,'pcb-candidate-policy.json'),JSON.stringify(compiled.policy,null,2));
    writeFileSync(path.join(outDir,'pcb-candidate.source.txt'),compiled.source);
    writeFileSync(path.join(outDir,'pcb-candidate.json'),JSON.stringify(compiled.snapshot,null,2));
    writeFileSync(path.join(outDir,'pcb-candidate-report.json'),JSON.stringify(compiled.report,null,2));
    const {renderPcbPreview}=await import('./engine/pcb_preview.mjs');
    writeFileSync(path.join(outDir,'candidate-preview.svg'),renderPcbPreview(compiled.snapshot,compiled.policy));
    let summary;
    if(batch){
      const review=batch.reviewCells(compiled);
      const fullBatch=path.join(outDir,'pcb-batch.json');
      writeFileSync(fullBatch,JSON.stringify(review),{mode:0o600});
      summary={...batch.batchSummary(review),fullBatch};
    }
    if(batch||args.includes('--delta'))console.log(JSON.stringify({...summary,deterministicPass:compiled.report.deterministicPass,
      ...candidateDelta(compiled.baselineReport,compiled.report),fullReport:path.join(outDir,'pcb-candidate-report.json')}));
    else console.log(JSON.stringify({boardMm:[compiled.snapshot.board.widthMil*.0254,compiled.snapshot.board.heightMil*.0254],baselineDeviation:compiled.baselineReport.deviationCount,deviation:compiled.report.deviationCount,findings:compiled.report.results.filter(r=>!r.pass)},null,2));
    if(!compiled.report.deterministicPass)process.exitCode=1;
  }else if(cmd==='device-archive'){
    prepareArtifacts();
    if(!args.length||args.length>32||args.some(id=>!/^[a-f0-9]{32}$/i.test(id)))throw Error('Supply 1..32 catalog device UUIDs');
    const {result}=await runCode(`
      const f=await eda.sys_FileManager.getDeviceFileByDeviceUuid(${JSON.stringify(args)},undefined,'elibz2');
      if(!f)throw Error('No device file');
      const a=new Uint8Array(await f.arrayBuffer()); let s='';
      for(let i=0;i<a.length;i+=32768)s+=String.fromCharCode(...a.subarray(i,i+32768));
      return {data:btoa(s),size:a.length};`,{timeoutMs:45000});
    const archive=Buffer.from(result.data,'base64');
    if(archive.length!==result.size||archive.readUInt32LE(0)!==0x04034b50)throw Error('Incomplete device archive');
    const target=path.join(outDir,'devices.elibz2');
    writeFileSync(target,archive,{flag:'wx',mode:0o600});
    console.log(JSON.stringify({target,bytes:archive.length}));
  }else if(cmd==='archive'){
    prepareArtifacts();
    const fromPcb=args.includes('--pcb');
    const doc=fromPcb?(await runCode('return await eda.dmt_SelectControl.getCurrentDocumentInfo();')).result:await activate();
    if(fromPcb&&(!workflowWindowId||!process.env.EASYEDA_DOCUMENT_UUID||doc?.documentType!==3||
        doc.uuid!==process.env.EASYEDA_DOCUMENT_UUID||doc.parentProjectUuid!==process.env.EASYEDA_PROJECT_UUID))
      throw Error('Pin the active project, PCB and window for archive');
    if(!args[0]||args[0]!==doc.parentProjectUuid)throw Error('wf archive requires the active project UUID');
    const {result}=await runCode(`
      const current=()=>eda.dmt_SelectControl.getCurrentDocumentInfo();
      const before=await current();
      if(before?.parentProjectUuid!==${JSON.stringify(doc.parentProjectUuid)}||before.uuid!==${JSON.stringify(doc.uuid)})throw Error('Archive window changed');
      const f=await ${fromPcb?"eda.sys_FileManager.getProjectFileByProjectUuid(before.parentProjectUuid,undefined,undefined,'epro2')":"eda.sys_FileManager.getProjectFile(undefined,undefined,'epro2')"};
      if(!f)throw Error('Project archive unavailable');
      const a=new Uint8Array(await f.arrayBuffer()); let s='';
      for(let i=0;i<a.length;i+=32768)s+=String.fromCharCode(...a.subarray(i,i+32768));
      const after=await current();
      if(after?.parentProjectUuid!==before.parentProjectUuid||after.uuid!==before.uuid)throw Error('Archive document changed');
      return {data:btoa(s),size:a.length};`);
    const archive=Buffer.from(result.data,'base64');
    if(archive.length!==result.size||archive.readUInt32LE(0)!==0x04034b50)throw Error('Incomplete project archive');
    const target=path.join(outDir,'project.epro2');
    writeFileSync(target,archive,{flag:'wx',mode:0o600});
    console.log(JSON.stringify({project:doc.parentProjectUuid,target,bytes:archive.length}));
  }else if(cmd==='api'&&['--activate-page','--activate-board'].includes(args[0])){
    const uuid=process.env.EASYEDA_DOCUMENT_UUID,project=process.env.EASYEDA_PROJECT_UUID;
    if(!workflowWindowId||!uuid||!project||args[1]!==uuid)throw Error('Pin window, project and schematic page');
    const {restoreDocument}=await import('./engine/document_restore.mjs');
    const target={uuid,parentProjectUuid:project,documentType:args[0]==='--activate-page'?1:3};
    const {result}=await runCode(`const target=${JSON.stringify(target)};
      const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
      const project=await eda.dmt_Project.getCurrentProjectInfo();
      const boards=await eda.dmt_Board.getAllBoardsInfo();
      if(doc?.parentProjectUuid!==target.parentProjectUuid||project?.uuid!==target.parentProjectUuid||
        !eda.sys_Environment.isOnlineMode()||
        boards.filter(b=>target.documentType===1?
          b.pcb?.uuid===doc.uuid&&doc.documentType===3&&b.schematic?.page?.some(p=>p.uuid===target.uuid):
          b.pcb?.uuid===target.uuid&&doc.documentType===1&&b.schematic?.page?.some(p=>p.uuid===doc.uuid)).length!==1)
        throw Error('Expected a unique paired schematic and PCB in the active online project');
      return await (${restoreDocument.toString()})(eda,target);`,{writeContext:'api-transaction',timeoutMs:18000});
    if(result?.uuid!==uuid||result.parentProjectUuid!==project||result.documentType!==target.documentType)throw Error('Board navigation failed');
    console.log(JSON.stringify(result));
  }else if(cmd==='api'&&args[0]==='--activate-pcb'){
    const {callGateway}=await import('./engine/bridge_client.mjs');
    const uuid=process.env.EASYEDA_DOCUMENT_UUID,project=process.env.EASYEDA_PROJECT_UUID;
    if(!workflowWindowId||!uuid||!project||args[1]!==uuid)throw Error('Pin window, project and PCB');
    const state=await callGateway('eda_project',{action:'get_status',window:workflowWindowId});
    const tabs=state.documents?.filter(d=>d.type==='pcb'&&d.uuid===uuid);
    if(!state.ok||state.project?.uuid!==project||!tabs||tabs.length>1)throw Error('Ambiguous project or PCB tabs');
    const {focusProjectPcb,restoreDocument}=await import('./engine/document_restore.mjs');
    const target={uuid,parentProjectUuid:project,documentType:3};
    const {result}=await runCode(`return await (${focusProjectPcb.toString()})(eda,${JSON.stringify(target)},${restoreDocument.toString()});`,
      {writeContext:'api-transaction',timeoutMs:18000});
    if(result?.uuid!==uuid||result.parentProjectUuid!==project||result.documentType!==3)throw Error('Activation failed');
    console.log(JSON.stringify(result));
  }else if(cmd==='inspect'&&args[0]==='--footprint-sources'){
    const project=process.env.EASYEDA_PROJECT_UUID,ids=args.slice(2);
    if(!project||!['personal','project'].includes(args[1])||!ids.length||ids.length>16||ids.some(id=>!/^[a-f0-9]{16,32}$/.test(id)))throw Error('Pin project and specify library and footprint IDs');
    const {result}=await runCode(`
     const project=${JSON.stringify(project)};
     const check=async()=>{if(!eda.sys_Environment.isOnlineMode()||(await eda.dmt_SelectControl.getCurrentDocumentInfo())?.parentProjectUuid!==project)throw Error('Wrong online project');};
     await check();
     const lib=${args[1]==='personal'?'await eda.lib_LibrariesList.getPersonalLibraryUuid()':"'project'"};
     if(!lib)throw Error('Missing library');
     const items=[];
     for(const id of ${JSON.stringify(ids)}){
       const info=await eda.lib_Footprint.get(id,lib);
       const source=await eda.lib_Footprint.getDocumentSource(id,lib);
       if(!source||info?.uuid!==id)throw Error('Missing footprint '+id);
       items.push({uuid:id,name:info.name,lib,source});
     }
     await check();return JSON.stringify(items);`,{timeoutMs:30000});
    console.log(JSON.stringify(JSON.parse(result)));
  }else if(cmd==='inspect'&&args[0]==='--footprints'){
    const project=process.env.EASYEDA_PROJECT_UUID,terms=args.slice(1);
    if(!project||!terms.length||terms.length>12||terms.some(t=>!t.trim()||t.length>72))throw Error('Pin project and provide 1–12 footprint terms');
    const {result}=await runCode(`
     const check=async()=>{if(!eda.sys_Environment.isOnlineMode()||(await eda.dmt_SelectControl.getCurrentDocumentInfo())?.parentProjectUuid!==${JSON.stringify(project)})throw Error('Wrong online project');};
     await check();
     const lib=await eda.lib_LibrariesList.getPersonalLibraryUuid();
     if(!lib)throw Error('Missing personal library');
     const items=[];
     for(const term of ${JSON.stringify(terms)}){
      const rows=await eda.lib_Footprint.search(term,lib,undefined,40,1);
      for(const r of rows||[]){
       if(r.libraryUuid!==lib||items.some(x=>x.uuid===r.uuid))continue;
       items.push({libraryUuid:lib,name:r.name,uuid:r.uuid});
      }
     }
     await check();return items;`,{timeoutMs:30000});
    console.log(JSON.stringify(result));
  }else if(cmd==='inspect'&&args[0]==='--pages'){
    const {result}=await runCode(`
      const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
      const schematics=await eda.dmt_Schematic.getAllSchematicsInfo();
      const pages=await eda.dmt_Schematic.getAllSchematicPagesInfo();
      const current=await eda.dmt_Schematic.getCurrentSchematicPageInfo();
      return {doc,online:eda.sys_Environment.isOnlineMode(),schematics,pages,current};`);
    console.log(JSON.stringify(result));
  }else if(cmd==='inspect'&&args[0]==='--tabs'){
    const {callGateway}=await import('./engine/bridge_client.mjs');
    if(!workflowWindowId)throw Error('Pin the Gateway window for tab inspection');
    const state=await callGateway('eda_project',{action:'get_status',window:workflowWindowId});
    if(!state?.ok||!Array.isArray(state.documents))throw Error('Missing Gateway tab list');
    const keys=['uuid','type','tabId','active','dirty','modified','unsaved','saved','isModified','isDirty','isSaved'];
    console.log(JSON.stringify({project:state.project?.uuid,name:state.project?.name,
      fields:[...new Set(state.documents.flatMap(d=>Object.keys(d)))],
      documents:state.documents.map(d=>Object.fromEntries(keys.filter(k=>k in d).map(k=>[k,d[k]])))}));
  }else if(cmd==='inspect'&&args[0]==='--teams'){
    const {result}=await runCode('return await eda.dmt_Team.getAllTeamsInfo();');
    console.log(JSON.stringify(result));
  }else if(cmd==='inspect'&&args[0]==='--pcb-last-drc'){
    const {lastPcbDrc,detailedPcbFindings}=await import('./engine/editor_checks.mjs');
    const project=process.env.EASYEDA_PROJECT_UUID;
    if(!args[1]||!project)throw Error('Bind PCB and project before DRC inspection');
    const {result}=await runCode(`return await (${lastPcbDrc.toString()})(eda,${JSON.stringify(args[1])},${JSON.stringify(project)});`);
    console.log(JSON.stringify(result,null,2));
    if(detailedPcbFindings(result.result).length)process.exitCode=1;
  }else if(cmd==='inspect'&&args[0]==='--pcb-netlist'){
    prepareArtifacts();
    const {validateBoardNetlist}=await import('./engine/folder_readback.mjs');
    const project=process.env.EASYEDA_PROJECT_UUID;
    if(!args[1]||!project)throw Error('Bind PCB and project before netlist inspection');
    const {result}=await runCode(`const current=()=>eda.dmt_SelectControl.getCurrentDocumentInfo();
      const doc=await current();
      if(doc?.uuid!==${JSON.stringify(args[1])}||doc.parentProjectUuid!==${JSON.stringify(project)}||doc.documentType!==3)throw Error('PCB changed');
      const text=await eda.pcb_Net.getNetlist('JLCEDA');
      return {doc,text,after:await current()};`);
    const snapshot=Array.isArray(result.text)?JSON.parse(readFileSync(path.join(outDir,'pcb-snapshot.json'),'utf8')):undefined;
    const data=validateBoardNetlist(result.doc,result.after,result.text,args[1],snapshot);
    const target=path.join(outDir,'pcb-netlist.json');
    writeFileSync(target,JSON.stringify(data),{flag:'wx',mode:0o600});
    console.log(JSON.stringify({target,parts:Object.keys(data.netlist.components).length}));
  }else if((cmd==='inspect'&&['--cloud-pcb','--pcb-saved-state'].includes(args[0]))||
           (cmd==='api'&&['--open-pcb','--open-schematic'].includes(args[0]))){
    const switching=cmd==='api',transient=switching||args[0]==='--pcb-saved-state';
    if(!transient)prepareArtifacts();
    const {readCloudPcb}=await import('./engine/pcb_cloud_check.mjs');
    const {verifyPcbReadback}=await import('./engine/pcb_layout_transaction.mjs');
    const doc=transient?(await runCode('return await eda.dmt_SelectControl.getCurrentDocumentInfo();')).result:
      JSON.parse(readFileSync(path.join(outDir,'pcb-context.json'),'utf8')).document;
    if(transient&&(!doc||doc.documentType!==3||doc.parentProjectUuid!==(switching?args[2]:process.env.EASYEDA_PROJECT_UUID)))
      throw Error('Pin active PCB and project for transient comparison');
    if(!args[1]||args[1]!==doc.uuid)throw Error('Cloud readback requires the active PCB UUID');
    const {result}=await runCode(`return await (${readCloudPcb.toString()})(eda,${JSON.stringify(doc.parentProjectUuid)},${JSON.stringify(doc.uuid)});`);
    const keep=r=>["COMPONENT","ATTR","PAD_NET","PAD","REGION","POLY","LINE","ARC","VIA","POUR","POURED","FILL","LAYER_PHYS","LAYER","RULE_SELECTOR","NET","STRING"].includes(r.type);const reduce=s=>s.split("\n").flatMap(l=>{const i=l.indexOf("||");if(i<0||!l.slice(i+2))return [];const h=JSON.parse(l.slice(0,i));if(!keep(h))return [];delete h.firstTicket;return [JSON.stringify(h)+l.slice(i)];}).join("\n");
    const {activeCloudCopper}=await import('./engine/pcb_cloud_check.mjs');
    const cloud=activeCloudCopper(reduce(result));
    const {detachedChildren}=await import('./engine/pcb_cloud_check.mjs');
    const source=transient?(await runCode('return await eda.sys_FileManager.getDocumentSource();')).result:
      readFileSync(path.join(outDir,'pcb-snapshot.source.txt'),'utf8');
    const live=reduce(source);
    if(transient){
      const after=(await runCode('return await eda.dmt_SelectControl.getCurrentDocumentInfo();')).result;
      if(!live||after?.uuid!==doc.uuid||after.parentProjectUuid!==doc.parentProjectUuid)throw Error('Missing source or PCB changed');
    }
    const {source:active,detached}=detachedChildren(live,cloud.source);
    const check=verifyPcbReadback(live,active);
    if(!transient)writeFileSync(path.join(outDir,'cloud-pcb-detached.json'),JSON.stringify(detached));
    const {cloudSerializationOnly}=await import('./engine/pcb_signal_setup.mjs');
    const rawCount=check.deviations.length;
    const {equivalentPcbSource}=await import('./engine/pcb_layout_compile.mjs');
    const record=(head,atom)=>JSON.stringify(head)+'||'+JSON.stringify(atom);
    check.deviations=check.deviations.filter(d=>!cloudSerializationOnly(d)&&!(d.type==='POURED'&&d.expected&&d.actual&&equivalentPcbSource(record(d.expectedHead,d.expected),record(d.actualHead,d.actual))));check.pass=!check.deviations.length;
    if(!transient&&!check.pass)writeFileSync(path.join(outDir,'cloud-pcb-diff.json'),JSON.stringify(check.deviations));
    if(switching){
      const {callGateway}=await import('./engine/bridge_client.mjs');
      const {assertPcbSwitch,restoreDocument}=await import('./engine/document_restore.mjs');
      const target=JSON.parse(readFileSync(args[3],'utf8')).document;
      if(!process.env.EASYEDA_WINDOW_ID||target?.uuid!==process.env.EASYEDA_DOCUMENT_UUID||
         target?.parentProjectUuid!==process.env.EASYEDA_PROJECT_UUID)
        throw Error('Pin window, destination document and project');
      const state=await callGateway('eda_project',{action:'get_status',window:workflowWindowId});
      let navigation=check;
      if(!check.pass&&args[4]==='--reopened-checkpoint'&&args[5]){
        const {verifyCheckpointNavigation}=await import('./engine/pcb_checkpoint.mjs');
        navigation=await verifyCheckpointNavigation(args[5],source,doc,live,active,check.deviations);
      }
      assertPcbSwitch(state,doc,target,navigation,args[0]==='--open-schematic'?1:3);
      const {stableSourceContent}=await import('./engine/source_transaction.mjs');
      const opened=await runCode(`const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
        if(d?.uuid!==${JSON.stringify(doc.uuid)}||d.parentProjectUuid!==${JSON.stringify(doc.parentProjectUuid)}||
          (${stableSourceContent.toString()})(await eda.sys_FileManager.getDocumentSource())!==${JSON.stringify(stableSourceContent(source))})return {changed:true};
        try{return await (${restoreDocument.toString()})(eda,${JSON.stringify(target)},{attempts:40});}
        catch(e){return {blocked:true,unsaved:/未保存|unsaved/i.test(String(e))};}`,
        {writeContext:'api-transaction',timeoutMs:25000});
      if(opened.result?.uuid!==target.uuid||opened.result?.parentProjectUuid!==target.parentProjectUuid||
        opened.result?.documentType!==target.documentType)throw Error('Open document blocked: '+JSON.stringify(opened.result));
      console.log(JSON.stringify({opened:opened.result,verifiedReopen:navigation.verifiedReopen,archiveOnly:navigation.archiveOnly}));
    }
    const keys=d=>[d.type,...Object.keys({...d.actual,...d.expected}).filter(k=>JSON.stringify(d.actual?.[k])!==JSON.stringify(d.expected?.[k]))];
    console.log(JSON.stringify({document:doc.uuid,pass:check.pass,cloudFreePads:active.split("\n").filter(l=>l.startsWith('{"type":"PAD",')).length,cloudRegions:active.split("\n").filter(l=>l.startsWith('{"type":"REGION",')).length,serializationDifferences:rawCount-check.deviations.length,unboundFillCaches:cloud.unbound,detachedChildren:detached.length,rawDifferences:rawCount+detached.length,differences:check.deviations.length,fields:[...new Set(check.deviations.map(d=>keys(d).join(',')))].slice(0,8)}));
    if(!check.pass)process.exitCode=1;
  }else if(cmd==='inspect'&&args[0]==='--pcb-profiles'){
    const {result}=await runCode(`
      const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
      if(!d?.uuid||d.documentType!==3||d.uuid!==${JSON.stringify(process.env.EASYEDA_DOCUMENT_UUID)}||
          !d.parentProjectUuid||d.parentProjectUuid!==${JSON.stringify(process.env.EASYEDA_PROJECT_UUID)})throw Error('Expected the pinned PCB');
      const rules=await eda.pcb_Drc.getCurrentRuleConfiguration();
      const physical=await eda.pcb_Layer.getCurrentPhysicalStackingConfiguration();
      if((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.tabId!==d.tabId)throw Error('Active document changed');
      return {document:d,rules:rules??null,physical:physical??null};
    `,{timeoutMs:18000});
    console.log(JSON.stringify(result));
  }else if(cmd==='inspect'&&args[0]==='--pcb'){
    const {result}=await runCode(`
      const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
      if(doc?.documentType!==3)throw Error('Expected a PCB');
      const source=await eda.sys_FileManager.getDocumentSource();
      const components=await eda.pcb_PrimitiveComponent.getAll().catch(()=>null);
      let stack;
      try{stack=await eda.pcb_Layer.getStackup();}catch(e){stack={error:String(e.message).slice(0,120)};}
      const gl=typeof document!=='undefined'&&!!document.createElement?.('canvas').getContext('webgl2');
      const ready=await eda.dmt_EditorControl.getDocumentReadyState(doc.tabId).catch(()=>null);
      const pcb=await eda.dmt_Pcb.getCurrentPcbInfo().catch(()=>null);
      const webgpu=!!(await globalThis.navigator?.gpu?.requestAdapter()?.catch(()=>null));
      return {physical:await (async()=>{try{return (await eda.pcb_Layer.getCurrentPhysicalStackingConfiguration())??"empty"}catch(e){return String(e)}})(),doc,gl,webgpu,ready,online:eda.sys_Environment.isOnlineMode(),pcb,head:source?.split('\\n')[0],length:source?.length,
        sourceCount:source?.split('\\n').filter(line=>line.startsWith('{"type":"COMPONENT"')).length,
        liveCount:components?.length,stack};
    `,{timeoutMs:18000});
    console.log(JSON.stringify(result));
  }else if(cmd==='inspect'){
    const {windows:listed}=await listEdaWindows({});
    const windows=Array.isArray(listed)?listed:listed.windows;
    const rows=[];
    for(const window of windows.filter(w=>w.connected)){
      const {result}=await executeCode('return {document:await eda.dmt_SelectControl.getCurrentDocumentInfo(),boards:await eda.dmt_Board.getAllBoardsInfo(),capabilities:{editorVersion:eda.sys_Environment.getEditorCurrentVersion(),nativeAutoRouting:typeof eda.pcb_Document?.autoRouting===\"function\",dsnExport:typeof eda.pcb_ManufactureData?.getDsnFile===\"function\",sessionImport:typeof eda.pcb_Document?.importAutoRouteSesFile===\"function\"}};',{windowId:window.windowId,timeoutMs:15000});
      rows.push({windowId:window.windowId,...result});
    }
    console.log(JSON.stringify(rows,null,2));
  } else if(cmd==='pcb-check'||(['check','lint','audit','review'].includes(cmd)&&args.includes('--pcb'))){
    const {capturePcbSnapshot,pcbCandidateWindows,assertPcbProject,probePcb}=await import('./engine/pcb_live_snapshot.mjs');
    const projectUuid=process.env.EASYEDA_PROJECT_UUID;
    const pcbUuid=args[args.indexOf('--pcb')+1];
    if(!args.includes('--pcb')||!pcbUuid)throw Error('pcb-check requires --pcb <uuid>');
    const {windows:listed}=await listEdaWindows({});
    const windows=Array.isArray(listed)?listed:listed.windows,matches=[];
    const target=workflowWindowId||(process.env.EASYEDA_SESSION_ID?'desktop:'+process.env.EASYEDA_SESSION_ID:'');
    for(const {windowId} of pcbCandidateWindows(windows,target,projectUuid)){
      const match=await probePcb({windowId,pcbUuid,projectUuid});
      if(match)matches.push(match);
    }
    if(matches.length!==1)throw Error('PCB window identity is missing or ambiguous');
    workflowWindowId=matches[0].windowId;
    const snapshotPath=path.join(outDir,'pcb-snapshot.json');
    const snapshot=await capturePcbSnapshot({windowId:workflowWindowId,pcbUuid,projectUuid,active:matches[0].active,outFile:snapshotPath,allowUnoutlined:true});
    assertPcbProject(snapshot.document,pcbUuid,projectUuid);
    const policyPath=args.includes('--policy')?args[args.indexOf('--policy')+1]:'';
    let policy=policyPath?JSON.parse(readFileSync(policyPath,'utf8')):{};
    const planPath=args.includes('--plan')?path.resolve(args[args.indexOf('--plan')+1]):'';
    let planText='';
    if(planPath){
      const {compilePcbLayout}=await import('./engine/pcb_layout_compile.mjs');
      planText=readFileSync(planPath,'utf8');
      const compiled=compilePcbLayout({source:readFileSync(snapshot.sourceArtifact,'utf8'),snapshot,plan:JSON.parse(planText)});
      policy=compiled.policy;
      writeFileSync(path.join(outDir,'pcb-candidate-report.json'),JSON.stringify(compiled.report,null,2));
    }
    const {judgePcbPlacement}=await import('./engine/pcb_placement_qc.mjs');
    const report=judgePcbPlacement(snapshot,policy);
    trackRules(report);
    const context={schema:'easyeda-harness-pcb-context/v1',capturedAt:snapshot.capturedAt,document:snapshot.document,windowId:workflowWindowId,
      state:{deterministicConform:report.deterministicPass,deviationCount:report.deviationCount},
      actionQueue:report.results.filter(r=>!r.pass),artifacts:{snapshot:snapshotPath,source:snapshot.sourceArtifact,policy:policyPath,plan:planPath}};
    const contextText=JSON.stringify(context,null,2);
    writeFileSync(path.join(outDir,'pcb-context.json'),contextText);
    if(planPath){
      const {createPcbReceipt}=await import('./engine/pcb_layout_transaction.mjs');
      writeFileSync(path.join(outDir,'pcb-preflight-receipt.json'),JSON.stringify(createPcbReceipt({repo,source:readFileSync(snapshot.sourceArtifact,'utf8'),contextText,planText,planPath,snapshotText:readFileSync(snapshotPath,'utf8'),documentUuid:snapshot.document.uuid}),null,2));
    }
    writeFileSync(path.join(outDir,'pcb-check.json'),JSON.stringify(report,null,2));
    if(cmd==='audit'){
      if(!policyPath||!report.deterministicPass)throw Error('PCB audit requires a policy and green deterministic gates');
      const {captureVisualMatrix,planVisualMatrix}=await import('./engine/visual_matrix.mjs');
      const {captureRegion}=await import('./engine/bridge_windows.mjs');
      const expectedSource=readFileSync(snapshot.sourceArtifact,'utf8');
      const {pcbVisualCells,buildPcbVisualAudit}=await import('./engine/pcb_visual_review.mjs');
      const cells=pcbVisualCells(snapshot,policy);
      const matrix=await captureVisualMatrix({plan:planVisualMatrix({sheetBounds:snapshot.board.bbox,cellRegions:cells,fitted:snapshot.components.length}),outDir,
        capture:async options=>{
          const read=await readAcrossReconnect({windowId:workflowWindowId,document:snapshot.document,expectedSource,
            read:windowId=>captureRegion({...options,windowId,documentUuid:pcbUuid,prepareViewport:true,timeoutMs:15000})});
          workflowWindowId=read.windowId;return read.value;
        }});
      const {canonicalPcbSource}=await import('./engine/pcb_layout_compile.mjs');
      const read=await readAcrossReconnect({windowId:workflowWindowId,document:snapshot.document,expectedSource,
        read:windowId=>executeCode('return {document:await eda.dmt_SelectControl.getCurrentDocumentInfo(),source:await eda.sys_FileManager.getDocumentSource()};',{windowId,timeoutMs:15000})});
      workflowWindowId=read.windowId;const current=read.value.result;
      if(current.document?.uuid!==pcbUuid||canonicalPcbSource(current.source)!==canonicalPcbSource(readFileSync(snapshot.sourceArtifact,'utf8')))throw Error('PCB changed during visual audit');
      writeFileSync(path.join(outDir,'pcb-audit.json'),JSON.stringify(buildPcbVisualAudit({repo,snapshot,source:expectedSource,policy,report,matrix}),null,2));
      console.log(JSON.stringify({canvas:matrix.images.map(i=>i.path),fresh:matrix.pass,visualReview:'required'},null,2));
      if(!matrix.pass)throw Error('PCB canvas matrix failed: '+JSON.stringify(matrix.problems));
    }
    if(cmd==='review'){
      const {applyPcbVisualReview}=await import('./engine/pcb_visual_review.mjs');
      const result=applyPcbVisualReview({repo,audit:JSON.parse(readFileSync(path.join(outDir,'pcb-audit.json'),'utf8')),snapshot,
        source:readFileSync(snapshot.sourceArtifact,'utf8'),policy,report,review:JSON.parse(readFileSync(args[0],'utf8'))});
      writeFileSync(path.join(outDir,'pcb-audit.json'),JSON.stringify(result,null,2));
      console.log(JSON.stringify({placementAccepted:result.placementAccepted,accepted:result.accepted,visualReview:result.visualReview.status,nativeDrc:snapshot.drc.findings.length}));
      trackOutcome(result.accepted?'accepted':result.placementAccepted?'placement':'blocked');
      if(!result.placementAccepted)process.exitCode=1;
    }
    publishBrief(outDir,true);
    const {captureHint}=await import('./engine/pcb_pace.mjs');
    console.log(JSON.stringify({document:snapshot.document,ratlines:snapshot.ratlines?.length??null,paceHint:captureHint(snapshot),components:snapshot.components.length,outline:snapshot.outlineCoverage,
      drc:snapshot.drc.findings.length,deviations:report.deviationCount,queue:context.actionQueue.map(r=>({id:r.id,count:r.deviations.length})),context:path.join(outDir,'pcb-context.json')},null,2));
    if(!report.deterministicPass){trackOutcome('blocked');process.exitCode=1;}
    else if(cmd==='audit')trackOutcome('review-pending');
  } else if(cmd==='compare'){
    const {compareOpenSchematics}=await import('./engine/reference_compare.mjs');
    console.log(JSON.stringify(await compareOpenSchematics({outDir:path.join(outDir,'reference-comparison')}),null,2));
  } else
  if (cmd === 'lint' || (cmd==='check' && args[0]==='--rollback-source') || cmd === 'audit' || cmd === 'review') {
    const visualAudit=cmd==='review'?JSON.parse(readFileSync(path.join(outDir,'workflow-audit.json'),'utf8')):null;
    const visualReview=cmd==='review'?JSON.parse(readFileSync(args[0]||'', 'utf8')):null;
    const doc = await activate();
    const tokenEvidencePath = resolveTokenEvidencePath({ explicitPath:process.env.EASYEDA_TOKEN_EVIDENCE,
      receiptPath, contextPath, documentUuid:doc.uuid });
    const tokenEvidence = loadDeliveryEvidence(tokenEvidencePath);
    const {waitForSchematic}=await import('./engine/editor_checks.mjs');
    await waitForSchematic(doc.uuid,{windowId:workflowWindowId});
    const { src, componentTypes, pinOwners } = await timed('source',()=>readSrc(doc));
    const sourceReadMs=performance.now()-commandStarted;
    writeFileSync(path.join(outDir, 'last_commit_after.txt'), src);
    const pinOwnersPath=path.join(outDir,'pin-owners.json');
    writeFileSync(pinOwnersPath,JSON.stringify(pinOwners,null,2));
    const r = assertSource(src, { componentTypes });
    console.log(r.summary);
    for (const f of r.findings.slice(0, 15)) console.log(` [${f.sev}] ${f.rule}: ${f.detail}`);
    const drc = await timed('drc',()=>runCode(`const text=()=>((document.body&&document.body.innerText)||''); const lines=()=>text().split('\\n').filter(x=>/完成设计规则检查|design rule check/i.test(x)); let changed=false; const observer=new MutationObserver(()=>{changed=true}); observer.observe(document.body,{childList:true,subtree:true,characterData:true}); const raw=await eda.sch_Drc.check(true,true,true); let now=lines(); for(let i=0;i<20&&!now.length;i++){await new Promise(r=>setTimeout(r,100));now=lines();} const diagnosticText=text().split('\\n').filter(x=>/^\\s*\\[(?:致命错误|错误|警告|信息|fatal error|error|warning|info)\\]\\s*:/i.test(x)).join('\\n'); observer.disconnect(); return {raw,completion:now.at(-1)||'',diagnosticText,fresh:changed&&now.length>0,invoked:true};`, { timeoutMs: 25000 }));
    if ((await activate()).uuid !== doc.uuid) throw new Error('DRC 检查期间活动文档改变');
    const drcFinished=performance.now();
    const report = evaluateSourceAudit(r, drc.result?.raw, drc.result);
    const finalAudit = cmd === 'audit' || cmd === 'review';
    const judged=await readAcrossReconnect({windowId:workflowWindowId,...readBinding,read:windowId=>runLiveJudge({...tokenEvidence,windowId,outDir:path.join(outDir,cmd==='audit'?'audit-live':'check-live'),captureCanvas:cmd==='audit',
      phase:'check',sourcePass:report.sourcePass,documentUuid:doc.uuid,readBinding,
      verifiedDrc:{...report.drc,diagnosticText:drc.result?.diagnosticText||''}})});
    workflowWindowId=judged.windowId;process.env.EASYEDA_WINDOW_ID=judged.windowId;
    let live=judged.value;
    const diagnosticText = drc.result?.diagnosticText || live.drc?.diagnosticText || '';
    const completeGeometry = JSON.parse(readFileSync(live.geometryArtifact, 'utf8'));
    const componentNames = (completeGeometry.components || []).map(c => c.name).filter(Boolean);
    const designators = (completeGeometry.components || []).map(c => c.designator).filter(Boolean);
    if (live.drc) {
      live.drc.diagnosticText = diagnosticText;
      live.drc.diagnosticRows = attributeDrcRows(parseDrcDiagnosticRows(diagnosticText), { designators, componentNames });
      live.drc.currentPageMagnitude = currentPageDrcMagnitude(live.drc.diagnosticRows);
    }
    const binding=visualBinding({repo,documentUuid:doc.uuid,source:src,tokenEvidenceText:readFileSync(tokenEvidencePath,'utf8').replace(/^\uFEFF/,'')});
    if(!finalAudit){
      const auditPath=path.join(outDir,'workflow-audit.json');
      if(existsSync(auditPath)){
        const prior=JSON.parse(readFileSync(auditPath,'utf8'));
        const reconciled=reconcilePriorAcceptance(prior,{binding,current:live});
        if(reconciled!==prior){writeFileSync(auditPath,JSON.stringify(reconciled,null,2));console.log('旧商业验收已撤销：新证据或检测实现使旧结论失效。');}
      }
    }
    if(cmd==='review')live=applyVisualReview({audit:visualAudit,current:live,binding,review:visualReview});
    const workflowStatus = summarizeWorkflowAudit({sourceAudit:report,live,finalAudit});
    const {geometryPass,deterministicPass,deliveryGate,pass} = workflowStatus;
    const outputName = finalAudit ? 'workflow-audit.json' : 'workflow-lint.json';
    const outputPath = path.join(outDir, outputName);
    const timing={scope:'continuous workflow command; excludes LLM/candidate authoring',
      durationMs:Math.round(performance.now()-commandStarted),sourceReadMs:Math.round(sourceReadMs),
      sourceAndDrcMs:Math.round(drcFinished-commandStarted),judgeAndCanvasMs:Math.round(performance.now()-drcFinished)};
    const auditRecord = { time: new Date().toISOString(), windowId:workflowWindowId, document: doc, componentTypes, pinOwners, source: r, rawDrc: drc.result?.raw, drcEvidence:drc.result, ...report,live,...workflowStatus,timing,
      ...(finalAudit?{visualBinding:binding}:{}),...(cmd==='review'?{visualCaptureAt:visualAudit.live.capturedAt}:{}) };
    writeFileSync(outputPath, JSON.stringify(auditRecord, null, 2));
    // Compile reads this command's context-bound report. A read-only check
    // cannot prove commit persistence or overwrite a transaction's readback.
    const context = buildWorkflowContext({ document: doc, sourceAudit: report, live, artifacts: {
      source: path.join(outDir, 'last_commit_after.txt'), geometry: live.geometryArtifact, netlist: live.netlistArtifact,
      pinOwners:pinOwnersPath, report: outputPath, context: contextPath, tokenEvidence:tokenEvidencePath,
    } });
    writeFileSync(contextPath, JSON.stringify(context, null, 2));
    const tokenEvidenceText = readFileSync(tokenEvidencePath, 'utf8').replace(/^\uFEFF/, '');
    const receipt = createWorkflowReceipt({ repo, documentUuid:doc.uuid, source:src,
      contextText:JSON.stringify(context, null, 2), tokenEvidenceText, tokenEvidencePath });
    writeFileSync(receiptPath, JSON.stringify(receipt, null, 2));
    publishBrief(outDir,false);
    console.log(report.drc.verified ? `DRC: ${JSON.stringify(report.drc.counts)}` : 'DRC 返回未验证，不能认定为零');
    console.log(`结构化几何: ${geometryPass ? '通过' : '失败'}；token 覆盖 ${live.coverage?.checked ?? '?'} / ${live.coverage?.expected ?? '?'}；截图 ${live.shots?.length ?? 0} 张`);
    for (const line of formatActionableQueue(live)) console.log(line);
    if (finalAudit) console.log(pass ? '源级、完整 token、原生 DRC 与逐图商业视觉复核全部通过。' : `✗ 审计未通过——禁止交付: ${deliveryGate.problems.join('; ')}`);
    else console.log(pass ? '源级、完整 token 与原生 DRC 确定性检查全部通过（未截图）。' : '✗ 确定性检查未通过——保持修复状态。');
    console.log(`记录: ${outputPath}`);
    console.log(`连续执行耗时: ${timing.durationMs} ms（读源 ${timing.sourceReadMs} ms，源/DRC ${timing.sourceAndDrcMs} ms，裁判/画布 ${timing.judgeAndCanvasMs} ms）`);
    console.log(`AI 上下文: ${contextPath}`);
    console.log(`写入凭据: ${receiptPath}`);
    trackOutcome(pass?(finalAudit?'accepted':'ok'):(cmd==='audit'&&deterministicPass&&live.visualMatrix?.pass?'review-pending':'blocked'));
    process.exitCode = pass ? 0 : 1;
  } else if (cmd === 'catalog') {
    const {catalogReadCode}=await import('./engine/catalog_term.mjs');
    const {result}=await runCode(catalogReadCode(args,process.env),{timeoutMs:30000});
    if(args[0]?.startsWith('--')&&!Array.isArray(result))throw Error('Invalid device search response');
    console.log(JSON.stringify(result,null,2));
  } else if (cmd === 'render') {
    const modelPath = path.join(outDir, 'src_model.json');
    execFileSync(process.execPath, [path.join(repo, 'src2model.mjs'), path.join(outDir, 'last_commit_after.txt'), modelPath], { cwd: outDir, stdio: 'inherit' });
    const { renderSheetOutput } = await import('./engine/sheet_renderer.mjs');
    const output = path.resolve(outDir, args[0] || 'wf_render.png');
    renderSheetOutput(JSON.parse(readFileSync(modelPath, 'utf8')), output, {});
    console.log(`源模型预览（非完整验收）: ${output}`);
  } else if (cmd === 'watch') {
    const transform=args.find(x=>!x.startsWith('--'));
    if (!transform) throw new Error('用法: wf watch <transform.mjs> [--port 4173]');
    const portFlag=args.indexOf('--port');
    const port=portFlag>=0?Number(args[portFlag+1]):4173;
    const {startPreviewWatch}=await import('./engine/preview_watch.mjs');
    const monitor=await startPreviewWatch({repo,artifactDir:outDir,transformPath:path.resolve(transform),port});
    console.log(`候选实时预览: ${monitor.url}`);
    console.log('监视 transform 同目录下的 .mjs/.json；红状态仅更新预览和队列，不写 live。');
  } else if (cmd === 'readback') {
    if(!args[0])throw Error('用法: wf readback <已保存的候选源.txt>');
    const candidatePath=path.resolve(args[0]),expectedSource=readFileSync(candidatePath,'utf8');
    if(readBinding)readBinding={document:readBinding.document,expectedSource};
    const current=(await runCode('return await eda.dmt_SelectControl.getCurrentDocumentInfo();',{timeoutMs:15000})).result;
    let binding;
    if(current?.documentType===0&&String(current.uuid)==='0'){
      if(path.dirname(candidatePath)!==outDir||!/^candidate_.*\.txt$/.test(path.basename(candidatePath)))throw Error('Closed-page recovery requires a recorded workflow candidate');
      binding=await recoverClosedSavedSource({windowId:workflowWindowId,current,expectedSource,
        phase:JSON.parse(readFileSync(path.join(outDir,'last-source-phase.json'),'utf8')),
        candidate:JSON.parse(readFileSync(candidatePath.replace(/\.txt$/,'.json'),'utf8'))});
    }else{
      const {doc}=await readSrc();
      binding=await reloadSavedSource({windowId:workflowWindowId,document:doc,expectedSource,
        onPhase:phase=>writeFileSync(path.join(outDir,'saved-readback-phase.json'),JSON.stringify({phase,document:doc,time:new Date().toISOString()},null,2))});
    }
    workflowWindowId=binding.windowId;process.env.EASYEDA_WINDOW_ID=binding.windowId;
    publishSavedReadback({expectedSource,binding,artifactDir:outDir,receiptPath});
    trackDocument(binding.document);trackOutcome('readback');
    writeFileSync(path.join(outDir,'saved-readback-verification.json'),JSON.stringify({candidate:path.resolve(args[0]),verifiedAt:new Date().toISOString(),...binding},null,2));
    console.log('保存源重载后精确复读通过；未重复写入或保存。随后运行 wf lint 核验当前门禁。');
  } else if (cmd === 'commit') {
    if (!args[0]) throw new Error('用法: wf commit <transform.mjs>');
    const doc = await activate();
    const tokenEvidencePath = resolveTokenEvidencePath({ explicitPath:process.env.EASYEDA_TOKEN_EVIDENCE,
      receiptPath, contextPath, documentUuid:doc.uuid });
    execFileSync(process.execPath, [path.join(repo, 'srccommit.mjs'), path.resolve(args[0])], { cwd: outDir, stdio: 'inherit', env: { ...process.env, EASYEDA_DOCUMENT_UUID: doc.uuid,
      EASYEDA_TOKEN_EVIDENCE:tokenEvidencePath, EASYEDA_PREFLIGHT_RECEIPT:receiptPath, EASYEDA_WORKFLOW_CONTEXT:contextPath, EASYEDA_RULE_REPO:repo } });
  } else if (cmd === 'seed') {
    if (!args[0]) throw Error('Usage: wf seed <private-device-manifest.json>');
    const doc = await activate();
    process.env.EASYEDA_TOKEN_EVIDENCE = resolveTokenEvidencePath({ explicitPath:process.env.EASYEDA_TOKEN_EVIDENCE,
      receiptPath, contextPath, documentUuid:doc.uuid });
    const {seedDevices} = await import('./engine/seed_devices.mjs');
    await seedDevices(path.resolve(args[0]), doc.uuid, outDir, {repo,receiptPath,contextPath});
  } else if (cmd === 'api') {
    if (!args[0]) throw Error('Usage: wf api <private-plan.mjs>');
    const doc=await activate();
    process.env.EASYEDA_TOKEN_EVIDENCE = resolveTokenEvidencePath({ explicitPath:process.env.EASYEDA_TOKEN_EVIDENCE,
      receiptPath, contextPath, documentUuid:doc.uuid });
    const {runApiTransaction}=await import('./engine/api_transaction.mjs');
    await runApiTransaction(path.resolve(args[0]),{outDir,documentUuid:doc.uuid,windowId:workflowWindowId,repo,
      receiptPath,contextPath});
  } else if (cmd === 'pcb-sync') {
    const pcbFlag=args.indexOf('--pcb');
    const pcbUuid=pcbFlag>=0?args[pcbFlag+1]:(args.find(x=>!x.startsWith('--'))||'');
    const doc=await activate();
    const tokenEvidencePath=resolveTokenEvidencePath({explicitPath:process.env.EASYEDA_TOKEN_EVIDENCE,
      receiptPath,contextPath,documentUuid:doc.uuid});
    const {syncPcbFromSchematic}=await import('./engine/pcb_sync_transaction.mjs');
    await syncPcbFromSchematic({pcbUuid,netlistDrc:args.includes('--netlist-drc')?path.resolve(args[args.indexOf('--netlist-drc')+1]):null,gateway:args.includes('--gateway'),native:args.includes('--native')||args.includes('--gateway'),outDir,windowId:workflowWindowId,repo,
      receiptPath,contextPath,tokenEvidencePath,
      footprintMapPath:(()=>{const i=args.indexOf('--footprint-map');return i>=0?args[i+1]:'';})()});
  } else if (cmd === 'fix') {
    const categoryFlag=args.indexOf('--category');
    const category=categoryFlag>=0?args[categoryFlag+1]:'';
    const {runCategoryRepair}=await import('./engine/category_repair.mjs');
    const result=runCategoryRepair({repo,artifactDir:outDir,category});
    console.log(`类别修复：${result.measurement.batches.length} 个已回读功能单元，${result.measurement.durationMs} ms / 300000 ms；本类目预算${result.measurement.efficiencyVerified?'通过':'未证明'}（不代表整图设计五分钟达标）`);
    console.log(`计时与持久化证据：${result.performancePath}`);
  } else if (cmd === 'quick') {
    if (!args[0]) throw Error('Usage: wf quick <transform.mjs>');
    const {runQuickWorkflow}=await import('./engine/quick_workflow.mjs');
    const result=runQuickWorkflow({repo,artifactDir:outDir,transformPath:path.resolve(args[0])});
    console.log(`quick 完成：${result.fitted} 件，${result.steps.join(' → ')}`);
    console.log(`工具链耗时：${result.measurement.durationMs} ms / ${result.measurement.budgetMs} ms；效率目标${result.measurement.efficiencyVerified?'通过':'未通过'}（仅连续执行阶段，不含候选编写）`);
    console.log(`计时证据：${result.performancePath}`);
  } else if (cmd === 'runbook') {
    if(args[0]==='--stage'){
      const {stageAdvice}=await import('./engine/design_brief.mjs');
      console.log(stageAdvice(args[1],args[1]!=='schematic'));
      console.log('Review the required rules, check both UUIDs, use only guarded transactions and verify saved readback.');
    }else console.log(RUNBOOK);
    console.log('PCB 交接用 wf progress --pcb UUID [--returns TOP_INNER,BOTTOM_INNER] [--before DIR] [--trial DIR --trial-project UUID --cam]；按功能区加 --policy FILE。用 brief --pcb UUID --view airwires 查飞线端点。已有参考面可用 wf plane-batch --pcb UUID --policy FILE --out NEW_DIR 离线批量延展。');
    console.log('PCB 文件夹取证用 wf folder-readback SESSION UUID --pcb --bundle。wf brief --pcb UUID --view nets --view drc；按网络查 tracks、vias、pads。多单元在同一基线上运行 wf batch PLAN --pcb UUID。');
    console.log('仅在授权沙盒使用原生布线。断开后用 wf inspect --route-sandbox SESSION --wait 恢复观察，禁止重复启动。');
    console.log('离线聚焦：node wf.mjs brief [--pcb UUID] [--ref REF] [--net NET] [--rule ID] [--limit N] [--offset N]。读取本次完整取证中的局部信息，不签发回执。');
    console.log('候选差异：node compile.mjs transform.mjs --delta 或 node wf.mjs pcb-compile plan.json --delta。对比完整离线检查，仍须通过原有写入门禁。');
    console.log('本机工作流复盘：node wf.mjs efficiency [--days 30] [--json] [--history 私有目录]。');
    if(process.env.EASYEDA_EFFICIENCY==='0')return;
    try {
      const {loadEvents,summarize}=await import('./engine/efficiency_report.mjs');
      const recent=summarize(loadEvents({days:7}).rows);
      for(const hint of recent.hints.slice(0,3))console.log('近期改进建议 · '+hint);
    }catch{console.error('近期效率记录不可读，工作流门禁不受影响。');}
  } else {
    console.log('用法: node wf.mjs brief [--pcb UUID] [--ref REF] [--net NET] [--rule ID] [--view nets|pads|tracks|vias|drc|airwires] | progress --pcb UUID [--returns TOP_INNER,BOTTOM_INNER] | plane-batch --pcb UUID --policy FILE --out NEW_DIR | batch PLAN --pcb UUID | efficiency [--days N] [--json] | status [--gateway | --verify] | lint | check --drc|--netlist|--unrouted | task <id> | audit | review <private-review.json> | render [out.png] | watch <t.mjs> [--port 4173] | catalog <C编号...> | commit <t.mjs> | api <private-plan.mjs> | quick <transform.mjs> | fix --category <auto|flag-orientation|annotation-overlap|module-alignment|bias-orientation|support-bridge|divider-junction|local-clamp|resonator-cell|cell-flow|supply-return> | seed <private-device-manifest.json> | pcb-sync --pcb <uuid> [--native|--gateway] [--footprint-map file.json] | runbook');
  }
}
const feedback=['audit','review'].includes(cmd)?(await import('./engine/efficiency_report.mjs')).printProjectHint:undefined;
startTracking(cmd,args,outDir,feedback);
await withEditorWorkflow(main).catch(e=>{ trackFailure(e); console.error('FAIL:',e.message); process.exitCode=1; });
