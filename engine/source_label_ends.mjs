import {createHash} from 'node:crypto';
import {checkLabelAlign,checkFlagAlign} from './token_conformance.mjs';
import {HALF_GRID as grid} from './cell_helpers.mjs';
import {readRecords} from './source_transaction.mjs';

// Turn isolated vertical signal labels out above a horizontal stub. A
// horizontal peer column sets the axis, otherwise use measured text width.
export function planLabelEnds(records,{model,cellRegions,cellId}){
 const cell=cellRegions.find(c=>c.id===cellId);
 if(!cell?.members?.length)throw Error('Missing endpoint cell');
 const members=model.components.filter(c=>cell.members.includes(c.designator));
 const byId=new Map(records.map(r=>[r.head.id,r])),edit=new Map(),add=[],roots=new Set();
 const lines=records.filter(r=>r.head.type==='LINE');
 let ticket=Math.max(0,...records.map(r=>r.head.ticket||0));
 const end=(a,x,y)=>a.endX===x&&a.endY===-y;
 const hasPin=(c,a)=>c.pins.some(p=>p.x===a.startX&&p.y===-a.startY&&!p.noConnected);
 const exclusive=(x,y)=>{
  const matches=lines.filter(({atom:a})=>end(a,x,y)||a.startX===x&&a.startY===-y);
  if(matches.length!==1||!end(matches[0].atom,x,y))return;
  const w=matches[0];
  if(lines.some(t=>t!==w&&t.atom.lineGroup===w.atom.lineGroup))return;
  if(!members.some(c=>hasPin(c,w.atom)))return;
  return w;
 };
 for(const finding of checkFlagAlign(model).deviations){
  if(finding.axis!=='x'||!finding.objects?.length||!cell.members.includes(finding.component))continue;
  const sign=finding.side==='left'?-1:1;
  const axis=sign*Math.max(...finding.objects.map(o=>sign*o.at[0]));
  for(const {at:[x,y],id} of finding.objects){
   if(axis===x)continue;
   const w=exclusive(x,y),flag=byId.get(id);
   if(!w||w.atom.startY!==-y||flag?.head.type!=='COMPONENT'||flag.atom.x!==x||flag.atom.y!==-y||
     !records.some(r=>r.head.type==='ATTR'&&r.atom.parentId===id&&r.atom.key==='Global Net Name'))
    throw Error('Column repair requires a bound single-terminal flag at '+x+','+y);
   edit.set(w.head.id,{...w.atom,endX:axis});
   edit.set(id,{...flag.atom,x:axis});
   for(const {head,atom} of records)if(head.type==='ATTR'&&atom.parentId===id&&(atom.valueVisible||atom.keyVisible)){
    if(!Number.isFinite(atom.x))throw Error('Unmeasured flag text '+id);
    edit.set(head.id,{...atom,x:atom.x+axis-x});
   }
   roots.add(id);roots.add(w.atom.lineGroup);
  }
 }
 for(const finding of checkLabelAlign(model).deviations){
  if(finding.kind!=='label-anchor-not-free-horizontal-end')continue;
  const [x,y]=finding.at,w=exclusive(x,y);
  if(!w||w.atom.startX!==x||w.atom.startY===-y)continue;
  const f=model.netflags.find(t=>t.kind==='sig'&&t.wireId===w.atom.lineGroup&&t.x===x&&t.y===y);
  const r=byId.get(f?.sourceAttrId);
  if(!f?.bbox||f.bboxEvidence!=='rendered'||r?.atom.key!=='NET'||r.atom.value!==finding.net||
    r.atom.parentId!==w.atom.lineGroup||!r.atom.valueVisible)throw Error('Missing measured endpoint at '+x+','+y);
  const owner=members.find(c=>hasPin(c,w.atom));
  const sign=x>=owner.x?1:-1;
  const peers=model.wires.filter(t=>t.line.length===4&&t.line[1]===t.line[3]&&
    (t.line[2]-t.line[0])*sign>0&&owner.pins.some(p=>p.x===t.line[0]&&p.y===t.line[1])&&
    model.netflags.some(g=>g.kind==='sig'&&g.x===t.line[2]&&g.y===t.line[3]));
  const width=f.bbox.maxX-f.bbox.minX;
  const target=peers.length?peers[0].line[2]:x+sign*grid*Math.ceil((width+2*grid)/grid);
  if(sign*(target-x)<width+grid)throw Error('Insufficient measured terminal width at '+x+','+y);
  const id=createHash('sha256').update('bend:'+w.head.id).digest('hex').slice(0,16);
  if(byId.has(id))throw Error('Duplicate endpoint segment '+id);
  add.push({head:{type:'LINE',ticket:++ticket,id},atom:{...w.atom,startX:x,startY:-y,endX:target}});
  edit.set(r.head.id,{...r.atom,x:target,align:sign>0?'RIGHT_BOTTOM':'LEFT_BOTTOM'});
  roots.add(w.atom.lineGroup);
 }
 if(!roots.size)throw Error('No measured endpoint repair in '+cellId);
 return {edit,add,drop:new Set(),stage:{name:cellId,roots:[...roots]},roots:[...roots],
  note:'Restore label ends and measured same-side columns',validate(source){
   const idx=new Map(readRecords(source).map(r=>[r.head.id,r.atom]));
   const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([k,a])=>JSON.stringify(a)!==JSON.stringify(idx.get(k)));
   return {pass:!missing.length,missing:missing.map(([id])=>id)};
  }};
}
