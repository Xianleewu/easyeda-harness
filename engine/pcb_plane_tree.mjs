import {readRecords} from './source_transaction.mjs';
import {isDeepStrictEqual} from 'node:util';
import {validateCopper,verifyAppendPlane,planeCoversCenter} from './pcb_copper_compile.mjs';

// An editor reports both ends of every airwire, including the end on
// continuous copper. Collapse only a physically verified full plane.
// Every other pad must form a distinct leaf or branch of the native tree.
export function verifyOpenTree(net,objects,edges,findings){
 const types=new Map(),root=new Map(),plane=Symbol('plane');
 let count=0;
 for(const {id,type,connected} of objects){
  if(!id||types.has(id))throw Error('Ambiguous plane object '+id);
  types.set(id,type);
  root.set(id,connected?plane:id);
  if(!connected)count++;
 }
 const find=id=>{while(root.get(id)!==id)id=root.get(id);return id;};
 root.set(plane,plane);
 const ends=new Set(),keys=new Set();
 for(const {net:name,primitiveId:key,startId:a,endId:b} of edges){
  if(name!==net&&!types.has(a)&&!types.has(b))continue;
  if(name!==net||!types.has(a)||!types.has(b)||!key||keys.has(key)||find(a)===find(b))
   throw Error('Unexpected plane airwire '+[key,a,b]);
  keys.add(key);ends.add(a);ends.add(b);
  root.set(find(a),find(b));
 }
 if(!count||keys.size!==count)throw Error('Expected '+count+' plane airwires, got '+keys.size);
 const copperEnds=[];
 for(const f of findings){
  if(!types.has(f.obj1)&&f.net!==net)continue;
  if(f.errorType!=='No Connection'||f.ruleName!=='Common'||f.obj2||f.net&&f.net!==net||
     f.obj1Type!==types.get(f.obj1)||!ends.delete(f.obj1))throw Error('Unexpected plane DRC '+f.obj1);
  if(['Fill Region','Via'].includes(f.obj1Type))copperEnds.push(f.obj1);
 }
 if(ends.size)throw Error('Missing native endpoints '+[...ends].slice(0,3));
 return {net,airwires:count,copperEnds};
}

export function provePlaneTree(snapshot,source,edges){
 const records=readRecords(source),ref=records.find(r=>r.head.type==='POUR'&&r.atom.layerId===15)??records.find(r=>r.head.type==='POUR');
 const {netName:net,layerId:layer}=ref.atom;
 if(!net||![15,16].includes(layer)||records.some(({head,atom})=>
   ['PAD','ARC'].includes(head.type)||head.type==='REGION'&&atom.regionType!=='CONSTRAINT'||
   head.type==='LINE'&&atom.netName===net||
   head.type==='VIA'&&atom.netName===net&&(atom.viaType!=='NORMAL'||atom.unusedInnerLayers?.length)))
  throw Error('Unsupported plane topology');
 const fills=snapshot.fills.filter(f=>f.netName===net),vias=snapshot.viaDrills.filter(v=>v.net===net);
 const regions=fills.map(f=>{
  const [,x,y,width,height,,radius]=f.path[0];
  return {layer:f.layerId,x,y,width,height,radius,net};
 });
 const pads=snapshot.components.flatMap(c=>c.pads).filter(p=>p.net===net);
 const touched=p=>planeCoversCenter(p,regions);
 const planePadIds=pads.filter(touched).map(p=>p.id).sort();
 const plan={kind:'solidCopper',planes:[[net,layer]],referencePlaneId:ref.head.id,regions,planePadIds,
  stitches:vias.map(v=>[net,v.x,v.y,v.outer,v.diameter])};
 verifyAppendPlane(records,snapshot,plan);
 const issues=validateCopper(snapshot,source,plan,null,true);
 if(issues.length)throw Error('Plane geometry '+JSON.stringify(issues[0]).slice(0,400));
 const objects=[
  ...pads.map(p=>({id:p.id,type:p.layer===12?'TH Pad':'SMD Pad',connected:p.layer===12||touched(p)})),
  ...fills.map(f=>({id:f.id,type:'Fill Region',connected:true})),
  ...vias.map(v=>({id:v.id,type:'Via',connected:true}))];
 const proof=verifyOpenTree(net,objects,edges,snapshot.drc.findings);
 return {...proof,planePadIds,throughPadIds:pads.filter(p=>p.layer===12).map(p=>p.id).sort()};
}

// Repour can choose a different rectangle at a shared rounded corner. Only
// compare such markers by their common anchor when BOTH physical trees are
// proven and every incident edge still goes to the same pad at the same point.
// Keep the original native reports intact.
export function bindPlaneFillEnds(before,source,after,updated){
 const prior=before.drc.planeTree;
 const ids=s=>s.drc.findings.filter(f=>f.obj1Type==='Fill Region').map(f=>f.obj1).sort();
 const left=ids(before),right=ids(after);
 if(isDeepStrictEqual(left,right))return after.drc.findings;
 if(!prior?.net||!before.drc.verified||!after.drc.verified||
    before.document?.uuid!==after.document?.uuid||!before.document?.uuid||
    !before.document.parentProjectUuid||before.document.parentProjectUuid!==after.document.parentProjectUuid)
  throw Error('Unbound plane marker comparison');
 const net=prior.net;
 const verify=(s,text)=>{
  const proof=provePlaneTree(s,text,s.ratlines);
  if(s.drc.planeTree&&!isDeepStrictEqual(s.drc.planeTree,proof))
   throw Error('Stale plane tree');
  const {copperEnds,...shape}=proof;
  const records=readRecords(text);
  const metal=records.filter(r=>['FILL','POUR','VIA'].includes(r.head.type)&&r.atom.netName===net)
   .map(r=>[r.head.type,r.head.id,r.atom]).sort((a,b)=>a[1].localeCompare(b[1]));
  const fills=s.fills.filter(f=>f.netName===net);
  const raw=metal.filter(([k])=>k==='FILL');
  if(raw.length!==fills.length||raw.some(([,id,a])=>!fills.some(f=>f.id===id&&
    f.layerId===a.layerId&&f.fillStyle===a.fillStyle&&isDeepStrictEqual(f.path,a.path))))
   throw Error('Unbound reference fill geometry');
  const pads=s.components.flatMap(c=>c.pads).filter(p=>p.net===net).map(p=>[p.id,p.layer,p.x,p.y,p.bbox])
   .sort((a,b)=>a[0].localeCompare(b[0]));
  return {shape,metal,pads};
 };
 if(!isDeepStrictEqual(verify(before,source),verify(after,updated)))
  throw Error('Reference copper or terminal population changed');
 const signature=(s,id)=>{
  const fills=s.fills.filter(f=>f.id===id),f=fills[0],path=f?.path?.[0];
  if(fills.length!==1||f.netName!==net||f.fillStyle!=='SOLID'||f.path.length!==1||
     path?.length!==7||path[0]!=='R'||path[5]!==0||!path.slice(1).every(Number.isFinite)||
     path[6]<=0||Math.min(path[3],path[4])<2*path[6])
   throw Error('Unsupported plane marker '+id);
  const [,x,y,,,,radius]=path;
  const edges=[];
  for(const e of s.ratlines){
   if(e.startId!==id&&e.endId!==id)continue;
   const [anchor,peer,pad]=e.startId===id?[e.start,e.end,e.endId]:[e.end,e.start,e.startId];
   if(e.net!==net||anchor?.x!==x||anchor?.y!==y||!Number.isFinite(peer?.x)||!Number.isFinite(peer?.y)||
      !Number.isFinite(e.length)||Math.abs(Math.hypot(x-peer.x,y-peer.y)-e.length)>1e-6||
      !s.components.some(c=>c.pads.some(p=>p.id===pad&&p.net===net)))
    throw Error('Unproven plane anchor '+id);
   edges.push(JSON.stringify([pad,peer.x,peer.y,e.length,e.locked]));
  }
  if(!edges.length)throw Error('Missing plane marker airwire '+id);
  return JSON.stringify([f.layerId,x,y,radius,edges.sort()]);
 };
 const missing=new Map();
 for(const id of left.filter(i=>!right.includes(i))){
  const key=signature(before,id);
  if(missing.has(key))throw Error('Ambiguous plane marker '+id);
  missing.set(key,id);
 }
 const findings=after.drc.findings.map(f=>{
  if(f.obj1Type!=='Fill Region'||left.includes(f.obj1))return f;
  const key=signature(after,f.obj1),obj1=missing.get(key);
  if(!missing.delete(key))throw Error('Different plane marker '+f.obj1);
  return {...f,obj1};
 });
 if(missing.size)throw Error('Lost plane marker');
 return findings;
}
