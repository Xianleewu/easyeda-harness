import {trackOutcome,trackRollback,timed} from './efficiency.mjs';
import {waitForSchematic} from './editor_checks.mjs';
import {mkdirSync,renameSync,unlinkSync,writeFileSync,readFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {executeCode} from './bridge_client.mjs';
import {assertSource} from '../assert_source.mjs';
import {compileSourcePlan,readRecords,stableSourceContent,verifyPersistedSource,checkSourceIdentity} from './source_transaction.mjs';
import {runLiveJudge} from './commercial_judge.mjs';
import {evaluateDeliveryGate,loadDeliveryEvidence} from './delivery_gate.mjs';
import {formatActionableQueue} from './actionable_report.mjs';
import {loadAndVerifyWorkflowReceipt} from './workflow_receipt.mjs';
import {runCandidatePreflight} from './candidate_preflight.mjs';
import {restoreDocument} from './document_restore.mjs';
import {prepareOfflineApiCandidate} from './api_compile.mjs';
import {writeOnceThenReload,readAcrossReconnect} from './reload_binding.mjs';

export function normalizeApiBatches(plan) {
  if (Array.isArray(plan?.apiBatches)) {
    if (!plan.apiBatches.length || plan.apiBatches.length > 32) throw Error('API plan needs 1..32 bounded batches');
    return plan.apiBatches.map((batch,index) => {
      if (!batch || typeof batch.code !== 'string' || !batch.code.trim()) throw Error(`API batch ${index + 1} needs code`);
      return {name:String(batch.name || `batch-${index + 1}`),code:batch.code};
    });
  }
  if (typeof plan?.apiCode === 'string' && plan.apiCode.trim()) return [{name:plan.stage?.name || 'api-stage',code:plan.apiCode}];
  throw Error('API plan requires apiCode or apiBatches');
}

export function persistSuccessfulTokenEvidence(file,evidence,{gate}={}) {
  if(gate?.pass!==true)throw Error('Token evidence may only advance after a successful transaction gate');
  if(!file)throw Error('Token evidence path is required');
  if(!evidence||typeof evidence!=='object'||Array.isArray(evidence))throw Error('Token evidence must be an object');
  const serialized=`${JSON.stringify(evidence,null,2)}\n`;
  const temporary=`${file}.tmp-${process.pid}-${Date.now()}`;
  try{
    writeFileSync(temporary,serialized,{flag:'wx'});
    // Reuse the delivery loader so malformed or incomplete evidence never
    // replaces the document-bound file after a successful live transaction.
    loadDeliveryEvidence(temporary);
    renameSync(temporary,file);
  }catch(error){
    try{unlinkSync(temporary);}catch{}
    throw error;
  }
  return serialized;
}

export async function runApiTransaction(planFile,{outDir,documentUuid,windowId='',repo,receiptPath,contextPath}={}){
  if(!planFile)throw Error('wf api requires a plan module');
  const {default:factory,reviewCopy,workingCopy,reviewBoard,blankSheet,pageOperation,projectLands}=await import(pathToFileURL(path.resolve(planFile)).href);
  if(projectLands){const {applyProjectLands}=await import("./project_lands.mjs");return applyProjectLands(projectLands,{outDir,documentUuid,windowId,repo,receiptPath,contextPath});}
  if(pageOperation){
    if(factory||reviewCopy||workingCopy||reviewBoard||blankSheet)throw Error('Page management requires a standalone plan');
    const {nativePage}=await import('./page_transaction.mjs');
    return nativePage(pageOperation,{outDir,documentUuid,windowId,repo,receiptPath,contextPath});
  }
  if(blankSheet){
    if(factory||reviewCopy||workingCopy||reviewBoard)throw Error('Sheet setup requires a standalone plan');
    const {prepareBlankSheet}=await import('./blank_sheet.mjs');
    return prepareBlankSheet(blankSheet,{outDir,documentUuid,windowId,repo,receiptPath,contextPath});
  }
  if(reviewBoard){
    if(factory||reviewCopy||workingCopy)throw Error('Board review requires a standalone plan');
    const {syncReviewBoard}=await import('./review_board.mjs');
    return syncReviewBoard(reviewBoard,{outDir,documentUuid,windowId,repo,receiptPath,contextPath});
  }
  if(workingCopy){
    if(factory||reviewCopy)throw Error('Working copy requires a standalone plan');
    const {copyOnlineProject}=await import('./working_copy.mjs');
    return copyOnlineProject(workingCopy,{outDir,documentUuid,windowId,repo,receiptPath,contextPath});
  }
  if(reviewCopy){
    const {copyForReview}=await import('./review_copy.mjs');
    return copyForReview(reviewCopy,{outDir,documentUuid,windowId,repo,receiptPath,contextPath});
  }
  if(typeof factory!=='function')throw Error('API plan must export a function');
  mkdirSync(outDir,{recursive:true});
  const cached=JSON.parse(readFileSync(contextPath,'utf8'));
  if(cached.document?.uuid!==documentUuid)throw Error('API context document mismatch');
  let currentSource=readFileSync(cached.artifacts.source,'utf8');
  const runCode=async(code,options={})=>{
    const read=id=>executeCode(code,{...options,windowId:id});
    if(options.writeContext)return executeCode(code,{...options,windowId});
    const bound=await readAcrossReconnect({windowId,document:cached.document,expectedSource:currentSource,read});
    windowId=bound.windowId;return bound.value;
  };
  const initial=(await runCode('return await eda.dmt_SelectControl.getCurrentDocumentInfo();',{timeoutMs:15000})).result;
  if(!initial?.uuid||initial.documentType!==1||initial.uuid!==documentUuid)throw Error('API transaction document mismatch');
  if(!initial.parentProjectUuid)throw Error('API transaction requires parent project identity');
  const guard=`const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();if(d?.uuid!==${JSON.stringify(documentUuid)}||d.documentType!==1||d.parentProjectUuid!==${JSON.stringify(initial.parentProjectUuid)})throw Error('Document identity changed');`;
  const restoreCode=`await (${restoreDocument.toString()})(eda,${JSON.stringify(initial)})`;
  const ensureOriginalActive=async()=>(await runCode(`return ${restoreCode};`,{timeoutMs:15000})).result;
  const read=async()=>{
    const r=(await runCode(`${guard}const source=await eda.sys_FileManager.getDocumentSource();const cs=await eda.sch_PrimitiveComponent.getAll();const owners=[];for(const c of cs){const ps=await c.getAllPins();for(const p of ps||[])owners.push([p.primitiveId,c.primitiveId]);}return {source,inventory:JSON.stringify({types:cs.map(c=>[c.primitiveId,c.componentType]),owners})};`,{timeoutMs:40000})).result;
    const {types,owners}=JSON.parse(r.inventory);checkSourceIdentity(r.source,documentUuid);currentSource=r.source;return{source:r.source,componentTypes:Object.fromEntries(types),pinOwners:Object.fromEntries(owners)};
  };
  const before=await read();
  loadAndVerifyWorkflowReceipt({receiptPath,contextPath,tokenEvidencePath:process.env.EASYEDA_TOKEN_EVIDENCE,
    repo,documentUuid,source:before.source});
  const plan=await factory(readRecords(before.source));
  if(!plan?.stage?.name||typeof plan.validateStaged!=='function'||typeof plan.transformStaged!=='function')
    throw Error('API plan requires stage.name, validateStaged, and transformStaged');
  const apiBatches=normalizeApiBatches(plan);
  const evidence=loadDeliveryEvidence(process.env.EASYEDA_TOKEN_EVIDENCE);
  const beforeEvidence=plan.tokenEvidenceBefore??evidence;
  const beforeSourceAudit=assertSource(before.source,{componentTypes:before.componentTypes});
  const stamp=new Date().toISOString().replace(/[:.]/g,'-'),prefix=path.join(outDir,`api_${stamp}`);
  const judge=async(phase,evidence)=>{
    const outDir=prefix+'_'+phase;
    const bound=await readAcrossReconnect({windowId,document:initial,expectedSource:currentSource,
      read:id=>runLiveJudge({...evidence,phase,windowId:id,outDir,captureCanvas:false,readBinding:{document:initial,expectedSource:currentSource}})});
    windowId=bound.windowId;return bound.value;
  };
  const beforeGate=await judge('before',beforeEvidence);
  if(typeof plan.simulateStaged==='function'){
    const offline=await prepareOfflineApiCandidate(plan,{baselineSource:before.source,baselineReport:beforeGate,
      componentTypes:before.componentTypes,pinOwners:before.pinOwners});
    const candidate=compileSourcePlan(offline.baselineSource,offline.plan,{componentTypes:offline.componentTypes,pinOwners:offline.pinOwners,strictPrimitiveIds:true});
    const checked=await runCandidatePreflight({candidateSource:candidate.source,baselineSource:offline.baselineSource,plan:offline.plan,
      baselineReport:offline.baselineReport,gateBaselineReport:beforeGate,tokenEvidence:offline.plan.tokenEvidenceAfter??evidence,
      componentTypes:offline.componentTypes,pinOwners:offline.pinOwners});
    writeFileSync(`${prefix}_offline-preflight.json`,JSON.stringify(checked,null,2));
    if(!checked.pass)throw Error(`Offline API candidate failed before staging: ${checked.prewriteGate.problems.join('; ')}`);
  }
  writeFileSync(`${prefix}_before.txt`,before.source);
  const reload=async()=>{
    const tab=(await runCode(`${guard}return (await eda.dmt_SelectControl.getCurrentDocumentInfo()).tabId;`,{timeoutMs:15000})).result;
    if(!tab)throw Error('missing tab before reload');
    if((await runCode(`${guard}return await eda.dmt_EditorControl.closeDocument(${JSON.stringify(tab)});`,{timeoutMs:15000})).result!==true)throw Error('close failed');
    if(!(await runCode(`return await eda.dmt_EditorControl.openDocument(${JSON.stringify(documentUuid)});`,{timeoutMs:20000})).result)throw Error('open failed');
  };
  const restore=async reason=>{
    let restored,v;
    for(let attempt=1;attempt<=2;attempt++){
      await ensureOriginalActive();
      await runCode(`${guard}if(await eda.sys_FileManager.setDocumentSource(${JSON.stringify(before.source)})!==true)throw Error('rollback source failed');if(await eda.sch_Document.save()!==true)throw Error('rollback save failed');return true;`,{timeoutMs:45000,writeContext:'rollback-transaction'});
      await waitForSchematic(documentUuid,{afterSave:true});await reload();restored=await read();v=verifyPersistedSource(before.source,restored.source,documentUuid);
      // Reading component objects can trigger delayed importer normalization
      // (notably automatic designators). A single immediate readback can pass
      // just before that mutation lands, so require a second stable read.
      if(v.pass){await new Promise(r=>setTimeout(r,1500));restored=await read();v=verifyPersistedSource(before.source,restored.source,documentUuid);}
      if(v.pass)break;
    }
    writeFileSync(`${prefix}_rollback.json`,JSON.stringify({reason,verification:v},null,2));
    trackRollback(v.pass);
    if(!v.pass)throw Error(`API transaction failed and rollback readback differs: ${reason}`);
    throw Error(`${reason}; rolled back and verified`);
  };
  const apiBatchResults=[];
  try{
    for(let index=0;index<apiBatches.length;index++){
      const batch=apiBatches[index];
      const value=(await timed('apiBatch',()=>runCode(`${guard}const originalTab=d.tabId;const value=await(async()=>{${batch.code}})();${restoreCode};if(await eda.sch_Document.save()!==true)throw Error('API batch save failed');return value;`,{timeoutMs:20000,writeContext:'api-transaction'}))).result;
      apiBatchResults.push({name:batch.name,value});
      const checkpoint=(await runCode(`${guard}return await eda.sys_FileManager.getDocumentSource();`,{timeoutMs:15000})).result;
      checkSourceIdentity(checkpoint,documentUuid);
      currentSource=checkpoint;
      writeFileSync(`${prefix}_stage-${String(index+1).padStart(2,'0')}.txt`,checkpoint);
      if(typeof plan.validateBatch==='function'){
        const batchEvidence=await plan.validateBatch(checkpoint,value,index,apiBatchResults);
        writeFileSync(`${prefix}_stage-${String(index+1).padStart(2,'0')}.json`,JSON.stringify(batchEvidence,null,2));
        if(batchEvidence?.pass!==true)throw Error(`API batch ${index+1} semantics failed: ${JSON.stringify(batchEvidence?.errors||[])}`);
      }
    }
    const apiResult=typeof plan.combineApiResults==='function'
      ? await plan.combineApiResults(apiBatchResults)
      : apiBatches.length===1 ? apiBatchResults[0].value : apiBatchResults;
    writeFileSync(`${prefix}_api-result.json`,JSON.stringify(apiResult,null,2));
    await ensureOriginalActive();
    await new Promise(r=>setTimeout(r,1500));
    if(plan.reloadNativeFlags===true){
      const beforeReload=await read();
      const check=await plan.validateStaged(beforeReload.source,apiResult);
      if(!check.pass)throw Error('Unverified API flags before reload: '+JSON.stringify(check.errors));
      writeFileSync(`${prefix}_native-before-reload.txt`,beforeReload.source);
      await reload();
    }
    const staged=await read();writeFileSync(`${prefix}_staged.txt`,staged.source);
    const stageEvidence=await plan.validateStaged(staged.source,apiResult);writeFileSync(`${prefix}_stage-evidence.json`,JSON.stringify(stageEvidence,null,2));
    if(stageEvidence?.pass!==true)throw Error(`API staged semantics failed: ${JSON.stringify(stageEvidence?.errors||[])}`);
    const sourcePlan=await plan.transformStaged(readRecords(staged.source),apiResult);
    const transactionPinOwners={...staged.pinOwners,...(sourcePlan.pinOwners||{})};
    const transactionComponentTypes={...staged.componentTypes,...(sourcePlan.componentTypes||{})};
    const compiled=compileSourcePlan(staged.source,sourcePlan,{pinOwners:transactionPinOwners,
      componentTypes:transactionComponentTypes,strictPrimitiveIds:true});
    const candidateAudit=assertSource(compiled.source,{componentTypes:transactionComponentTypes});
    if(candidateAudit.hard>beforeSourceAudit.hard)throw Error(`source hard findings regressed ${beforeSourceAudit.hard} -> ${candidateAudit.hard}`);
		const afterEvidence=sourcePlan.tokenEvidenceAfter??plan.tokenEvidenceAfter??evidence;
		const stagedGate=await judge('staged',beforeEvidence);
		const candidatePreflight=await runCandidatePreflight({candidateSource:compiled.source,baselineSource:staged.source,plan:sourcePlan,
			baselineReport:stagedGate,gateBaselineReport:beforeGate,tokenEvidence:afterEvidence,componentTypes:transactionComponentTypes,pinOwners:transactionPinOwners});
		writeFileSync(`${prefix}_candidate-preflight.json`,JSON.stringify(candidatePreflight,null,2));
		if(!candidatePreflight.pass)throw Error(`API candidate preflight failed: ${candidatePreflight.prewriteGate.problems.join('; ')}`);
    writeFileSync(`${prefix}_candidate.txt`,compiled.source);
    const binding=await writeOnceThenReload({windowId,document:initial,expectedSource:compiled.source,
      write:()=>runCode(`${guard}const stable=${stableSourceContent.toString()};const current=await eda.sys_FileManager.getDocumentSource();if(stable(current)!==${JSON.stringify(stableSourceContent(staged.source))})throw Error('staged source changed');if(await eda.sys_FileManager.setDocumentSource(${JSON.stringify(compiled.source)})!==true)throw Error('candidate source failed');if(await eda.sch_Document.save()!==true)throw Error('candidate save failed');return true;`,{timeoutMs:45000,writeContext:'api-transaction'})});
    windowId=binding.windowId;
    currentSource=compiled.source;
    const after=await read(),persistence=verifyPersistedSource(compiled.source,after.source,documentUuid),afterAudit=assertSource(after.source,{componentTypes:after.componentTypes});
    writeFileSync(`${prefix}_readback.json`,JSON.stringify({persistence,afterAudit},null,2));
    writeFileSync(`${prefix}_readback.txt`,after.source);
    if(!persistence.pass)throw Error(`persisted candidate differs in ${persistence.findings.length} records`);
    if(afterAudit.hard>beforeSourceAudit.hard)throw Error(`persisted hard findings regressed ${beforeSourceAudit.hard} -> ${afterAudit.hard}`);
    const afterGate=await judge('after',afterEvidence);
    const gate=evaluateDeliveryGate(afterGate,{before:beforeGate,repair:true});
		const report={document:initial,windowId,note:plan.note,stage:plan.stage,apiResult,stageEvidence,beforeSourceAudit,candidateAudit,candidatePreflight,afterAudit,persistence,beforeGate,afterGate,gate};
    writeFileSync(`${prefix}_report.json`,JSON.stringify(report,null,2));writeFileSync(path.join(outDir,'last-api-transaction.json'),JSON.stringify(report,null,2));writeFileSync(path.join(outDir,'last_commit_after.txt'),after.source);
    if(!gate.pass){for(const line of formatActionableQueue(afterGate))console.error(line);throw Error(`API transaction ratchet failed: ${gate.problems.join('; ')}`);}
    if(sourcePlan.tokenEvidenceAfter??plan.tokenEvidenceAfter)
      persistSuccessfulTokenEvidence(process.env.EASYEDA_TOKEN_EVIDENCE,afterEvidence,{gate});
    console.log(`API transaction passed: ${plan.stage.name}; deviations ${gate.beforeDeviationCount} -> ${gate.afterDeviationCount}`);
    trackOutcome('persisted');
    return report;
  }catch(e){
    trackRollback(false);
    if(e.rejectedReadbacks?.length)writeFileSync(`${prefix}_rejected.json`,JSON.stringify(e.rejectedReadbacks));
    let apiRollback={attempted:0,results:[],error:''};
    try{
      const declared=typeof plan.rollbackApiBatches==='function'
        ? await plan.rollbackApiBatches(apiBatchResults) : plan.rollbackApiBatches;
      if(declared!==undefined){
        const batches=normalizeApiBatches({apiBatches:declared});
        apiRollback.attempted=batches.length;
        for(const batch of batches){
          await ensureOriginalActive();
          const value=(await runCode(`${guard}return await(async()=>{${batch.code}})();`,{timeoutMs:20000,writeContext:'api-transaction'})).result;
          apiRollback.results.push({name:batch.name,value});
        }
      }
    }catch(rollbackError){apiRollback.error=rollbackError.message;}
    const reason=apiRollback.error?`${e.message}; API rollback failed: ${apiRollback.error}`:e.message;
    const failure={time:new Date().toISOString(),document:initial,windowId,stage:plan.stage,note:plan.note||'',reason,apiRollback,artifactPrefix:prefix};
    writeFileSync(`${prefix}_failure.json`,JSON.stringify(failure,null,2));
    writeFileSync(path.join(outDir,'last-api-failure.json'),JSON.stringify(failure,null,2));
    if(apiRollback.attempted>0&&!apiRollback.error){
      await waitForSchematic(documentUuid,{afterSave:true});
      await ensureOriginalActive();await reload();
      let reconciled=await read(),verification=verifyPersistedSource(before.source,reconciled.source,documentUuid);
      if(verification.pass){
        await new Promise(r=>setTimeout(r,1500));
        reconciled=await read();verification=verifyPersistedSource(before.source,reconciled.source,documentUuid);
      }
      writeFileSync(`${prefix}_rollback.json`,JSON.stringify({reason,verification,mode:'declared-api-rollback'},null,2));
      trackRollback(verification.pass);
      if(verification.pass)throw Error(`${reason}; declared API rollback reloaded and verified`);
    }
    await restore(reason);
  }
}
