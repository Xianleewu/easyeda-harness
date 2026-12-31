import {coalesceTracks,routeEdit,routeDelta,projectReconnected,joinTrackExtensions} from './pcb_route_edit.mjs';
import {routeLines} from './pcb_route_limits.mjs';
import {arcPieces} from './pcb_arcs.mjs';
import {mountingKeepout} from './pcb_mounting.mjs';
import {fillGeometry} from './pcb_solid.mjs';
import {projectSwap,projectNetlistRepair} from './pcb_catalog_swap.mjs';
// Import explicitly drafted copper. No path finding or placement changes.
import {readRecords} from './source_transaction.mjs';
import {inspectViaPadRisk,inspectRetracedCopper,reviewPcbCopper} from './pcb_route_review.mjs';
import {boardFromOutlineSource,viaDrills,judgePcbPlacement} from './pcb_placement_qc.mjs';
import {createHash} from 'node:crypto';
const hash=s=>createHash('sha256').update(s).digest('hex');
const serialize=rows=>rows.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
const finite=(...xs)=>xs.every(Number.isFinite);
const inside=(b,x,y,r=0)=>x>=b.minX+r&&x<=b.maxX-r&&y>=b.minY+r&&y<=b.maxY-r;

export function validateCopper(snapshot,source,plan){
 const pads=snapshot.components.flatMap(c=>c.pads.map(p=>({...p,key:c.ref+'.'+p.number})));
 const metals=[],problems=[],thermal=new Set(plan.thermalPads||[]);
 for(const p of pads){
  if(!p.bbox||!finite(...Object.values(p.bbox)))throw Error('Missing pad box '+p.key);
  metals.push({n:p.net||null,l:p.layer===12?0:p.layer,p:p.bbox,id:p.key});
 }
 const named=new Set(metals.map(e=>e.n).filter(Boolean)),planes=new Set(),poured=new Map();
 const six=plan.stack?.length===9,allowed=six?[1,2,15,16,17,18]:[1,2,15,16];
 const rows=readRecords(source);
 const size=rows.find(r=>r.head.type==='RULE'&&r.head.id?.startsWith('["RULE","RADIUS",')&&r.atom.ruleState==='DEFAULT')?.atom.ruleContext;
 for(const {head:{type,id},atom:a} of rows){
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
  if(type==='POUR'){if(l===15||six&&l===18)planes.add(n);poured.set(l,n);continue;}
  const via=type==='VIA',x=via?a.centerX:a.startX,y=via?a.centerY:a.startY,X=via?x:a.endX,Y=via?y:a.endY;
  const r=(via?a.viaDiameter:a.width)/2;
  if(!finite(x,y,X,Y,r)||!inside(snapshot.board.bbox,x,y,r+11.811)||!inside(snapshot.board.bbox,X,Y,r+11.811)||
     (via?(!finite(a.holeDiameter)||!size||a.holeDiameter<2*size.minInner||a.holeDiameter>2*size.maxInner||r<size.minRadius||r>size.maxRadius||2*r-a.holeDiameter<8):r<2.5||r>50))
    problems.push({kind:'copper-dimension',id,n,x,y,X,Y,r});
  if(type==='ARC'){
   for(const p of arcPieces({x,y,X,Y,r,angle:a.angle})){
    if(!inside(snapshot.board.bbox,p.x,p.y,p.r+11.811))problems.push({kind:'arc-edge',id,n,...p});
    metals.push({id,l,n,...p});
   }
  }else metals.push({id,l:via?0:l,n,x,y,X,Y,r});
 }
 if(plan.replacePlanes){
  if(!poured.has(15)||[1,2,16].some(l=>poured.get(l)!==poured.get(15))||[...poured.keys()].some(l=>![1,2,15,16].includes(l)))throw Error('Four conducting layers require two ground references and outer ground pours');
  if(metals.some(t=>!t.p&&t.l&&t.l!==1&&t.l!==2))throw Error('Inner-layer signal on a reference plane');
 }else if(planes.size!==1||six&&(!poured.has(15)||!poured.has(18)))throw Error('Require a single reference plane');
 for(const hit of inspectViaPadRisk(source,snapshot)){
  if(!thermal.has(hit.ref+'.'+hit.number)||hit.viaNet!==hit.padNet||!inside(hit.box,hit.x,hit.y,hit.holeMil/2))problems.push(hit);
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
   if(p&&pads.some(t=>t.net===a.net&&(t.layer===12||t.layer===a.layer)&&inside(t.bbox,p.x,p.y)))continue;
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
   return Math.hypot(Math.max(0,a.p.minX-b.p.maxX,b.p.minX-a.p.maxX),
    Math.max(0,a.p.minY-b.p.maxY,b.p.minY-a.p.maxY))-(a.r||0)-(b.r||0);
  }
  if(a.p)return sep(b,a);
  if(b.p){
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
 for(const [i,a] of metals.entries())for(let j=0;j<i;j++){
  const b=metals[j];if(a.l&&b.l&&a.l!==b.l)continue;
  if(!a.p&&!b.p&&(Math.min(a.x,a.X)>Math.max(b.x,b.X)+a.r+b.r+6||Math.min(b.x,b.X)>Math.max(a.x,a.X)+a.r+b.r+6||
   Math.min(a.y,a.Y)>Math.max(b.y,b.Y)+a.r+b.r+6||Math.min(b.y,b.Y)>Math.max(a.y,a.Y)+a.r+b.r+6)&&
   (a.l||b.l||a.n!==b.n))continue;
  const gap=sep(a,b);
  if(a.n===b.n){
   if(gap<=0||(!a.l&&!b.l&&[...poured.values()].includes(a.n)))parents[root(i)]=root(j);
  }else if(gap<(a.l&&b.l&&!a.p&&!b.p?4.0157:5.9843)-.001)problems.push({kind:'copper-clearance',a,b,gap});
 }
 for(const [i,a] of metals.entries()){
  if(!a.n)continue;
  if(!roots.has(a.n))roots.set(a.n,root(i));
  if(roots.get(a.n)!==root(i))problems.push({kind:'open-copper',...a});
 }
 return problems;
}
export function compileCopper({records,source,snapshot,plan}){
 if(plan.replacePlanes&&plan.editRoutes){
  const added=new Set(routeDelta(source,plan).insert.LINE);
  plan={...plan,lines:coalesceTracks(plan.lines,added)};
 }
 const edit=plan.editRoutes===true?routeEdit({records,source,snapshot,plan}):null;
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
 const blocked=r=>{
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
 if(!edit||plan.replacePlanes){
  const seen=new Set();
  for(const [netName,layerId,box,suffix] of plan.planes){
   const name=netName+'_'+layerId+(suffix?'_'+suffix:'');
   if(seen.has(name)||box&&(!plan.replacePlanes||![1,2].includes(layerId)||box.length!==4||!finite(...box)||box[2]<=0||box[3]<=0||!inside(b,box[0],box[1],e)||!inside(b,box[0]+box[2],box[1]-box[3],e)))throw Error('Invalid or repeated plane '+name);
   seen.add(name);
   const rect=box?['R',...box,0,0]:['R',b.minX+e,b.maxY-e,+(b.maxX-b.minX-2*e).toFixed(4),+(b.maxY-b.minY-2*e).toFixed(4),0,+(snapshot.board.cornerRadiusMil-e).toFixed(4)];
   add('POUR',{...base,netName,layerId,width:.2,name,order:0,path:[rect],pourType:{pourType:'SOLID',fineness:8},keepIsland:false,locked:false,zIndex:-1});
  }
 }
 const target=serialize(records),issues=validateCopper(snapshot,target,plan),policy={...plan.policy,stage:'routed'};
 snapshot={...snapshot,routeLines:routeLines(records),viaDrills:viaDrills(records)};
 const delta=edit?{...routeDelta(source,plan),moved:edit.moved,pours:edit.pours,outline:edit.outline}:null;
 if(swap){
  if(issues.length===0)swap.holes=(plan.mechanicalHoles||[]).filter(h=>h.ref===swap.ref&&h.footprint===swap.footprint.uuid).map(h=>h.id);
  delta.swap=swap;
  if(!issues.length)snapshot=projectNetlistRepair(edit.before,snapshot,swap,plan.schematicNetlist);
 }
 const report=judgePcbPlacement(edit?projectReconnected(snapshot,delta,issues,edit.before.routeLines):snapshot,edit?policy:{...policy,stage:'placement'});
 report.results.push({id:'PCB-COPPER',pass:!issues.length,deviations:issues});
 report.deviationCount+=issues.length;report.deterministicPass&&=!issues.length;
 report.requiresNativeRefillAndDrc=true;
 // Keep the additive geometry for continuity projection. Native emission
 // substitutes whole spans, checked against the original candidate by matchCopper.
 if(delta?.insert.LINE.length&&!delta.pours&&!delta.swap&&!delta.moved.length){
  const lines=joinTrackExtensions(plan.lines,delta.insert.LINE);
  if(lines.length<plan.lines.length)Object.assign(delta,routeDelta(source,{...plan,lines}));
 }
 return {source:target,snapshot,policy,report,baselineReport:judgePcbPlacement(edit?.before??snapshot,policy),delta,copper:true,baselineHash:hash(source),candidateHash:hash(target)};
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
