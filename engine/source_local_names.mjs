import {checkAdjacency,classOfNet} from './token_conformance.mjs';
import {tokenById} from './design_tokens.mjs';
import {translateSourceCells,stackSourcePartAnnotations} from './source_layout_ops.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {parseSource} from '../assert_source.mjs';
import {normalizeSupportBridgePlan} from './source_support_bridge_compact.mjs';
import {supportNameCorridorFindings} from './support_bridge_geometry.mjs';
import {pointOnWire} from './series_feed_roles.mjs';

const near=(a,b)=>Math.abs(a-b)<1e-6,up=n=>Math.ceil((n-1e-6)/5)*5;
const down=n=>Math.floor((n+1e-6)/5)*5;
const endpoint=(a,p)=>near(a.startX,p[0])&&near(-a.startY,p[1])||near(a.endX,p[0])&&near(-a.endY,p[1]);

// Preserve every physical branch and WIRE identity. Remove only the measured
// one-ended presentation leaf; anchor the real NET attribute at the served pin
// of the horizontal two-signal support part.
export function planLocalSignalNames(records,{model,nets,cellId,cellRegions=[],pinOwners,componentTypes}={}){
 const cell=cellRegions.find(c=>c.id===cellId);if(!cell)throw Error('Local names need one allocated functional cell');
 const findings=[...checkAdjacency(model,{nets,requireEvidence:true}).deviations.filter(d=>d.kind==='local-support-name-tail'),
  ...supportNameCorridorFindings(model,{nets,classify:classOfNet})].filter(d=>cell.members.includes(d.designator));
 if(!findings.length)throw Error('Local names need measured presentation tails or insufficient rendered-name corridors');
 const byId=new Map(records.map(r=>[r.head.id,r])),edit=new Map(),drop=new Set(),add=[],roots=new Set();
 const effective=r=>edit.get(r.head.id)||r.atom;
 const rename=(wire,target)=>{
  const labels=records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===wire&&r.atom.key==='NET'&&r.atom.valueVisible===true);
  if(labels.length!==1)throw Error('Local graph lacks one real visible network assignment');
  const label=labels[0],point=[label.atom.x,-label.atom.y],lines=records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===wire);
  const incident=lines.filter(r=>endpoint(r.atom,point));
  if(incident.length!==1||!near(incident[0].atom.startY,incident[0].atom.endY))throw Error('Local name is not a proven horizontal presentation leaf');
  const terminalName=findings.some(d=>d.kind==='local-support-name-corridor'&&model.components.find(c=>c.designator===d.designator)?.pins.some(p=>near(p.x,point[0])&&near(p.y,point[1])));
  if(!terminalName&&model.components.some(c=>c.pins.some(p=>near(p.x,point[0])&&near(p.y,point[1]))))throw Error('Local name leaf contains a component terminal');
  const keepLeaf=endpoint(effective(incident[0]),target);
  if(!keepLeaf&&!terminalName)drop.add(incident[0].head.id);roots.add(wire);
  let [x,y]=target,align;
  {
   const horizontal=lines.filter(r=>(keepLeaf||terminalName||r!==incident[0])&&near(-effective(r).startY,y)&&near(-effective(r).endY,y)&&endpoint(effective(r),[x,y]));
   if(horizontal.length!==1)throw Error('Served terminal is not one horizontal source endpoint');
   const h=effective(horizontal[0]),other=near(h.startX,x)?h.endX:h.startX;
   align=other>x?'LEFT_BOTTOM':'RIGHT_BOTTOM';
  }
  edit.set(label.head.id,{...label.atom,x,y:-y,rotation:0,align});
 };
 const supportTargets=new Map();
 for(const ref of new Set(findings.map(d=>d.designator))){
  const part=model.components.find(c=>c.designator===ref),gap=tokenById('T-LABEL-CROWD').value.minTextGap;
  const ends=part.pins.map(p=>{
   const lines=records.filter(r=>r.head.type==='LINE'&&near(-r.atom.startY,p.y)&&near(-r.atom.endY,p.y)&&endpoint(r.atom,[p.x,p.y]));
   if(lines.length!==1)throw Error('Support name requires one horizontal terminal escape');
   const line=lines[0],wire=line.atom.lineGroup,f=model.netflags.filter(f=>f.kind==='sig'&&f.wireId===wire);
   if(f.length!==1)throw Error('Support name requires one measured real label per signal graph');
   return {p,line,wire,width:f[0].bbox.maxX-f[0].bbox.minX,
    other:near(line.atom.startX,p.x)?line.atom.endX:line.atom.startX};
  });
  const left=ends.find(e=>e.p.rot===180),right=ends.find(e=>e.p.rot===0);
  if(!left||!right||left.other>=left.p.x||right.other<=right.p.x)throw Error('Support names lack outward nested corridors');
  let low=left.other+gap+left.width-left.p.x,high=right.other-gap-right.width-right.p.x;
  const dx=low<=0&&high>=0?0:high<0?down(high):up(low);
  if(dx<low-1e-6||dx>high+1e-6){
   if(!findings.some(d=>d.kind==='local-support-name-corridor'&&d.designator===ref))throw Error('Measured support-name envelopes do not fit between the physical spines');
   const side=dx<low?left:right,shift=dx<low?-up(low-dx):up(dx-high),spine=side.other;
   const owner=model.components.find(c=>c.designator===findings.find(d=>d.designator===ref).component);
   if(!cell.members.includes(owner?.designator))throw Error('Name corridor cannot cross functional cells');
   const branch=records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===side.wire);
   const served=owner.pins.filter(p=>nets[owner.designator]?.[p.num]===nets[part.designator]?.[side.p.num]);
   const physical=r=>[r.atom.startX,-r.atom.startY,r.atom.endX,-r.atom.endY];
   if(served.length!==1||branch.filter(r=>near(r.atom.startX,spine)&&near(r.atom.endX,spine)).length<1||
    branch.filter(r=>near(r.atom.startY,r.atom.endY)).length!==2||branch.some(r=>
     !(near(r.atom.startX,spine)&&near(r.atom.endX,spine))&&!(near(r.atom.startY,r.atom.endY)&&
      (endpoint(r.atom,[side.p.x,side.p.y])||endpoint(r.atom,[served[0].x,served[0].y]))))||
    model.components.some(c=>c!==part&&c.pins.some(p=>!served.includes(p)&&branch.some(r=>pointOnWire(p,physical(r)))))||
    model.netflags.some(f=>f.kind!=='sig'&&branch.some(r=>pointOnWire(f,physical(r)))))
    throw Error('Name corridor cannot move a shared or noncanonical spine');
   if(!cell.box||spine+shift<cell.box.minX||spine+shift>cell.box.maxX)throw Error('Name corridor lacks allocated lateral space');
   for(const r of branch){const a={...r.atom};if(near(a.startX,spine))a.startX+=shift;if(near(a.endX,spine))a.endX+=shift;edit.set(r.head.id,a);}
   side.other+=shift;roots.add(side.wire);
   low=left.other+gap+left.width-left.p.x;high=right.other-gap-right.width-right.p.x;
   if(dx<low-1e-6||dx>high+1e-6)throw Error('Measured support-name envelopes do not fit between the physical spines');
  }
  for(const [id,a] of translateSourceCells(records,[{id:part.id,roots:[part.id],dx,dy:0}]).edit)edit.set(id,a);
  for(const e of ends){const a={...effective(e.line)};
   if(near(a.startX,e.p.x)&&near(-a.startY,e.p.y))a.startX+=dx;else a.endX+=dx;
   edit.set(e.line.head.id,a);supportTargets.set(e.wire,[e.p.x+dx,e.p.y]);
  }
  roots.add(part.id);
 }
 const named=new Set();
 for(const d of findings){
  if(!cell.members.includes(d.component))throw Error('Local naming batch crosses functional cells');
  if(!named.has(d.wireId)){rename(d.wireId,supportTargets.get(d.wireId));named.add(d.wireId);}
  for(const ref of [d.designator,d.component])roots.add(model.components.find(c=>c.designator===ref).id);
 }
 for(const [wire,target] of supportTargets)if(!named.has(wire))rename(wire,target);
 const references=[...new Set(findings.map(d=>d.designator))]
  .filter(ref=>model.components.find(c=>c.designator===ref).attrs?.some(a=>a.valueVisible));
 if(references.length){
  const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
  const source=compileSourcePlan(baselineSource,{edit,drop,add},{pinOwners,componentTypes}).source;
  const twin=predictSourceCandidate(source,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes});
  stackSourcePartAnnotations(records,edit,enrichNetLabels(twin.model,source),references,
   {sideByDesignator:Object.fromEntries(references.map(ref=>[ref,'above']))});
 }
 const normalized=normalizeSupportBridgePlan(records,{edit,drop,add,roots:[...roots]},
  {model,nets,cellId,cellRegions,pinOwners,componentTypes,classify:classOfNet});
 for(const id of normalized.roots)roots.add(id);
 const validate=source=>{const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
  const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
  return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing,verifiedEdits:edit.size+add.length};};
 return {edit,drop,add,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,note:'Name complete two-signal support graphs beside their real serviced terminals'};
}
