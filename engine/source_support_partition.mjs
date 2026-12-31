import {checkCellSpacing,classOfNet} from './token_conformance.mjs';
import {tokenById} from './design_tokens.mjs';
import {buildRegionEvidence} from './region_evidence.mjs';
import {sourceRegionRoots,translateSourceCells,stackSourcePartAnnotations} from './source_layout_ops.mjs';
import {planVerticalDecoupling} from './source_vertical_decoupling.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {parseSource} from '../assert_source.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {attachedFlagNamePlacement} from './flag_typography.mjs';

const up=n=>Math.ceil((n-1e-6)/5)*5,near=(a,b)=>Math.abs(a-b)<1e-6;
const one=(a,message)=>{if(a.length!==1)throw Error(message);return a[0];};
const on=(p,l)=>near(l[0],l[2])?near(p.x,l[0])&&p.y>=Math.min(l[1],l[3])-1e-6&&p.y<=Math.max(l[1],l[3])+1e-6:
 near(l[1],l[3])&&near(p.y,l[1])&&p.x>=Math.min(l[0],l[2])-1e-6&&p.x<=Math.max(l[0],l[2])+1e-6;

// Compact the downstream core's upper supply cell, then separate its declared
// upper input cell. Rebuild the complete input supply bank outside signal-name
// envelopes; preserve downward returns and the enclosing module reading row.
export function planSupportCellSeparation(records,options={}){
 const {model,nets,cellId,cellRegions=[],moduleRegions=[],pinOwners,componentTypes}=options;
 const cells=buildRegionEvidence(model,cellRegions),cell=one(cells.filter(c=>c.id===cellId),'Support partition needs one cell');
 const defect=one(checkCellSpacing(model,{cellRegions:cells}).deviations.filter(d=>d.kind==='cell-flow-reversed'&&d.cell===cellId),
  'Support partition needs one measured reversed relation');
 if(defect.axis!=='y'||defect.direction!=='decreasing')throw Error('Support partition requires a declared upper input cell');
 const peer=one(cells.filter(c=>c.id===defect.peer),'Support partition peer is ambiguous');
 const caps=model.components.filter(c=>cell.members.includes(c.designator)&&/^C\d/i.test(c.designator||'')&&c.pins?.length===2&&
  c.pins.some(p=>classOfNet(nets[c.designator]?.[p.num]||'')==='power')&&c.pins.some(p=>classOfNet(nets[c.designator]?.[p.num]||'')==='ground'));
 if(caps.length!==1)throw Error('Support partition requires one proven decoupling branch');
 const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 let source=baselineSource,current=records,geometry=model,currentNets=nets;const roots=new Set();
 const step=plan=>{
  source=compileSourcePlan(source,plan,{pinOwners,componentTypes}).source;current=parseSource(source);
  const twin=predictSourceCandidate(source,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes});
  geometry=enrichNetLabels(twin.model,source);currentNets=twin.nets;
  for(const id of plan.roots||[])roots.add(id);
 };
 step(planVerticalDecoupling(current,{...options,model:geometry,nets:currentNets,cellId:peer.id,moduleRegions:[],compact:true}));
 const withoutCap=buildRegionEvidence(geometry,cellRegions.map(c=>c.id===cellId?{...c,members:c.members.filter(r=>r!==caps[0].designator)}:c)).find(c=>c.id===cellId);
 const peerBox=buildRegionEvidence(geometry,cellRegions).find(c=>c.id===peer.id).contentBox;
 const dy=up(Math.max(0,peerBox.maxY+tokenById('T-CELL-SPACING').value.minGap-withoutCap.contentBox.minY));
 const sensorRoots=sourceRegionRoots(current,geometry,cell.members);
 step({...translateSourceCells(current,[{id:cellId,roots:sensorRoots,dx:0,dy}]),roots:sensorRoots});
 const remaining=checkCellSpacing(geometry,{cellRegions:buildRegionEvidence(geometry,cellRegions)}).deviations;
 if(remaining.some(d=>d.kind==='cell-flow-reversed'&&d.cell===cellId||
  ['cell-gap','cell-overlap'].includes(d.kind)&&[d.a,d.b].includes(cellId)&&[d.a,d.b].includes(peer.id)))
  step(planVerticalDecoupling(current,{...options,model:geometry,nets:currentNets,moduleRegions:[],reflow:true}));
 const feedEdit=new Map(),feedRoots=new Set();
 for(const c of geometry.components.filter(c=>cell.members.includes(c.designator)&&/^R\d/i.test(c.designator||'')&&c.pins?.length===2)){
  const powers=c.pins.filter(p=>classOfNet(currentNets[c.designator]?.[p.num]||'')==='power');
  if(powers.length!==1||powers[0].rot!==90)continue;const p=powers[0];
  const wires=geometry.wires.filter(w=>on(p,w.line)),wire=one([...new Set(wires.map(w=>String(w.id).replace(/#\d+$/,'')))],'Power feed root is ambiguous');
  const lines=current.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===wire);
  if(lines.length!==1||lines[0].atom.startX!==lines[0].atom.endX)throw Error('Power feed is not an exclusive straight branch');
  if(geometry.components.some(o=>o!==c&&o.pins.some(q=>geometry.wires.some(w=>String(w.id).replace(/#\d+$/,'')===wire&&on(q,w.line)))))
   throw Error('Power feed is shared by another component');
  const flag=one(geometry.netflags.filter(f=>f.kind!=='sig'&&geometry.wires.some(w=>String(w.id).replace(/#\d+$/,'')===wire&&on(f,w.line))),
   'Power feed needs one real bound flag');
  if(flag.rotation!==0||!near(flag.x,p.x))throw Error('Power feed lacks a normal outward glyph');
  const glyph=placeGeom(localGeom({...flag,attrs:[],pins:[]}),0,0,0,false).bbox;
  const y=up(p.y+tokenById('T-GRID').value.grid-glyph.minY);if(y>=flag.y)continue;
  for(const [id,a] of translateSourceCells(current,[{id:flag.id,roots:[flag.id],dx:0,dy:y-flag.y}]).edit)feedEdit.set(id,a);
  const bbox=placeGeom(localGeom({...flag,attrs:[],pins:[]}),flag.x,y,0,false).bbox;
  for(const r of current)if(r.head.type==='ATTR'&&r.atom.parentId===flag.id&&r.atom.key==='Global Net Name'&&r.atom.valueVisible===true)
   feedEdit.set(r.head.id,{...r.atom,...attachedFlagNamePlacement({...flag,y,bbox},5)});
  const l=lines[0],a={...l.atom};if(near(-a.startY,flag.y))a.startY=-y;else if(near(-a.endY,flag.y))a.endY=-y;else throw Error('Power feed flag is not a source endpoint');
  feedEdit.set(l.head.id,a);feedRoots.add(wire);feedRoots.add(flag.id);
 }
 step({edit:feedEdit,roots:[...feedRoots]});
 const module=one(moduleRegions.filter(m=>m.id===cell.module),'Support partition requires one enclosing module');
 const clocks=geometry.components.filter(c=>module.members.includes(c.designator)&&/^[XY]\d/i.test(c.designator||''));
 if(clocks.length){const edit=new Map();stackSourcePartAnnotations(current,edit,geometry,clocks.map(c=>c.designator));step({edit,roots:clocks.map(c=>c.id)});}
 const measuredModule=buildRegionEvidence(geometry,moduleRegions).find(m=>m.id===cell.module),row=module.readingRow;
 if(row){
  const b=measuredModule.readingBox??measuredModule.contentBox,s=row.axis.toUpperCase(),actual=row.align==='center'?(b['min'+s]+b['max'+s])/2:b[row.align+s],shift=Math.round((row.at-actual)/5)*5;
  if(shift){const moduleRoots=sourceRegionRoots(current,geometry,module.members);
   step({...translateSourceCells(current,[{id:module.id,roots:moduleRoots,dx:row.axis==='x'?shift:0,dy:row.axis==='y'?shift:0}]),roots:moduleRoots});}
 }
 const beforeById=new Map(records.map(r=>[r.head.id,r])),afterById=new Map(current.map(r=>[r.head.id,r])),edit=new Map(),drop=new Set(),add=[];
 for(const r of records)if(r.head.id){const a=afterById.get(r.head.id);if(!a)drop.add(r.head.id);else if(JSON.stringify(a.atom)!==JSON.stringify(r.atom))edit.set(r.head.id,a.atom);}
 for(const r of current)if(r.head.id&&!beforeById.has(r.head.id))add.push(r);
 const validate=s=>{const actual=new Map(parseSource(s).map(r=>[r.head.id,r.atom]));
  const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
  return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing,verifiedEdits:edit.size+add.length};};
 return {edit,drop,add,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,
  note:'Separate complete support cells, rebuild supply corridors and preserve the module reading row'};
}
