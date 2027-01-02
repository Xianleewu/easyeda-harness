import {verifySecondWindow} from './pcb_reference_window.mjs';
import {padInteriorTees,coalesceTracks,routeEdit,routeDelta,projectReconnected,joinTrackExtensions} from './pcb_route_edit.mjs';
import {routeLines} from './pcb_route_limits.mjs';
import {arcPieces} from './pcb_arcs.mjs';
import {arrayViaProfile,constraintFields,fieldForLine,fieldPadGap} from './pcb_constraint_fields.mjs';
import {mountingKeepout} from './pcb_mounting.mjs';
import {fillGeometry,recessSolids,solidLayer,anchoredPlaneIssues} from './pcb_solid.mjs';
import {projectSwap,projectNetlistRepair} from './pcb_catalog_swap.mjs';
import {remountPassives} from './pcb_pose.mjs';
import {readRecords} from './source_transaction.mjs';
import {inspectViaPadRisk,inspectRetracedCopper,reviewPcbCopper} from './pcb_route_review.mjs';
import {boardFromOutlineSource,viaDrills,judgePcbPlacement} from './pcb_placement_qc.mjs';
import {createHash} from 'node:crypto';
const hash=s=>createHash('sha256').update(s).digest('hex');
const serialize=rows=>rows.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
const finite=(...xs)=>xs.every(Number.isFinite);
const inside=(b,x,y,r=0)=>x>=b.minX+r&&x<=b.maxX-r&&y>=b.minY+r&&y<=b.maxY-r;

// A reference plane can exclude a rectangular corner, e.g. a metal-free RF area.
export function cornerPlane(board,corner,margin=14){
 const b=board.bbox;
 const x=b.minX+margin,X=+(b.maxX-margin).toFixed(4),y=b.maxY-margin,Y=+(b.minY+margin).toFixed(4);
 const {side,cutX:u,cutY:v}=corner;
 if(!['NW','NE','SW','SE'].includes(side)||!finite(u,v)||!inside(b,u,v,margin+12)||
    [u,v].some(n=>n!==+n.toFixed(4)))throw Error('Invalid plane exclusion');
 const left=side.endsWith('W')?X:x,right=side.endsWith('W')?x:X;
 const top=side.startsWith('N')?Y:y,bottom=side.startsWith('N')?y:Y;
 return [left,top,'L',right,top,right,v,u,v,u,bottom,left,bottom,left,top];
}

// The standard inset plane has no corner exclusion. Bind its exact identity,
// physical outline and native fill before reusing it for a later batch.
function insetPlane(board){
 const b=board.bbox,e=14;
 return ['R',b.minX+e,b.maxY-e,+(b.maxX-b.minX-2*e).toFixed(4),
  +(b.maxY-b.minY-2*e).toFixed(4),0,+(board.cornerRadiusMil-e).toFixed(4)];
}
export function verifyAppendPlane(records,snapshot,plan){
 const layers=records.filter(r=>r.head.type==='POUR');
 const ref=layers.length===2?layers.find(r=>r.atom.layerId===15):layers[0];
 if(layers.length===2&&!plan.planeCorner)verifySecondWindow(records,snapshot,ref);
 else if(layers.length!==1)throw Error('Incomplete copper append manifest');
 if(plan.planes?.length!==1||ref.atom.netName!==plan.planes[0][0]||
    ref.atom.layerId!==plan.planes[0][1])throw Error('Incomplete copper append manifest');
 if(plan.planeCorner){
  if(plan.referencePlaneId!==undefined)throw Error('Conflicting reference plane declarations');
  return; // validateCopper checks the cutout and all via clearances.
 }
 const {board,outlineCoverage}=snapshot,metal=ref.atom;
 const paths=records.filter(r=>r.head.type==='POLY'&&r.atom.layerId===11);
 const shape=board?.source,actual=shape&&boardFromOutlineSource(shape);
 const allCaches=records.filter(r=>r.head.type==='POURED');
 if(allCaches.length!==layers.length)throw Error('Unverified full reference plane '+ref.head.id);
 const caches=allCaches.filter(r=>r.head.id===JSON.stringify(['POURED',ref.head.id]));
 if(!ref.head.id||plan.referencePlaneId!==ref.head.id||plan.planes[0].length!==2||
   outlineCoverage?.complete!==true||!actual?.bbox||shape[0]!=='R'||actual.rotation!==0||
   actual.cornerRadiusMil!==board.cornerRadiusMil||actual.cornerRadiusMil<14||
   Object.keys(actual.bbox).some(k=>actual.bbox[k]!==board.bbox?.[k])||
   paths.length!==1||JSON.stringify(paths[0].atom.path)!==JSON.stringify(shape)||
   JSON.stringify(metal.path)!==JSON.stringify([insetPlane(board)])||
   metal.pourType?.pourType!=='SOLID'||metal.keepIsland!==false||
   caches.length!==1||caches[0].head.id!==JSON.stringify(['POURED',ref.head.id])||
   !caches[0].atom.pourFill?.some(p=>p.fill===true&&p.path?.some(a=>Array.isArray(a)&&a.length>=3)))
   throw Error('Unverified full reference plane '+ref.head.id);
}
// The editor rounds the public shape tuple to 0.1 mil. Use only a proven
// circular land with equal full-precision extents. Keep all other envelopes.
export function circularLand(p){
 const b=p.bbox,s=p.shape;
 if(!b||p.type!==0||p.hole||![1,2].includes(p.layer)||!Array.isArray(p.specialPad)||p.specialPad.length||
    !Array.isArray(s)||s.length!==3||s[0]!=='ELLIPSE'||s[1]!==s[2]||!Number.isFinite(s[1])||s[1]<=0)return null;
 const w=b.maxX-b.minX,h=b.maxY-b.minY;
 if(!finite(w,h)||w<=0||Math.abs(w-h)>1e-8||Math.abs(w-s[1])>.050001)return null;
 return {x:(b.minX+b.maxX)/2,y:(b.minY+b.maxY)/2,r:Math.max(w,h)/2};
}
// Use the same terminal membership for the proposed batch and reopened plane.
export function planeCoversCenter(p,regions){
 return regions.some(r=>r.layer===p.layer&&Math.hypot(
  Math.max(0,r.x+r.radius-p.x,p.x-(r.x+r.width-r.radius)),
  Math.max(0,r.y-r.height+r.radius-p.y,p.y-(r.y-r.radius)))<=r.radius);
}
export function validateCopper(snapshot,source,plan,repair,initialSolids=false,diagnostics){
 const pads=snapshot.components.flatMap(c=>c.pads.map(p=>({...p,key:c.ref+'.'+p.number})));
 const metals=[],problems=[],thermal=new Set(plan.thermalPads||[]);
 for(const p of pads){
  if(!p.bbox||!finite(...Object.values(p.bbox)))throw Error('Missing pad box '+p.key);
  metals.push({n:p.net||null,l:p.layer===12?0:p.layer,p:p.bbox,circle:circularLand(p),id:p.key,...((repair||plan.planePadIds)&&p.type===0?{nativeId:p.id}:{})});
 }
 const named=new Set(metals.map(e=>e.n).filter(Boolean)),planes=new Set(),poured=new Map();
 const six=plan.stack?.length===9,allowed=six?[1,2,15,16,17,18]:[1,2,15,16];
 const rows=readRecords(source);
 const fields=constraintFields(rows,snapshot.board);
 const spacing=rows.find(r=>r.head.type==='RULE'&&r.head.id?.startsWith('["RULE","SAFE",')&&r.atom.ruleState==='DEFAULT')?.atom.ruleContext?.safeSpacing;
 const trackFillMinimum=layer=>{
  const matrix=spacing?.find(r=>r.isOpen&&r.layerId===layer)??spacing?.find(r=>r.isOpen&&r.layerId===1);
  return Math.max(5.9843,matrix?.content?.[6]?.[0]??0);
 };
 const defaultSize=rows.find(r=>r.head.type==='RULE'&&r.head.id?.startsWith('["RULE","RADIUS",')&&r.atom.ruleState==='DEFAULT')?.atom.ruleContext;
 for(const {head:{type,id},atom:a} of rows){
  if(type==='FILL'&&solidLayer(a.layerId)&&a.layerId>2){
   if(!allowed.includes(a.layerId)||!rows.some(r=>r.head.type==='LAYER'&&r.atom.layerId===a.layerId&&
      r.atom.use&&r.atom.layerType==='SIGNAL'&&!r.atom.locked)||
      rows.some(r=>r.head.type==='POUR'&&r.atom.layerId===a.layerId&&
       !(!six&&!plan.replacePlanes&&a.layerId===16&&rows.filter(t=>t.head.type==='POUR').length===2&&rows.find(t=>t.head.type==='POUR'&&t.atom.layerId===15)?.atom.netName===r.atom.netName)))
    throw Error('Inner solid requires an enabled signal layer without a pour '+id);
  }
  if(type==='FILL'&&allowed.includes(a.layerId)){
   const fill=fillGeometry(a,id);
   if(!named.has(fill.n))throw Error('Unknown fill net '+id);
   const {p,r}=fill;
   if(!inside(snapshot.board.bbox,p.minX,p.minY,r+11.811)||!inside(snapshot.board.bbox,p.maxX,p.maxY,r+11.811))
    problems.push({kind:'fill-edge',id,net:fill.n});
   metals.push(fill);
   continue;
  }
  if(!['VIA','LINE','ARC','POUR'].includes(type))continue;
  const n=a.netName,l=a.layerId;
  if(!named.has(n)||type!=='VIA'&&!allowed.includes(l))throw Error('Unknown copper net or layer '+id);
  if(type==='POUR'){if(l===15||six&&l===18||!six&&plan.planes?.[0]?.[1]===16&&l===16)planes.add(n);poured.set(l,n);continue;}
  const via=type==='VIA',x=via?a.centerX:a.startX,y=via?a.centerY:a.startY,X=via?x:a.endX,Y=via?y:a.endY;
  const r=(via?a.viaDiameter:a.width)/2;
  const size=via&&r===7?arrayViaProfile(rows,a,snapshot.components,circularLand)??defaultSize:defaultSize;
  const field=type==='LINE'&&fields.length?fieldForLine(fields,{l,x,y,X,Y,r}):undefined;
  if(!finite(x,y,X,Y,r)||!inside(snapshot.board.bbox,x,y,r+11.811)||!inside(snapshot.board.bbox,X,Y,r+11.811)||
     (via?(!finite(a.holeDiameter)||!size||a.holeDiameter<2*size.minInner||a.holeDiameter>2*size.maxInner||r<size.minRadius||r>size.maxRadius||2*r-a.holeDiameter<8):2*r<(field?.minWidth??5)||r>50))
    problems.push({kind:'copper-dimension',id,n,x,y,X,Y,r});
  if(type==='ARC'){
   for(const p of arcPieces({x,y,X,Y,r,angle:a.angle})){
    if(!inside(snapshot.board.bbox,p.x,p.y,p.r+11.811))problems.push({kind:'arc-edge',id,n,...p});
    metals.push({id,l,n,...p});
   }
  }else metals.push({id,l:via?0:l,n,x,y,X,Y,r,...(field?{field}:{})});
 }
 const taps=initialSolids&&plan.kind==='solidCopper'&&plan.planePadIds!==undefined;
 const secondary=rows.filter(r=>r.head.type==='POUR').length===2&&!six&&!plan.replacePlanes;
 if(secondary)verifySecondWindow(rows,snapshot,rows.find(r=>r.head.type==='POUR'&&r.atom.layerId===15));
 if(initialSolids&&!taps){
  const vias=rows.filter(r=>r.head.type==='VIA').map(({atom:v})=>JSON.stringify([v.netName,v.centerX,v.centerY,v.viaDiameter,v.holeDiameter])).sort();
  if(JSON.stringify(vias)!==JSON.stringify((plan.stitches||[]).map(s=>JSON.stringify(s)).sort())||
     plan.kind!=='solidCopper'||!plan.incremental||rows.some(r=>['LINE','ARC','POUR','POURED','REGION','PAD'].includes(r.head.type)))
   throw Error('Initial power regions require an unrouted placement');
 }else if(plan.replacePlanes){
  if(!poured.has(15)||[1,2,16].some(l=>poured.get(l)!==poured.get(15))||[...poured.keys()].some(l=>![1,2,15,16].includes(l)))throw Error('Four conducting layers require two ground references and outer ground pours');
  if(metals.some(t=>!t.p&&t.l&&t.l!==1&&t.l!==2))throw Error('Inner-layer signal on a reference plane');
 }else if(planes.size!==1||six&&(!poured.has(15)||!poured.has(18)))throw Error('Require a single reference plane');
 for(const hit of inspectViaPadRisk(source,snapshot)){
  if(!thermal.has(hit.ref+'.'+hit.number)||hit.viaNet!==hit.padNet||!inside(hit.box,hit.x,hit.y,hit.holeMil/2))problems.push(hit);
 }
 if(plan.planeCorner){
  const {side,cutX:u,cutY:v}=plan.planeCorner;
  const expected=cornerPlane(snapshot.board,plan.planeCorner);
  const refs=rows.filter(r=>r.head.type==='POUR');
  if(refs.length!==1||refs[0].atom.layerId!==(plan.planes?.[0]?.[1]??15)||JSON.stringify(refs[0].atom.path)!==JSON.stringify([expected]))
   throw Error('Plane exclusion mismatch');
  for(const m of metals)if(m.fill&&m.l>2){
   const x=side.endsWith('W')?m.p.minX-u:u-m.p.maxX;
   const y=side.startsWith('N')?v-m.p.maxY:m.p.minY-v;
   if(Math.hypot(Math.max(0,x),Math.max(0,y))<=m.r)
    problems.push({kind:'inner-solid-in-excluded-corner',id:m.id,net:m.n,layer:m.l,box:m.p,radius:m.r});
  }
  for(const m of metals)if(!m.l&&(side.endsWith('W')?m.x-m.r<=u:m.x+m.r>=u)&&
     (side.startsWith('N')?m.y+m.r>=v:m.y-m.r<=v))
   problems.push({kind:'via-in-excluded-corner',id:m.id,net:m.n,x:m.x,y:m.y});
 }
 const review=reviewPcbCopper(source,plan.pairs);
 for(const pair of review.pairs){
  const limit=plan.pairs.find(v=>v.name===pair.name);
  if(pair.viaCount&&(pair.viaCount[0]!==pair.viaCount[1]||pair.deltaMil>limit.maxSkewMil||pair.viaCount.some(v=>v>limit.maxVias)))problems.push({kind:'pair-mismatch',...pair});
 }
 for(const d of review.deviations){
  if(d.kind==='abrupt-corner'){
   const [a,b]=d.segments;
   const p=[a.a,a.b].find(p=>[b.a,b.b].some(q=>Math.hypot(q.x-p.x,q.y-p.y)<.22));
   // A same-net component terminal is a junction, not a free track corner.
   if(p&&pads.some(t=>{
    if(t.net!==a.net||(t.layer!==12&&t.layer!==a.layer))return false;
    const disk=circularLand(t);
    return disk?Math.hypot(p.x-disk.x,p.y-disk.y)<=disk.r:inside(t.bbox,p.x,p.y);
   }))continue;
  }
  problems.push(d);
 }
 problems.push(...inspectRetracedCopper(source));
 // Connectivity of explicitly drawn tracks, vias and pad envelopes. Only
 // plated barrels can reach the continuous inner reference before refill.
 const parents=metals.map((_,i)=>i),roots=new Map();
 const root=i=>{while(parents[i]!==i)i=parents[i];return i;};
 const pt=(a,x,y)=>{
  const u=a.X-a.x,v=a.Y-a.y,t=Math.min(1,Math.max(0,((x-a.x)*u+(y-a.y)*v)/(u*u+v*v||1)));
  return Math.hypot(a.x+t*u-x,a.y+t*v-y);
 };
 const toBox=(b,x,y)=>Math.hypot(Math.max(0,b.minX-x,x-b.maxX),Math.max(0,b.minY-y,y-b.maxY));
 const sep=(a,b)=>{
  if(a.p&&b.p){
   if(!a.fill&&!b.fill)return Infinity;
   if(a.circle)return toBox(b.p,a.circle.x,a.circle.y)-a.circle.r-b.r;
   if(b.circle)return toBox(a.p,b.circle.x,b.circle.y)-b.circle.r-a.r;
   return Math.hypot(Math.max(0,a.p.minX-b.p.maxX,b.p.minX-a.p.maxX),
    Math.max(0,a.p.minY-b.p.maxY,b.p.minY-a.p.maxY))-(a.r||0)-(b.r||0);
  }
  if(a.p)return sep(b,a);
  if(b.p){
   if(b.circle)return pt(a,b.circle.x,b.circle.y)-a.r-b.circle.r;
   const {minX,minY,maxX,maxY}=b.p;
   // Slab clipping handles tracks crossing a pad with both ends outside.
   let lo=0,hi=1;
   for(const [x,d,min,max] of [[a.x,a.X-a.x,minX,maxX],[a.y,a.Y-a.y,minY,maxY]]){
    if(!d){if(x<min||x>max)hi=-1;continue;}
    const u=(min-x)/d,v=(max-x)/d;
    lo=Math.max(lo,Math.min(u,v));hi=Math.min(hi,Math.max(u,v));
   }
   if(lo<=hi)return -a.r-(b.r||0);
   return Math.min(toBox(b.p,a.x,a.y),toBox(b.p,a.X,a.Y),
    pt(a,minX,minY),pt(a,minX,maxY),pt(a,maxX,minY),pt(a,maxX,maxY))-a.r-(b.r||0);
  }
  const cross=(s,x,y)=>(s.X-s.x)*(y-s.y)-(s.Y-s.y)*(x-s.x);
  if(cross(a,b.x,b.y)*cross(a,b.X,b.Y)<0&&cross(b,a.x,a.y)*cross(b,a.X,a.Y)<0)return -a.r-b.r;
  return Math.min(pt(a,b.x,b.y),pt(a,b.X,b.Y),pt(b,a.x,a.y),pt(b,a.X,a.Y))-a.r-b.r;
 };
 for(const hole of plan.mechanicalHoles||[]){
  const c=snapshot.components.find(c=>c.ref===hole.ref);
  if(!c||c.footprint?.uuid!==hole.footprint||!finite(hole.dx,hole.dy,hole.radius,c.rotation,c.x,c.y)||hole.radius<=0||![1,2].includes(c.layer))throw Error('Unbound mechanical hole '+hole.ref);
  const angle=c.rotation*Math.PI/180;
  const dx=c.layer===2?-hole.dx:hole.dx;
  const x=c.x+dx*Math.cos(angle)-hole.dy*Math.sin(angle),y=c.y+dx*Math.sin(angle)+hole.dy*Math.cos(angle);
  for(const m of metals)if(!m.p||m.fill){
   const gap=(m.fill?toBox(m.p,x,y):pt(m,x,y))-hole.radius-m.r;
   if(gap<11.81)problems.push({kind:'slot-clearance',ref:c.ref,hole:hole.id,x,y,gap,net:m.n,track:m.id,at:[m.x,m.y,m.X,m.Y]});
  }
 }
 const added=repair&&new Set(repair.insert.map(t=>JSON.stringify(t)));
 const original=repair&&metals.map((m,i)=>added.has(JSON.stringify([m.n,m.l,2*m.r,m.x,m.y,m.X,m.Y]))?-1:i);
 const oldRoot=i=>{while(original[i]!==i)i=original[i];return i;};
 for(const [i,a] of metals.entries())for(let j=0;j<i;j++){
  const b=metals[j];if(a.l&&b.l&&a.l!==b.l)continue;
  if(!a.p&&!b.p&&(Math.min(a.x,a.X)>Math.max(b.x,b.X)+a.r+b.r+6||Math.min(b.x,b.X)>Math.max(a.x,a.X)+a.r+b.r+6||
   Math.min(a.y,a.Y)>Math.max(b.y,b.Y)+a.r+b.r+6||Math.min(b.y,b.Y)>Math.max(a.y,a.Y)+a.r+b.r+6)&&
   (a.l||b.l||a.n!==b.n))continue;
  const gap=sep(a,b);
  if(a.n===b.n){
   if(gap<=0||(!taps&&!a.l&&!b.l&&[...poured.values()].includes(a.n))){
    parents[root(i)]=root(j);
    if(original&&original[i]>=0&&original[j]>=0)original[oldRoot(i)]=oldRoot(j);
   }
  }else{
   const local=a.field?fieldPadGap(a,b):b.field?fieldPadGap(b,a):undefined;
   const minimum=local??((a.fill&&!b.p&&b.l||b.fill&&!a.p&&a.l)?trackFillMinimum(a.l):
    (a.l&&b.l&&!a.p&&!b.p?4.0157:5.9843));
   if(gap<minimum-(local?0:.001))problems.push({kind:'copper-clearance',a,b,gap,minimum});
  }
 }
 if(taps){
  if(plan.extendPlane===true){
   const net=plan.planes[0][0],bound=plan.policy?.planeTerminals;
   const prior=plan.policy?.solidCopper?.filter(r=>r.net===net);
   if(!prior?.length||bound?.net!==net||!bound.ids?.length||!Array.isArray(plan.stitches)||
      !plan.planePadIds?.length||plan.regions.some(r=>r.net!==net))
    throw Error('Missing prior reference copper for extension');
   problems.push(...anchoredPlaneIssues(prior,plan.regions,plan.stitches));
   for(const id of plan.planePadIds){
    const pad=pads.find(p=>p.id===id);
    if(!pad||pad.net!==net||bound.ids.includes(id)||!planeCoversCenter(pad,plan.regions))
     problems.push({kind:'unbound-extension-terminal',id,net,x:pad?.x,y:pad?.y});
   }
   // Recheck all physical islands together, without introducing a virtual
   // via, or treating the reference plane as an automatic connection.
   plan={...plan,regions:[...prior,...plan.regions],planePadIds:[...bound.ids,...plan.planePadIds],
    stitches:viaDrills(rows).filter(v=>v.net===net).map(v=>[net,v.x,v.y,v.outer,v.diameter])};
  }
  // Check each local island before connecting any barrels through the
  // reference plane. A distant via must not mask a floating patch.
  const targets=new Set(plan.planePadIds),seen=new Set(),patches=[],barrels=[];
  const terminals=new Map(pads.map(p=>[p.id,p]));
  const [net,layer]=plan.planes[0];
  if(poured.get(layer)!==net||poured.size!==(secondary?2:1)||!plan.stitches?.length||!targets.size)
   throw Error('Missing reference plane or terminal set');
  for(const {head,atom:a} of rows){
   if(head.type==='FILL'&&a.netName===net&&plan.regions.some(t=>t.layer===a.layerId&&
    JSON.stringify(a.path)===JSON.stringify([['R',t.x,t.y,t.width,t.height,0,t.radius]])))patches.push(head.id);
   if(head.type==='VIA'&&a.netName===net&&plan.stitches.some(([n,x,y,d,h])=>n===net&&
    x===a.centerX&&y===a.centerY&&d===a.viaDiameter&&h===a.holeDiameter))barrels.push(head.id);
  }
  if(patches.length!==plan.regions.length||barrels.length!==plan.stitches.length)
   throw Error('Missing or duplicate reference copper');
  const local=metals.filter(m=>m.fill&&patches.includes(m.id));
  const islands=new Map();
  for(const [i,m] of metals.entries()){
   if(m.n!==net)continue;
   const key=root(i);
   if(!islands.has(key))islands.set(key,{pads:[],vias:[],regions:[]});
   const group=islands.get(key);
   if(m.fill&&patches.includes(m.id))group.regions.push(m);
   if(m.p&&!m.fill)group.pads.push(m);
   if(m.p||m.l||!barrels.includes(m.id))continue;
   group.vias.push(m);
   const at={id:m.id,x:m.x,y:m.y,net};
   if(!local.some(f=>{
    const dx=Math.max(f.p.minX-m.x,m.x-f.p.maxX),dy=Math.max(f.p.minY-m.y,m.y-f.p.maxY);
    return Math.hypot(Math.max(0,dx),Math.max(0,dy))+Math.min(0,Math.max(dx,dy))+m.r<=f.r+.001;
   }))problems.push({kind:'unsupported-stitch',...at});
   for(const a of metals){
    if(a.p&&!a.fill&&toBox(a.p,m.x,m.y)<m.r+2)problems.push({kind:'stitch-on-pad',...at,pad:a.id});
    if(!a.p&&!a.l&&a!==m&&Math.hypot(m.x-a.x,m.y-a.y)<m.r+a.r+6)
     problems.push({kind:'stitch-clearance',...at,other:a.id});
   }
  }
  for(const {pads,vias,regions} of islands.values()){
   if(!regions.length&&!vias.length)continue;
   if(!regions.length||!vias.length||pads.length<2)
    problems.push({kind:'unbridged-plane-island',net,regions:regions.map(m=>m.id),vias:vias.map(m=>m.id),pads:pads.map(m=>m.id)});
   for(const pad of pads){
    if(!targets.has(pad.nativeId)||!local.some(f=>f.l===pad.l&&sep(pad,f)<-.001))
     problems.push({kind:'unbound-plane-contact',pad:pad.id,net,box:pad.p});
    else {
     const p=terminals.get(pad.nativeId);
     if(!planeCoversCenter(p,plan.regions))
      problems.push({kind:'plane-contact-off-center',net,pad:pad.id,id:p.id,x:p.x,y:p.y,box:pad.p});
     seen.add(pad.nativeId);
    }
   }
  }
  for(const id of targets)if(!seen.has(id))problems.push({kind:'missing-plane-contact',net,id});
  return problems;
 }
 if(initialSolids){
  const terminals=new Map();
  for(const [i,m] of metals.entries())if(m.p&&!m.fill)terminals.set(root(i),(terminals.get(root(i))||0)+1);
  const vias=metals.filter(m=>!m.p);
  for(const [i,v] of vias.entries()){
   for(const l of [1,2])if(!metals.some(m=>m.fill&&m.n===v.n&&m.l===l&&toBox(m.p,v.x,v.y)+v.r<=m.r+.001))
    problems.push({kind:'unsupported-stitch',id:v.id,net:v.n,layer:l,x:v.x,y:v.y});
   for(const m of metals)if(m.p&&!m.fill&&toBox(m.p,v.x,v.y)<v.r+2)
    problems.push({kind:'stitch-on-pad',id:v.id,pad:m.id,x:v.x,y:v.y});
   for(const u of vias.slice(0,i))if(Math.hypot(u.x-v.x,u.y-v.y)<u.r+v.r+6)
    problems.push({kind:'stitch-clearance',id:v.id,other:u.id,x:v.x,y:v.y});
  }
  for(const [i,m] of metals.entries())if(m.fill&&!(terminals.get(root(i))>=2))
   problems.push({kind:'unbridged-power-region',id:m.id,net:m.n,box:m.p});
  // Even a bridge between multiple terminals can become the representative
  // of a still-open net in the editor's detailed DRC after a partial pour.
  if(diagnostics){
   for(const [i,m] of metals.entries())if(m.fill){
    const outside=metals.filter((p,j)=>p.p&&!p.fill&&p.n===m.n&&root(j)!==root(i));
    if(outside.length)diagnostics.push({kind:'partial-power-island',id:m.id,net:m.n,
     box:m.p,radius:m.r,joinedPads:terminals.get(root(i))||0,remainingPads:outside.length,
     firstOutside:{id:outside[0].id,layer:outside[0].l,box:outside[0].p}});
   }
  }
  return problems;
 }
 const batch=plan.kind==='copper'&&plan.completeNets?new Set(plan.completeNets):null;
 for(const [i,a] of metals.entries()){
  if(!a.n)continue;
  if(batch&&!batch.has(a.n))continue;
  if(!roots.has(a.n))roots.set(a.n,root(i));
  if(roots.get(a.n)!==root(i))problems.push({kind:'open-copper',...a});
 }
 // A native open may name a pad or via anywhere on a disconnected
 // island. Require multiple original islands united by the added traces.
 if(original&&!problems.length){
  const previous=new Map();
  for(const [i,m] of metals.entries())if(original[i]>=0&&m.n){
   if(!previous.has(root(i)))previous.set(root(i),new Set());
   previous.get(root(i)).add(oldRoot(i));
  }
  for(const [i,m] of metals.entries())if(original[i]>=0&&previous.get(root(i))?.size>1){
   const id=m.p?m.nativeId:repair.copperId(m);
   if(id)repair.joined.set(id,m.p?'SMD Pad':m.l?'Track':'Via');
  }
 }
 return problems;
}
// A refill may leave open tracks after reload. Only project away opens on
// identified conductors in a complete-net batch. The live group independently
// checks that every remaining open is an unchanged, unscheduled pad.
export function pendingAfterAppend(records,snapshot,selected,plane){
 const ids=new Map();
 for(const {head,atom} of records){
  if(['LINE','VIA'].includes(head.type)&&selected.has(atom.netName))
   ids.set(head.id,head.type==='LINE'?'Track':'Via');
 }
 for(const c of snapshot.components)for(const p of c.pads)
  if(selected.has(p.net))ids.set(p.id,'Pad');
 if(!snapshot.drc?.verified)throw Error('Unverified append baseline');
 return snapshot.drc.findings.filter(f=>{
  const type=ids.get(f.obj1);
  if(plane?.copperEnds.includes(f.obj1)&&f.ruleName==='Common'&&f.errorType==='No Connection'&&!f.obj2&&
    records.some(({head,atom})=>head.id===f.obj1&&atom.netName===plane.net&&
     (head.type==='VIA'&&f.obj1Type==='Via'||head.type==='FILL'&&f.obj1Type==='Fill Region')))return true;
  if(f.errorType!=='No Connection'||f.ruleName!=='Common'||f.obj2||
     !(type===f.obj1Type&&['Track','Via'].includes(type)||['SMD Pad','TH Pad'].includes(f.obj1Type)&&(!type||type==='Pad')))
   throw Error('Unbound open in append baseline');
  return !type;
 });
}
export function compileCopper({records,source,snapshot,plan}){
 const scope=plan.completeNets;
 const append=plan.appendCopper===true;
 const replace=plan.replaceTrackIds;
 if(replace&&(!append||!Array.isArray(replace)||!replace.length))throw Error('Expected additive batch with explicit track replacements');
 const originalSnapshot=snapshot;
 let moved=[];
 const viaIds=plan.replaceViaIds;
 if((viaIds||plan.remounts)&&!append)throw Error('Routed changes require an append manifest');
 if(append){
  const selected=new Set(scope);
  verifyAppendPlane(records,snapshot,plan);
  const plane=plan.policy?.planeTerminals?snapshot.drc?.planeTree:null;
  if(plane&&(plane.net!==plan.planes[0][0]||selected.has(plane.net)||plan.remounts||
   plan.replaceViaIds?.some(id=>snapshot.viaDrills.some(v=>v.id===id&&v.net===plane.net))))
    throw Error('Reference network must remain frozen during signal append');
  if(!scope||plan.entry||plan.arcs?.length||plan.placements?.length||!plan.lines?.length||
    !records.some(r=>r.head.type==='LINE')||
    records.some(r=>['LINE','VIA'].includes(r.head.type)&&!selected.has(r.atom.netName)&&
     !(plane&&r.head.type==='VIA'&&r.atom.netName===plane.net))||
    plan.policy?.completedNets?.some(n=>!selected.has(n)))throw Error('Incomplete copper append manifest');
  const findings=pendingAfterAppend(records,snapshot,selected,plane);
  if(replace){
   const ids=new Set(replace);
   const removed=records.filter(r=>r.head.type==='LINE'&&ids.has(r.head.id));
   if(removed.length!==replace.length||removed.some(({atom:a})=>a.locked||a.groupId||
     !plan.lines.some(([n,l])=>a.netName===n&&(a.layerId===l||
      plan.remounts?.some(p=>snapshot.components.some(c=>c.ref===p.ref&&c.pads.some(t=>t.net===n)))))))throw Error('Unbound track replacement');
   records=records.filter(r=>r.head.type!=='LINE'||!ids.has(r.head.id));
  }else if(findings.length===snapshot.drc.findings.length)throw Error('No scheduled open terminals');
  if(viaIds){
   if(!Array.isArray(viaIds)||!viaIds.length)throw Error('Expected explicit via replacements');
   const ids=new Set(viaIds),available=plan.vias.slice();
   const removed=records.filter(r=>r.head.type==='VIA'&&ids.has(r.head.id));
   if(removed.length!==viaIds.length||removed.some(({atom:a})=>{
    const i=available.findIndex(([n,,,outer,hole])=>n===a.netName&&outer===a.viaDiameter&&hole===a.holeDiameter);
    if(a.locked||a.groupId||a.viaType!=='NORMAL')return true;
    if(i<0)return !plan.remounts?.some(p=>snapshot.components.some(c=>c.ref===p.ref&&p.layer!==c.layer&&
     c.pads.some(t=>t.net===a.netName)&&plan.lines.some(([n,l])=>n===a.netName&&l===p.layer)));
    available.splice(i,1);
    return false;
   }))throw Error('Unbound via replacement');
   records=records.filter(r=>r.head.type!=='VIA'||!ids.has(r.head.id));
  }
  if(plan.remounts)({snapshot,moved}=remountPassives(records,snapshot,plan,selected));
  snapshot={...snapshot,drc:{...snapshot.drc,findings}};
 }
 let pending;
 if(scope){
  const selected=new Set(scope),counts=new Map();
  const pads=snapshot.components.flatMap(c=>c.pads);
  for(const p of pads)counts.set(p.net,(counts.get(p.net)||0)+1);
  if(plan.kind!=='copper'||!Array.isArray(scope)||!scope.length||selected.size!==scope.length||
   scope.some(n=>!n||!(counts.get(n)>1)||!(plan.lines.some(t=>t[0]===n)||append&&records.some(r=>r.head.type==='LINE'&&r.atom.netName===n)))||
   plan.policy?.stage!=='placement'||plan.editRoutes||plan.replacePlanes||plan.replacement||
   plan.planes?.length!==1||![15,16].includes(plan.planes[0][1])||plan.planes[0][1]===16&&plan.stack?.length!==5||
   plan.lines.some(([n,l,w])=>!selected.has(n)||l===plan.planes[0][1]||w<8)||
   plan.vias.some(([n])=>!selected.has(n)) )
   throw Error('Invalid complete-net batch');
  const blockers=judgePcbPlacement(snapshot,plan.policy).results.filter(r=>!r.pass&&!(replace&&r.id==='PCB-OUTER-GAP')&&
    !(r.id==='PCB-VIA-LAND'&&viaIds?.length&&r.deviations.every(d=>viaIds.includes(d.id))));
  if(blockers.length)throw Error('Invalid complete-net batch: '+JSON.stringify(blockers.map(r=>[r.id,r.deviations])));
  const ids=new Set(pads.filter(p=>selected.has(p.net)).map(p=>p.id));
  pending=snapshot.drc.findings.filter(f=>!ids.has(f.obj1));
  if(!append&&pending.length===snapshot.drc.findings.length||snapshot.drc.findings.some(f=>f.errorType!=='No Connection'))
   throw Error('Missing open terminal evidence');
 }
 if(plan.replacePlanes&&plan.editRoutes){
  const added=new Set(routeDelta(source,plan).insert.LINE);
  plan={...plan,lines:coalesceTracks(plan.lines,added)};
 }
 const edit=plan.editRoutes===true?routeEdit({records,source,snapshot,plan}):null;
 if(plan.reliefs){
  if(!edit||plan.replacement||plan.replacePlanes||!plan.policy.sensePairs?.length)throw Error('Relief requires a measured sense pair');
  edit.reliefs=recessSolids(edit.kept,edit.next,plan.reliefs,plan.policy);
 }
 const swap=plan.replacement?projectSwap(edit,plan.replacement):null;
 if(edit){records=edit.kept;snapshot=edit.next;}
 if(plan.replacePlanes){
  if(!edit)throw Error('Plane replacement requires routed baseline');
  edit.pours=records.filter(r=>r.head.type==='POUR').map(r=>r.head.id);
  records=records.filter(r=>r.head.type!=='POUR');
  if(plan.outline){
   const out=records.filter(r=>r.head.type==='POLY'&&r.atom.layerId===11);
   if(out.length!==1||out[0].atom.locked||plan.outline.length!==7||!plan.policy.boardLimits?.maxSideMm)throw Error('Unbound outline change');
   snapshot.board=boardFromOutlineSource(plan.outline);
   if(!snapshot.board?.bbox)throw Error('Invalid outline');
   out[0].atom.path=plan.outline;
   edit.outline={id:out[0].head.id,path:plan.outline};
  }
 }
 const guarded=plan.policy?.requireMountingHoles===true&&edit;
 const retainedFields=append?constraintFields(records,snapshot.board):[];
 const blocked=r=>{
  if(append&&['LINE','VIA','POUR','POURED'].includes(r.head.type))return false;
  if(r.head.type==='REGION'&&r.atom.regionType==='CONSTRAINT'&&retainedFields.some(f=>f.id===r.head.id))return false;
  if(r.head.type==='FILL'&&plan.policy?.solidCopper?.length&&
    plan.policy.solidCopper.some(p=>p.net===r.atom.netName&&p.layer===r.atom.layerId&&
     JSON.stringify(r.atom.path)===JSON.stringify([['R',p.x,p.y,p.width,p.height,0,p.radius]])))return false;
  if(guarded&&r.head.type==='REGION'&&[1,2].includes(r.atom.layerId)&&
      plan.policy.mountingSeats?.some(s=>mountingKeepout(r.atom,s,r.atom.layerId)))return false;
  if(r.head.type==='PAD')return !guarded;
  return (edit?['FILL','REGION']:['LINE','VIA','POUR','POURED','FILL','REGION']).includes(r.head.type);
 };
 if(records.some(blocked)||plan.placementMethod)throw Error('Copper plan requires unrouted placement or verified mounting exclusions');
 let ticket=Math.max(...records.map(r=>r.head.ticket||0));
 const add=(type,atom,id=hash(type+JSON.stringify(atom)).slice(0,16))=>records.push({head:{type,id,ticket:++ticket},atom});
 if(![5,9].includes(plan.stack?.length)||!finite(...plan.stack)||Math.min(...plan.stack)<=0)throw Error('Expected four or six layer physical stack');

  const layers=records.filter(r=>r.head.type==='LAYER_PHYS').sort((a,b)=>a.atom.zIndex-b.atom.zIndex);
  const copper=records.filter(r=>r.head.type==='LAYER'&&['TOP','BOTTOM','SIGNAL','PLANE'].includes(r.atom.layerType)&&r.atom.use);
  const ids=plan.stack.length===9?[361,15,362,16,363,17,364,18,365]:[361,15,362,16,363];
  if(copper.length!==(ids.length+3)/2||layers.length!==ids.length+8||ids.some((id,i)=>layers[i+4].head.id!==JSON.stringify(['LAYER_PHYS',id])||Math.abs(layers[i+4].atom.thickness-plan.stack[i])>.002))throw Error('Physical stack mismatch');
 const base={partitionId:"",groupId:0};
 if(plan.arcs?.length&&(!edit||!plan.policy.roundedRoutes?.length))throw Error('Copper arcs require a routed board and bend constraints');
 for(const [netName,layerId,width,startX,startY,endX,endY,angle] of plan.arcs||[])
  add('ARC',{...base,netName,layerId,startX,startY,endX,endY,angle,width,locked:false,zIndex:-1,arcType:'DOT',specialColor:null});
 for(const [netName,layerId,width,startX,startY,endX,endY] of plan.lines)
  add('LINE',{...base,netName,layerId,startX,startY,endX,endY,width,locked:false,zIndex:-1});
 for(const [netName,centerX,centerY,viaDiameter,holeDiameter] of plan.vias)
  add('VIA',{...base,netName,ruleName:'',centerX,centerY,holeDiameter,viaDiameter,viaType:'NORMAL',topSolderExpansion:null,bottomSolderExpansion:null,locked:false,unusedInnerLayers:[]});
 const b=snapshot.board.bbox,e=14;
 if(!edit&&!append||plan.replacePlanes){
  const seen=new Set();
  for(const [netName,layerId,box,suffix] of plan.planes){
   const name=netName+'_'+layerId+(suffix?'_'+suffix:'');
   if(seen.has(name)||box&&(!plan.replacePlanes||![1,2].includes(layerId)||box.length!==4||!finite(...box)||box[2]<=0||box[3]<=0||!inside(b,box[0],box[1],e)||!inside(b,box[0]+box[2],box[1]-box[3],e)))throw Error('Invalid or repeated plane '+name);
   seen.add(name);
   const rect=box?['R',...box,0,0]:insetPlane(snapshot.board);
   if(plan.planeCorner&&(![15,16].includes(layerId)||box||plan.planes.length!==1||plan.editRoutes))
    throw Error('Corner exclusion needs one new reference plane');
   const shape=plan.planeCorner?cornerPlane(snapshot.board,plan.planeCorner):rect;
   add('POUR',{...base,netName,layerId,width:.2,name,order:0,path:[shape],pourType:{pourType:'SOLID',fineness:8},keepIsland:false,locked:false,zIndex:-1});
  }
 }
 const delta=append?{insert:{LINE:plan.lines,VIA:plan.vias},remove:{LINE:replace||[],VIA:viaIds||[]},moved}:
  edit?{...routeDelta(source,plan),moved:edit.moved,reliefs:edit.reliefs,pours:edit.pours,outline:edit.outline}:null;
 const repair=!append&&delta?.insert.LINE.length&&!delta.moved.length&&!delta.pours&&!swap?
  {insert:delta.insert.LINE,joined:new Map(),copperId:m=>!m.l?
   edit.before.viaDrills.find(v=>v.x===m.x&&v.y===m.y&&v.outer===2*m.r)?.id:
   edit.before.routeLines.find(t=>
   t.net===m.n&&t.layer===m.l&&t.width===2*m.r&&
   (t.x===m.x&&t.y===m.y&&t.X===m.X&&t.Y===m.Y||t.x===m.X&&t.y===m.Y&&t.X===m.x&&t.Y===m.y))?.id}:null;
 const target=serialize(records),issues=validateCopper(snapshot,target,plan,repair),policy={...plan.policy,stage:scope?'placement':'routed'};
 if(scope)policy.completedNets=scope;
 snapshot={...snapshot,routeLines:routeLines(records),viaDrills:viaDrills(records)};
 if(swap){
  if(issues.length===0)swap.holes=(plan.mechanicalHoles||[]).filter(h=>h.ref===swap.ref&&h.footprint===swap.footprint.uuid).map(h=>h.id);
  delta.swap=swap;
  if(!issues.length)snapshot=projectNetlistRepair(edit.before,snapshot,swap,plan.schematicNetlist);
 }
 if(delta?.insert.LINE.length)issues.push(...padInteriorTees(plan.lines,delta.insert.LINE,snapshot.components.flatMap(c=>c.pads),plan.vias));
 const report=judgePcbPlacement(edit?projectReconnected(snapshot,delta,issues,edit.before.routeLines,repair?.joined):snapshot,edit?policy:{...policy,stage:'placement'});
 report.results.push({id:'PCB-COPPER',pass:!issues.length,deviations:issues});
 report.deviationCount+=issues.length;report.deterministicPass&&=!issues.length;
 report.requiresNativeRefillAndDrc=true;
 // Keep the additive geometry for continuity projection. Native emission
 // substitutes whole spans, checked against the original candidate by matchCopper.
 if(!append&&!delta?.reliefs&&delta?.insert.LINE.length&&!delta.pours&&!delta.swap&&!delta.moved.length){
  // Creating a span across a via or pad can produce temporary split
  // tracks that the editor drops on reload. Emit each contact explicitly.
  const pads=snapshot.components.flatMap(c=>c.pads);
  const terminal=(n,l,[x,y])=>plan.vias.some(([net,u,v])=>net===n&&x===u&&y===v)||
   pads.some(p=>p.net===n&&(p.layer===12||p.layer===l)&&inside(p.bbox,x,y));
  const lines=joinTrackExtensions(plan.lines,delta.insert.LINE,terminal);
  if(lines.length<plan.lines.length)Object.assign(delta,routeDelta(source,{...plan,lines}));
 }
 const baseline=append?originalSnapshot:scope?{...snapshot,routeLines:routeLines(readRecords(source)),viaDrills:viaDrills(readRecords(source))}:edit?.before??snapshot;
 return {source:target,snapshot,policy,report,baselineReport:judgePcbPlacement(baseline,policy),delta,copper:true,pending,baselineHash:hash(source),candidateHash:hash(target)};
}

// Only editor-generated fill geometry may appear between import and save.
export function checkNativeFill(expected,actual,canonical){
 const rows=readRecords(actual),plain=rows.filter(r=>r.head.type!=='POURED');
 if(canonical(serialize(plain))!==canonical(expected))throw Error('Native copper changed outside the pour fills');
 const ids=new Set(plain.filter(r=>r.head.type==='POUR').map(r=>JSON.stringify(['POURED',r.head.id])));
 for(const r of rows.filter(r=>r.head.type==='POURED')){
  if(!ids.delete(r.head.id)||!r.atom.pourFill?.some(p=>p.fill&&p.path?.length))throw Error('Unknown or empty fill '+r.head.id);
 }
 if(ids.size)throw Error('Unfilled copper regions '+[...ids]);
 return actual;
}
