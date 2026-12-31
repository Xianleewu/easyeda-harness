import {projectPcbPoint,projectPcbBox} from './pcb_layout_compile.mjs';
import {viaDrills} from './pcb_placement_qc.mjs';
import {routeLines} from './pcb_route_limits.mjs';
import {readRecords} from './source_transaction.mjs';
const round=x=>+x.toFixed(4);
export function routeEdit({source,records,snapshot,plan}){
 if(!plan.policy?.routeLimits?.length&&!plan.policy?.lengthGroups?.length)throw Error('Route edits require measurable route limits');
 const before={...snapshot,routeLines:routeLines(records),viaDrills:viaDrills(records)};
 const next=structuredClone(before);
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
 for(const {ref,x,y,rotation} of plan.placements||[]){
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
  insert[type]=[...match.values()];
 }
 if(plan.replaceArcIds)remove.ARC=[...plan.replaceArcIds];
 return {remove,insert};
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
export function projectReconnected(snapshot,delta,issues,originalTracks=snapshot.routeLines){
 if(issues.length||delta.remove.LINE.length||delta.remove.VIA.length||delta.remove.ARC?.length||delta.moved.length||
    delta.insert.VIA.length||!snapshot.drc?.verified||!Array.isArray(snapshot.drc.findings))return snapshot;
 const added=new Set(delta.insert.LINE.map(line=>line[0]));
 const joined=f=>{
  if(f.errorType==='Connection Error')return added.has(f.net);
  if(f.errorType!=='No Connection'||f.obj1Type!=='Track'||!f.obj1)return false;
  const t=originalTracks?.find(l=>l.id===f.obj1);
  return t&&delta.insert.LINE.some(([n,l,w,x,y,X,Y])=>n===t.net&&l===t.layer&&w===t.width&&
   [[t.x,t.y],[t.X,t.Y]].some(([u,v])=>(x===u&&y===v)||(X===u&&Y===v)));
 };
 return {...snapshot,drc:{...snapshot.drc,findings:snapshot.drc.findings.filter(f=>!joined(f))}};
}

// Send a maximal straight span once, without rejoining a tee or changing
// how the author routed a branch. All coordinates remain in editor mil.
export function coalesceTracks(tracks,eligible){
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
    if(at.length!==2)break;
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
export function joinTrackExtensions(lines,added){
 const selected=new Set(added);
 const points=new Set(added.flatMap(([n,l,w,x,y,X,Y])=>[[n,l,w,x,y],[n,l,w,X,Y]].map(p=>JSON.stringify(p))));
 for(const t of lines){
  const [n,l,w,x,y,X,Y]=t;
  if(points.has(JSON.stringify([n,l,w,x,y]))||points.has(JSON.stringify([n,l,w,X,Y])))selected.add(t);
 }
 return coalesceTracks(lines,selected);
}
