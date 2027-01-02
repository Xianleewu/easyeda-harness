import {projectPcbPoint,projectPcbBox} from './pcb_layout_compile.mjs';
import {viaDrills} from './pcb_placement_qc.mjs';
import {routeLines} from './pcb_route_limits.mjs';
import {readRecords} from './source_transaction.mjs';
import {remountPassives} from './pcb_pose.mjs';
const round=x=>+x.toFixed(4);
export function routeEdit({source,records,snapshot,plan}){
 if(!plan.policy?.routeLimits?.length&&!plan.policy?.lengthGroups?.length)throw Error('Route edits require measurable route limits');
 const before={...snapshot,routeLines:routeLines(records),viaDrills:viaDrills(records)};
 let next=structuredClone(before);
 const old=records.filter(r=>['LINE','VIA','POUR'].includes(r.head.type));
 if(!old.length||old.some(r=>r.atom.locked||r.atom.groupId&&r.atom.groupId!==0))throw Error('Require existing unlocked copper');
 const replaced=new Set(plan.replaceArcIds??[]);
 if(plan.replaceArcIds!==undefined){
  const selected=records.filter(r=>r.head.type==='ARC'&&replaced.has(r.head.id));
  if(!Array.isArray(plan.replaceArcIds)||!replaced.size||replaced.size!==plan.replaceArcIds.length||
     selected.length!==replaced.size||selected.some(({atom:a})=>!a.netName||a.locked||a.groupId||
       !plan.arcs?.some(([n,l,w])=>n===a.netName&&l===a.layerId&&w===a.width)))
   throw Error('Arc replacement requires distinct unlocked IDs with matching routed nets, layers and widths');
 }
 const kept=records.filter(r=>!['LINE','VIA','POURED'].includes(r.head.type)&&!(r.head.type==='ARC'&&replaced.has(r.head.id)));
 const planes=kept.filter(r=>r.head.type==='POUR');
 if(!planes.length||!planes.some(p=>p.atom.layerId===15))throw Error('Missing reference plane');
 const seen=new Set(),moved=[];
 // A dense assembly may omit reference silk. Use the same measured pose
 // and net binding as a passive remount, without permitting a face swap.
 const hidden=[],visible=[];
 for(const pose of plan.placements||[]){
  if(!plan.policy.assemblyOnly?.includes(pose.ref)){visible.push(pose);continue;}
  const c=next.components.find(o=>o.ref===pose.ref);
  if(!c||pose.layer!==undefined&&pose.layer!==c.layer||plan.labels?.[pose.ref])
   throw Error('Invalid routed assembly pose '+pose.ref);
  hidden.push({...pose,layer:c.layer,rotation:pose.rotation??c.rotation});
 }
 if(hidden.length){
  const selected=new Set(plan.lines.map(t=>t[0]));
  const result=remountPassives(kept,next,{policy:plan.policy,remounts:hidden,routedDevices:plan.routedDevices},selected);
  next=result.snapshot;
  moved.push(...result.moved);
 }
 for(const {ref,x,y,rotation} of visible){
  const c=next.components.find(o=>o.ref===ref);
  const t=c&&kept.find(r=>r.head.type==='COMPONENT'&&r.head.id===c.id)?.atom;
  if(!t||t.locked||seen.has(ref)||![x,y,t.x,t.y].every(Number.isFinite)||Math.hypot(t.x-c.x,t.y-c.y)>.001)throw Error('Invalid routed translation '+ref);
  seen.add(ref);
  const dx=round(x)-t.x,dy=round(y)-t.y;
  const shift=p=>{
   p.x=round(p.x+dx);p.y=round(p.y+dy);
   if(p.bbox)for(const k of ['min','max']){p.bbox[k+'X']+=dx;p.bbox[k+'Y']+=dy;}
  };
  // Keep label orientation independent of the footprint. The editor must
  // receive its explicit anchor after rotating the component.
  const turn=rotation!==undefined;
  if(turn&&(![0,90,180,270].includes(rotation)||!Number.isFinite(t.angle)||
    !Number.isFinite(c.rotation)||Math.abs(Math.sin((t.angle-c.rotation)*Math.PI/360))>1e-7))
    throw Error('Invalid routed rotation '+ref);
  const from={x:c.x,y:c.y,rotation:c.rotation},to={x:round(x),y:round(y),rotation};
  function place(p){
   if(!turn)return shift(p);
   if(p.bbox)p.bbox=projectPcbBox(p.bbox,from,to);
   const point=projectPcbPoint(p,from,to);
   p.x=round(point.x);p.y=round(point.y);
  }
  shift(t);place(c);c.pads.forEach(place);
  if(turn)t.angle=c.rotation=rotation;
  for(const r of kept)if(r.head.type==='ATTR'&&r.atom.parentId===c.id&&[r.atom.x,r.atom.y].every(Number.isFinite)){
   if(r.atom.key==='Designator')shift(r.atom);else place(r.atom);
  }
  const labels=next.designators.filter(a=>a.parent===c.id&&a.visible);
  if(labels.length!==1)throw Error('Missing measured label '+ref);
  const label=labels[0];shift(label);
  const attr=kept.find(r=>r.head.type==='ATTR'&&r.head.id===label.id)?.atom;
  if(!attr||attr.locked||attr.key!=='Designator'||attr.parentId!==c.id)throw Error('Invalid label '+ref);
  const anchor=plan.labels?.[ref];
  if(anchor){
   if(![anchor.x,anchor.y].every(Number.isFinite))throw Error('Invalid routed label '+ref);
   for(const k of ['min','max']){label.bbox[k+'X']+=round(anchor.x)-label.x;label.bbox[k+'Y']+=round(anchor.y)-label.y;}
   label.x=attr.x=round(anchor.x);label.y=attr.y=round(anchor.y);
  }
  moved.push({id:c.id,x:t.x,y:t.y,attr:label.id,ax:attr.x,ay:attr.y,...(turn?{rotation,angle:attr.angle}:{})});
 }
 return {before,next,kept,moved};
}
export function routeDelta(source,plan){
 const records=readRecords(source),remove={LINE:[],VIA:[]},insert={};
 for(const [type,keys,items] of [
  ['LINE',['netName','layerId','width','startX','startY','endX','endY'],plan.lines],
  ['VIA',['netName','centerX','centerY','viaDiameter','holeDiameter'],plan.vias]]){
  const key=a=>{
   if(type==='LINE'&&(a[3]>a[5]||a[3]===a[5]&&a[4]>a[6]))a=[...a.slice(0,3),...a.slice(5),...a.slice(3,5)];
   return JSON.stringify(a);
  };
  const match=new Map(items.map(a=>[key(a),a]));
  if(match.size!==items.length)throw Error('Duplicate route '+type);
  for(const r of records.filter(r=>r.head.type===type)){
   if(!match.delete(key(keys.map(k=>r.atom[k]))))remove[type].push(r.head.id);
  }
  insert[type]=type==='LINE'?branchesFirst([...match.values()]):[...match.values()];
 }
 if(plan.replaceArcIds)remove.ARC=[...plan.replaceArcIds];
 return {remove,insert};
}

// Adding a branch after two collinear legs can split an editor-merged
// track and lose the trunk on reload. Emit the branch before the legs.
// Order only unambiguous three-way junctions, preserving all geometry.
export function branchesFirst(lines){
 const joints=new Map(),trunks=new Set();
 for(const line of lines){
  const [n,l,,x,y,X,Y]=line;
  for(const [u,v,a,b] of [[x,y,X,Y],[X,Y,x,y]]){
   const k=JSON.stringify([n,l,u,v]);
   if(!joints.has(k))joints.set(k,[]);
   joints.get(k).push({line,x:a-u,y:b-v});
  }
 }
 for(const legs of joints.values()){
  if(legs.length!==3)continue;
  for(let i=0;i<3;i++){
   const a=legs[i],b=legs[(i+1)%3],c=legs[(i+2)%3];
   if(a.line[2]===b.line[2]&&Math.abs(a.x*b.y-a.y*b.x)<1e-7&&
      a.x*b.x+a.y*b.y<0&&Math.abs(a.x*c.y-a.y*c.x)>1e-7){
    trunks.add(a.line);trunks.add(b.line);
   }
  }
 }
 return [...lines.filter(t=>!trunks.has(t)),...lines.filter(t=>trunks.has(t))];
}

// The editor gives moved footprint attributes a transient -1 draw order.
// Reopen may recover their previous index. Keep this bound to the moved
// parents, previous exact attribute IDs and otherwise unchanged metadata.
export function projectedEditorOrder(before,submitted,moved){
 const ids=new Set(moved.map(p=>p.id));
 const old=new Map(readRecords(before).filter(r=>r.head.type==='ATTR').map(r=>[r.head.id,r.atom]));
 return readRecords(submitted).map(({head,atom})=>{
  const original=old.get(head.id);
  if(head.type==='ATTR'&&ids.has(atom.parentId)&&original?.parentId===atom.parentId&&
   ['Footprint','Designator'].includes(atom.key)&&original.key===atom.key&&atom.zIndex===-1&&
   Number.isInteger(original.zIndex)&&original.zIndex>=0)atom.zIndex=original.zIndex;
  return JSON.stringify(head)+'||'+JSON.stringify(atom);
 }).join('|\n');
}

// Offline projection for strictly additive repairs only. The live snapshot
// and native DRC are never modified.
export function projectReconnected(snapshot,delta,issues,originalTracks=snapshot.routeLines,joinedObjects){
 if(issues.length||delta.remove.LINE.length||delta.remove.VIA.length||delta.remove.ARC?.length||delta.moved.length||
    delta.insert.VIA.length||!snapshot.drc?.verified||!Array.isArray(snapshot.drc.findings))return snapshot;
 const added=new Set(delta.insert.LINE.map(line=>line[0]));
 const joined=f=>{
  if(f.errorType==='Connection Error')return added.has(f.net);
  if(f.errorType!=='No Connection'||!f.obj1)return false;
  if(f.obj1Type&&joinedObjects?.get(f.obj1)===f.obj1Type)return true;
  if(f.obj1Type!=='Track')return false;
  const t=originalTracks?.find(l=>l.id===f.obj1);
  return t&&delta.insert.LINE.some(([n,l,w,x,y,X,Y])=>n===t.net&&l===t.layer&&w===t.width&&
   [[t.x,t.y],[t.X,t.Y]].some(([u,v])=>(x===u&&y===v)||(X===u&&Y===v)));
 };
 return {...snapshot,drc:{...snapshot.drc,findings:snapshot.drc.findings.filter(f=>!joined(f))}};
}

// Send a maximal straight span once, without rejoining a tee or changing
// how the author routed a branch. All coordinates remain in editor mil.
export function coalesceTracks(tracks,eligible,terminal=()=>false){
 const segments=tracks.map((track,i)=>{
  const [n,l,w,x,y,X,Y]=track;
  return {n,l,w,a:[x,y],b:[X,Y],keep:eligible&&!eligible.has(tracks[i])};
 });
 const joints=new Map(),key=(s,p)=>JSON.stringify([s.n,s.l,...p]);
 for(const s of segments)for(const p of [s.a,s.b]){
  const k=key(s,p);
  if(!joints.has(k))joints.set(k,[]);
  joints.get(k).push(s);
 }
 const seen=new Set(),result=[];
 for(const seed of segments){
  if(seen.has(seed))continue;
  seen.add(seed);
  function extend(start,opposite){
   let s=seed,p=start;
   while(true){
    const at=joints.get(key(s,p));
    if(at.length!==2||terminal(s.n,s.l,p))break;
    const t=at.find(v=>v!==s);
    if(!t||seed.keep||t.keep||seen.has(t)||t.w!==seed.w)break;
    const q=key(t,t.a)===key(s,p)?t.b:t.a;
    const dx=p[0]-opposite[0],dy=p[1]-opposite[1],u=q[0]-p[0],v=q[1]-p[1];
    if(Math.abs(dx*v-u*dy)>1e-7||dx*u+dy*v<=0)break;
    seen.add(t);s=t;p=q;
   }
   return p;
  }
  result.push([seed.n,seed.l,seed.w,...extend(seed.a,seed.b),...extend(seed.b,seed.a)]);
 }
 return result;
}

// Native merge-on-create can leave the old span in the saved document.
// Replace adjacent original lines explicitly, preserving all other splits.
export function joinTrackExtensions(lines,added,terminal){
 const selected=new Set(added);
 const points=new Set(added.flatMap(([n,l,w,x,y,X,Y])=>[[n,l,w,x,y],[n,l,w,X,Y]].map(p=>JSON.stringify(p))));
 for(const t of lines){
  const [n,l,w,x,y,X,Y]=t;
  if(points.has(JSON.stringify([n,l,w,x,y]))||points.has(JSON.stringify([n,l,w,X,Y])))selected.add(t);
 }
 return coalesceTracks(lines,selected,terminal);
}

// A native tee splits a span even when submitted as one segment. If an
// entire end stub lies inside a pad, reopen may drop both halves. Flag
// only newly emitted trunks, including ones already split at the tee.
export function padInteriorTees(lines,insert,pads,vias=[]){
 const result=[],seen=new Set();
 for(const trunk of insert){
  const [net,layer,,x,y,X,Y]=trunk,dx=X-x,dy=Y-y;
  const local=pads.filter(p=>p.net===net&&(p.layer===layer||p.layer===12)&&p.type===0&&p.bbox);
  if(!local.length)continue;
  // A span from a pad to a via can snap to an intervening pad centre
  // even with no tee. Both generated halves may vanish on reopen.
  const contains=({bbox:b},u,v)=>b.minX<u&&u<b.maxX&&b.minY<v&&v<b.maxY;
  // A single pad-to-pad command can turn into several temporary pieces
  // when it crosses intermediate pad centres. None may survive a reload.
  if(local.some(p=>contains(p,x,y))&&local.some(p=>contains(p,X,Y))){
   for(const p of local){
    if(contains(p,x,y)||contains(p,X,Y)||!Number.isFinite(p.x)||!Number.isFinite(p.y))continue;
    if((p.x-x)*(p.x-X)+(p.y-y)*(p.y-Y)>=0||
       Math.abs((p.x-x)*dy-(p.y-y)*dx)>=.05*Math.hypot(dx,dy))continue;
    result.push({kind:'pad-chain-interior-split',net,layer,pad:p.id,at:[p.x,p.y],start:[x,y],end:[X,Y],
     remedy:'Terminate adjacent traces separately within each intermediate pad'});
   }
  }
  for(const [u,v,i,j] of [[x,y,X,Y],[X,Y,x,y]]){
   if(!vias.some(([n,a,b])=>n===net&&a===i&&b===j)||!local.some(p=>contains(p,u,v)))continue;
   for(const p of local){
    if(contains(p,u,v)||contains(p,i,j)||!Number.isFinite(p.x)||!Number.isFinite(p.y))continue;
    if((p.x-x)*(p.x-X)+(p.y-y)*(p.y-Y)>=0||
       Math.abs((p.x-x)*dy-(p.y-y)*dx)>=.05*Math.hypot(dx,dy))continue;
    result.push({kind:'pad-via-interior-split',net,layer,pad:p.id,at:[p.x,p.y],start:[u,v],via:[i,j],
     remedy:'End the two traces separately inside the intervening pad before native snapping'});
   }
  }
  const same=lines.filter(t=>t[0]===net&&t[1]===layer&&t!==trunk);
  // Two new collinear halves may merge at an SMD terminal in memory
  // and both disappear during serialization. Check both orientations.
  for(const [u,v,i,j] of [[x,y,X,Y],[X,Y,x,y]]){
   const incident=same.filter(t=>t[3]===u&&t[4]===v||t[5]===u&&t[6]===v);
   // A tee outside both pads can still lose both halves of a straight
   // pad-to-pad bridge on reload. Check the two remote ends as a pair.
   if(incident.length===2&&incident.every(t=>insert.includes(t))&&!local.some(p=>contains(p,u,v))){
    for(const t of incident){
     const A=t[3]+t[5]-u,B=t[4]+t[6]-v;
     if(t[2]!==trunk[2]||Math.abs((i-u)*(B-v)-(j-v)*(A-u))>1e-7||(i-u)*(A-u)+(j-v)*(B-v)>=0)continue;
     const leg=incident.find(h=>h!==t);
     if(Math.abs((leg[5]-leg[3])*dy-(leg[6]-leg[4])*dx)<1e-7)continue;
     const first=local.find(p=>contains(p,i,j)),second=local.find(p=>contains(p,A,B));
     const key=JSON.stringify(['bridge',net,layer,u,v]);
     if(!first||!second||first===second||seen.has(key))continue;
     seen.add(key);
     result.push({kind:'split-pad-bridge',net,layer,pads:[first.id,second.id],at:[u,v],
      segments:[trunk,t,leg],remedy:'Keep the bridge intact and terminate the branch separately on a pad'});
    }
   }
   if(incident.length!==1)continue; // tees are checked separately below
   const [t]=incident;
   if(!insert.includes(t)||t[2]!==trunk[2])continue;
   const a=t[3]+t[5]-2*u,b=t[4]+t[6]-2*v;
   if(Math.abs((i-u)*b-(j-v)*a)>1e-7||(i-u)*a+(j-v)*b>=0)continue;
   for(const p of local)if(contains(p,u,v)){
    const key=JSON.stringify(['split',net,layer,p.id,u,v]);
    if(seen.has(key))continue;
    seen.add(key);
    result.push({kind:'collinear-pad-split',net,layer,pad:p.id,at:[u,v],
     segments:[trunk,t],remedy:'Terminate each leg independently within the same pad'});
   }
  }
  for(const t of same){
   const [,,,a,b,A,B]=t;
   if(Math.abs((A-a)*dy-(B-b)*dx)<1e-7)continue;
   for(const [u,v] of [[a,b],[A,B]]){
    if(Math.abs((u-x)*dy-(v-y)*dx)>1e-7||(u-x)*(u-X)+(v-y)*(v-Y)>0)continue;
    const end=u===x&&v===y||u===X&&v===Y;
    if(end&&!same.some(q=>{
     const [,,,i,j,I,J]=q;
     if(!(i===u&&j===v||I===u&&J===v))return false;
     const h=i+I-2*u,k=j+J-2*v;
     return Math.abs(h*dy-k*dx)<1e-7&&h*(x+X-2*u)+k*(y+Y-2*v)<0;
    }))continue;
    for(const {bbox:r,id,x:cx,y:cy} of local){
     const within=(i,j)=>r.minX<i&&i<r.maxX&&r.minY<j&&j<r.maxY;
     if(!within(u,v))continue;
     // Native snapping may introduce another vertex at the pad
     // centre before it splits the span again at the branch.
     const snap=Number.isFinite(cx)&&Number.isFinite(cy)&&
      Math.abs((cx-x)*dy-(cy-y)*dx)/Math.hypot(dx,dy)<.05&&
      (cx-x)*(cx-X)+(cy-y)*(cy-Y)<0&&Math.hypot(cx-u,cy-v)>.05;
     const stub=[[x,y],[X,Y]].find(([i,j])=>(i!==u||j!==v)&&within(i,j))||
      (snap?[cx,cy]:null);
     const key=JSON.stringify([net,layer,id,u,v]);
     if(!stub||seen.has(key))continue;
     seen.add(key);
     result.push({kind:'pad-interior-tee',net,layer,pad:id,at:[u,v],stub,
      remedy:'Terminate the branch separately on the pad to avoid a split on reload'});
    }
   }
  }
 }
 return result;
}
