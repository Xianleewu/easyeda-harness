export const normalize=a=>{const n=((a%360)+360)%360,q=Math.round(n/90)*90;return Math.abs(n-q)<1e-6?q%360:n;};
export const boxOf=points=>({minX:Math.min(...points.map(p=>p.x)),minY:Math.min(...points.map(p=>p.y)),maxX:Math.max(...points.map(p=>p.x)),maxY:Math.max(...points.map(p=>p.y))});
export function projectPcbPoint(p,from,to){
 const angle=normalize(to.rotation-from.rotation);
 if(![0,90,180,270].includes(angle))throw Error('Only orthogonal PCB transforms are supported');
 const dx=p.x-from.x,dy=p.y-from.y;
 const [x,y]=angle===0?[dx,dy]:angle===90?[-dy,dx]:angle===180?[-dx,-dy]:[dy,-dx];
 return {x:to.x+x,y:to.y+y};
}
const sourceNumber=n=>Math.round(n*1e4)/1e4;

export function applyPose(records,record,c,pose,layer,method,snap){
  const ref=c.ref;
  if(!c.pads?.length||!c.bbox)throw Error(`Incomplete footprint geometry: ${ref}`);
  if(Math.abs(record.atom.x-c.x)>0.001||Math.abs(record.atom.y-c.y)>0.001||normalize(record.atom.angle)!==normalize(c.rotation))throw Error(`Stale footprint pose: ${ref}`);
  if(![pose.x,pose.y,pose.rotation].every(Number.isFinite))throw Error(`Invalid placement pose: ${ref}`);
  const to={x:snap(pose.x),y:snap(pose.y),rotation:normalize(pose.rotation)};
  const f={x:c.x,y:c.y,rotation:c.rotation};
  const flip=layer!==undefined&&layer!==c.layer;
  if(flip&&(method!=='commandGroup'||![1,2].includes(layer)||![1,2].includes(c.layer)||
    record.atom.layerId!==c.layer||record.atom.locked||c.pads.some(p=>p.layer!==c.layer)))
   throw Error('Unsupported assembly face change: '+ref);
  // Reflect in the local X axis before applying the absolute destination rotation.
  const point=p=>{
    if(!flip)return projectPcbPoint(p,f,to);
    const local=projectPcbPoint(p,f,{x:0,y:0,rotation:0});
    return projectPcbPoint({x:local.x,y:-local.y},{x:0,y:0,rotation:0},to);
  };
  const box=b=>boxOf([b.minX,b.maxX].flatMap(x=>[b.minY,b.maxY].map(y=>point({x,y}))));
  const next={...c,...to,layer:layer??c.layer,bbox:box(c.bbox),pads:c.pads.map(p=>{
   if(!p.bbox||![p.x,p.y].every(Number.isFinite))throw Error(`Incomplete pad geometry: ${ref}/${p.number}`);
   return {...p,...point(p),bbox:box(p.bbox),...(flip?{layer}:{} )};
  })};
  record.atom={...record.atom,x:to.x,y:to.y,angle:to.rotation,...(flip?{layerId:layer}:{})};
  for(const a of records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===c.id)){
   if(flip){
    if(a.atom.layerId!==c.layer+2||a.atom.locked||a.atom.keyVisible||(a.atom.key!=='Designator'&&a.atom.valueVisible))
     throw Error('Unsupported reflected attribute '+ref+'/'+a.atom.key);
    a.atom.layerId=layer+2;
    a.atom.angle=normalize(layer===1?180+to.rotation-a.atom.angle-f.rotation:180-to.rotation-a.atom.angle+f.rotation);
   }
   else if(method==="commandGroup"&&c.layer===2&&f.rotation!==to.rotation&&Number.isFinite(a.atom.angle))a.atom.angle=normalize(a.atom.angle+f.rotation-to.rotation);
   if(Number.isFinite(a.atom.x)&&Number.isFinite(a.atom.y)){const p=point(a.atom);a.atom={...a.atom,x:sourceNumber(p.x),y:sourceNumber(p.y)};}
  }
  return next;
}

// A routed change needs an explicit pose, stable pad identities and full
// copper coverage on every terminal. Never move a constrained interface.
export function remountPassives(records,snapshot,plan,selected){
 const seen=new Set(),moved=[],next=structuredClone(snapshot);
 if(!Array.isArray(plan.remounts)||!plan.remounts.length)throw Error('Missing passive poses');
 for(const pose of plan.remounts){
  const {ref,layer}=pose;
  const c=next.components.find(c=>c.ref===ref);
  const record=c&&records.find(r=>r.head.type==='COMPONENT'&&r.head.id===c.id);
  const labels=c&&next.designators.filter(a=>a.parent===c.id);
  // A changed mechanical datum must match both the measured start
  // and the newly pinned destination. Other fixed parts stay protected.
  const fixed=plan.policy.preservedPositions?.[ref];
  const binding=plan.routedDevices?.[ref];
  const bound=binding&&c&&layer===c.layer&&binding.id===c.id&&c.pads.length>2&&
   binding.pads?.length===c.pads.length&&c.pads.every(p=>binding.pads.some(q=>
    p.id===q.id&&p.net===q.net&&p.number===q.number))&&c.pads.some(p=>p.net);
  const reanchor=fixed&&pose.from&&bound&&pose.rotation===c.rotation&&
   ['x','y','rotation','layer'].every(k=>Number.isFinite(pose[k])&&pose.from[k]===c[k]&&pose[k]===fixed[k])&&
   (c.x!==pose.x||c.y!==pose.y);
  if(!record||record.atom.locked||record.atom.groupId||record.atom.layerId!==c.layer||
   seen.has(ref)||(fixed&&!reanchor)||plan.policy.connectors?.some(a=>a.ref===ref)||
   !plan.policy.assemblyOnly?.includes(ref)||labels.length!==1||labels[0].visible!==false||
   ![1,2].includes(layer)||![1,2].includes(c.layer)||!(bound||c.pads.length===2||c.pads.length===4&&layer===c.layer&&new Set(c.pads.map(p=>p.net)).size===3)||
   !c.pads.every(p=>p.layer===c.layer&&p.type===0&&(p.net?selected.has(p.net):bound))||
   !records.every(r=>r.head.type!=='ATTR'||r.atom.parentId!==c.id||(!r.atom.locked&&!r.atom.keyVisible&&!r.atom.valueVisible)))
    throw Error('Unsupported routed remount '+ref);
  const old=labels[0],attr=records.find(r=>r.head.type==='ATTR'&&r.head.id===old.id);
  if(attr?.atom.parentId!==c.id||attr.atom.key!=='Designator'||attr.atom.value!==ref)
    throw Error('Missing assembly label '+ref);
  const dest=applyPose(records,record,c,pose,layer,'commandGroup',sourceNumber);
  const {x,y,rotation}=dest;
  Object.assign(c,dest);
  Object.assign(attr.atom,{x,y,angle:0,origin:'LEFT_BOTTOM'});
  Object.assign(old,{x,y,rotation:0,layer:layer+2,alignMode:3,bbox:null});
  moved.push({id:c.id,attr:old.id,x,y,ax:x,ay:y,rotation,angle:0,layer});
  seen.add(ref);
 }
 return {snapshot:next,moved};
}
