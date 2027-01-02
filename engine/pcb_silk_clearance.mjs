import {readRecords} from './source_transaction.mjs';
import {isDeepStrictEqual} from 'node:util';

const ordered=a=>a.slice().sort((p,q)=>JSON.stringify(p).localeCompare(JSON.stringify(q)));
export function verifySilkTrial(spec,project,before,trial){
 const d=before.document,t=trial.document;
 if(!d.uuid||d.documentType!==3||d.parentProjectUuid!==project||t.uuid!==d.uuid||
    !t.parentProjectUuid||t.parentProjectUuid===project||t.documentType!==3||
    !before.drc?.verified||!trial.drc?.verified||!Array.isArray(before.viaDrills)||
    !Array.isArray(before.components))throw Error('Unbound PCB silk trial');
 const parts=s=>s.components.map(c=>{
  const {libraryUuid,...fp}=c.footprint;
  if(libraryUuid!==s.document.parentProjectUuid)throw Error('Foreign library '+c.ref);
  return {...c,footprint:fp};
 });
 const findings=s=>ordered(s.drc.findings.map(f=>[f.errorType,f.ruleName,f.obj1,f.obj2,f.obj1Type,f.obj2Type]));
 if(!isDeepStrictEqual(ordered(parts(before)),ordered(parts(trial)))||
    !isDeepStrictEqual(findings(before),findings(trial))||
    ['board','fills','regions','routeLines','viaDrills','ratlines','freePads','silkPaths','markingBoxes']
     .some(k=>!isDeepStrictEqual(before[k],trial[k]))||
    !isDeepStrictEqual(ordered(before.designators),ordered(trial.designators)))
  throw Error('PCB changed in silk trial');
 const hits=spec.trimSilk.flatMap(e=>e.conflicts);
 if(!hits.length||!Array.isArray(spec.drillProof)||!isDeepStrictEqual(ordered(hits),
    ordered(spec.drillProof.map(({before,after,...hit})=>{
     if(!Number.isFinite(before)||before>0||!Number.isFinite(after)||after<=0)
      throw Error('Unresolved silk conflict '+hit.via);
     return hit;
    }))))throw Error('Missing silk trial evidence');
}

// Only split-off strokes receive new editor IDs. Every pre-existing ID
// must remain bound to its original primitive type and expected geometry.
export function silkOperations(before,after){
 const map=s=>new Map(readRecords(s).filter(r=>r.head.type==='POLY').map(r=>[r.head.id,r.atom]));
 const a=map(before),b=map(after),replace=[],add=[],remove=[];
 for(const [id,p] of a){
  const q=b.get(id);
  if(!q)remove.push(id);
  else if(!isDeepStrictEqual(p.path,q.path))replace.push({id,path:q.path});
 }
 for(const [id,p] of b)if(!a.has(id))add.push({id,path:p.path,width:p.width});
 return {replace,add,remove};
}
const pointDistance=([x,y],[u,v])=>Math.hypot(x-u,y-v);
function gap(v,a,b,width){
 const t=Math.max(0,Math.min(1,((v[0]-a[0])*(b[0]-a[0])+(v[1]-a[1])*(b[1]-a[1]))/pointDistance(a,b)**2));
 return pointDistance(v,[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])])-width/2;
}
// Only remove an interior interval on a straight stroke. Preserve both ends,
// stroke width, corners, all marking dots and the original primitive ID.
export function trimSilkSource(source,spec,snapshot){
 const {uuid,name,members,trimSilk}=spec,rows=readRecords(source);
 const doc=rows.find(r=>r.head.type==='DOCHEAD')?.atom;
 const parts=snapshot.components.filter(c=>c.footprint.uuid===uuid);
 if(!uuid||!name||doc?.docType!=='FOOTPRINT'||doc.uuid!==uuid||
    !rows.some(r=>r.head.type==='META'&&r.atom.title===name)||!snapshot.drc?.verified||
    !parts.length||!isDeepStrictEqual(ordered(parts.map(c=>c.ref)),ordered(members))||
    parts.some(c=>c.layer!==1||c.footprint.name!==name||![c.x,c.y,c.rotation].every(Number.isFinite))||
    spec.lands||spec.restorePaste||!Array.isArray(trimSilk)||!trimSilk.length||trimSilk.length>8||
    new Set(trimSilk.map(e=>e.id)).size!==trimSilk.length)throw Error('Unbound silk repair');
 const pads=rows.filter(r=>r.head.type==='PAD').map(r=>r.atom.num);
 if(!pads.length||parts.some(c=>!isDeepStrictEqual(ordered(c.pads.map(p=>p.number)),ordered(pads))))
  throw Error('Footprint pad membership changed');
 const updates=new Map(),extra=[];
 for(const {id,segment:i,cut,conflicts} of trimSilk){
  const row=rows.find(r=>r.head.id===id),a=row?.atom,p=a?.path;
  if(!id||row?.head.type!=='POLY'||a.locked||a.netName||a.layerId!==3||a.polyType!=='NORMAL'||
     a.groupId!==0||!Number.isFinite(a.width)||a.width<=0||!Array.isArray(p)||p[2]!=='L'||
     p.length<5||p.length%2!==1||p.some((v,k)=>k!==2&&!Number.isFinite(v))||
     !Array.isArray(cut)||cut.length!==2||!cut.every(Number.isFinite)||!Number.isInteger(i)||i<0||i>=(p.length-3)/2)
    throw Error('Unsupported silk stroke '+id);
  const pts=[p.slice(0,2)];
  for(let j=3;j<p.length;j+=2)pts.push(p.slice(j,j+2));
  const a0=pts[i],b0=pts[i+1],axis=a0[0]===b0[0]?1:0;
  const sign=Math.sign(b0[axis]-a0[axis]);
  if(a0[1-axis]!==b0[1-axis]||sign*(cut[0]-a0[axis])<a.width||
     sign*(b0[axis]-cut[1])<a.width||sign*(cut[1]-cut[0])<=0)
   throw Error('Invalid silk interval '+id);
  const [l,r]=cut.map(t=>axis?[a0[0],t]:[t,a0[1]]);
  const hits=[];
  for(const c of parts)for(const via of snapshot.viaDrills){
   const t=-c.rotation*Math.PI/180,dx=via.x-c.x,dy=via.y-c.y;
   const center=[dx*Math.cos(t)-dy*Math.sin(t),dx*Math.sin(t)+dy*Math.cos(t)];
   const w=a.width+via.diameter;
   if(!center.every(Number.isFinite)||!Number.isFinite(w)||via.diameter<=0||!via.id)throw Error('Invalid drill');
   if(gap(center,a0,b0,w)>0)continue;
   const hit={ref:c.ref,via:via.id,x:via.x,y:via.y,hole:via.diameter,net:via.net};
   if(Math.min(gap(center,a0,l,w),gap(center,r,b0,w))<4)
    throw Error('Insufficient silk clearance '+JSON.stringify({id,...hit}));
   hits.push(hit);
  }
  if(!hits.length||!Array.isArray(conflicts)||!isDeepStrictEqual(ordered(hits),ordered(conflicts)))
   throw Error('Silk drill evidence mismatch '+id+' '+JSON.stringify(hits));
  const path=pts=>[...pts[0],'L',...pts.slice(1).flat()];
  const left=pts.slice(0,i+1).concat([l]),right=[r,...pts.slice(i+1)];
  if(isDeepStrictEqual(pts[0],pts.at(-1)))updates.set(id,path([...right,...left.slice(1)]));
  else{
   updates.set(id,path(left));
   extra.push({head:{...row.head,id:'split_'+id},atom:{...a,path:path(right)}});
  }
 }
 const encode=(h,a)=>JSON.stringify(h)+'||'+JSON.stringify(a)+'|';
 const after=[...rows.map(({head,atom,raw})=>updates.has(head.id)?encode(head,{...atom,path:updates.get(head.id)}):raw),
  ...extra.map(({head,atom})=>encode(head,atom))].join('\n')+'\n';
 readRecords(after);
 return after;
}
