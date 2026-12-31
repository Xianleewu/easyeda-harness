import {startTracking,trackDocument,trackOutcome,trackRollback,trackFailure} from './engine/efficiency.mjs';
import {withEditorWorkflow} from './engine/editor_mcp.mjs';
import {waitForSchematic} from './engine/editor_checks.mjs';
// Source-only transaction; invoke through wf.mjs so artifacts stay outside the repository.
import {verifyPinCaptionReadback} from './engine/source_pin_captions.mjs';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { executeCode } from './engine/bridge_client.mjs';
import { assertSource } from './assert_source.mjs';
import { evaluateSourceAudit } from './engine/drc_result.mjs';
import { readRecords, checkSourceIdentity, compileSourcePlan, verifyPersistedSource, planRollbackResidueCleanup, auditRepairScope, stableSourceContent } from './engine/source_transaction.mjs';
import { runLiveJudge } from './engine/commercial_judge.mjs';
import { evaluateDeliveryGate, loadDeliveryEvidence, summarizeCommitVerification } from './engine/delivery_gate.mjs';
import { formatActionableQueue } from './engine/actionable_report.mjs';
import { loadAndVerifyWorkflowReceipt } from './engine/workflow_receipt.mjs';
import { runCandidatePreflight } from './engine/candidate_preflight.mjs';
import { validateCandidateSource } from './engine/candidate_source_gate.mjs';
import { persistSuccessfulTokenEvidence } from './engine/api_transaction.mjs';
import {reopenSavedSource,writeOnceThenReload,readAcrossReconnect} from './engine/reload_binding.mjs';
import {publishRollbackReadback} from './engine/rollback_checkpoint.mjs';

async function main() {
  if (!process.argv[2]) throw new Error('用法: node wf.mjs commit <transform.mjs>');
  const transform = (await import(pathToFileURL(path.resolve(process.argv[2])).href)).default;
  if (typeof transform !== 'function') throw new Error('变换必须导出函数');
  const { result: initial } = await executeCode('return await eda.dmt_SelectControl.getCurrentDocumentInfo();', {timeoutMs:15000});
  if (!initial?.uuid || initial.documentType !== 1 ||
      (process.env.EASYEDA_DOCUMENT_UUID && process.env.EASYEDA_DOCUMENT_UUID !== initial.uuid))
    throw new Error('当前文档与指定原理图身份不一致');
  trackDocument(initial);
  const uuid = initial.uuid;
  const phase=name=>writeFileSync('last-source-phase.json',JSON.stringify({phase:name,document:initial,time:new Date().toISOString()},null,2));
  const tokenEvidence = loadDeliveryEvidence(process.env.EASYEDA_TOKEN_EVIDENCE);
  let windowId = process.env.EASYEDA_WINDOW_ID || '';
  let readBinding=null;
  const guard = `const d=await eda.dmt_SelectControl.getCurrentDocumentInfo(); if(d?.uuid!==${JSON.stringify(uuid)}||d.documentType!==1) throw new Error('Document identity changed');`;
  const guarded = async (code, timeoutMs=25000) => {
    const { result } = await executeCode(`{${guard}} const value=await(async()=>{${code}})(); {${guard}} return value;`, {windowId,timeoutMs,writeContext:'source-transaction'});
    return result;
  };
  const guardedRead=async(code,timeoutMs=25000)=>{
    if(!readBinding)return guarded(code,timeoutMs);
    const result=await readAcrossReconnect({windowId,...readBinding,read:async id=>{
      windowId=id;process.env.EASYEDA_WINDOW_ID=id;return guarded(code,timeoutMs);}});
    windowId=result.windowId;process.env.EASYEDA_WINDOW_ID=windowId;return result.value;
  };
  const judgeRead=async options=>{
    const result=await readAcrossReconnect({windowId,...readBinding,read:id=>runLiveJudge({...options,windowId:id,readBinding})});
    windowId=result.windowId;process.env.EASYEDA_WINDOW_ID=windowId;return result.value;
  };
  const snapshot = async () => {
    const result = await guardedRead(`const source=await eda.sys_FileManager.getDocumentSource(); const components=await eda.sch_PrimitiveComponent.getAll(); const owners=[]; for(const c of components){if(c.componentType==='sheet')continue; const pins=await c.getAllPins(); if(!Array.isArray(pins))throw new Error('Cannot verify pin ownership'); for(const p of pins)owners.push([p.primitiveId,c.primitiveId]);} return {source,inventory:JSON.stringify({types:components.map(c=>[c.primitiveId,c.componentType]),owners})};`,40000);
    checkSourceIdentity(result?.source, uuid);
    const {types,owners}=JSON.parse(result.inventory);
    if (!Array.isArray(types)) throw new Error('无法核验组件类型');
    return { source: result.source, componentTypes: Object.fromEntries(types), pinOwners:Object.fromEntries(owners) };
  };
  const before = await snapshot();
  readBinding={document:initial,expectedSource:before.source};
  loadAndVerifyWorkflowReceipt({receiptPath:process.env.EASYEDA_PREFLIGHT_RECEIPT,
    contextPath:process.env.EASYEDA_WORKFLOW_CONTEXT,tokenEvidencePath:process.env.EASYEDA_TOKEN_EVIDENCE,
    repo:process.env.EASYEDA_RULE_REPO || path.dirname(new URL(import.meta.url).pathname),documentUuid:uuid,source:before.source});
  const plan = await transform(readRecords(before.source));
  const rebuild = plan.fullRebuild === true;
  const beforeTokenEvidence = plan.tokenEvidenceBefore ?? tokenEvidence;
  const afterTokenEvidence = plan.tokenEvidenceAfter ?? tokenEvidence;
  const transactionPinOwners = {...before.pinOwners,...(plan.pinOwners??{})};
  const transactionComponentTypes = {...before.componentTypes,...(plan.componentTypes??{})};
  const compiled = compileSourcePlan(before.source, plan, {
    pinOwners:transactionPinOwners,
    strictPrimitiveIds:true,
    componentTypes:transactionComponentTypes,
    allowSheetEdit:plan.allowSheetEdit === true,
  });
  checkSourceIdentity(compiled.source, uuid);
  const pre = assertSource(compiled.source, {componentTypes:transactionComponentTypes});
  const repair = process.env.EASYEDA_REPAIR_STAGE === '1';
  const sourceGate=await validateCandidateSource({baselineSource:before.source,candidateSource:compiled.source,plan,
    componentTypes:transactionComponentTypes,pinOwners:transactionPinOwners,repair,sourceAudit:pre});
  const stagePre=sourceGate.stagePreflight?.source??null;
  if(sourceGate.stagePreflight)writeFileSync('repair-stage-preflight.json',JSON.stringify(sourceGate.stagePreflight,null,2));
  const stamp = new Date().toISOString().replace(/[:.]/g,'-');
  writeFileSync(`candidate_${stamp}.txt`, compiled.source);
  writeFileSync(`candidate_${stamp}.json`, JSON.stringify({document:initial,note:plan.note,pre,
    removed:compiled.removed,edited:compiled.edited,added:compiled.added},null,2));
  const beforeGateDir = path.resolve(`gate_before_${stamp}`);
  mkdirSync(beforeGateDir,{recursive:true});
  const beforeGate = await judgeRead({...beforeTokenEvidence,phase:'before',outDir:beforeGateDir,captureCanvas:false});
  writeFileSync('last-gate-before.json',JSON.stringify(beforeGate,null,2));
  const candidatePreflight = await runCandidatePreflight({candidateSource:compiled.source,baselineSource:before.source,plan,baselineReport:beforeGate,
    tokenEvidence:afterTokenEvidence,componentTypes:transactionComponentTypes,pinOwners:transactionPinOwners});
  writeFileSync(`candidate-preflight_${stamp}.json`,JSON.stringify(candidatePreflight,null,2));
  writeFileSync('last-candidate-preflight.json',JSON.stringify(candidatePreflight,null,2));
  if (!candidatePreflight.pass) {
    for (const line of formatActionableQueue(candidatePreflight)) console.error(line);
    throw new Error(`候选写前完整裁判失败: ${candidatePreflight.prewriteGate.problems.join('; ')}`);
  }
  writeFileSync(`archive_src_${stamp}.txt`, before.source);
  console.log(`变换 ${plan.note || ''}: 删 ${compiled.removed.length} 改 ${compiled.edited.length} 新增 ${compiled.added.length}`);
  phase('write-and-save');
  const reloadBinding=await writeOnceThenReload({windowId,document:initial,expectedSource:compiled.source,onPhase:phase,
    write:()=>guarded(`const current=await eda.sys_FileManager.getDocumentSource(); const stable=${stableSourceContent.toString()}; if(stable(current)!==${JSON.stringify(stableSourceContent(before.source))}) throw new Error('Source changed since snapshot'); {${guard}} if(await eda.sys_FileManager.setDocumentSource(${JSON.stringify(compiled.source)})!==true) throw new Error('setDocumentSource failed'); {${guard}} const saved=await eda.sch_Document.save(); if(saved!==true&&!${rebuild}) throw new Error('save failed'); return {saved};`,40000)});
  // Wait for the editor before closing, then prove persistence by reopening.
  windowId=reloadBinding.windowId;process.env.EASYEDA_WINDOW_ID=windowId;
  readBinding={document:initial,expectedSource:compiled.source};
  writeFileSync('last-reload-binding.json',JSON.stringify(reloadBinding,null,2));
  const restoreBefore = async reason => {
    trackRollback(false);
    await guarded(`if(await eda.sys_FileManager.setDocumentSource(${JSON.stringify(before.source)})!==true) throw new Error('rollback setDocumentSource failed'); if(await eda.sch_Document.save()!==true) throw new Error('rollback save failed'); return true;`,40000);
    await waitForSchematic(uuid,{windowId,afterSave:true});
    const rollbackTab = await guarded('return (await eda.dmt_SelectControl.getCurrentDocumentInfo()).tabId;',15000);
    if (!rollbackTab) throw new Error(`提交失败且回滚时没有有效标签: ${reason}`);
    if ((await executeCode(`{${guard}} return await eda.dmt_EditorControl.closeDocument(${JSON.stringify(rollbackTab)});`,{timeoutMs:15000})).result!==true)
      throw new Error(`提交失败且回滚关闭文档失败: ${reason}`);
    const rollbackBinding=await reopenSavedSource({windowId,document:initial,expectedSource:before.source});
    windowId=rollbackBinding.windowId;process.env.EASYEDA_WINDOW_ID=windowId;
    readBinding={document:initial,expectedSource:before.source};
    let restored = await snapshot();
    let verification = verifyPersistedSource(before.source,restored.source,uuid),cleanup=null;
    if(!verification.pass){
      const cleanupPlan=planRollbackResidueCleanup(before.source,restored.source,uuid);
      if(cleanupPlan.pass&&cleanupPlan.drop.size){
        const cleaned=compileSourcePlan(restored.source,cleanupPlan,{pinOwners:restored.pinOwners,componentTypes:restored.componentTypes});
        await guarded(`const current=await eda.sys_FileManager.getDocumentSource(); const stable=${stableSourceContent.toString()}; if(stable(current)!==${JSON.stringify(stableSourceContent(restored.source))}) throw new Error('Rollback residue source changed'); if(await eda.sys_FileManager.setDocumentSource(${JSON.stringify(cleaned.source)})!==true) throw new Error('rollback residue cleanup failed'); if(await eda.sch_Document.save()!==true) throw new Error('rollback residue save failed'); return true;`,40000);
        await waitForSchematic(uuid,{windowId,afterSave:true});
        const cleanupTab=await guarded('return (await eda.dmt_SelectControl.getCurrentDocumentInfo()).tabId;',15000);
        if(!cleanupTab||(await executeCode(`{${guard}} return await eda.dmt_EditorControl.closeDocument(${JSON.stringify(cleanupTab)});`,{timeoutMs:15000})).result!==true)
          throw new Error(`提交失败且回滚残留清理无法关闭文档: ${reason}`);
        const cleanupOpened=await executeCode(`return await eda.dmt_EditorControl.openDocument(${JSON.stringify(uuid)});`,{timeoutMs:20000});
        if(typeof cleanupOpened.result!=='string'||!cleanupOpened.result)throw new Error(`提交失败且回滚残留清理无法重开文档: ${reason}`);
        restored=await snapshot();verification=verifyPersistedSource(before.source,restored.source,uuid);
        cleanup={removed:[...cleanupPlan.drop],verification};
      }
    }
    writeFileSync('last-rollback-verification.json',JSON.stringify({reason,verification,cleanup},null,2));
    trackRollback(verification.pass);
    if (!verification.pass) throw new Error(`提交失败且自动回滚复读不一致: ${reason}`);
    publishRollbackReadback({expectedSource:before.source,restoredSource:restored.source,documentUuid:uuid,
      binding:{...rollbackBinding,windowId},artifactDir:process.cwd(),receiptPath:process.env.EASYEDA_PREFLIGHT_RECEIPT});
    throw new Error(`${reason}；已自动回滚并复读确认`);
  };
  try {
    phase('verify-reloaded-document');
    const after = await snapshot();
    writeFileSync('last_commit_after.txt', after.source);
    const persistence = verifyPersistedSource(compiled.source, after.source, uuid);
    if (!persistence.pass) throw new Error(`保存重开后有 ${persistence.findings.length} 项与候选不符`);
    readBinding={document:initial,expectedSource:after.source};
    const post = assertSource(after.source, {componentTypes:after.componentTypes});
    const stagePost = repair ? assertSource(auditRepairScope(before.source,after.source,plan.stage.roots,{...transactionPinOwners,...after.pinOwners}).scopedSource,{componentTypes:after.componentTypes}) : null;
    const drcEvidence = rebuild ? { invoked:false, verified:false, mode:'full-rebuild-pending-lint' }
      : await guardedRead(`const lines=()=>((document.body&&document.body.innerText)||'').split('\\n').filter(x=>/完成设计规则检查|design rule check/i.test(x)); let changed=false; const observer=new MutationObserver(()=>{changed=true}); observer.observe(document.body,{childList:true,subtree:true,characterData:true}); const raw=await eda.sch_Drc.check(true,true,true); let now=lines(); for(let i=0;i<20&&!now.length;i++){await new Promise(r=>setTimeout(r,100));now=lines();} observer.disconnect(); return {raw,completion:now.at(-1)||'',fresh:changed&&now.length>0,invoked:true};`,40000);
    const rawDrc = drcEvidence.raw;
    const audit = rebuild ? { sourcePass:post.findings.length===0, drc:{verified:false,counts:null}, findings:post.findings }
      : evaluateSourceAudit(post, rawDrc, drcEvidence);
    const afterGateDir = path.resolve(`gate_after_${stamp}`);
    mkdirSync(afterGateDir,{recursive:true});
    const afterGate = rebuild ? { rebuild:true, coverage:{complete:false}, tier1:null, tier2:[], shots:[], conform:false, deviationCount:null, drc:{evidence:{verified:false}} }
      : await judgeRead({...afterTokenEvidence,phase:'after',outDir:afterGateDir,captureCanvas:!repair});
    const deliveryGate = rebuild ? { pass:true, accepted:false, problems:[], rebuild:true }
      : evaluateDeliveryGate(afterGate,{before:beforeGate,repair});
    const verification = rebuild ? { pass:persistence.pass&&post.findings.length===0, sourcePass:post.findings.length===0, deliveryVerified:false, rebuild:true, currentPageDrc:{verified:false,pass:false,counts:null,source:'pending-fresh-lint'}, projectDrc:null }
      : summarizeCommitVerification({persistence,sourceAudit:audit,afterReport:afterGate,deliveryGate,repair,stagePost});
    writeFileSync('last-commit-verification.json',JSON.stringify({document:initial,persistence,source:post,stagePre,stagePost,rawDrc,drcEvidence,
      ...audit,...verification,drc:verification.currentPageDrc,beforeGate,afterGate,deliveryGate},null,2));
    if(plan.add?.some(r=>r.head.type==='ATTR'&&r.atom.key==='Pin Number'))
      verifyPinCaptionReadback(plan,JSON.parse(readFileSync(afterGate.geometryArtifact,'utf8')));
    if (repair && stagePost.findings.length) throw new Error('修复模块源级检查未通过');
    if (!rebuild && !repair && !audit.sourcePass) throw new Error('源级检查未通过');
    // sch_Drc.check returns project-wide totals, including the preserved backup
    // page. runLiveJudge attributes every native diagnostic to a page and fails
    // closed if that attribution is incomplete, so the active-page tier is the
    // correct transaction gate here.
    if (!rebuild && !repair && afterGate.tier1?.conform !== true) throw new Error('当前页原生 DRC 未通过');
    if (!rebuild && repair && !audit.drc.verified) throw new Error('原生 DRC 返回不完整或未识别');
    if (!rebuild && !deliveryGate.pass) {
      for (const line of formatActionableQueue(afterGate)) console.error(line);
      throw new Error(`商业化硬门禁失败: ${deliveryGate.problems.join('; ')}`);
    }
    if (!rebuild && plan.tokenEvidenceAfter)
      persistSuccessfulTokenEvidence(process.env.EASYEDA_TOKEN_EVIDENCE,afterTokenEvidence,{gate:deliveryGate});
    trackOutcome('persisted');
    if (rebuild) console.log('整页重建初始化已持久化并复读确认；尚未进行商业化验收，请先重新运行 wf lint。');
    else if (deliveryGate.accepted) console.log('持久化、源级断言、完整 token、原生 DRC 与新画布证据全部通过。');
    else console.log(`修复棘轮通过: 偏离 ${deliveryGate.beforeDeviationCount} → ${deliveryGate.afterDeviationCount}；当前页仍未验收。`);
  } catch (error) {
    await restoreBefore(error.message);
  }
}
startTracking('srccommit',[],process.cwd());
await withEditorWorkflow(main).catch(e => { trackFailure(e); console.error('FAIL:',e.message); process.exitCode=1; });
