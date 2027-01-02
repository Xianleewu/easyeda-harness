// Read-only audit of copper as returned by the editor. No routing or editing.
import {readRecords} from './source_transaction.mjs';
import {arcGeometry} from './pcb_arcs.mjs';
import {auditPcbRouteAngles,auditPcbRouteBends} from './pcb_router.mjs';

// Conservative DFM screen. An SMD envelope is not a solder mask opening.
// Keep edge intersections and unlike nets for process/clearance review.
export function inspectViaPadRisk(source,snapshot) {
 const pads=[],hits=[];
 for(const c of snapshot.components){
  for(const p of c.pads){
   if(![1,2].includes(p.layer)||p.hole?.width>0||p.hole?.height>0)continue;
   const b=p.bbox;
   if(!b||![b.minX,b.minY,b.maxX,b.maxY].every(Number.isFinite)||
      b.minX>=b.maxX||b.minY>=b.maxY)throw Error('Invalid SMD envelope at '+c.ref+'.'+p.number);
   pads.push({ref:c.ref,p,b});
  }
 }
 for(const {head,atom:v} of readRecords(source)){
  if(head.type!=='VIA')continue;
  const {centerX:x,centerY:y,holeDiameter:d}=v;
  if(!head.id||![x,y,d].every(Number.isFinite)||d<=0)throw Error('Invalid via geometry '+head.id);
  for(const {ref,p,b} of pads){
   const distance=Math.hypot(Math.max(0,b.minX-x,x-b.maxX),Math.max(0,b.minY-y,y-b.maxY));
   if(distance<=d/2)hits.push({kind:'via-drill-at-smd-envelope',id:head.id,x,y,holeMil:d,
    viaNet:v.netName,ref,pad:p.id,number:p.number,padNet:p.net,layer:p.layer,box:b,
    centerInBox:distance===0,clearanceMil:distance-d/2});
  }
 }
 return hits;
}

// Identify redundant native stubs without generating tracks or excusing any
// slope violations. Both round caps must fit in the same convex copper pad.
// Bounding boxes alone are insufficient for slots, polygons or rounded ends.
export function findBuriedTracks(source,snapshot,footprints) {
 const pads=[],matches=[];
 for(const c of snapshot.components){
  const library=footprints.get(c.footprint.uuid);
  if(!library)throw Error('Missing bound footprint geometry at '+c.ref);
  for(const p of c.pads){
   const local=library.get(p.id.slice(c.id.length));
   if(!p.id.startsWith(c.id)||!local||String(local.num)!==String(p.number))
    throw Error('Mismatched pad identity at '+c.ref+'.'+p.number);
   const shape=local.defaultPad,b=p.bbox;
   if(!p.net||!b||p.hole||local.hole?.width||local.hole?.height||local.specialPad?.length||
      p.layer!==1||local.layerId!==1||c.layer!==1||!shape||shape.radius||
      !['RECT','OVAL'].includes(shape.padType)||!Number.isFinite(local.padAngle)||
      (c.rotation+local.padAngle)%90!==0)continue;
   const [w,h]=[b.maxX-b.minX,b.maxY-b.minY].sort((a,b)=>a-b);
   const [sw,sh]=[shape.width,shape.height].sort((a,b)=>a-b);
   if(![w,h,sw,sh].every(n=>Number.isFinite(n)&&n>0)||Math.max(Math.abs(w-sw),Math.abs(h-sh))>.001)continue;
   pads.push({p,b,c,round:shape.padType==='OVAL'?w/2:0});
  }
 }
 for(const {head,atom:t} of readRecords(source)){
  if(head.type!=='LINE'||t.locked||t.layerId!==1||!t.netName||!head.id||
    ![t.startX,t.startY,t.endX,t.endY,t.width].every(Number.isFinite)||t.width<=0)continue;
  const r=t.width/2+.001;
  for(const {p,b,c,round} of pads){
   if(p.net!==t.netName)continue;
   const inside=(x,y)=>{
    if(!round)return x>=b.minX+r&&x<=b.maxX-r&&y>=b.minY+r&&y<=b.maxY-r;
    const dx=Math.max(0,b.minX+round-x,x-b.maxX+round);
    const dy=Math.max(0,b.minY+round-y,y-b.maxY+round);
    return Math.hypot(dx,dy)+r<=round;
   };
   if(inside(t.startX,t.startY)&&inside(t.endX,t.endY)){
    matches.push({id:head.id,net:t.netName,ref:c.ref,pad:p.id,box:b,from:[t.startX,t.startY],to:[t.endX,t.endY]});
    break;
   }
  }
 }
 return matches;
}

// Read-only screen for duplicate length in merged native routes. Callers
// must inspect the indicated tracks before relying on aggregate pair length.
export function inspectRetracedCopper(source){
 const groups=new Map(),hits=[];
 for(const {head,atom:a} of readRecords(source)){
  if(head.type!=='LINE'||![1,2].includes(a.layerId)&&!(a.layerId>=15&&a.layerId<=46))continue;
  const {netName:net,layerId:layer,startX:x,startY:y,endX:X,endY:Y,width}=a;
  const len=Math.hypot(X-x,Y-y);
  if(!head.id||!net||![x,y,X,Y,width,len].every(Number.isFinite)||width<=0||len===0)
   throw Error('Invalid native track '+head.id);
  const key=JSON.stringify([net,layer]);
  if(!groups.has(key))groups.set(key,[]);
  const lines=groups.get(key),dx=(X-x)/len,dy=(Y-y)/len;
  for(const b of lines){
   // A round end cap can swallow the entire narrower trace, even when
   // the two centerlines have no interval in common.
   const sharesEnd=[ [x,y],[X,Y] ].some(([u,v])=>
    (u===b.x&&v===b.y)||(u===b.X&&v===b.Y));
   if(sharesEnd&&Math.abs(width-b.width)/2>=(width<b.width?len:Math.hypot(b.X-b.x,b.Y-b.y))){
    const narrow=width<b.width?{id:head.id,x,y,X,Y}:b;
    hits.push({kind:'track-inside-endcap',net,layer,ids:[narrow.id,width<b.width?b.id:head.id],
     endpoints:[{x:narrow.x,y:narrow.y},{x:narrow.X,y:narrow.Y}]});
    continue;
   }
   // The native editor quantizes pad coordinates to tenths of a mil.
   const tolerance=Math.min(0.1,Math.min(width,b.width)/20);
   if(Math.abs(dx*b.dy-dy*b.dx)>0.001)continue;
   const along=(u,v)=>(u-x)*dx+(v-y)*dy;
   const lo=along(b.x,b.y),hi=along(b.X,b.Y);
   const from=Math.max(0,Math.min(lo,hi)),to=Math.min(len,Math.max(lo,hi));
   if(to-from<=tolerance)continue;
   const offset=t=>Math.abs((x+t*dx-b.x)*b.dy-(y+t*dy-b.y)*b.dx);
   if(Math.max(offset(from),offset(to))>tolerance)continue;
   hits.push({kind:'retraced-copper',net,layer,ids:[b.id,head.id],overlapMil:to-from,
    endpoints:[from,to].map(t=>({x:x+t*dx,y:y+t*dy}))});
  }
  lines.push({id:head.id,x,y,X,Y,width,dx,dy});
 }
 return hits;
}

// Length parity can hold on two equally short stubs. Link the editor's
// connection findings to the actual pair terminals before reporting skew.
export function inspectPairContinuity(metrics,snapshot){
 const drc=snapshot?.drc;
 if(drc?.verified!==true||!Array.isArray(drc.findings)||!Array.isArray(snapshot.components))
  throw Error('Pair continuity requires verified native DRC and pad evidence');
 const terminals=new Map();
 for(const c of snapshot.components)for(const p of c.pads){
  if(!p.id||terminals.has(p.id))throw Error('Missing or duplicate terminal '+p.id);
  terminals.set(p.id,{ref:c.ref,pad:p.id,number:p.number,net:p.net,x:p.x,y:p.y});
 }
 // Newer editors also report an individual open pad in obj1. Only
 // connectivity findings can mark a leg open, even when a spacing
 // finding references the same terminal.
 const opens=drc.findings.filter(f=>['Connection Error','No Connection'].includes(f.errorType))
  .map(f=>({net:f.net,objs:[...new Set([...(Array.isArray(f.objs)?f.objs:[]),f.obj1,f.obj2].filter(Boolean))]}));
 const unknown=opens.filter(f=>!f.net&&!f.objs?.some(id=>terminals.get(id)?.net));
 return metrics.map(({name,p,n,deltaMil,viaCount})=>{
  if(!p||!n||p===n)throw Error('Invalid pair '+name);
  const legs=[p,n].map(net=>{
   const pads=[...terminals.values()].filter(v=>v.net===net);
   const issues=opens.filter(f=>f.net===net||f.objs?.some(id=>terminals.get(id)?.net===net));
   return {net,padCount:pads.length,opens:issues.map(f=>({ids:f.objs??[],
    terminals:(f.objs??[]).map(id=>terminals.get(id)).filter(t=>t?.net===net)}))};
  });
  const status=legs.some(l=>l.opens.length)?'open':
    unknown.length||legs.some(l=>l.padCount<2)||!Number.isFinite(deltaMil)?'unverified':'no-native-opens';
  return {name,legs,status,unknownOpens:unknown.map(f=>f.objs??[]),
   connectedDeltaMil:status==='no-native-opens'?deltaMil:null,viaCount};
 });
}

export function reviewPcbCopper(source,pairs=[]){
 const segments=[],nets=new Map(),deviations=[];
 const forNet=name=>{
  if(!nets.has(name))nets.set(name,{lengthMil:0,layers:new Set(),widths:new Set(),viaIds:[],lines:0});
  return nets.get(name);
 };
 for(const {head,atom} of readRecords(source)){
  if(head.type==='VIA'){forNet(atom.netName).viaIds.push(head.id);continue;}
  if(!['LINE','ARC'].includes(head.type)||![1,2,...Array.from({length:32},(_,i)=>15+i)].includes(atom.layerId))continue;
  const {startX:x,startY:y,endX:X,endY:Y,width,layerId:layer,netName:net}=atom;
  const seg={id:head.id,a:{x,y},b:{x:X,y:Y},width,layer,net};
  if(!net||![x,y,X,Y,width].every(Number.isFinite)||width<=0||(x===X&&y===Y)){
   deviations.push({kind:'invalid-copper-segment',segment:seg});continue;
  }
  const n=forNet(net);
  n.lengthMil+=head.type==='ARC'?arcGeometry({x,y,X,Y,angle:atom.angle}).length:Math.hypot(X-x,Y-y);
  n.layers.add(layer);n.widths.add(width);n.lines++;
  if(head.type==='LINE')segments.push(seg);
 }
 for(const segment of auditPcbRouteAngles({segments},0.0002))deviations.push({kind:'non-45-track',segment});
 for(const bend of auditPcbRouteBends({segments}))deviations.push({kind:'abrupt-corner',...bend});
 const metrics=pairs.map(({name,p,n})=>{
  const a=nets.get(p),b=nets.get(n);
  if(!a?.lines||!b?.lines){
   deviations.push({kind:'missing-pair-copper',name,p,n});
   return {name,p,n,deltaMil:null};
  }
  // Aggregate track length includes branches. It is not a delay/impedance measurement.
  return {name,p,n,deltaMil:Math.abs(a.lengthMil-b.lengthMil),viaCount:[a.viaIds.length,b.viaIds.length]};
 });
 const stats=Object.fromEntries([...nets].map(([net,r])=>[net,{...r,layers:[...r.layers],widths:[...r.widths]}]));
 return {trackCount:segments.length,nets:stats,pairs:metrics,deviations};
}
