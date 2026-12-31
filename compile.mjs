#!/usr/bin/env node
// compile.mjs — 编译器前门（Q15）：写变换的瞬间，秒级出全量缺陷清单。
//   node compile.mjs <transform.mjs> [--artifact-dir <dir>] [--token-evidence <evidence.json>]
// 栈（全离线，零 bridge / 零 DRC / 零写入）：
//   transform → compileSourcePlan → assertSource → candidate twin → judgeTokens → deliveryGate
// 每条输出带规则 / 对象 / 坐标 / 期望 vs 实际；任一阶段失败即打印 FAIL[阶段] 并退出非零。
// 工件默认取 --artifact-dir（或 EASYEDA_ARTIFACT_DIR，再退 ~/.local/share/easyeda-harness/workflow）：
//   workflow-context.json            当前 lint/check 的原子工件清单
//   workflow-preflight-receipt.json  文档/源码/规则/证据绑定
// 证据：EASYEDA_TOKEN_EVIDENCE 必填（--token-evidence 可覆盖）。
import {candidateDelta} from './engine/candidate_delta.mjs';
import {startTracking,trackDocument,trackOutcome,trackFailure,trackRules} from './engine/efficiency.mjs';
import path from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
import { readRecords, compileSourcePlan } from './engine/source_transaction.mjs';
import { assertSource } from './assert_source.mjs';
import { runCandidatePreflight } from './engine/candidate_preflight.mjs';
import { loadDeliveryEvidence } from './engine/delivery_gate.mjs';
import { formatActionableQueue } from './engine/actionable_report.mjs';
import { loadCompileContext } from './engine/compile_context.mjs';
import { prepareOfflineApiCandidate } from './engine/api_compile.mjs';
import { validateCandidateSource } from './engine/candidate_source_gate.mjs';
import { writeCandidatePreview } from './engine/preview_watch.mjs';

const args = process.argv.slice(2);
const transformPath = args.find(a => !a.startsWith('--'));
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const artifactDir = path.resolve(flag('--artifact-dir') || process.env.EASYEDA_ARTIFACT_DIR
  || path.join(homedir(), '.local/share/easyeda-harness/workflow'));
const evidenceFile = flag('--token-evidence') || process.env.EASYEDA_TOKEN_EVIDENCE;

if (!transformPath) {
  console.error('用法: node compile.mjs <transform.mjs> [--artifact-dir <dir>] [--token-evidence <evidence.json>]');
  process.exit(2);
}
startTracking('compile',[],artifactDir);
const t0 = Date.now();
let stage = '启动';
let writeCommand='commit';
const fail = msg => { trackFailure({message:msg}); console.error(`FAIL[${stage}] (${Date.now() - t0}ms): ${msg}`); process.exit(1); };
try {
  stage = '读取基线源';
  stage = '读取并验证 lint/check 基线证据';
  const context=loadCompileContext({artifactDir,repo:path.dirname(fileURLToPath(import.meta.url))});
  trackDocument(context.context.document);
  let {source:baselineSource,baselineReport,componentTypes,pinOwners,boundEvidencePath}=context;
  let gateBaselineReport=baselineReport;
  const effectiveEvidenceFile=evidenceFile||boundEvidencePath;
  const tokenEvidence = loadDeliveryEvidence(effectiveEvidenceFile);

  stage = '执行变换';
  const transform = (await import(pathToFileURL(path.resolve(transformPath)).href)).default;
  if (typeof transform !== 'function') fail('变换必须导出 default 函数');
  let plan = await transform(readRecords(baselineSource));
  if(plan?.stage?.name&&typeof plan.transformStaged==='function'){
    writeCommand='api';
    stage='离线模拟并验证 API stage';
    const prepared=await prepareOfflineApiCandidate(plan,{baselineSource,baselineReport,componentTypes,pinOwners});
    ({plan,baselineSource,baselineReport,gateBaselineReport,componentTypes,pinOwners}=prepared);
    console.log(`✓ API stage 离线模拟通过：${prepared.stageEvidence?.expected??'已验证'} 个目标 (${Date.now()-t0}ms)`);
  }
  console.log(`✓ 变换 ${plan?.note || ''}：删 ${plan?.drop?.size ?? 0} 改 ${plan?.edit?.size ?? 0} 增 ${plan?.add?.length ?? 0} (${Date.now() - t0}ms)`);

  stage = '编译候选源';
  const transactionPinOwners = {...pinOwners,...(plan?.pinOwners??{})};
  const transactionComponentTypes = {...componentTypes,...(plan?.componentTypes??{})};
  const compiled = compileSourcePlan(baselineSource, plan, {
    pinOwners:transactionPinOwners, strictPrimitiveIds: true, componentTypes:transactionComponentTypes,
    allowSheetEdit: plan.allowSheetEdit === true,
  });
  console.log(`✓ 编译通过 (${Date.now() - t0}ms)`);

  stage = '源级断言 A1-A10';
  const pre = assertSource(compiled.source, { componentTypes:transactionComponentTypes });
  for (const f of pre.findings) console.log(`  [${f.sev}] ${f.rule}: ${f.detail}`);
  if (pre.findings.length) console.log(`✗ 源级断言 ${pre.findings.length} 项（见上，逐条修复后再试）`);
  stage = '源码及功能单元写前门禁';
  await validateCandidateSource({baselineSource,candidateSource:compiled.source,plan,
    componentTypes:transactionComponentTypes,pinOwners:transactionPinOwners,
    repair:process.env.EASYEDA_REPAIR_STAGE==='1',sourceAudit:pre});

  stage = '候选写前全量裁判（twin + token + delivery）';
  const afterTokenEvidence = plan?.tokenEvidenceAfter ?? tokenEvidence;
  const preflight = await runCandidatePreflight({
    candidateSource: compiled.source, baselineSource, plan, baselineReport, gateBaselineReport, tokenEvidence: afterTokenEvidence,
    componentTypes:transactionComponentTypes,pinOwners:transactionPinOwners,
		onCandidateModel:(model, evidence)=>writeCandidatePreview({artifactDir,model,...evidence}),
  });
  writeFileSync(path.join(artifactDir,'last-offline-candidate.txt'),compiled.source);
  writeFileSync(path.join(artifactDir,'last-offline-preflight.json'),JSON.stringify(preflight,null,2));
  if(args.includes('--delta'))console.log(JSON.stringify({prewritePass:preflight.pass,
    ...candidateDelta(gateBaselineReport,preflight),fullReport:path.join(artifactDir,'last-offline-preflight.json')}));
  else for (const line of formatActionableQueue(preflight)) console.log(line);
  trackRules(preflight);
  const gate = preflight.prewriteGate;
  if (!preflight.pass) {
    trackOutcome('blocked');
    console.log(`✗ 写前门禁未过 (${Date.now() - t0}ms)：${gate?.problems?.join('; ')}`);
    process.exit(1);
  }
  console.log(`✓ 写前门禁全绿 (${Date.now() - t0}ms)——候选可提交（回执失效时先刷新 wf lint）：wf ${writeCommand} ${path.resolve(transformPath)}`);
} catch (e) {
  fail(e.message);
}
