import {judgePcbPlacement} from './pcb_placement_qc.mjs';

// The editor reflects a zero-degree land pattern through its local X axis.
// Keep the body origin and the measured upright designator position fixed.
export function projectSideChange(records,snapshot,plan){
 if(plan.placementMethod!=='commandGroup'||plan.retireRouting||
    records.some(r=>['LINE','VIA','POUR','POURED','FILL','REGION','ARC'].includes(r.head.type)))
  throw Error('Side change requires an unrouted board and a command group');
 const next=structuredClone(snapshot),c=next.components.find(x=>x.ref===plan.ref);
 const mate=next.components.find(x=>x.ref===plan.sameSideAs);
 const row=records.find(r=>r.head.type==='COMPONENT'&&r.head.id===c?.id);
 if(!c||c.rotation!==0||c.layer!==1||mate?.layer!==2||row?.atom.layerId!==1||row.atom.locked||
    row.atom.angle!==0||row.atom.x!==c.x||row.atom.y!==c.y||!c.pads?.length||
    c.pads.some(p=>p.hole||p.layer!==1||!p.bbox||!Number.isFinite(p.y)))throw Error('Expected an unlocked top-side SMD and bottom-side reference');
 const label=next.designators.filter(a=>a.parent===c.id&&a.visible);
 const attrs=records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===c.id);
 if(label.length!==1||label[0].rotation!==0||label[0].alignMode!==3||label[0].layer!==3||
    !attrs.some(r=>r.head.id===label[0].id&&r.atom.key==='Designator'&&r.atom.valueVisible&&r.atom.value===c.ref)||
    attrs.some(r=>r.atom.layerId!==3||r.atom.locked||r.atom.angle||r.atom.keyVisible||r.atom.mirror||
       (r.head.id!==label[0].id&&(r.atom.valueVisible||r.atom.x!=null||r.atom.y!=null))))throw Error('Unsupported side change annotation');
 const reflect=b=>({...b,minY:2*c.y-b.maxY,maxY:2*c.y-b.minY});
 c.bbox=reflect(c.bbox);row.atom.layerId=c.layer=2;
 for(const p of c.pads){p.layer=2;p.y=2*c.y-p.y;p.bbox=reflect(p.bbox);}
 for(const a of attrs){
  a.atom.layerId=4;
  if(a.head.id!==label[0].id)a.atom.angle=180;
 }
 label[0].layer=4;
 return {next,id:c.id};
}
export function compileSideChange(records,snapshot,plan,serialize){
 const {next,id}=projectSideChange(records,snapshot,plan);
 const policy=structuredClone(plan.policy),target=next.components.find(c=>c.id===id);
 delete policy.visualReview;
 if(policy.stage!=='placement'||policy.preservedPositions?.[plan.ref])throw Error('Expected a movable placement');
 policy.bottomSideExceptions=[...new Set([...(policy.bottomSideExceptions||[]),plan.ref])];
 policy.preservedPositions={...policy.preservedPositions,[plan.ref]:{layer:2,x:target.x,y:target.y,rotation:target.rotation}};
 return {source:serialize(records),snapshot:next,policy,report:judgePcbPlacement(next,policy),
  baselineReport:judgePcbPlacement(snapshot,policy),sideChange:id,delta:{moved:[{id}]}};
}
