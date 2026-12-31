import { checkAdjacency,classOfNet } from './token_conformance.mjs';
import { localGeom, placeGeom } from './local_geom.mjs';
import { translateSourceCells } from './source_layout_ops.mjs';
import { parseSource } from '../assert_source.mjs';
import {planSupportBridgeCompact,normalizeSupportBridgePlan} from './source_support_bridge_compact.mjs';

const eps=1e-6,key=p=>p.map(n=>Math.round(n*1e6)/1e6).join(',');
const on=(p,l)=>l[0]===l[2]?Math.abs(p[0]-l[0])<eps&&p[1]>=Math.min(l[1],l[3])-eps&&p[1]<=Math.max(l[1],l[3])+eps:
  l[1]===l[3]&&Math.abs(p[1]-l[1])<eps&&p[0]>=Math.min(l[0],l[2])-eps&&p[0]<=Math.max(l[0],l[2])+eps;
const root=w=>String(w.id||'').replace(/#\d+$/,'');
const lineOf=r=>[r.atom.startX,-r.atom.startY,r.atom.endX,-r.atom.endY];

// A local two-signal support bridge over opposing horizontal device pins.
// Move the complete passive above its owner, peel only its exclusive old
// branch, and attach both numbered ends to existing local source wire roots.
export function planLocalSupportBridge(records,{model,nets,cellId,cellRegions=[],pinOwners,componentTypes}={}){
  const cell=cellRegions.find(c=>c.id===cellId);
  if(!cell?.members?.length||!model||!nets)throw new Error('Support bridge requires a measured functional cell and authoritative nets');
  if(checkAdjacency(model,{nets,requireEvidence:true}).deviations.some(d=>d.kind==='local-support-bridge-slack'&&cell.members.includes(d.designator)))
    return planSupportBridgeCompact(records,{model,nets,classify:classOfNet,cellId,cellRegions});
  const findings=checkAdjacency(model,{nets,requireEvidence:true}).deviations.filter(d=>d.kind==='local-support-bridge-not-direct'&&cell.members.includes(d.designator));
  // One shared-owner bridge is one bounded support subcell. Ambiguous or
  // interacting bridge banks need a separate pattern, never coordinate trials.
  if(findings.length!==1)throw new Error('Support bridge requires exactly one measured missing local branch');
  const finding=findings[0],cap=model.components.find(c=>c.designator===finding.designator),owner=model.components.find(c=>c.designator===finding.component);
  if(!cell.members.includes(owner?.designator))throw new Error('Support bridge cannot cross functional cells');
  const mapped=nets[cap.designator],ends=cap.pins.map(p=>({pin:p,net:mapped[p.num],served:owner.pins.filter(q=>(nets[owner.designator]||{})[q.num]===mapped[p.num])}));
  if(ends.some(e=>e.served.length!==1)||Math.abs(ends[0].served[0].y-ends[1].served[0].y)>eps||
    !ends.every(e=>[0,180].includes(e.served[0].rot))||ends[0].served[0].rot===ends[1].served[0].rot)
    throw new Error('Support bridge pattern requires two opposing horizontal served pins on one row');
  const missing=ends.find(e=>String(e.pin.num)===finding.pin),direct=ends.find(e=>e!==missing);
  const rootsAt=p=>[...new Set((model.wires||[]).filter(w=>on([p.x,p.y],w.line)).map(root))];
  const oldRoot=rootsAt(missing.pin),keeper=rootsAt(missing.served[0]),directRoot=rootsAt(direct.pin);
  if([oldRoot,keeper,directRoot].some(a=>a.length!==1)||oldRoot[0]===keeper[0]||directRoot[0]===oldRoot[0])
    throw new Error('Support bridge source roots are ambiguous');
  const oldLines=records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===oldRoot[0]);
  if((model.components||[]).some(c=>c!==cap&&(c.pins||[]).some(p=>oldLines.some(l=>on([p.x,p.y],lineOf(l))))))
    throw new Error('Support bridge remote root serves another component');
  if((model.netflags||[]).some(f=>f.kind!=='sig'&&oldLines.some(l=>on([f.x,f.y],lineOf(l)))))
    throw new Error('Support bridge remote root contains a supply endpoint');
  const lg=localGeom(cap);
  const poses=[0,90,180,270].map(rotation=>({rotation,geom:placeGeom(lg,owner.x,0,rotation,!!cap.mirror)}))
    .filter(p=>ends.every(e=>{const pin=p.geom.pins.find(q=>q.num===e.pin.num);return Math.abs(pin.y)<eps&&
      Math.sign(pin.x-owner.x)===(e.served[0].rot===0?1:-1);}));
  if(poses.length!==1)throw new Error('Support bridge has no unique horizontal numbered-pin orientation');
  const pose=poses[0],body=pose.geom.bbox;
  const ignoreLabels=new Set([oldRoot[0]]);
  const obstacles=[...(model.components||[]).filter(c=>c!==cap).flatMap(c=>[c.bbox,...(c.attrs||[]).filter(a=>a.valueVisible||a.keyVisible).map(a=>a.bbox)]),
    ...(model.netflags||[]).filter(f=>!ignoreLabels.has(f.wireId)).flatMap(f=>[f.bbox,f.nameBox])].filter(Boolean);
  const row=missing.served[0].y;
  const ceiling=Math.max(owner.bbox.maxY,...obstacles.filter(b=>b.maxX>body.minX&&b.minX<body.maxX&&b.maxY>=row).map(b=>b.maxY));
  const y=Math.ceil((ceiling-body.minY+10)/5)*5;
  if(cell.contentBox&&y+body.maxY>cell.contentBox.maxY+eps)throw new Error('Support bridge has no allocated upper corridor');
  const placed=placeGeom(lg,owner.x,y,pose.rotation,!!cap.mirror);
  const moved=translateSourceCells(records,[{id:cap.designator,roots:[cap.id],dx:owner.x-cap.x,dy:y-cap.y}]);
  const edit=moved.edit,drop=new Set([oldRoot[0]]),add=[];
  const component=records.find(r=>r.head.id===cap.id);
  edit.set(cap.id,{...component.atom,x:owner.x,y:-y,rotation:pose.rotation});

  // Peel the old exclusive limb up to its first shared vertex. Protect every
  // other numbered terminal and every visible name anchor along that graph.
  const branchLines=records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===directRoot[0]);
  const adjacency=new Map();
  for(const r of branchLines){const l=lineOf(r);for(const p of [l.slice(0,2),l.slice(2,4)]){
    if(!adjacency.has(key(p)))adjacency.set(key(p),[]);adjacency.get(key(p)).push(r);
  }}
  const protectedPoints=new Set((model.components||[]).flatMap(c=>(c.pins||[]).filter(p=>c!==cap||p!==direct.pin).map(p=>key([p.x,p.y]))));
  for(const r of records)if(r.head.type==='ATTR'&&r.atom.parentId===directRoot[0]&&r.atom.valueVisible===true)protectedPoints.add(key([r.atom.x,-r.atom.y]));
  let cursor=[direct.pin.x,direct.pin.y],previous=null;
  while(true){
    const incident=adjacency.get(key(cursor))||[];
    if(previous&&(incident.length!==2||protectedPoints.has(key(cursor))))break;
    const next=incident.filter(r=>r.head.id!==previous);
    if(next.length!==1)throw new Error('Support bridge old limb is branched or disconnected at its terminal');
    const r=next[0],l=lineOf(r);drop.add(r.head.id);previous=r.head.id;
    cursor=key(cursor)===key(l.slice(0,2))?l.slice(2,4):l.slice(0,2);
    if(drop.size>records.length)throw new Error('Support bridge old limb has a cycle');
  }
  const occupied=new Set(records.map(r=>r.head.id));let sequence=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
  const donor=branchLines[0]?.atom;
  if(!donor)throw new Error('Support bridge lacks a source line donor');
  const append=(wire,points)=>{
    for(let i=0;i+1<points.length;i++){
      const [x1,y1]=points[i],[x2,y2]=points[i+1];if(x1===x2&&y1===y2)continue;
      if(x1!==x2&&y1!==y2)throw new Error('Support bridge attempted a diagonal');
      let id;do{id=`bd${(sequence++).toString(16).padStart(14,'0')}`;}while(occupied.has(id));occupied.add(id);
      add.push({head:{type:'LINE',id,ticket:ticket++},atom:{...donor,lineGroup:wire,startX:x1,startY:-y1,endX:x2,endY:-y2}});
    }
  };
  const dp=placed.pins.find(p=>p.num===direct.pin.num),mp=placed.pins.find(p=>p.num===missing.pin.num);
  const directSign=direct.served[0].rot===0?1:-1,missingSign=-directSign;
  if(Math.sign(cursor[0]-dp.x)!==directSign)throw new Error('Support bridge direct bus is inward of the new terminal');
  append(directRoot[0],[[dp.x,dp.y],[cursor[0],dp.y],cursor]);
  const anchor=missing.served[0],escape=[anchor.x+missingSign*10,anchor.y];
  if(!(model.wires||[]).some(w=>root(w)===keeper[0]&&on(escape,w.line))||Math.sign(escape[0]-mp.x)!==missingSign)
    throw new Error('Support bridge owner lacks a proven outward escape corridor');
  append(keeper[0],[escape,[escape[0],mp.y],[mp.x,mp.y]]);
  const roots=[cap.id,oldRoot[0],keeper[0],directRoot[0]];
  const normalized=normalizeSupportBridgePlan(records,{edit,drop,add,roots},
    {model,nets,cellId,cellRegions,pinOwners,componentTypes,classify:classOfNet});
  roots.splice(0,roots.length,...normalized.roots);
  const validate=source=>{
    const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
    const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,atom])=>Object.entries(atom).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
    return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing,verifiedEdits:edit.size+add.length};
  };
  return {edit,drop,add,roots,stage:{name:cellId,roots},validate,note:'Place a complete local support bridge above its owner and directly wire both numbered ends'};
}
