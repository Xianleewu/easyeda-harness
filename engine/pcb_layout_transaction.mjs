import {railIssues} from './pcb_solid_rail.mjs';
import {applySolids,compareSolids,checkSolidProgress} from './pcb_solid_transaction.mjs';
import {routeLines} from './pcb_route_limits.mjs';
import {applyMountingGroup} from './pcb_mounting_transaction.mjs';
import {applyLegends,applyPadLegends} from './pcb_legends.mjs';
import {applyModel} from './pcb_model.mjs';
import {applyCopperProfile} from './pcb_copper_profile.mjs';
import {applySignalSetup,setupDelta,verifySignalSetup} from './pcb_signal_setup.mjs';
import {projectedEditorOrder} from './pcb_route_edit.mjs';
import {checkNativeFill,validateCopper} from './pcb_copper_compile.mjs';
import {bindPowerEntry,applyCopperGroup,matchCopper,checkPendingTerminals} from './pcb_copper_group.mjs';
import {applyReviewRepour,connectionKeys} from './pcb_review_repour.mjs';
import {bindPlaneFillEnds} from './pcb_plane_tree.mjs';
import {applyPcbGroup} from './pcb_group_placement.mjs';
import {readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {trackRollback,trackDocument,trackRules,trackOutcome} from './efficiency.mjs';
import {executeCode,listEdaWindows} from './bridge_client.mjs';
import {capturePcbSnapshot} from './pcb_live_snapshot.mjs';
import {stableSourceContent,readRecords} from './source_transaction.mjs';
import {equivalentPcbSource,canonicalPcbSource,compilePcbLayout,pcbHash} from './pcb_layout_compile.mjs';
import {judgePcbPlacement} from './pcb_placement_qc.mjs';
import {createWorkflowReceipt,verifyWorkflowReceipt,ruleHashes} from './workflow_receipt.mjs';
import {bindReloadedSource,reloadSavedSource,writeOnceThenReload,readAcrossReconnect} from './reload_binding.mjs';

// Native repour can join adjacent straight tracks when a nearby via moves.
// Prove each new span by consuming its exact, nonoverlapping subsegments.
// No coordinate rounding, net reassignment, or changes to unrelated records.
export function verifyStraightMerges(expected,observed){
 const delta=verifyPcbReadback(expected,observed);
 if(delta.pass)return true;
 const removed=[],added=[];
 for(const d of delta.deviations){
  if(d.type!=='LINE'||!!d.expected===!!d.actual)return false;
  const {startX:x,startY:y,endX:X,endY:Y,...rest}=d.expected||d.actual;
  if(![x,y,X,Y,rest.width].every(Number.isFinite)||rest.width<=0||rest.locked!==false||
     !rest.netName||(x===X)===(y===Y))return false;
  const axis=x===X?'x':'y',u=x===X?y:x,v=x===X?Y:X;
  (d.expected?removed:added).push({key:{rest,axis,at:x===X?x:y},lo:Math.min(u,v),hi:Math.max(u,v)});
 }
 if(!added.length)return false;
 for(const a of added){
  let end=a.lo,n=0;
  while(end<a.hi){
   const i=removed.findIndex(b=>b.lo===end&&isDeepStrictEqual(b.key,a.key));
   if(i<0)return false;
   end=removed.splice(i,1)[0].hi;n++;
  }
  if(end!==a.hi||n<2)return false;
 }
 return !removed.length;
}

// A saved group can reopen without some newly emitted tracks. In that
// case allow only an exact restoration to the archived pre-group state.
export function missingAppendOnly(before,attempt,failed,report,current){
 const diff=verifyPcbReadback(attempt,failed);
 if(diff.pass||!diff.deviations.length||!isDeepStrictEqual(diff,report)||
    !verifyPcbReadback(failed,current).pass)return false;
 const original=new Set(readRecords(before).map(r=>r.head.id));
 if(!diff.deviations.every(d=>d.type==='LINE'&&!original.has(d.id)&&
    d.expected?.locked===false&&d.actual===null))return false;
 const residual=verifyPcbReadback(before,current).deviations.filter(d=>d.type!=='POURED');
 return residual.length>0&&residual.every(d=>['LINE','VIA'].includes(d.type)&&
   d.expected===null&&d.actual?.locked===false);
}

// Lost replies are recovered by navigation and evidence only. Never reimport
// or save a candidate merely because the caller did not receive its reply.
// A native rebuild assigns fresh IDs to generated subpaths. Never discard
// the parent row ID, authored copper, path order, fill mode or coordinates.
export function verifyRebuiltPlane(before,current){
 const projected=source=>{
  const rows=JSON.parse(canonicalPcbSource(source)),ids=new Set();
  for(const {head,atom} of rows)if(head.type==='POURED'){
   if(!atom.pourFill?.length)throw Error('Empty regenerated pour');
   for(const part of atom.pourFill){
    if(!part.path?.length||!part.id||ids.has(part.id))throw Error('Invalid generated pour identity');
    ids.add(part.id);
    delete part.id;
   }
  }
  return rows;
 };
 if(!isDeepStrictEqual(projected(before),projected(current)))throw Error('Restored plane geometry mismatch');
}
export function verifySolidResidue(before,current,plan,delta){
 const rail=plan.completeRail,removed=rail?.reliefs?.map(r=>r.id)??[];
 if(!plan.incremental||plan.kind!=='solidCopper'||!(plan.planePadIds?.length||rail?.padIds?.length)||plan.remove?.length||
    removed.some(id=>!delta.deviations.some(d=>d.id===id&&d.type==='FILL'&&d.actual===null&&d.expected?.locked===false))||
    delta.pass||!isDeepStrictEqual(delta,verifyPcbReadback(before,current))||
    !delta.deviations.every(d=>['FILL','VIA'].includes(d.type)&&(d.expected===null&&d.actual?.locked===false||d.type==='FILL'&&removed.includes(d.id)&&d.actual===null)))
  throw Error('Unexpected solid rollback residue');
 const ids=delta.deviations.filter(d=>d.type==='FILL'&&d.actual).map(d=>d.id);
 for(const [net,x,y] of plan.stitches){
  const hits=delta.deviations.filter(d=>d.type==='VIA'&&d.actual.netName===net&&d.actual.centerX===x&&d.actual.centerY===y);
  if(hits.length!==1||ids.includes(hits[0].id))throw Error('Unmatched rollback via');
  ids.push(hits[0].id);
 }
 compareSolids(before,current,plan,ids,canonicalPcbSource);
}
export async function recoverPcbLayout({repo,outDir,candidatePath,planPath,rollbackPath,execute=executeCode,capture=capturePcbSnapshot,list}){
 const context=JSON.parse(readFileSync(path.join(outDir,'pcb-context.json'),'utf8'));
 let expectedSource=readFileSync(candidatePath,'utf8');
 const document=context.document;
 const header=readRecords(expectedSource).find(r=>r.head.type==='DOCHEAD');
 if(document?.documentType!==3||header?.atom.docType!=='PCB'||header.atom.uuid!==document.uuid)throw Error('PCB recovery candidate identity mismatch');
 const plan=JSON.parse(readFileSync(planPath,'utf8'));
 const appendProof=plan.kind==='copper'&&plan.appendCopper&&!rollbackPath;
 let recorded;
 if(appendProof){
  if(!candidatePath.endsWith('-candidate.txt')||path.resolve(path.dirname(candidatePath))!==path.resolve(outDir))
   throw Error('Missing copper append source');
  const before=readFileSync(candidatePath.replace(/-candidate\.txt$/,'-before.txt'),'utf8');
  const initial=JSON.parse(readFileSync(context.artifacts.snapshot,'utf8'));
  if(!verifyPcbReadback(before,readFileSync(context.artifacts.source,'utf8')).pass)throw Error('Stale copper append baseline');
  recorded=compilePcbLayout({source:before,snapshot:initial,plan});
  if(!recorded.report.deterministicPass||recorded.report.deviationCount>=recorded.baselineReport.deviationCount)
   throw Error('Unverified append repair');
  matchCopper(recorded.source,expectedSource);
  const current=await readPcbSourceEvidence({windowId:context.windowId,document,execute,list});
  if(!verifyStraightMerges(expectedSource,current.source))throw Error('Unverified copper merge');
  recorded.originalCandidate=expectedSource;
  expectedSource=current.source;
 }
 if(plan.kind==='signalSetup'){
  if(!/-before.txt$/.test(plan.beforeFile)||path.basename(plan.beforeFile)!==plan.beforeFile)throw Error('Missing original setup evidence');
  const before=readFileSync(path.join(outDir,plan.beforeFile),'utf8');
  verifySignalSetup(before,expectedSource,plan,JSON.parse(readFileSync(context.artifacts.snapshot,'utf8')),canonicalPcbSource);
 }
 let reload={expectedSource};
 if(plan.kind==='solidCopper'&&(plan.planePadIds||plan.completeRail)&&!rollbackPath){
  const current=await readPcbSourceEvidence({windowId:context.windowId,document,execute,list});
  verifyRebuiltPlane(expectedSource,current.source);
  expectedSource=current.source;
  reload={expectedSource};
 }
 const appendRollback=rollbackPath&&plan.kind==='copper'&&plan.appendCopper;
 if(rollbackPath){
  const current=readFileSync(context.artifacts.source,'utf8');
  const delta=verifyPcbReadback(expectedSource,current);
  if(delta.pass||!isDeepStrictEqual(delta,JSON.parse(readFileSync(rollbackPath,'utf8')))||
     !delta.deviations.every(d=>appendRollback?['LINE','VIA'].includes(d.type)&&d.expected===null&&d.actual?.locked===false:
       d.type==='LINE'||d.type==='ATTR'&&d.actual?.zIndex===-1&&isDeepStrictEqual({...d.actual,zIndex:d.expected?.zIndex},d.expected)))
   throw Error('Rollback source differs from failed group evidence');
  if(appendRollback){
   if(!candidatePath.endsWith('-before.txt')||path.resolve(path.dirname(candidatePath))!==path.resolve(outDir))
    throw Error('Missing pre-append source');
   matchCopper(readFileSync(candidatePath.replace(/-before\.txt$/,'-candidate.txt'),'utf8'),current);
  }
  reload={expectedSource:current,reopenedSource:expectedSource};
 }
 let binding,phase;
 try{
  binding=await reloadSavedSource({windowId:context.windowId,document,...reload,execute,onPhase:p=>{phase=p;},...(list?{list}:{})});
 }catch(error){
  if(!recorded||phase!=='reopen-bound-document'||!String(error.message).startsWith('Reload binding requires one exact'))throw error;
  const observed=await readPcbSourceEvidence({windowId:context.windowId,document,execute,list});
  if(verifyPcbReadback(expectedSource,observed.source).pass||
      !verifyStraightMerges(recorded.originalCandidate,observed.source))throw error;
  expectedSource=observed.source;
  binding=await bindReloadedSource({windowId:observed.windowId,document,expectedSource,execute,...(list?{list}:{})});
 }
 const snapshotPath=path.join(outDir,'pcb-recovery-snapshot.json');
 const read=await readAcrossReconnect({windowId:binding.windowId,document,expectedSource,
  bind:options=>bindReloadedSource({...options,execute,...(list?{list}:{})}),
  read:windowId=>capture({windowId,pcbUuid:document.uuid,outFile:snapshotPath})});
 const snapshot=read.value,actualSource=readFileSync(snapshot.sourceArtifact,'utf8');
 const persistence=verifyPcbReadback(expectedSource,actualSource);
 let compiled;
 if(appendRollback){
  if(!persistence.pass)throw Error('Unrestored append baseline');
  return {restored:true,persistence,document,windowId:read.windowId,snapshotPath};
 }else if(plan.kind==='copperProfile'){
  if(rollbackPath||!persistence.pass||!candidatePath.endsWith('-candidate.txt')||
     path.resolve(path.dirname(candidatePath))!==path.resolve(outDir))throw Error('Missing saved profile evidence');
  const before=readFileSync(candidatePath.replace(/-candidate\.txt$/,'-before.txt'),'utf8');
  compiled=compilePcbLayout({source:before,snapshot:JSON.parse(readFileSync(context.artifacts.snapshot,'utf8')),plan});
 }else if(rollbackPath&&plan.kind==='sideChange'){
  const initial=JSON.parse(readFileSync(context.artifacts.snapshot,'utf8'));
  const side=compilePcbLayout({source:expectedSource,snapshot:initial,plan});
  if(!side.report.deterministicPass)throw Error('Invalid side change evidence');
  compiled={snapshot:initial,policy:plan.policy,source:expectedSource};
 }else if(plan.kind==='signalSetup'){
  if(setupDelta(actualSource,plan,snapshot).count)throw Error('Missing constraints');
  compiled={snapshot:JSON.parse(readFileSync(context.artifacts.snapshot,'utf8')),policy:plan.policy,source:expectedSource};
 }else if(plan.kind==='solidCopper'){
  if(!candidatePath.endsWith('-candidate.txt')||path.resolve(path.dirname(candidatePath))!==path.resolve(outDir))throw Error('Missing solid group evidence');
  const before=readFileSync(candidatePath.replace(/-candidate\.txt$/,'-before.txt'),'utf8');
  const rows=readRecords(before),original=new Set(rows.map(r=>r.head.id));
  const initial=plan.planePadIds||plan.completeRail?JSON.parse(readFileSync(context.artifacts.snapshot,'utf8')):
   {...snapshot,routeLines:routeLines(rows),fills:rows.filter(r=>r.head.type==='FILL').map(r=>({id:r.head.id,...r.atom}))};
  compiled=compilePcbLayout({source:before,snapshot:initial,plan});
  if(compiled.solids.open)checkSolidProgress(compiled.solids,snapshot.drc);
  if(!compiled.report.deterministicPass||(plan.completeRail?railIssues(snapshot,actualSource,plan,compiled.policy):
     validateCopper(snapshot,actualSource,plan,null,!!compiled.solids.open)).length)throw Error('Invalid solid copper readback');
  const added=readRecords(actualSource).filter(r=>['FILL','VIA'].includes(r.head.type)&&!original.has(r.head.id));
  const ids=added.filter(r=>r.head.type==='FILL').map(r=>r.head.id);
  for(const [net,x,y] of compiled.solids.stitches??[]){
   const matches=added.filter(r=>r.head.type==='VIA'&&r.atom.netName===net&&r.atom.centerX===x&&r.atom.centerY===y);
   if(matches.length!==1||ids.includes(matches[0].head.id))throw Error('Ambiguous saved stitch');
   ids.push(matches[0].head.id);
  }
  if(ids.length!==added.length)throw Error('Unexpected saved copper');
  const target=compareSolids(before,actualSource,compiled.solids,ids,canonicalPcbSource);
  compiled.source=checkNativeFill(target,actualSource,canonicalPcbSource);
 }else if(plan.kind==='copper'){
  const bare=readRecords(actualSource).filter(r=>!['LINE','VIA','POUR','POURED'].includes(r.head.type)).map(r=>r.raw.replace(/\|$/,'')).join('|\n');
  const initial=plan.entry?readFileSync(candidatePath.replace(/-candidate\.txt$/,'-before.txt'),'utf8'):bare;
  compiled=recorded??compilePcbLayout({source:plan.editRoutes?actualSource:initial,snapshot:plan.completeNets?JSON.parse(readFileSync(context.artifacts.snapshot,'utf8')):snapshot,plan});
  if(plan.entry)compiled.source=bindPowerEntry(initial,compiled.source,actualSource,plan.entry.regions);
  if(compiled.pending){
   const prior=compiled.policy.planeTerminals&&JSON.parse(readFileSync(context.artifacts.snapshot,'utf8'));
   const findings=prior?bindPlaneFillEnds(prior,readFileSync(context.artifacts.source,'utf8'),snapshot,actualSource):snapshot.drc.findings;
   checkPendingTerminals(compiled.pending,findings,prior&&prior.drc.planeTree);
  }
  if(!compiled.report.deterministicPass||validateCopper(snapshot,actualSource,plan).length)throw Error('Invalid routed readback');
  compiled.source=checkNativeFill(matchCopper(compiled.source,actualSource),actualSource,canonicalPcbSource);
 }else compiled=compilePcbLayout({source:actualSource,snapshot,plan});
 const geometry=verifyPcbGeometry(plan.kind==='copper'&&!plan.editRoutes?JSON.parse(readFileSync(context.artifacts.snapshot,'utf8')):compiled.snapshot,snapshot),report=judgePcbPlacement(snapshot,compiled.policy);
 const planMatches=verifyPcbReadback(expectedSource,compiled.source);
 const result={document,windowId:read.windowId,persisted:persistence.pass&&geometry.pass&&planMatches.pass&&report.deterministicPass,
  persistence,geometry,planMatches,report,policy:compiled.policy,recovery:'read-only close/reopen; no source write or save',artifacts:{candidate:candidatePath,snapshot:snapshotPath}};
 writeFileSync(path.join(outDir,'pcb-recovery-readback.json'),JSON.stringify(result,null,2));
 if(!result.persisted)throw Error('PCB recovery verification failed; see pcb-recovery-readback.json');
 writeFileSync(path.join(outDir,'last-pcb-layout.json'),JSON.stringify(result,null,2));
 writeFileSync(path.join(outDir,'pcb-layout-policy.json'),JSON.stringify(compiled.policy,null,2));
 writeFileSync(path.join(outDir,'pcb-preflight-receipt.json'),JSON.stringify({invalidated:'read-only persistence recovery',at:new Date().toISOString()}));
 trackDocument(document);
 trackRules(result.report);
 trackOutcome('readback');
 return result;
}

export function createPcbReceipt({repo,source,contextText,planText,planPath,snapshotText,documentUuid}){
 return {...createWorkflowReceipt({repo,documentUuid,source,contextText,tokenEvidenceText:planText,tokenEvidencePath:planPath}),
  pcbRuleSha256:ruleHashes(repo,['docs/pcb-design-rules.md']),snapshotSha256:pcbHash(snapshotText)};
}
export function verifyPcbReceipt(receipt,{repo,source,contextText,planText,snapshotText,documentUuid,now}){
 const verdict=verifyWorkflowReceipt(receipt,{repo,source,contextText,tokenEvidenceText:planText,documentUuid,now});
 if(!isDeepStrictEqual(receipt.pcbRuleSha256,ruleHashes(repo,['docs/pcb-design-rules.md'])))verdict.problems.push('PCB rules changed since check');
 if(receipt.snapshotSha256!==pcbHash(snapshotText))verdict.problems.push('PCB snapshot changed since check');
 return {...verdict,pass:verdict.problems.length===0};
}
export function verifyPcbReadback(expectedSource,actualSource){
 if(equivalentPcbSource(expectedSource,actualSource))return {pass:true,deviations:[]};
 const expected=readRecords(expectedSource),actual=readRecords(actualSource),byId=new Map(actual.map((r,i)=>[r.head.id??'meta:'+r.head.type+':'+i,r]));
 const deviations=[];
 for(const [i,r] of expected.entries()){
  const key=r.head.id??'meta:'+r.head.type+':'+i,found=byId.get(key);byId.delete(key);
  if(!found||canonicalPcbSource(r.raw)!==canonicalPcbSource(found.raw))deviations.push({id:key,type:r.head.type,expectedHead:r.head,actualHead:found?.head??null,expected:r.atom,actual:found?.atom??null});
 }
 for(const [key,r] of byId)deviations.push({id:key,type:r.head.type,expected:null,actual:r.atom});
 return {pass:false,deviations};
}
export function verifyPcbGeometry(expected,actual,tolerance=0.15){
 const deviations=[],byRef=new Map(actual.components.map(c=>[c.ref,c]));
 for(const c of expected.components){
  const a=byRef.get(c.ref);byRef.delete(c.ref);
  if(!a){deviations.push({kind:'missing-component',ref:c.ref});continue;}
  if(c.layer!==a.layer||c.footprint?.uuid!==a.footprint?.uuid)
   deviations.push({kind:'footprint-mismatch',ref:c.ref,expected:[c.layer,c.footprint?.uuid],actual:[a.layer,a.footprint?.uuid]});
  for(const key of ['x','y','rotation']){
   const delta=Math.abs(c[key]-a[key]);
   const gap=key==='rotation'?Math.min(delta%360,360-delta%360):delta;
   if(!Number.isFinite(c[key])||!Number.isFinite(a[key])||gap>tolerance)deviations.push({kind:'pose-mismatch',ref:c.ref,key,expected:c[key],actual:a[key]});
  }
  for(const key of ['minX','minY','maxX','maxY'])if(!a.bbox||Math.abs(c.bbox[key]-a.bbox[key])>tolerance)deviations.push({kind:'body-projection-mismatch',ref:c.ref,key,expected:c.bbox[key],actual:a.bbox?.[key]});
  const pads=p=>p.map(x=>[String(x.number),x.net||'']).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if(!isDeepStrictEqual(pads(c.pads),pads(a.pads)))deviations.push({kind:'pad-net-mismatch',ref:c.ref,expected:pads(c.pads),actual:pads(a.pads)});
 }
 for(const ref of byRef.keys())deviations.push({kind:'unexpected-component',ref});
 return {pass:deviations.length===0,deviations};
}

// Diagnostic read only: a source mismatch must return the actual records,
// rather than hiding them behind a failed exact-source reconnect predicate.
export async function readPcbSourceEvidence({windowId,document,execute=executeCode,list=listEdaWindows}){
 const discovered=await list({}),windows=(discovered.windows?.windows||discovered.windows||[]).filter(w=>w.connected!==false);
 const original=windows.find(w=>w.windowId===windowId),matches=[];
 for(const w of original?[original]:windows){
  const {result}=await execute('return {document:await eda.dmt_SelectControl.getCurrentDocumentInfo(),source:await eda.sys_FileManager.getDocumentSource()};',{windowId:w.windowId,timeoutMs:15000});
  if(result?.document?.uuid===document.uuid&&result.document.documentType===3&&result.document.parentProjectUuid===document.parentProjectUuid){
   const h=readRecords(result.source).find(r=>r.head.type==='DOCHEAD');
   if(h?.atom.docType!=='PCB'||h.atom.uuid!==document.uuid)throw Error('PCB diagnostic source identity mismatch');
   matches.push({...result,windowId:w.windowId});
  }
 }
 if(matches.length!==1)throw Error('PCB diagnostic read requires one exact document/project identity');
 return matches[0];
}

// Some editors persist a locked part independently of rollbackCommandGroup.
// Accept only the precise pose and designator of the recorded failed move.
export function lockedResidue(before,current,attempt,approved){
 const diff=verifyPcbReadback(before,current).deviations;
 const component=diff.find(r=>r.type==='COMPONENT'),attr=diff.find(r=>r.type==='ATTR');
 const a=component?.actual,b=component?.expected,t=attr?.actual,l=attr?.expected;
 const expected=new Map(readRecords(attempt).map(r=>[r.head.id,r.atom]));
 if(diff.length!==2||!a?.locked||!b?.locked||!t||!l||l.key!=='Designator'||l.parentId!==component.id||
   !approved?.some(p=>p.id===component.id&&p.x===b.x&&p.y===b.y&&p.layer===b.layerId&&p.reason?.trim())||
   !isDeepStrictEqual({...a,x:b.x,y:b.y},b)||!isDeepStrictEqual({...t,x:l.x,y:l.y,valueVisible:l.valueVisible},l)||
   !isDeepStrictEqual(a,expected.get(component.id))||!isDeepStrictEqual(t,expected.get(attr.id)))
   throw Error('Unexpected locked placement residue');
 return [{id:component.id,x:a.x,y:a.y,layer:a.layerId,reason:'Restore verified failed group'}];
}
export async function commitPcbLayout({repo,outDir,planPath,restoreLocked,execute=executeCode,capture=capturePcbSnapshot,list,pause}){
 const started=performance.now();
 const contextText=readFileSync(path.join(outDir,'pcb-context.json'),'utf8'),context=JSON.parse(contextText);
 const receipt=JSON.parse(readFileSync(path.join(outDir,'pcb-preflight-receipt.json'),'utf8'));
 const source=readFileSync(context.artifacts.source,'utf8'),snapshotText=readFileSync(context.artifacts.snapshot,'utf8');
 if(path.resolve(planPath)!==path.resolve(context.artifacts.plan||''))throw Error('PCB plan differs from check');
 const planText=readFileSync(planPath,'utf8'),snapshot=JSON.parse(snapshotText),doc=context.document;
 trackDocument(doc);
 const recovery=JSON.parse(planText);
 if(recovery.kind==='restoreSolids'){
  if(!/^pcb-layout-[0-9TZ-]+$/.test(recovery.group))throw Error('Invalid solid group');
  const base=path.join(outDir,recovery.group);
  if(readFileSync(base+'-before.txt','utf8')!==recovery.target||
     readFileSync(base+'-candidate.txt','utf8')!==recovery.attempt||
     !isDeepStrictEqual(JSON.parse(readFileSync(base+'-snapshot-before.json')),recovery.evidence))
    throw Error('Missing frozen solid evidence');
  if(recovery.failedPlan?.completeRail&&!verifyPcbReadback(readFileSync(base+'-failed-source.txt','utf8'),source).pass)
   throw Error('Changed rail rollback residue');
  verifySolidResidue(recovery.target,source,recovery.failedPlan,recovery.residue);
 }
 if(recovery.kind==='restoreAppend'){
  if(!/^pcb-layout-[0-9TZ-]+$/.test(recovery.group))throw Error('Invalid append group');
  const prefix=path.join(outDir,recovery.group);
  const verified=recovery.missingAfterReload===true?
    missingAppendOnly(recovery.target,recovery.attempt,readFileSync(prefix+'-failed-source.txt','utf8'),
      JSON.parse(readFileSync(prefix+'-failed-source-report.json','utf8')),source):
    JSON.parse(readFileSync(prefix+'-rollback.json','utf8')).pass===false;
  if(readFileSync(prefix+'-before.txt','utf8')!==recovery.target||
    readFileSync(prefix+'-candidate.txt','utf8')!==recovery.attempt||
    !verified)throw Error('Missing recorded failed append');
 }
 const verdict=verifyPcbReceipt(receipt,{repo,source,contextText,planText,snapshotText,documentUuid:doc.uuid});
 if(!verdict.pass)throw Error('PCB preflight rejected: '+verdict.problems.join('; '));
 const compiled=compilePcbLayout({source,snapshot,plan:JSON.parse(planText)});
 // A single locked component can survive native undo and collide with the
 // restored neighbors. Recovery writes only the exact recorded original
 // after both lockedResidue proofs, never the proposed placement.
 if(!restoreLocked&&((!compiled.reviewRepour&&!compiled.report.deterministicPass)||compiled.report.deviationCount>=compiled.baselineReport.deviationCount))throw Error('PCB candidate is red or does not strictly improve deviation');
 let windowId=context.windowId;if(!windowId)throw Error('PCB context has no bound window');
 const bind=async expectedSource=>{const b=await bindReloadedSource({windowId,document:doc,expectedSource,execute,...(list?{list}:{})});windowId=b.windowId;return b.sourceContent;};
 await bind(source);
 const identity=`const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();if(d?.uuid!==${JSON.stringify(doc.uuid)}||d.documentType!==3||d.parentProjectUuid!==${JSON.stringify(doc.parentProjectUuid)})throw Error('PCB identity changed');`;
 const read=async()=>{const r=await execute(identity+'return await eda.sys_FileManager.getDocumentSource();',{windowId,timeoutMs:15000});return r.result;};
 if(canonicalPcbSource(await read())!==canonicalPcbSource(source))throw Error('PCB source changed since check');
 const stamp=new Date().toISOString().replace(/[:.]/g,'-'),prefix=path.join(outDir,'pcb-layout-'+stamp);
 if(process.env.EASYEDA_NO_BACKUP!=='1')writeFileSync(prefix+'-before.txt',source);
 writeFileSync(prefix+'-candidate.txt',compiled.source);
 const transactionOptions=expectedSource=>({windowId,document:doc,expectedSource,execute,...(list?{list}:{}),...(pause?{pause}:{})});
 if(restoreLocked){
  if(!/^pcb-layout-[0-9TZ-]+$/.test(restoreLocked))throw Error('Invalid rollback record');
  const base=path.join(outDir,restoreLocked);
  const target=readFileSync(base+'-before.txt','utf8');
  const attempted=readFileSync(base+'-candidate.txt','utf8');
  const approved=JSON.parse(planText).relocateLocked;
  const relocateLocked=lockedResidue(target,source,attempted,approved);
  lockedResidue(target,source,compiled.source,approved);
  const run=async code=>(await execute(identity+code,{windowId,timeoutMs:25000,writeContext:'pcb-transaction'})).result;
  const submitted=await applyPcbGroup({source,target,run,relocateLocked,diagnose:s=>writeFileSync(prefix+'-restore-diff.json',JSON.stringify(verifyPcbReadback(target,s)))});
  const saved=await writeOnceThenReload({...transactionOptions(submitted),reopenedSource:target,write:async()=>{
   await bind(submitted);
   if(await run('return await eda.pcb_Document.save();')!==true)throw Error('Restore save failed');
  }});
  const proof=verifyPcbReadback(target,saved.sourceContent);
  writeFileSync(prefix+'-restore.json',JSON.stringify(proof));
  writeFileSync(path.join(outDir,'pcb-preflight-receipt.json'),JSON.stringify({invalidated:'restore'}));
  if(!proof.pass)throw Error('Restore mismatch');
  return {document:doc,restored:true};
 }
 let wrote=false;
 try{
  const grouped=JSON.parse(planText).placementMethod==='commandGroup';
  if(compiled.restoreSolids){
   const run=async code=>(await execute(identity+code,{windowId,timeoutMs:25000,writeContext:'rollback-transaction'})).result;
   const result=await run(`if(!eda.sys_Environment.isOnlineMode())throw Error('Online restoration required');
    const current=await eda.sys_FileManager.getDocumentSource();
    if((${stableSourceContent.toString()})(current)!==${JSON.stringify(stableSourceContent(source))})throw Error('Concurrent PCB edit');
    if(${compiled.restoreSolids.undoRail===true})return await eda.pcb_Document.undoLastCommandGroup();
    const group=await eda.pcb_Document.beginCommandGroup('Restore recorded copper');
    if(!group?.groupId)throw Error('Missing restoration group');
    try{
     const vias=${JSON.stringify(compiled.restoreSolids.vias)};
     if(!await eda.pcb_PrimitiveFill.delete(${JSON.stringify(compiled.restoreSolids.fills)})||
        (vias.length&&!await eda.pcb_PrimitiveVia.delete(vias)))
       throw Error('Solid residue removal rejected');
     if(!await eda.pcb_Document.commitCommandGroup(group.groupId))throw Error('Solid restoration rejected');
    }catch(e){await eda.pcb_Document.rollbackCommandGroup(group.groupId);throw e;}
    await eda.pcb_PrimitivePour.rebuildAllCopperRegions();
    return true;`);
   if(result!==true)throw Error('Missing restoration result');
   wrote=true;
   const restored=await read();
   const proof=verifyPcbReadback(recovery.target,restored);
   writeFileSync(prefix+'-restore.json',JSON.stringify(proof));
   if(!proof.pass)verifyRebuiltPlane(recovery.target,restored);
   compiled.source=restored;
   writeFileSync(prefix+'-candidate.txt',restored);
  }
  if(compiled.model){
   const run=async code=>(await execute(identity+code,{windowId,timeoutMs:25000,writeContext:'pcb-transaction'})).result;
   compiled.source=await applyModel(source,compiled.model,run,canonicalPcbSource);
   wrote=true;
   writeFileSync(prefix+'-candidate.txt',compiled.source);
  }
  if(compiled.solids){
   writeFileSync(prefix+'-snapshot-before.json',snapshotText,{mode:0o600,flag:'wx'});
   const run=async code=>(await execute(identity+code,{windowId,timeoutMs:25000,writeContext:'pcb-transaction'})).result;
   try{
    compiled.source=await applySolids({source,solids:compiled.solids,run,canonical:canonicalPcbSource,snapshot:compiled.snapshot});
   }catch(error){
    writeFileSync(path.join(outDir,'pcb-preflight-receipt.json'),JSON.stringify({invalidated:'failed solid transaction'}));
    const observed=await read();
    writeFileSync(prefix+'-failed-source.txt',observed,{mode:0o600});
    writeFileSync(prefix+'-rollback.json',JSON.stringify(verifyPcbReadback(source,observed)),{mode:0o600});
    throw error;
   }
   wrote=true;
   writeFileSync(prefix+'-candidate.txt',compiled.source);
  }
  if(compiled.mounts){
   const run=async code=>(await execute(identity+code,{windowId,timeoutMs:25000,writeContext:'pcb-transaction'})).result;
   compiled.source=await applyMountingGroup({source,seats:compiled.mounts,run,canonical:canonicalPcbSource});
   wrote=true;
   writeFileSync(prefix+'-candidate.txt',compiled.source);
  }
  if(compiled.padLegends){
   const run=async code=>(await execute(identity+code,{windowId,timeoutMs:25000,writeContext:"pcb-transaction"})).result;
   compiled.source=await applyPadLegends({source,strokes:compiled.padLegends,run,canonical:canonicalPcbSource});
   wrote=true;
   writeFileSync(prefix+"-candidate.txt",compiled.source);
  }
  if(compiled.legends){
   const run=async code=>(await execute(identity+code,{windowId,timeoutMs:25000,writeContext:'pcb-transaction'})).result;
   compiled.source=await applyLegends({source,snapshot,legends:compiled.legends,run,canonical:canonicalPcbSource});
   wrote=true;
   writeFileSync(prefix+'-candidate.txt',compiled.source);
  }
  if(compiled.copperProfile){
   const run=async code=>(await execute(identity+code,{windowId,timeoutMs:25000,writeContext:'pcb-transaction'})).result;
   compiled.source=await applyCopperProfile({source,target:compiled.source,profile:compiled.copperProfile,run,canonical:canonicalPcbSource,
    diagnose:actual=>writeFileSync(prefix+'-profile-diff.json',JSON.stringify(verifyPcbReadback(compiled.source,actual)))});
   wrote=true;
   writeFileSync(prefix+'-candidate.txt',compiled.source);
  }
  if(compiled.signalSetup){
   const run=async code=>(await execute(identity+code,{windowId,timeoutMs:25000,writeContext:'pcb-transaction'})).result;
   compiled.source=await applySignalSetup({source,plan:compiled.signalSetup,snapshot,run,canonical:canonicalPcbSource,
    diagnose:actual=>writeFileSync(prefix+'-setup-diff.json',JSON.stringify(verifyPcbReadback(source,actual)))});
   wrote=true;
   writeFileSync(prefix+'-candidate.txt',compiled.source);
  }
  if(grouped){
   const run=async code=>(await execute(identity+code,{windowId,timeoutMs:25000,writeContext:'pcb-transaction'})).result;
   const actual=await applyPcbGroup({source,sideChange:compiled.sideChange,relocateLocked:JSON.parse(planText).relocateLocked,retireRouting:JSON.parse(planText).retireRouting,onlyAttributes:JSON.parse(planText).kind==='silk',target:compiled.source,run,diagnose:(got,expected=compiled.source,stage='group')=>{
    writeFileSync(prefix+'-'+stage+'-actual.txt',got);
    writeFileSync(prefix+'-'+stage+'-diff.json',JSON.stringify(verifyPcbReadback(expected,got)));
   }});
   compiled.source=actual;wrote=true;
   writeFileSync(prefix+'-candidate.txt',actual);
  }
  if(compiled.reviewRepour){
   const run=async code=>(await execute(identity+code,{windowId,timeoutMs:25000,writeContext:'pcb-transaction'})).result;
   compiled.source=await applyReviewRepour({source,expected:compiled.reviewRepour,run,canonical:canonicalPcbSource});
   wrote=true;
   writeFileSync(prefix+'-candidate.txt',compiled.source);
  }
  if(compiled.copper){
   const run=async code=>(await execute(identity+code,{windowId,timeoutMs:25000,writeContext:'pcb-transaction'})).result;
   compiled.source=await applyCopperGroup({source,delta:compiled.delta,plan:JSON.parse(planText),target:compiled.source,run,pending:compiled.pending,
    plane:compiled.policy.planeTerminals&&compiled.snapshot.drc.planeTree,before:snapshot,
    verifySwap:(s,measured,target)=>{
     const [actual]=measured.components,prev=compiled.snapshot.components.find(c=>c.id===s.old);
     if(measured.components.length!==1||actual.ref!==s.ref||actual.layer!==s.layer||
        actual.pads.length!==prev.pads.length||actual.footprint.name!==s.footprint.name)throw Error('Unexpected replacement footprint');
     for(const pad of prev.pads){
      const p=actual.pads.find(p=>p.number===pad.number);
      if(!p||p.layer!==pad.layer||p.net!==pad.net||Math.hypot(p.x-pad.x,p.y-pad.y)>.1||
         Object.keys(pad.bbox).some(k=>Math.abs(pad.bbox[k]-p.bbox[k])>.2))
        throw Error('Pad readback mismatch '+s.ref+'.'+pad.number+' '+JSON.stringify([p,pad]));
     }
     Object.assign(prev,actual);
     const label=compiled.snapshot.designators.findIndex(a=>a.parent===s.old);
     compiled.snapshot.designators.splice(label,1,...measured.designators);
     const evidence=compiled.policy.connectors.find(c=>c.ref===s.ref).directionEvidence;
     evidence.footprintUuid=actual.footprint.uuid;evidence.rotation=actual.rotation;
     const plan=JSON.parse(planText);
     for(const h of plan.mechanicalHoles.filter(h=>h.ref===s.ref)){
      h.footprint=actual.footprint.uuid;
      if(Math.abs(actual.rotation-s.rotation)%360===180){h.dx*=-1;h.dy*=-1;}
     }
     const report=judgePcbPlacement(compiled.snapshot,compiled.policy),issues=validateCopper(compiled.snapshot,target,plan);
     if(!report.deterministicPass||issues.length)throw Error('Native library geometry rejected '+JSON.stringify([report.results.filter(x=>!x.pass),issues]).slice(0,480));
    },
    log:(stage,value,expected)=>writeFileSync(prefix+'-'+stage+'.json',JSON.stringify(expected?verifyPcbReadback(expected,value):value))});
   wrote=true;
   writeFileSync(prefix+'-candidate.txt',compiled.source);
  }
  const moved=[...(compiled.delta?.moved||[])];
  if(grouped&&JSON.parse(planText).retireRouting)moved.push(...snapshot.components);
  if(compiled.model)moved.push(...(compiled.model.suppress||[{id:compiled.model.id}]));
  if(compiled.delta?.swap?.alreadyImported)moved.push({id:compiled.delta.swap.old});
  const reopenedSource=moved.length?projectedEditorOrder(source,compiled.source,moved):compiled.source;
  const saved=await writeOnceThenReload({...transactionOptions(compiled.source),reopenedSource,write:async()=>{
   if(compiled.restoreSolids||compiled.solids||compiled.mounts||compiled.model||compiled.padLegends||compiled.legends||compiled.signalSetup||compiled.copperProfile||grouped||compiled.copper||compiled.reviewRepour){
    const saved=await execute(identity+`const current=await eda.sys_FileManager.getDocumentSource();if((${stableSourceContent.toString()})(current)!==${JSON.stringify(stableSourceContent(compiled.source))})return false;return await eda.pcb_Document.save();`,{windowId,timeoutMs:25000,writeContext:'pcb-transaction'});
    if(saved.result!==true)throw Error('PCB group save rejected');
    return;
   }
   let reply;
   try{reply=await execute(identity+`const current=await eda.sys_FileManager.getDocumentSource();if((${stableSourceContent.toString()})(current)!==(${stableSourceContent.toString()})(${JSON.stringify(source)}))return {attempted:false,accepted:false};let stage="setDocumentSource";try{const accepted=await eda.sys_FileManager.setDocumentSource(${JSON.stringify(compiled.source)});if(accepted!==true)return {attempted:true,accepted:false,stage};stage="save";if(await eda.pcb_Document.save()!==true)throw Error('PCB save failed');return {attempted:true,accepted:true};}catch(e){return {attempted:true,accepted:false,stage,reason:String(e?.message||e).slice(0,180)};}`,{windowId,timeoutMs:25000,writeContext:'pcb-transaction'});}
   catch(error){if(!/PCB identity changed/.test(error.message))wrote=true;throw error;}
   wrote=reply.result?.attempted===true;
   if(!wrote)throw Error('PCB optimistic source guard failed without writing');
   if(reply.result.accepted!==true)throw Error('PCB source write failed at '+reply.result.stage+': '+(reply.result.reason||'rejected'));
  }});
  windowId=saved.windowId;
  if(reopenedSource!==compiled.source){
   writeFileSync(prefix+'-submitted.txt',compiled.source);
   compiled.source=reopenedSource;
   writeFileSync(prefix+'-candidate.txt',compiled.source);
  }
  const actualSource=saved.sourceContent,persistence=verifyPcbReadback(compiled.source,actualSource);
  writeFileSync(prefix+'-after.txt',actualSource);
  writeFileSync(prefix+'-readback.json',JSON.stringify(persistence,null,2));
  if(!persistence.pass)throw Error('PCB saved source mismatch; see '+prefix+'-readback.json');
  const captured=await readAcrossReconnect({windowId,document:doc,expectedSource:compiled.source,
   bind:options=>bindReloadedSource({...options,execute,...(list?{list}:{})}),
   read:boundWindow=>capture({windowId:boundWindow,pcbUuid:doc.uuid,outFile:prefix+'-snapshot.json'})});
  windowId=captured.windowId;const actual=captured.value;
  const geometry=verifyPcbGeometry(compiled.snapshot,actual),report=judgePcbPlacement(actual,compiled.policy);
  const result={document:doc,windowId,persisted:true,persistence,geometry,baselineDeviation:compiled.baselineReport.deviationCount,report,policy:compiled.policy,artifacts:{prefix},
   timing:{durationMs:Math.round(performance.now()-started),scope:'receipt, offline compile, one save/reload/readback and native geometry/DRC; excludes candidate authoring and final canvas review'}};
  if(compiled.reviewRepour)Object.assign(result,{reviewOnly:true,manufacturingAccepted:false});
  writeFileSync(prefix+'-report.json',JSON.stringify(result,null,2));
  const valid=compiled.reviewRepour?actual.drc?.verified===true&&
   isDeepStrictEqual(connectionKeys(actual.drc.findings),compiled.reviewRepour)&&
   isDeepStrictEqual(report.results.filter(r=>r.id!=='PCB-NATIVE-DRC'),compiled.report.results.filter(r=>r.id!=='PCB-NATIVE-DRC')):report.deterministicPass;
  if(compiled.solids?.open)checkSolidProgress(compiled.solids,actual.drc);
  if(compiled.pending){
   const plane=compiled.policy.planeTerminals&&snapshot.drc.planeTree;
   const findings=plane?bindPlaneFillEnds(snapshot,source,actual,actualSource):actual.drc.findings;
   checkPendingTerminals(compiled.pending,findings,plane);
  }
  if(!geometry.pass||!valid)throw Error('PCB readback geometry/DRC failed; see '+prefix+'-report.json');
  writeFileSync(path.join(outDir,'last-pcb-layout.json'),JSON.stringify(result,null,2));
  writeFileSync(path.join(outDir,'pcb-layout-policy.json'),JSON.stringify(compiled.policy,null,2));
  writeFileSync(path.join(outDir,'pcb-preflight-receipt.json'),JSON.stringify({invalidated:'successful write',at:new Date().toISOString()}));
  trackRules(result.report);
  trackOutcome('persisted');
  return result;
 }catch(error){
  if(wrote){
   const current=await readPcbSourceEvidence({windowId,document:doc,execute,...(list?{list}:{})});windowId=current.windowId;
   writeFileSync(prefix+'-failed-source.txt',current.source);
   writeFileSync(prefix+'-failed-source-report.json',JSON.stringify(verifyPcbReadback(compiled.source,current.source),null,2));
   if(!verifyPcbReadback(compiled.source,current.source).pass&&!verifyPcbReadback(source,current.source).pass)throw Error('PCB rollback refused unknown source changes; see '+prefix+'-failed-source-report.json; '+error.message);
   if(verifyPcbReadback(source,current.source).pass){
    writeFileSync(path.join(outDir,'pcb-preflight-receipt.json'),JSON.stringify({invalidated:'unchanged after failed write'}));
    throw error;
   }
   trackRollback(false);
   const rollback=await writeOnceThenReload({...transactionOptions(source),write:async()=>{
    if(compiled.restoreSolids||compiled.solids||compiled.mounts||compiled.model||compiled.padLegends||compiled.legends||compiled.signalSetup||compiled.copper||JSON.parse(planText).placementMethod==='commandGroup'){
     const rolled=await execute(identity+`const current=await eda.sys_FileManager.getDocumentSource();if((${stableSourceContent.toString()})(current)!==${JSON.stringify(stableSourceContent(current.source))})return false;if(!await eda.pcb_Document.undoLastCommandGroup())return false;return true;`,{windowId,timeoutMs:25000,writeContext:'rollback-transaction'});
     if(!rolled.result||!verifyPcbReadback(source,await read()).pass)throw Error('PCB group undo mismatch');
     if(!(await execute(identity+'return await eda.pcb_Document.save();',{windowId,writeContext:'rollback-transaction'})).result)throw Error('PCB group rollback save failed');
     return;
    }
    await execute(identity+`const current=await eda.sys_FileManager.getDocumentSource();if((${stableSourceContent.toString()})(current)!==(${stableSourceContent.toString()})(${JSON.stringify(current.source)}))throw Error('PCB rollback source changed');if(await eda.sys_FileManager.setDocumentSource(${JSON.stringify(source)})!==true)throw Error('PCB rollback write failed');if(await eda.pcb_Document.save()!==true)throw Error('PCB rollback save failed');return true;`,{windowId,timeoutMs:25000,writeContext:'rollback-transaction'});
   }});
   windowId=rollback.windowId;const restored=rollback.sourceContent,verification=verifyPcbReadback(source,restored);
   writeFileSync(prefix+'-rollback.txt',restored);writeFileSync(prefix+'-rollback.json',JSON.stringify(verification,null,2));
   writeFileSync(path.join(outDir,'pcb-preflight-receipt.json'),JSON.stringify({invalidated:'rollback',exact:verification.pass}));
   trackRollback(verification.pass);
   if(!verification.pass)throw Error('PCB rollback mismatch: '+prefix+'-rollback.json; '+error.message);
  }
  throw error;
 }
}
