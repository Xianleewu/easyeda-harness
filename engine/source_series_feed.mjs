import {inferSeriesFeedCells,seriesFeedFindings,rootsAt,wireRoot,pointOnWire} from './series_feed_roles.mjs';
import {classOfNet} from './token_conformance.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {HALF_GRID as G,GND_MIN_CLEARANCE} from './cell_helpers.mjs';
import {sourceRegionRoots,translateSourceCells,stackSourcePartAnnotations} from './source_layout_ops.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {parseSource} from '../assert_source.mjs';
import {normalizeParallelAnnotationPlan} from './source_parallel_annotations.mjs';
const one=(a,m)=>{if(a.length!==1)throw Error(m);return a[0];};
const up=n=>Math.ceil((n-1e-6)/G)*G,down=n=>Math.floor((n+1e-6)/G)*G;

// Static single-input feed, physically shared with its input bypass bank.
// Place the series element on the served input row; keep supply above that
// row and bypass below. No project identity, hand coordinates or search.
export function planSeriesFeed(records,{model,nets,cellId,cellRegions=[],pinOwners,componentTypes}={}){
 const cell=cellRegions.find(c=>c.id===cellId),role=one(inferSeriesFeedCells(model,{nets,classify:classOfNet})
  .filter(c=>c.refs.every(r=>cell?.members.includes(r))&&seriesFeedFindings([c]).length),
  'Series feed requires one measured complete local cell');
 const {resistor,signal,power,owner,served,supply,caps,signalRoot,powerRoot}=role;
 if(served.rot!==0||supply.rot!==0||served.x!==supply.x||supply.y<=served.y)
  throw Error('Series feed requires an ordered right-side input bank');
 const byId=new Map(records.map(r=>[r.head.id,r])),edit=new Map(),drop=new Set(),add=[],roots=new Set(sourceRegionRoots(records,model,cell.members));
 const exclusive=(root,refs)=>{if(model.components.some(c=>!refs.includes(c.designator)&&c.pins.some(p=>model.wires.some(w=>wireRoot(w.id)===root&&pointOnWire(p,w.line)))))
  throw Error('Series feed cannot reconstruct a shared physical source root');};
 exclusive(signalRoot,[owner.designator,resistor.designator]);exclusive(powerRoot,[owner.designator,resistor.designator,...caps.map(c=>c.designator)]);
 const flagsAt=root=>model.netflags.filter(f=>f.kind!=='sig'&&model.wires.some(w=>wireRoot(w.id)===root&&pointOnWire(f,w.line)));
 const powerFlag=one(flagsAt(powerRoot),'Series feed needs one measured supply flag');
 if(powerFlag.rotation!==270||!powerFlag.nameBox)throw Error('Series feed requires an outward right-facing measured supply name');
 const lg=localGeom(resistor),poses=[0,90,180,270].map(rotation=>({rotation,g:placeGeom(lg,0,0,rotation,!!resistor.mirror)}));
 const pose=one(poses.filter(({g})=>g.pins.find(p=>String(p.num)===String(signal.num))?.rot===180&&
  g.pins.find(p=>String(p.num)===String(power.num))?.rot===0),'Series feed has no unique horizontal numbered pose');
 const rel=pose.g.pins.find(p=>String(p.num)===String(signal.num));
 const centerX=up(served.x+2*G-rel.x),centerY=served.y-rel.y;
 const move=(part,x,y,rotation=part.rotation)=>{
  for(const [id,a] of translateSourceCells(records,[{id:part.id,roots:[part.id],dx:x-part.x,dy:y-part.y}],{grid:0}).edit)edit.set(id,a);
  edit.set(part.id,{...byId.get(part.id).atom,x,y:-y,rotation});roots.add(part.id);
  return {...part,...placeGeom(localGeom(part),x,y,rotation,!!part.mirror),x,y,rotation};
 };
 const r=move(resistor,centerX,centerY,pose.rotation),rs=r.pins.find(p=>String(p.num)===String(signal.num)),rp=r.pins.find(p=>String(p.num)===String(power.num));
 const spine=up(rp.x+2*G);
 const visible=resistor.attrs.filter(a=>a.valueVisible&&a.bbox),height=up(Math.max(...visible.map(a=>a.bbox.maxY-a.bbox.minY))+2)+
  Math.min(...visible.map(a=>a.bbox.maxY-a.bbox.minY));
 if(visible.length!==2)throw Error('Series feed lacks a complete measured annotation pair');
 const busY=down(r.bbox.minY-height-2*G);
 const capPins=caps.map(c=>({c,p:one(c.pins.filter(p=>nets[c.designator]?.[p.num]===nets[resistor.designator][power.num]),'Series feed cap supply is ambiguous'),
  g:one(c.pins.filter(p=>classOfNet(nets[c.designator]?.[p.num]||'')==='ground'),'Series feed cap return is ambiguous')}));
 if(capPins.some(e=>e.p.rot!==90||e.g.rot!==270||e.p.x!==e.g.x||e.p.x<rs.x))throw Error('Series feed bypass bank has unsupported axes or ordering');
 const byX=capPins.slice().sort((a,b)=>a.p.x-b.p.x);
 if(spine<byX[0].p.x||spine>byX.at(-1).p.x)throw Error('Series feed lacks a bounded bypass spine');
 const placedCaps=capPins.map(e=>({...e,moved:move(e.c,e.c.x,busY-GND_MIN_CLEARANCE-(e.p.y-e.c.y))}));
 const ids=new Set(byId.keys());let seq=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
 const reset=root=>{for(const rec of records)if(rec.head.type==='LINE'&&rec.atom.lineGroup===root)drop.add(rec.head.id);roots.add(root);};
 const append=(root,points)=>{const donor=one(records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===root).slice(0,1),'Series feed has no line donor').atom;
  for(let i=0;i+1<points.length;i++){const a=points[i],b=points[i+1];if(a[0]===b[0]&&a[1]===b[1])continue;
   if(a[0]!==b[0]&&a[1]!==b[1])throw Error('Series feed attempted a diagonal');let id;do{id=`de${(seq++).toString(16).padStart(14,'0')}`;}while(ids.has(id));ids.add(id);
   add.push({head:{type:'LINE',id,ticket:ticket++},atom:{...donor,lineGroup:root,startX:a[0],startY:-a[1],endX:b[0],endY:-b[1]}});
  }};
 reset(signalRoot);append(signalRoot,[[served.x,served.y],[rs.x,rs.y]]);
 reset(powerRoot);append(powerRoot,[[supply.x,supply.y],[spine,supply.y],[spine,rp.y],[spine,busY]]);
 append(powerRoot,[[rp.x,rp.y],[spine,rp.y]]);
 const tapXs=[...new Set([spine,...placedCaps.map(e=>e.moved.pins.find(p=>String(p.num)===String(e.p.num)).x)])].sort((a,b)=>a-b);
 for(let i=0;i+1<tapXs.length;i++)append(powerRoot,[[tapXs[i],busY],[tapXs[i+1],busY]]);
 for(const e of placedCaps){
  const p=e.moved.pins.find(p=>String(p.num)===String(e.p.num)),g=e.moved.pins.find(p=>String(p.num)===String(e.g.num));
  append(powerRoot,[[p.x,p.y],[p.x,busY]]);
  const gr=one(rootsAt(model,e.g),'Series feed cap return root is ambiguous'),flag=one(flagsAt(gr),'Series feed cap needs one bound return');exclusive(gr,[e.c.designator]);
  if(flag.rotation!==0||flag.x!==g.x||flag.y>g.y-GND_MIN_CLEARANCE||flag.nameVisible)throw Error('Series feed cap has no retained downward return corridor');
  reset(gr);append(gr,[[g.x,g.y],[flag.x,flag.y]]);
 }
 const flagX=up(spine+2*G);
 for(const [id,a] of translateSourceCells(records,[{id:powerFlag.id,roots:[powerFlag.id],dx:flagX-powerFlag.x,dy:rp.y-powerFlag.y}],{grid:0}).edit)edit.set(id,a);
 append(powerRoot,[[spine,rp.y],[flagX,rp.y]]);
 const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n'),plan={edit,drop,add};
 const predict=()=>{const source=compileSourcePlan(baselineSource,plan,{pinOwners,componentTypes}).source;
  const twin=predictSourceCandidate(source,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes});return {source,model:enrichNetLabels(twin.model,source)};};
 const candidate=predict(),stack=stackSourcePartAnnotations(parseSource(candidate.source),new Map(),candidate.model,[resistor.designator,...caps.map(c=>c.designator)],
  {sideByDesignator:{[resistor.designator]:'above'}});
 for(const [id,a] of stack.edit)edit.set(id,a);
 normalizeParallelAnnotationPlan(records,plan,{model,nets,classify:classOfNet,cellId,cellRegions,pinOwners,componentTypes});
 for(const id of plan.roots||[])roots.add(id);
 const validate=source=>{const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom])),missing=[...edit,...add.map(r=>[r.head.id,r.atom])]
  .filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
  return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing};};
 return {...plan,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,note:'Construct one complete static series feed and input bypass bank without rail foldback'};
}
