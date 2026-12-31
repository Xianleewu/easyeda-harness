import {visualBinding,applyVisualReview} from './visual_review.mjs';
import {ruleHashes} from './workflow_receipt.mjs';

export function pcbVisualCells(snapshot,policy){
 const cells=policy.cells.map(cell=>{
  const parts=snapshot.components.filter(c=>cell.members.includes(c.ref));
  if(parts.length!==cell.members.length)throw Error('PCB visual cell has incomplete component coverage');
  const ids=new Set(parts.map(p=>p.id)),boxes=[...parts,...snapshot.designators.filter(a=>ids.has(a.parent)&&a.visible!==false)].map(p=>p.bbox);
  if(boxes.some(b=>!b))throw Error('PCB visual cell has incomplete measured geometry');
  return {id:cell.id,contentBox:{minX:Math.min(...boxes.map(b=>b.minX)),minY:Math.min(...boxes.map(b=>b.minY)),maxX:Math.max(...boxes.map(b=>b.maxX)),maxY:Math.max(...boxes.map(b=>b.maxY))}};
 });
 if(policy.requireMountingHoles)for(const seat of policy.mountingSeats){
  const {name,x,y,reserve}=seat;
  cells.push({id:'mount-'+name,contentBox:{minX:x-reserve,minY:y-reserve,maxX:x+reserve,maxY:y+reserve}});
 }
 return cells;
}
const bindingFor=({repo,snapshot,source,policy})=>({...visualBinding({repo,documentUuid:snapshot.document.uuid,source,tokenEvidenceText:JSON.stringify(policy)}),pcbRuleSha256:ruleHashes(repo,['docs/pcb-design-rules.md'])});
export function buildPcbVisualAudit({repo,snapshot,source,policy,report,matrix}){
 const cells=pcbVisualCells(snapshot,policy);
 return {document:snapshot.document,report,policy,accepted:false,placementAccepted:false,
  visualBinding:bindingFor({repo,snapshot,source,policy}),visualReview:{status:'required'},
  live:{capturedAt:snapshot.capturedAt,visualMatrix:matrix,shots:matrix.images.map(i=>i.path),regionEvidence:{cellRegions:cells}}};
}
export function applyPcbVisualReview({repo,audit,snapshot,source,policy,report,review,...options}){
 const current={conform:report.deterministicPass,coverage:{complete:snapshot.outlineCoverage?.complete===true&&snapshot.components.every(c=>c.pads?.length)},
  capturedAt:snapshot.capturedAt,drc:{evidence:{verified:snapshot.drc?.verified===true}},tier3:[{token:'T-VISUAL',conform:false,deviations:[]}]};
 const live=applyVisualReview({audit,current,binding:bindingFor({repo,snapshot,source,policy}),review,...options});
 const visual=live.tier3.find(t=>t.token==='T-VISUAL'),placementAccepted=report.deterministicPass&&visual.conform;
 return {...audit,report,live,placementAccepted,accepted:placementAccepted&&policy.stage==='routed'&&snapshot.drc.findings.length===0,
  visualReview:{status:visual.conform?'pass':'fail',...visual.detail,deviations:visual.deviations}};
}
