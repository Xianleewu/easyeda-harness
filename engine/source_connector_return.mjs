import { checkConnectorMountingPins } from './token_conformance.mjs';
import { inverseBBox, placeBBox } from './eda_transform.mjs';
import { attachedFlagNamePlacement } from './flag_typography.mjs';
import { translateSourceCells } from './source_layout_ops.mjs';
import { parseSource } from '../assert_source.mjs';
import {planConnectorSideGround} from './source_connector_side_ground.mjs';

const eps=1e-6,root=w=>String(w.id||'').replace(/#\d+$/,'');
const on=(p,l)=>l[0]===l[2]?Math.abs(p.x-l[0])<eps&&p.y>=Math.min(l[1],l[3])-eps&&p.y<=Math.max(l[1],l[3])+eps:
 l[1]===l[3]&&Math.abs(p.y-l[1])<eps&&p.x>=Math.min(l[0],l[2])-eps&&p.x<=Math.max(l[0],l[2])+eps;
const one=(xs,msg)=>{if(xs.length!==1)throw new Error(msg);return xs[0];};

// Separate cross-side mounting returns first. Legacy downward-return repair
// remains below for supported same-side graphs. Callers supply roles and cells,
// never component coordinates; shared corridors fail before writing.
export function planConnectorReturn(records,{model,nets,profiles=[],cellId,cellRegions=[]}={}){
 const cell=cellRegions.find(c=>c.id===cellId);
 if(!cell)throw new Error('Connector return requires one measured functional cell');
 if(checkConnectorMountingPins(model,{nets,profiles}).deviations.some(d=>d.kind==='connector-mount-cross-side-return'&&cell.members.includes(d.component)))
  return planConnectorSideGround(records,{model,nets,profiles,cellId,cellRegions});
 const findings=checkConnectorMountingPins(model,{nets,profiles}).deviations.filter(d=>d.kind==='connector-mount-ground-not-downward'&&cell.members.includes(d.component));
 if(!findings.length)throw new Error('Connector return has no measured downward-return defect');
 const byId=new Map(records.map(r=>[r.head.id,r])),edit=new Map(),drop=new Set(),add=[],roots=new Set(),occupied=new Set(byId.keys());
 let seq=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
 for(const d of findings){
  const c=model.components.find(c=>c.designator===d.component),f=model.netflags.find(f=>f.id===d.flag);
  if(!c?.bbox||!f?.bbox)throw new Error('Connector return lacks exact symbol geometry');
  const wire=one([...new Set(model.wires.filter(w=>on(f,w.line)).map(root))],'Connector ground root is ambiguous');
  const ws=model.wires.filter(w=>root(w)===wire),lines=records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===wire);
  const pins=c.pins.filter(p=>ws.some(w=>on(p,w.line)));
  if(pins.length<2||pins.some(p=>![90,270].includes(p.rot)))throw new Error('Connector return requires a top/bottom escape pair');
  if(model.components.some(o=>o!==c&&o.pins.some(p=>ws.some(w=>on(p,w.line)))))throw new Error('Connector return cannot reconstruct a shared ground root');
  const verticals=ws.filter(w=>w.line[0]===w.line[2]&&w.line[0]>c.bbox.maxX+5);
  const x=one([...new Set(verticals.map(w=>w.line[0]))],'Connector return requires one proven external spine');
  const branches=ws.filter(w=>w.line[1]===w.line[3]&&w.line.includes(x)&&pins.some(p=>ws.some(v=>v.line[0]===p.x&&v.line[2]===p.x&&on(p,v.line)&&on({x:p.x,y:w.line[1]},v.line))));
  if(branches.length!==pins.length)throw new Error('Connector return cannot prove each outward escape branch');
  const branchYs=branches.map(w=>w.line[1]),minY=Math.min(...branchYs),maxY=Math.max(...branchYs),y=minY-20;
  const movable=ws.filter(w=>(!branches.includes(w)&&w.line[0]===x&&w.line[2]===x)||on(f,w.line));
  for(const w of movable){const a=w.line;
   const source=one(lines.filter(r=>Math.abs(r.atom.startX-a[0])<eps&&Math.abs(r.atom.startY+a[1])<eps&&Math.abs(r.atom.endX-a[2])<eps&&Math.abs(r.atom.endY+a[3])<eps),
    'Connector return source segment is ambiguous');drop.add(source.head.id);
  }
  const donor=lines[0].atom,ys=[...new Set([y,...branchYs])].sort((a,b)=>a-b);
  for(let i=0;i+1<ys.length;i++){
   let id;do{id=`cb${(seq++).toString(16).padStart(14,'0')}`;}while(occupied.has(id));occupied.add(id);
   add.push({head:{type:'LINE',id,ticket:ticket++},atom:{...donor,startX:x,startY:-ys[i],endX:x,endY:-ys[i+1]}});
  }
  if(ys.at(-1)!==maxY)throw new Error('Connector return spine endpoints are inconsistent');
  for(const [id,a] of translateSourceCells(records,[{id:f.id,roots:[f.id],dx:x-f.x,dy:y-f.y}],{grid:0}).edit)edit.set(id,a);
  edit.set(f.id,{...byId.get(f.id).atom,x,y:-y,rotation:0});
  const bbox=placeBBox(inverseBBox(f.bbox,f.x,f.y,f.rotation,!!f.mirror),x,y,0,!!f.mirror);
  for(const r of records)if(r.head.type==='ATTR'&&r.atom.parentId===f.id&&r.atom.key==='Global Net Name'&&r.atom.valueVisible===true)
   edit.set(r.head.id,{...r.atom,...attachedFlagNamePlacement({...f,x,y,rotation:0,bbox},5)});
  for(const id of [c.id,wire,f.id])roots.add(id);
 }
 const validate=source=>{
  const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
  const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
  return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing,verifiedEdits:edit.size+add.length};
 };
 return {edit,drop,add,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,findings,note:'Terminate the complete mounting return spine downward, preserving outward pin escapes'};
}
