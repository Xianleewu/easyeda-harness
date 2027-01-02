// Restore only a recorded failed group, with exact source and previously
// verified geometry. No arbitrary document imports or changed electrical data.
import {readRecords} from './source_transaction.mjs';
import {judgePcbPlacement,viaDrills} from './pcb_placement_qc.mjs';
import {routeLines} from './pcb_route_limits.mjs';
import {validateCopper,checkNativeFill} from './pcb_copper_compile.mjs';
import {isDeepStrictEqual as equal} from 'node:util';
import {matchCopper,checkPendingTerminals} from './pcb_copper_group.mjs';
// Placement can legitimately defer open nets. A failed append has a
// stronger invariant: none of the recorded residual primitives may remain.
export function checkAppendResidue(report,snapshot,removed){
 const deviations=[];
 for(const [type,items] of [['LINE',snapshot.routeLines],['VIA',snapshot.viaDrills]]){
  const ids=new Set(removed[type]);
  for(const item of items)if(ids.has(item.id)){
   deviations.push({kind:'failed-append-residue',type,id:item.id,net:item.net,at:[item.x,item.y]});
  }
 }
 report.results.push({id:'PCB-APPEND-RESIDUE',pass:!deviations.length,deviations});
 report.deviationCount+=deviations.length;
 report.deterministicPass&&=!deviations.length;
 return deviations.length;
}
// An editor undo can retain a subset of the just-created conductors.
// Restore a verified placement baseline by removing only that subset.
export function restoreAppend({records,snapshot,plan,source},hash){
 const {target,evidence,attempt,policy}=plan;
 const base=readRecords(target),prior=new Set(base.map(r=>r.head.id));
 const expected=readRecords(attempt);
 const removed={LINE:[],VIA:[]},kept=[];
 const added=new Set(expected.filter(r=>['LINE','VIA'].includes(r.head.type)&&!prior.has(r.head.id)).map(r=>r.atom.netName));
 if(!equal(evidence.document,snapshot.document)||!evidence.drc?.verified||!snapshot.drc?.verified||
    policy.stage!=='placement'||!policy.completedNets?.length||!plan.completeNets?.length||
    !equal(policy.completedNets,plan.completeNets)||base.some(r=>['LINE','VIA'].includes(r.head.type)&&added.has(r.atom.netName))||
    plan.entry||plan.arcs?.length||!equal(evidence.routeLines,routeLines(base))||!equal(evidence.viaDrills,viaDrills(base)))
  throw Error('Unverified append restoration baseline');
 const serialize=rs=>rs.map(r=>r.raw.replace(/\|$/,'')).join('|\n');
 matchCopper(target,serialize(expected.filter(r=>prior.has(r.head.id)||!['LINE','VIA'].includes(r.head.type))));
 for(const r of records){
  const {head,atom:a}=r;
  if(!['LINE','VIA'].includes(head.type)||!added.has(a.netName)){kept.push(r);continue;}
  if(prior.has(head.id)||a.locked||a.groupId||!expected.some(t=>{
   const b=t.atom;
   if(head.type!==t.head.type||a.netName!==b.netName)return false;
   if(head.type==='VIA')return ['centerX','centerY','viaDiameter','holeDiameter'].every(k=>a[k]===b[k]);
   const len=Math.hypot(b.endX-b.startX,b.endY-b.startY);
   return a.layerId===b.layerId&&a.width===b.width&&['start','end'].every(k=>{
    const x=a[k+'X'],y=a[k+'Y'];
    return Math.abs(Math.hypot(x-b.startX,y-b.startY)+Math.hypot(x-b.endX,y-b.endY)-len)<1e-7;
   });
  }))throw Error('Unidentified append residue '+head.id);
  removed[head.type].push(head.id);
 }
 const restored=serialize(kept);
 matchCopper(target,restored);
 const pending=evidence.drc.findings;
 checkPendingTerminals(pending,pending,policy.planeTerminals&&evidence.drc.planeTree);
 const next={...snapshot,routeLines:routeLines(kept),viaDrills:viaDrills(kept),drc:evidence.drc};
 const report=judgePcbPlacement(next,policy),baselineReport=judgePcbPlacement(snapshot,policy);
 if(checkAppendResidue(baselineReport,snapshot,removed)!==removed.LINE.length+removed.VIA.length||
    checkAppendResidue(report,next,removed))throw Error('Append residue differs from recorded geometry');
 const issues=validateCopper(next,restored,{...plan,kind:'copper'});
 if(issues.length||!removed.LINE.length)throw Error('Invalid original copper '+JSON.stringify(issues.slice(0,2)));
 return {source:restored,snapshot:next,policy,report,baselineReport,pending,copper:true,baselineHash:hash(source),
  candidateHash:hash(restored),delta:{remove:removed,insert:{LINE:[],VIA:[]},moved:[]}};
}
export function restoreCopper({records,snapshot,plan,source},canonical,hash){
 const {target,evidence,delta,policy}=plan,rows=readRecords(target);
 if(!equal(evidence.document,snapshot.document)||rows.find(r=>r.head.type==='DOCHEAD')?.atom.uuid!==snapshot.document.uuid||
  !equal(evidence.routeLines,routeLines(rows))||!equal(evidence.viaDrills,viaDrills(rows))||
  !evidence.drc?.verified||evidence.drc.findings.length||policy.stage!=='routed')throw Error('Unverified restoration target');
 const expected=new Map(rows.map(r=>[r.head.id,r])),diff=new Map(delta.map(d=>[d.id,d]));
 for(const {head,atom} of records){
  const r=expected.get(head.id);
  expected.delete(head.id);
  if(head.type==='DOCHEAD'&&r?.head.type==='DOCHEAD'&&r.atom.docType===atom.docType)continue;
  if(r?.head.type===head.type&&equal(r.atom,atom))continue;
  const d=diff.get(head.id);
  if(!d||d.type!==head.type||!equal(d.actual,atom)||!equal(d.expected,r?.atom??null))throw Error('Unexpected rollback difference '+head.id);
  diff.delete(head.id);
  if(!r&&head.type==='LINE'&&!atom.locked)continue;
  if(r?.head.type===head.type){
   if(head.type==='POURED')continue;
   if(head.type==='ATTR'&&atom.zIndex===-1&&equal({...atom,zIndex:r.atom.zIndex},r.atom))continue;
   if(head.type==='LINE'&&['startX','startY','endX','endY'].some(k=>Math.abs(atom[k]-r.atom[k])<.00011&&equal({...atom,[k]:r.atom[k]},r.atom)))continue;
  }
  throw Error('Unsafe rollback record '+head.id);
 }
 if(diff.size||expected.size)throw Error('Incomplete restoration coverage');
 checkNativeFill(rows.filter(r=>r.head.type!=='POURED').map(r=>r.raw.replace(/\|$/,'')).join('|\n'),target,canonical);
 const report=judgePcbPlacement(evidence,policy),baselineReport=judgePcbPlacement(snapshot,policy);
 const issues=validateCopper(evidence,target,plan);
 if(issues.length){report.results.push({id:'PCB-COPPER',pass:false,deviations:issues});report.deviationCount+=issues.length;report.deterministicPass=false;}
 const repair=delta.filter(r=>r.type==='LINE'&&r.expected).map(({id,expected:t})=>({id,pose:{startX:t.startX,startY:t.startY,endX:t.endX,endY:t.endY}}));
 const remove={LINE:delta.filter(r=>r.type==='LINE'&&!r.expected).map(r=>r.id),VIA:[]};
 return {copper:true,delta:{repair,remove,insert:{LINE:[],VIA:[]},moved:[]},source:target,policy,snapshot:evidence,report,baselineReport,baselineHash:hash(source),candidateHash:hash(target)};
}
