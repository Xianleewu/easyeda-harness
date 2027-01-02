// Measure actual direction changes at two-way junctions. The editor can
// split a straight track without changing its route.
export function routeLines(records){
 return records.filter(r=>['LINE','ARC'].includes(r.head.type)).map(({head:{id,type},atom:a})=>({
  id,net:a.netName,width:a.width,layer:a.layerId,x:a.startX,y:a.startY,X:a.endX,Y:a.endY,...(type==='ARC'?{angle:a.angle}:{})
 }));
}
// The manufacturing stack may require a larger gap than the active
// editor profile. Measure actual outer track edges on both surfaces.
export function outerTrackClearance(lines,minimum){
 if(!Array.isArray(lines)||!Number.isFinite(minimum)||minimum<=0)throw Error('Missing outer copper constraints');
 const issues=[];
 const dist=(x,y,t)=>{
  const u=t.X-t.x,v=t.Y-t.y;
  const s=Math.min(1,Math.max(0,((x-t.x)*u+(y-t.y)*v)/(u*u+v*v||1)));
  return Math.hypot(x-t.x-s*u,y-t.y-s*v);
 };
 const side=(a,b)=>Math.sign((a.X-a.x)*(b.y-a.y)-(a.Y-a.y)*(b.x-a.x))*
  Math.sign((a.X-a.x)*(b.Y-a.y)-(a.Y-a.y)*(b.X-a.x));
 for(const [i,a]of lines.entries()){
  if(![1,2].includes(a.layer))continue;
  if(a.angle||![a.x,a.y,a.X,a.Y,a.width].every(Number.isFinite)||a.width<=0)
   throw Error('Require straight outer tracks '+a.id);
  for(let j=0;j<i;j++){
   const b=lines[j];
   if(a.layer!==b.layer||a.net===b.net)continue;
   const center=side(a,b)<0&&side(b,a)<0?0:Math.min(dist(a.x,a.y,b),dist(a.X,a.Y,b),dist(b.x,b.y,a),dist(b.X,b.Y,a));
   const gap=center-(a.width+b.width)/2;
   if(gap<minimum-1e-6)issues.push({kind:'outer-track-clearance',minimum,gap,a,b});
  }
 }
 return issues;
}
// A budget for one layer alone misses a detour on the opposite face.
// Local nets must use tracks on their declared surface, without vias or fills.
export function measureLocalRoutes({routeLines,viaDrills,fills},limits){
 if(!Array.isArray(limits)||!limits.length||!Array.isArray(routeLines)||!Array.isArray(viaDrills)||!Array.isArray(fills))
  throw Error('Local routes require limits and complete track, via and fill evidence');
 const issues=[],measurements=[],seen=new Set();
 for(const via of viaDrills){
  if(typeof via.net!=='string'||!via.net.trim())issues.push({kind:'unknown-via-net',via});
 }
 for(const {net,layer,maxLengthMm} of limits){
  if(typeof net!=='string'||!net.trim()||seen.has(net)||![1,2].includes(layer)||!Number.isFinite(maxLengthMm)||maxLengthMm<=0)
   throw Error('Invalid or duplicate local route budget');
  seen.add(net);
  const tracks=routeLines.filter(t=>t.net===net);
  const vias=viaDrills.filter(v=>v.net===net);
  const solids=fills.filter(f=>f.netName===net);
  const offLayer=tracks.filter(t=>t.layer!==layer);
  const lengthMm=tracks.reduce((sum,t)=>{
   const length=trackLength(t);
   if(!Number.isFinite(length)||length<=0)throw Error('Invalid local track '+t.id);
   return sum+length*.0254;
  },0);
  const measure={net,layer,lengthMm,maxLengthMm,viaCount:vias.length,offLayerCount:offLayer.length,fillCount:solids.length};
  measurements.push(measure);
  if(!tracks.length||offLayer.length||vias.length||solids.length||lengthMm>maxLengthMm+.0001)
   issues.push({kind:tracks.length?'local-route-excursion':'missing-local-route',...measure,tracks,offLayer,vias,solids});
 }
 return {issues,measurements};
}
export function checkRouteLimits(lines,limits){
 const issues=[];
 for(const {net,layer,maxBends,maxLengthMm,monotone=false} of limits){
  if(!net||!Number.isInteger(layer)||!Number.isInteger(maxBends)||maxBends<0||!Number.isFinite(maxLengthMm)||maxLengthMm<=0)throw Error('Invalid route limit');
  const tracks=lines.filter(t=>t.net===net&&t.layer===layer),joints=new Map(),corners=[];
  if(!tracks.length){issues.push({kind:'missing-route',net,layer});continue;}
  let lengthMm=0;
  for(const {id,x,y,X,Y,angle} of tracks){
   if(![x,y,X,Y].every(Number.isFinite)||(x===X&&y===Y))throw Error('Invalid route geometry '+id);
   lengthMm+=trackLength({x,y,X,Y,angle})*.0254;
   const direction=Math.round(Math.atan2(Y-y,X-x)*4/Math.PI);
   for(const [u,v] of [[x,y],[X,Y]]){
    const key=[u.toFixed(3),v.toFixed(3)].join(',');
    if(!joints.has(key))joints.set(key,[]);
    joints.get(key).push({x:u,y:v,id,axis:(direction+4)%4});
   }
  }
  for(const hits of joints.values())if(hits.length===2&&hits[0].axis!==hits[1].axis)
   corners.push({x:hits[0].x,y:hits[0].y,segments:hits.map(t=>t.id)});
  if(typeof monotone!=='boolean')throw Error('Invalid monotone route policy');
  if(monotone){
   // A point-to-point escape may flare, but may not reverse an axis.
   // Compare outward vectors at each joint, independent of record order.
   const vectors=new Map();
   for(const t of tracks)for(const [x,y,X,Y] of [[t.x,t.y,t.X,t.Y],[t.X,t.Y,t.x,t.y]]){
    const key=[x.toFixed(3),y.toFixed(3)].join(',');
    if(!vectors.has(key))vectors.set(key,[]);
    vectors.get(key).push({id:t.id,x:X-x,y:Y-y});
   }
   for(const axis of ['x','y']){
    const ends=tracks.flatMap(t=>[t[axis],t[axis.toUpperCase()]]);
    const span=Math.max(...ends)-Math.min(...ends);
    const travel=tracks.reduce((v,t)=>v+Math.abs(t[axis]-t[axis.toUpperCase()]),0);
    if(travel-span>.003){
     const turns=[];
     for(const [key,pair] of vectors)if(pair.length===2&&pair[0][axis]*pair[1][axis]>1e-6)
      turns.push({point:key.split(',').map(Number),segments:pair.map(t=>t.id)});
     issues.push({kind:'axis-backtrack',net,layer,axis,excessMm:(travel-span)*.0254,turns,tracks});
    }
   }
  }
  if(lengthMm>maxLengthMm+.0001||corners.length>maxBends)
   issues.push({kind:'route-detour',net,layer,lengthMm,maxLengthMm,bends:corners.length,maxBends,corners,tracks});
 }
 return issues;
}

// Clip the centreline to a conservative half-width expansion of the body.
// A track can enter and leave a keepout without either endpoint inside.
function intersectsBody({x,y,X,Y,width},b){
 let lo=0,hi=1;
 for(const [a,d,min,max] of [[x,X-x,b.minX,b.maxX],[y,Y-y,b.minY,b.maxY]]){
  const lower=min-width/2,upper=max+width/2;
  if(!d){if(a<lower||a>upper)return false;continue;}
  const u=(lower-a)/d,v=(upper-a)/d;
  lo=Math.max(lo,Math.min(u,v));hi=Math.min(hi,Math.max(u,v));
  if(hi<lo)return false;
 }
 return true;
}
export function checkSignalKeepouts({components=[],routeLines=[]},rules){
 const issues=[];
 for(const {ref,layers,nets} of rules){
  if(!ref||!Array.isArray(layers)||!layers.length||!layers.every(Number.isInteger)||
    !Array.isArray(nets)||!nets.length||!nets.every(n=>typeof n==='string'&&n))
   throw Error('Invalid signal keepout');
  const bodies=components.filter(c=>(c.ref||c.designator)===ref),b=bodies[0]?.bbox;
  if(bodies.length!==1||!b||![b.minX,b.minY,b.maxX,b.maxY].every(Number.isFinite)||b.minX>=b.maxX||b.minY>=b.maxY){
   issues.push({kind:'unknown-body',ref});continue;
  }
  for(const net of nets){
   const tracks=routeLines.filter(t=>t.net===net);
   if(!tracks.length)issues.push({kind:'missing-signal',net,ref});
   for(const t of tracks){
    if(!Number.isInteger(t.layer)||![t.x,t.y,t.X,t.Y,t.width].every(Number.isFinite)||t.width<=0)
     issues.push({kind:'unknown-track',ref,net,track:t});
    else if(layers.includes(t.layer)&&intersectsBody(t,b))
     issues.push({kind:'signal-under-body',ref,net,layer:t.layer,bbox:b,track:t});
   }
  }
 }
 return issues;
}

// Geometry only. Via equality and actual terminal continuity are separate checks.
export function checkLengthGroups(lines,groups){
 const result=[];
 for(const {name,nets,paths,maxSpreadMil} of groups){
  if((nets===undefined)===(paths===undefined))throw Error('Invalid length group');
  const lanes=paths===undefined&&Array.isArray(nets)?nets.map(n=>[n]):paths;
  if(!name||!Array.isArray(lanes)||lanes.length<2||lanes.some(p=>!Array.isArray(p)||!p.length)||
    !Number.isFinite(maxSpreadMil)||maxSpreadMil<0)throw Error('Invalid length group');
  const members=lanes.flat();
  if(members.some(n=>typeof n!=='string'||!n.trim())||new Set(members).size!==members.length)throw Error('Invalid length group');
  const start=result.length;
  const lengths=lanes.map(path=>{
   const sections=path.map(net=>{
    const tracks=lines.filter(t=>t.net===net);
    const mil=tracks.reduce((v,t)=>v+trackLength(t),0);
    if(!Number.isFinite(mil)||!mil)result.push({kind:'missing-group-track',name,net});
    return {net,mil,tracks:tracks.map(t=>t.id)};
   });
   if(!paths)return sections[0];
   return {sections,mil:sections.reduce((sum,s)=>sum+s.mil,0),tracks:sections.flatMap(s=>s.tracks)};
  }).sort((a,b)=>a.mil-b.mil);
  if(result.length!==start)continue;
  const spread=lengths.at(-1).mil-lengths[0].mil;
  if(spread>maxSpreadMil+.0001)result.push({kind:'length-spread',name,spread,maxSpreadMil,short:lengths[0],long:lengths.at(-1)});
 }
 return result;
}

// Project the complete trace width onto the designated reference layer.
// This finds foreign tracks in the return path, not all possible plane voids.
export function closestProjection(a,b){
 const ax=a.X-a.x,ay=a.Y-a.y,bx=b.X-b.x,by=b.Y-b.y;
 const dx=b.x-a.x,dy=b.y-a.y,det=ax*by-ay*bx;
 if(det){
  const u=(dx*by-dy*bx)/det,v=(dx*ay-dy*ax)/det;
  if(u>=0&&u<=1&&v>=0&&v<=1)return {x:a.x+u*ax,y:a.y+u*ay,distance:0};
 }
 const foot=(x,y,s)=>{
  const u=s.X-s.x,v=s.Y-s.y;
  const f=Math.max(0,Math.min(1,((x-s.x)*u+(y-s.y)*v)/(u*u+v*v)));
  const X=s.x+f*u,Y=s.y+f*v;
  return {x:(x+X)/2,y:(y+Y)/2,distance:Math.hypot(x-X,y-Y)};
 };
 return [foot(a.x,a.y,b),foot(a.X,a.Y,b),foot(b.x,b.y,a),foot(b.X,b.Y,a)].sort((p,q)=>p.distance-q.distance)[0];
}

// Offline comparison only. Do not add planned tracks to the editor snapshot
// or count them as routed. Report the midpoint of the nearest centreline pair.
export function reviewRouteReservations(lines,reserved,minimumMil){
 if(![lines,reserved].every(a=>Array.isArray(a)&&a.length)||!Number.isFinite(minimumMil)||minimumMil<=0)
  throw Error('Require actual and reserved tracks and their spacing');
 for(const group of [lines,reserved]){
  const seen=new Set();
  for(const t of group){
   if(!t||typeof t.id!=='string'||!t.id.trim()||seen.has(t.id)||typeof t.net!=='string'||!t.net.trim()||
      ![1,2].includes(t.layer)||t.angle!=null&&t.angle!==0||
      ![t.width,t.x,t.y,t.X,t.Y].every(Number.isFinite)||t.width<=0||t.x===t.X&&t.y===t.Y)
    throw Error('Invalid straight track for reservation review '+t?.id);
   seen.add(t.id);
  }
 }
 const issues=[],nearest=[];
 for(const b of reserved){
  let best=null;
  for(const a of lines){
   if(a.layer!==b.layer||a.net===b.net)continue;
   const {distance,x,y}=closestProjection(a,b);
   const gapMil=distance-(a.width+b.width)/2;
   const evidence={reserved:b.id,net:b.net,layer:b.layer,track:a.id,otherNet:a.net,x,y,gapMil,minimumMil};
   if(!best||gapMil<best.gapMil)best=evidence;
   if(gapMil<minimumMil-1e-6)issues.push({kind:'reserved-track-clearance',...evidence});
  }
  nearest.push(best??{reserved:b.id,net:b.net,layer:b.layer,track:null});
 }
 return {issues,nearest};
}

export function checkReferenceCrossings(lines,rules){
 if(!Array.isArray(rules))throw Error('Invalid reference crossing rules');
 const issues=[];
 for(const {layer,referenceLayer,referenceNet,nets} of rules){
  if(![layer,referenceLayer].every(l=>Number.isInteger(l)&&l>0)||layer===referenceLayer||
    typeof referenceNet!=='string'||!referenceNet.trim()||!Array.isArray(nets)||!nets.length||
    !nets.every(n=>typeof n==='string'&&n.trim()&&n!==referenceNet)||new Set(nets).size!==nets.length)
   throw Error('Invalid reference crossing rule');
  const foreign=[],signals=[];
  for(const t of lines){
   if(t.layer!==referenceLayer&&t.layer!==layer)continue;
   if(t.layer===layer?!nets.includes(t.net):t.net===referenceNet)continue;
   if(![t.x,t.y,t.X,t.Y,t.width].every(Number.isFinite)||t.width<=0||t.x===t.X&&t.y===t.Y){
    issues.push({kind:'invalid-projected-track',track:t});continue;
   }
   (t.layer===layer?signals:foreign).push(t);
  }
  for(const net of nets)if(!signals.some(t=>t.net===net))issues.push({kind:'missing-route',net,layer});
  for(const a of signals)for(const b of foreign){
   const {x,y,distance}=closestProjection(a,b);
   if(distance<=(a.width+b.width)/2)issues.push({kind:'reference-track-crossing',net:a.net,layer,
    referenceLayer,referenceNet,obstruction:b.net,x,y,tracks:[a.id,b.id],distanceMil:distance});
  }
 }
 return issues;
}

// An optional fabrication width schedule, with an explicit rounding allowance.
export function checkWidthClasses(lines,rules){
 if(!Array.isArray(rules))throw Error('Invalid trace width schedule');
 const issues=[];
 for(const {net,widthsMm,toleranceMm=0.00001} of rules){
  if(typeof net!=='string'||!net.trim()||!Array.isArray(widthsMm)||!widthsMm.length||
    !widthsMm.every(v=>Number.isFinite(v)&&v>0)||!Number.isFinite(toleranceMm)||toleranceMm<0)
   throw Error('Invalid trace width class');
  const tracks=lines.filter(t=>t.net===net);
  if(!tracks.length)issues.push({kind:'missing-route',net});
  for(const t of tracks){
   const widthMm=t.width*.0254;
   if(!Number.isFinite(t.width)||t.width<=0||!widthsMm.some(w=>Math.abs(w-widthMm)<=toleranceMm))
    issues.push({kind:'unlisted-width',net,layer:t.layer,widthMm,widthsMm,track:t});
  }
 }
 return issues;
}
import {trackLength} from './pcb_arcs.mjs';

// Verify two dedicated single-layer sense leads on a two-terminal shunt.
// A shared net name alone cannot distinguish force copper from a sense tap.
export function checkSensePairs(snapshot,rules){
 const findings=[];
 if(!Array.isArray(rules)||!rules.length)throw Error('Missing sense pair');
 const {components,routeLines,viaDrills,fills}=snapshot;
 const pad=(ref,n)=>components.filter(c=>c.ref===ref).flatMap(c=>c.pads).filter(p=>p.number===n);
 for(const {source,receiver,layer,lanes} of rules){
  if(!source||!receiver||source===receiver||![1,2].includes(layer)||lanes?.length!==2||
     ['from','to','net'].some(k=>new Set(lanes.map(p=>p[k])).size!==2))throw Error('Invalid sense pair');
  for(const {from,to,net,maxLengthMm} of lanes){
   const fail=(kind,extra={})=>findings.push({kind,source,from,receiver,to,net,layer,...extra});
   const u=pad(source,from),v=pad(receiver,to);
   if(!net||!Number.isFinite(maxLengthMm)||maxLengthMm<=0)throw Error('Missing sense limit');
   if(u.length!==1||v.length!==1||[u[0],v[0]].some(p=>p.net!==net||p.layer!==layer||!p.bbox)){
    fail('sense-pad-binding');continue;
   }
   const start=u[0],end=v[0],lines=routeLines.filter(t=>t.net===net&&t.layer===layer);
   const contains=(p,x,y)=>p.bbox.minX<x&&p.bbox.maxX>x&&p.bbox.minY<y&&p.bbox.maxY>y;
   const chain=[];
   let at=null;
   while(chain.length<=lines.length){
    const next=lines.filter(t=>!chain.includes(t)&&[ [t.x,t.y],[t.X,t.Y] ].some(([x,y])=>
     at?at[0]===x&&at[1]===y:contains(end,x,y)));
    if(next.length!==1){fail('missing-or-branched-sense',{at:at??[end.x,end.y],tracks:next.map(t=>t.id)});break;}
    const t=next[0];
    chain.push(t);
    at=(at?at[0]===t.x&&at[1]===t.y:contains(end,t.x,t.y))?[t.X,t.Y]:[t.x,t.y];
    if(contains(start,...at))break;
   }
   const lengthMm=chain.reduce((s,t)=>s+Math.hypot(t.x-t.X,t.y-t.Y)*.0254,0);
   if(lengthMm>maxLengthMm)fail('long-sense-lead',{lengthMm,maxLengthMm});
   const obstruction=(kind,id,bbox)=>{
    for(const t of chain)if(intersectsBody(t,bbox)){
     fail(kind,{id,track:t.id,at:[t.x,t.y,t.X,t.Y]});break;
    }
   };
   for(const f of fills.filter(f=>f.netName===net&&f.layerId===layer)){
    const [shape,x,y,w,h,angle]=f.path[0];
    if(shape!=='R'||angle||f.path.length!==1)fail('unknown-force-geometry',{id:f.id});
    else obstruction('sense-on-force-copper',f.id,{minX:x,minY:y-h,maxX:x+w,maxY:y});
   }
   for(const {x,y,outer,id} of viaDrills)obstruction('via-on-sense',id,{minX:x-outer/2,minY:y-outer/2,maxX:x+outer/2,maxY:y+outer/2});
   for(const p of components.flatMap(c=>c.pads))if(p!==start&&p!==end&&p.layer===layer&&p.net===net)
    obstruction('shared-sense-pad',p.id,p.bbox);
   for(const t of lines)if(!chain.includes(t)){
    const hits=outerTrackClearance([...chain,{...t,net:null}],1e-6);
    if(hits.length)fail('shared-sense-track',{id:t.id});
   }
  }
 }
 return findings;
}
