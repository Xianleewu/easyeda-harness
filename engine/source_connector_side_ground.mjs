import {checkConnectorMountingPins} from './token_conformance.mjs';
import {rootsAt,wireRoot,pointOnWire} from './series_feed_roles.mjs';
import {GND_MIN_CLEARANCE,HALF_GRID as G} from './cell_helpers.mjs';
import {translateSourceCells} from './source_layout_ops.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {parseSource} from '../assert_source.mjs';
const one=(a,msg)=>{if(a.length!==1)throw Error(msg);return a[0];};

// Separate already grounded mounting metal by symbol side. Reuse the bound
// built-in glyph; never create fake text or caller-specified electrical nets.
export function planConnectorSideGround(records,{model,nets,profiles=[],cellId,cellRegions=[]}={}){
 const cell=cellRegions.find(c=>c.id===cellId);if(!cell)throw Error('Connector side return needs a declared functional cell');
 const findings=checkConnectorMountingPins(model,{nets,profiles}).deviations.filter(d=>d.kind==='connector-mount-cross-side-return'&&cell.members.includes(d.component));
 if(!findings.length)throw Error('Connector side return has no measured cross-side graph');
 const byId=new Map(records.map(r=>[r.head.id,r])),edit=new Map(),drop=new Set(),add=[],roots=new Set(),occupied=new Set(byId.keys());
 let seq=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
 const id=()=>{let value;do{value=`ce${(seq++).toString(16).padStart(14,'0')}`;}while(occupied.has(value));occupied.add(value);return value;};
 const append=(type,atom)=>{const record={head:{type,id:id(),ticket:ticket++},atom};add.push(record);return record.head.id;};
 for(const d of findings){
  const c=one(model.components.filter(c=>c.designator===d.component),'Connector side return needs exact owner geometry');
  const pins=d.pins.map(p=>one(c.pins.filter(q=>String(q.num)===p.pin),'Mounting terminal is ambiguous'));
  if(pins.some(p=>![90,270].includes(p.rot)))throw Error('Connector side return currently requires proven top/bottom escapes');
  const wire=one([...new Set(pins.flatMap(p=>rootsAt(model,p)))],'Connector side return requires one old physical root');
  const ws=model.wires.filter(w=>wireRoot(w.id)===wire);
  if(model.components.some(o=>o.pins?.some(p=>ws.some(w=>pointOnWire(p,w.line))&&!(o===c&&pins.includes(p)))))
   throw Error('Connector side return cannot reconstruct a shared ground root');
  const flag=one(model.netflags.filter(f=>f.id&&f.type!=='netport'&&ws.some(w=>pointOnWire(f,w.line))),'Connector return needs one bound built-in ground donor');
  if(!flag.bbox||!byId.has(flag.id)||!byId.has(wire))throw Error('Connector return lacks bound source geometry');
  const groundNets=[...new Set(pins.map(p=>nets[c.designator]?.[p.num]))];
  if(groundNets.length!==1||groundNets[0]!==flag.net)throw Error('Connector side ground domains disagree');
  const lines=records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===wire);
  if(!lines.length)throw Error('Connector side return lacks source lines');
  for(const line of lines)drop.add(line.head.id);
  for(const a of records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===wire&&r.atom.key==='NET'))drop.add(a.head.id);
  const groups=[90,270].map(rotation=>pins.filter(p=>p.rot===rotation)).filter(a=>a.length);
  // Keep the existing root/flag for the bottom side and instantiate the other
  // side from the exact same bound source identity. Same-side rows share a bus.
  groups.sort((a,b)=>b[0].rot-a[0].rot);
  for(const [i,group] of groups.entries()){
   const upward=group[0].rot===90,y=(upward?Math.max(...group.map(p=>p.y))+GND_MIN_CLEARANCE:Math.min(...group.map(p=>p.y))-GND_MIN_CLEARANCE);
   const rotation=upward?90:0,x=Math.max(...group.map(p=>p.x))+(upward?2*G:0);
   const bbox=placeGeom(localGeom({...flag,pins:[],attrs:[]}),x,y,rotation,!!flag.mirror).bbox;
   if(upward?bbox.minX<=x:bbox.maxY>=y)throw Error('Connector return donor has unsupported outward ground geometry');
   let newWire=wire,newFlag=flag.id;
   if(i){newWire=append('WIRE',{...byId.get(wire).atom});newFlag=append('COMPONENT',{...byId.get(flag.id).atom,x,y:-y,rotation});
    for(const r of records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===flag.id)){
     const atom={...r.atom,parentId:newFlag,valueVisible:false,keyVisible:false};
     if(Number.isFinite(atom.x))atom.x+=x-flag.x;if(Number.isFinite(atom.y))atom.y-=y-flag.y;
     append('ATTR',atom);
    }
   }else{
    for(const [id,a] of translateSourceCells(records,[{id:flag.id,roots:[flag.id],dx:x-flag.x,dy:y-flag.y}],{grid:0}).edit)edit.set(id,a);
    edit.set(flag.id,{...byId.get(flag.id).atom,x,y:-y,rotation});
    for(const a of records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===flag.id))edit.set(a.head.id,{...(edit.get(a.head.id)||a.atom),valueVisible:false,keyVisible:false});
   }
   roots.add(newWire);roots.add(newFlag);
   const line=(a,b)=>{if(a[0]===b[0]&&a[1]===b[1])return;append('LINE',{...lines[0].atom,lineGroup:newWire,startX:a[0],startY:-a[1],endX:b[0],endY:-b[1]});};
   for(const p of group)line([p.x,p.y],[p.x,y]);
   const xs=[...new Set([...group.map(p=>p.x),x])].sort((a,b)=>a-b);
   for(let j=0;j+1<xs.length;j++)line([xs[j],y],[xs[j+1],y]);
  }
  roots.add(c.id);
 }
 const validate=source=>{const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
  const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
  return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing};};
 return {edit,drop,add,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,findings,note:'Replace cross-side wraparound mounting bus with independent local built-in ground endpoints'};
}

export function normalizeConnectorSideGroundPlan(records,plan,options){
 const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const stagedSource=compileSourcePlan(baselineSource,plan,options).source;
 const twin=predictSourceCandidate(stagedSource,{baselineSource,baselineGeometry:options.model,baselineNets:options.nets,componentTypes:options.componentTypes});
 const model=enrichNetLabels(twin.model,stagedSource),cell=options.cellRegions.find(c=>c.id===options.cellId);
 if(!checkConnectorMountingPins(model,{nets:twin.nets,profiles:options.profiles}).deviations.some(d=>d.kind==='connector-mount-cross-side-return'&&cell.members.includes(d.component)))return plan;
 const normal=planConnectorSideGround(parseSource(stagedSource),{...options,model,nets:twin.nets});
 const finalRecords=parseSource(compileSourcePlan(stagedSource,normal,options).source),before=new Map(records.map(r=>[r.head.id,r])),after=new Map(finalRecords.map(r=>[r.head.id,r]));
 plan.edit.clear();plan.drop.clear();plan.add.length=0;
 for(const r of records){const a=after.get(r.head.id);if(!a)plan.drop.add(r.head.id);else if(JSON.stringify(a.atom)!==JSON.stringify(r.atom))plan.edit.set(r.head.id,a.atom);}
 for(const r of finalRecords)if(!before.has(r.head.id))plan.add.push(r);
 plan.roots=[...new Set([...plan.roots,...normal.roots])];plan.stage.roots=plan.roots;
 return plan;
}
