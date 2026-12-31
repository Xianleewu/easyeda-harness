import {isDeepStrictEqual as same} from 'node:util';
import {readRecords} from './source_transaction.mjs';
import {judgePcbPlacement,flattenPcbDrc} from './pcb_placement_qc.mjs';
import {checkNativeFill} from './pcb_copper_compile.mjs';

// This review transaction can regenerate caches only. All copper comes from
// the live editor. The isolated trial supplies expected open object IDs.
export function connectionKeys(rows){
 if(!Array.isArray(rows))throw Error('Missing native findings');
 return rows.map(f=>{
  if(f.errorType!=='Connection Error'||!f.net||!Array.isArray(f.objs)||!f.objs.length||
     f.objs.some(id=>typeof id!=='string'||!id))throw Error('Unsupported native finding');
  return JSON.stringify([f.net,...f.objs.slice().sort()]);
 }).sort();
}
export function assertRepourImprovement(before,after){
 const remaining=connectionKeys(before),expected=connectionKeys(after);
 if(remaining.length<=expected.length)throw Error('Repour must reduce open connections');
 for(const key of expected){
  const i=remaining.indexOf(key);
  if(i<0)throw Error('New disconnected object '+key);
  remaining.splice(i,1);
 }
 return expected;
}
export function compileReviewRepour({source,snapshot,plan},hash){
 const {document:d,drc,components}=snapshot;
 const {policy,trial}=plan;
 const rows=readRecords(source);
 if(plan.reviewOnly!==true||plan.placementMethod||plan.project!==d.parentProjectUuid||
    plan.document!==d.uuid||!d.parentProjectUuid||plan.sourceHash!==hash(source)||
    !rows.some(r=>r.head.type==='POUR')||rows.some(r=>r.head.type==='POURED')||
    !components.length||Object.keys(policy?.preservedPositions??{}).length!==components.length||
    components.some(c=>!Object.hasOwn(policy.preservedPositions,c.ref))||
    drc?.verified!==true||trial?.verified!==true||!trial.project||trial.project===d.parentProjectUuid)
  throw Error('Expected a locked review PCB without existing fill caches');
 const expected=assertRepourImprovement(drc.findings,trial.findings);
 const candidate={...snapshot,drc:{...drc,findings:trial.findings}};
 const baselineReport=judgePcbPlacement(snapshot,policy),report=judgePcbPlacement(candidate,policy);
 if(!baselineReport.results.some(r=>r.id==='PCB-PRESERVED-PLACEMENT'&&r.pass)||
    baselineReport.results.some(r=>!r.pass&&r.id!=='PCB-NATIVE-DRC'&&
      !(r.id==='PCB-PLACEMENT'&&r.deviations.every(v=>['off-grid-origin','component-clearance'].includes(v.kind))))||
    report.deviationCount>=baselineReport.deviationCount)throw Error('Review repour has unexpected placement changes');
 return {source,snapshot:candidate,policy,report,baselineReport,reviewRepour:expected};
}
export async function applyReviewRepour({source,expected,run,canonical}){
 const read=()=>run('return await eda.sys_FileManager.getDocumentSource();');
 const group=await run('return await eda.pcb_Document.beginCommandGroup("Review pour rebuild");');
 if(!group?.groupId)throw Error('Repour command group unavailable');
 const id=JSON.stringify(group.groupId);
 let committed=false;
 try{
  await run('return (await eda.pcb_PrimitivePour.rebuildAllCopperRegions()).length;');
  checkNativeFill(source,await read(),canonical);
  if(await run('return await eda.pcb_Document.commitCommandGroup('+id+');')!==true)
   throw Error('Repour group rejected');
  committed=true;
  const raw=JSON.parse(await run('return JSON.stringify(await eda.pcb_Drc.check(true,true,true));'));
  if(!Array.isArray(raw)||!same(connectionKeys(flattenPcbDrc(raw)),expected))
   throw Error('Live repour differs from isolated findings');
  return checkNativeFill(source,await read(),canonical);
 }catch(error){
  const ok=await run(committed?'return await eda.pcb_Document.undoLastCommandGroup();':
   'return await eda.pcb_Document.rollbackCommandGroup('+id+');');
  if(canonical(await read())!==canonical(source))throw Error('Repour rollback mismatch ('+ok+'): '+error.message);
  throw error;
 }
}
