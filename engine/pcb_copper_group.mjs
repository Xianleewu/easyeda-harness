import {compareSolids,createSolidRegions} from './pcb_solid_transaction.mjs';
import {checkGroupSource} from './pcb_group_placement.mjs';
import {readRecords,stableSourceContent} from './source_transaction.mjs';
import {canonicalPcbSource} from './pcb_layout_compile.mjs';
import {checkNativeFill} from './pcb_copper_compile.mjs';
import {flattenPcbDrc,viaDrills} from './pcb_placement_qc.mjs';
import {captureRatlines} from './pcb_ratline_readback.mjs';
import {bindPlaneFillEnds} from './pcb_plane_tree.mjs';
import {detailedPcbFindings} from './editor_checks.mjs';
import {nativePlacement,nativeConnection,bindNativeRows} from './pcb_catalog_swap.mjs';
import {readComponentGeometryCode} from './pcb_live_snapshot.mjs';

const serialize=rows=>rows.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
export function matchCopper(expected,actual,before=null){
 const types=['VIA','LINE','POUR','ARC'];
 const parse=s=>readRecords(s).filter(r=>r.head.type!=='POURED');
 const map=rows=>rows.filter(r=>!types.includes(r.head.type));
 const planned=parse(expected),got=parse(actual);
 if(before?!checkGroupSource(before,serialize(map(planned)),serialize(map(got))).pass:canonicalPcbSource(serialize(map(planned)))!==canonicalPcbSource(serialize(map(got))))throw Error('Stack or original source changed');
 const key=r=>JSON.stringify([r.head.type,...(r.head.type==='LINE'?['netName','layerId','width','startX','startY','endX','endY']:r.head.type==='VIA'?['netName','centerX','centerY','holeDiameter','viaDiameter']:['netName','layerId','width','path','keepIsland','name']).map(k=>r.atom[k])]);
 const sig=rows=>{
  const parts=rows.filter(r=>['POUR','VIA'].includes(r.head.type)).map(key),lines=new Map();
  for(const {head,atom:a}of rows)if(head.type==='ARC')
   parts.push(JSON.stringify(['ARC',a.netName,a.layerId,a.width,a.startX,a.startY,a.endX,a.endY,a.angle]));
  for(const {atom:a} of rows.filter(r=>r.head.type==='LINE')){
   const {netName,layerId,width,startX:x,startY:y,endX:X,endY:Y}=a;
   const k=Math.round(Math.atan2(Y-y,X-x)*4/Math.PI+4)%4;
   const u=[1,1,0,1][k],v=[0,1,1,-1][k],offset=u*y-v*x;
   if(Math.abs(offset-(u*Y-v*X))>.0003)throw Error('Unexpected non-45 line');
   const id=JSON.stringify([netName,layerId,width,k,Math.round(offset*1000)]);
   const lo=x*u+y*v,hi=X*u+Y*v;
   if(!lines.has(id))lines.set(id,[]);
   lines.get(id).push([Math.min(lo,hi),Math.max(lo,hi)]);
  }
  for(const [id,spans] of lines){
   const merged=[];
   for(const [a,b] of spans.sort((a,b)=>a[0]-b[0])){
    const last=merged.at(-1);
    if(last&&last[1]+.0003>=a)last[1]=Math.max(last[1],b);else merged.push([a,b]);
   }
   parts.push(id+JSON.stringify(merged.map(m=>m.map(v=>Math.round(v*1000)))));
  }
  return parts.sort();
 };
 const a=sig(planned),b=sig(got);
 if(a.length!==b.length||a.some((v,i)=>v!==b[i]))throw Error('Native copper geometry mismatch '+a.length+'/'+b.length+' '+a.find(v=>!b.includes(v))+' vs '+b.find(v=>!a.includes(v)));
 return serialize(got);
}

// The editor may replace adjacent tracks with one new ID while deleting.
// Permit cleanup only for segments wholly covered by the removal set.
export function removedResidue(source,current,remove){
 const old=readRecords(source),ids=new Set(remove.LINE),via=new Set(remove.VIA);
 const kept=old.filter(r=>!(r.head.type==='LINE'&&ids.has(r.head.id)||r.head.type==='VIA'&&via.has(r.head.id)));
 const lines=old.filter(r=>r.head.type==='LINE'&&ids.has(r.head.id)).map(r=>r.atom);
 const existing=new Set(old.map(r=>r.head.id));
 const extra=readRecords(current).filter(r=>r.head.type==='LINE'&&!existing.has(r.head.id)&&!r.atom.locked&&lines.some(t=>{
  const a=r.atom;
  if(a.layerId!==t.layerId||a.netName!==t.netName||a.width!==t.width)return false;
  const length=Math.hypot(t.endX-t.startX,t.endY-t.startY);
  return length>0&&['start','end'].every(k=>Math.abs((a[k+'X']-t.startX)*(t.endY-t.startY)-(a[k+'Y']-t.startY)*(t.endX-t.startX))<.0003*length);
 })).map(r=>r.head.id);
 const cleaned=serialize(readRecords(current).filter(r=>!extra.includes(r.head.id)));
 try{matchCopper(serialize(kept),cleaned,source);}catch{matchCopper(serialize(kept),current,source);return [];}
 if(extra.length){
  const remaining=readRecords(current).filter(r=>extra.includes(r.head.id));
  const trackRows=old.filter(r=>r.head.type==='DOCHEAD'||r.head.type==='LINE'&&ids.has(r.head.id));
  matchCopper(serialize(trackRows),serialize([...trackRows,...remaining]));
 }
 return extra;
}
export function checkPendingTerminals(pending,actual,plane){
 const ids=new Set(pending.map(f=>f.obj1));
 const ends=new Set(plane?.copperEnds);
 const onPlane=f=>ends.has(f.obj1)&&['Via','Fill Region'].includes(f.obj1Type)&&
   pending.some(p=>p.obj1===f.obj1&&p.obj1Type===f.obj1Type)&&ends.delete(f.obj1);
 if(!Array.isArray(actual)||actual.some(f=>f.ruleName!=='Common'||f.errorType!=='No Connection'||f.obj2||
   !(['TH Pad','SMD Pad'].includes(f.obj1Type)||onPlane(f))||!ids.delete(f.obj1))||ends.size||
   plane&&ids.size)
  throw Error('New native finding or incomplete scheduled net');
}
// Retain editor-assigned IDs only after proving every original record and new region.
export function bindPowerEntry(source,target,actual,regions){
 const original=new Set(readRecords(source).map(r=>r.head.id));
 const placed=readRecords(actual).filter(r=>r.head.type==='FILL'&&!original.has(r.head.id));
 const ids=placed.map(r=>r.head.id);
 if(new Set(ids).size!==regions.length)throw Error('Missing or duplicate region ID');
 const core=rows=>serialize(rows.filter(r=>!['VIA','LINE','POUR','POURED'].includes(r.head.type)));
 const verify=s=>compareSolids(source,core(readRecords(s)),{remove:[],regions},
   readRecords(s).filter(r=>r.head.type==='FILL'&&!original.has(r.head.id)).map(r=>r.head.id),canonicalPcbSource);
 verify(actual);verify(target);
 return serialize([...readRecords(target).filter(r=>r.head.type!=='FILL'||original.has(r.head.id)),...placed]);
}
export async function applyCopperGroup({source,plan,target,run,log,delta=null,verifySwap,pending,plane,before}){
 const read=()=>run('return await eda.sys_FileManager.getDocumentSource();');
 let rows=readRecords(target);
 const baseline=delta||plan.entry?source:serialize(rows.filter(r=>!['LINE','VIA','POUR'].includes(r.head.type)));
 if(canonicalPcbSource(await read())!==canonicalPcbSource(source))throw Error('Concurrent change before stack');
 const stack=await read();
 if(canonicalPcbSource(stack)!==canonicalPcbSource(baseline)){
  log('stack',stack,baseline);throw Error('Verify applied layer configuration before routing');
 }
 const begin=()=>run('try{return await eda.pcb_Document.beginCommandGroup("PCB copper");}catch(e){return {issue:String(e.message||e).slice(0,240)}}');
 const group=await begin();
 if(group?.issue)throw Error('Group unavailable: '+group.issue);
 if(!group?.groupId)throw Error('PCB group unavailable');
 if(delta?.swap)log('command-group',group);
 const id=JSON.stringify(group.groupId);
 const drc=async stage=>{
  if(pending&&stage==='fill'){
   const findings=detailedPcbFindings(JSON.parse(await run('return JSON.stringify(await eda.pcb_Drc.checkDetailed({includeGroups:false}));')));
   log(stage,findings);
   if(plane&&before&&findings.some(f=>f.obj1Type==='Fill Region'&&!plane.copperEnds.includes(f.obj1))){
    const updated=await read(),records=readRecords(updated);
    const ratlines=await captureRatlines(before.document,run);
    const current={...before,ratlines,viaDrills:viaDrills(records),drc:{verified:true,findings}};
    const bound=bindPlaneFillEnds(before,source,current,updated);
    log('plane-marker-proof',{ratlines,changes:bound.flatMap((f,i)=>f.obj1===findings[i].obj1?[]:
      [{previous:f.obj1,current:findings[i].obj1}])});
    return checkPendingTerminals(pending,bound,plane);
   }
   return checkPendingTerminals(pending,findings,plane);
  }
  const raw=await run('return await eda.pcb_Drc.check(true,true,true);');
  if(!Array.isArray(raw))throw Error('Missing DRC');
  const findings=flattenPcbDrc(raw);log(stage,findings);
  if(findings.some(f=>stage==='fill'||f.errorType!=='Connection Error'))throw Error(stage+' DRC: '+findings.length+' findings');
 };
 let committed=false;
 try{
  if(plan.entry){
   const {regions,stitches}=plan.entry;
   const ids=await createSolidRegions(run,regions),actual=await read();
   compareSolids(source,actual,{remove:[],regions},ids,canonicalPcbSource);
   target=bindPowerEntry(source,target,actual,regions);
   rows=readRecords(target);
   plan={...plan,vias:[...stitches,...plan.vias]};
  }
  if(delta){
   let routedBase=source;
   if(delta.swap){
    const s=delta.swap;
    const placed=await run(nativePlacement(s));
    if(placed?.issue)throw Error(placed.issue);
    log('catalog-placement',placed);
    const linked=await run(nativeConnection(s,placed.id));
    if(linked?.issue)throw Error(linked.issue);
    const measured=await run(readComponentGeometryCode(placed.id));
    log('catalog-measured',measured);
    const mounted=await read();
    const projected=bindNativeRows(readRecords(source),mounted,s,placed,linked);
    if(!checkGroupSource(source,serialize(projected),mounted).pass){
     log('swap-diff',mounted,serialize(projected));
     throw Error('Unexpected board changes during catalog replacement');
    }
    routedBase=mounted;
    rows=bindNativeRows(rows,mounted,s,placed,linked);
    target=serialize(rows);
    verifySwap(s,measured,target);
   }
   for(const [type,api] of [['ARC','pcb_PrimitiveArc'],['LINE','pcb_PrimitiveLine'],['VIA','pcb_PrimitiveVia']]){
    const ids=delta.remove[type]||[];
    // Removing a partial net can merge its surviving segments and retire
    // IDs in the next batch. Keep the complete set in one bounded edit.
    if(ids.length>2048)throw Error('Split route edit by complete nets');
    if(ids.length&&!await run('return !!await eda.'+api+'.delete('+JSON.stringify(ids)+');'))throw Error('Route removal rejected '+type);
   }
   if((delta.swap||delta.moved.length)&&delta.remove.LINE.length){
    const current=await read();
    let extra;
    try {extra=removedResidue(routedBase,current,delta.remove);}
    catch(e){log('route-removal',current,routedBase);throw e;}
    if(extra.length){
     if(!await run('return !!await eda.pcb_PrimitiveLine.delete('+JSON.stringify(extra)+');'))throw Error('Track cleanup rejected');
     if(removedResidue(routedBase,await read(),delta.remove).length)throw Error('Old tracks remain after cleanup');
    }
   }
   if(delta.pours){
    if(!await run('return !!await eda.pcb_PrimitivePour.delete('+JSON.stringify(delta.pours)+');'))throw Error('Cannot replace existing plane set');
    if(delta.outline){
     const {id:oid,path}=delta.outline;
     const outline=rows.find(r=>r.head.type==='POLY'&&r.head.id===oid&&r.atom.layerId===11);
     if(!outline||outline.atom.locked||outline.atom.netName)throw Error('Cannot replace constrained outline');
     // A native polyline modify can remove the only contour inside the group.
     // Recreate it explicitly and bind only the fresh ID returned by the editor.
     const fresh=await run('const polygon=eda.pcb_MathPolygon.createPolygon('+JSON.stringify(path)+');if(!polygon||!await eda.pcb_PrimitivePolyline.delete('+JSON.stringify(oid)+'))return null;const p=await eda.pcb_PrimitivePolyline.create("",11,polygon,'+JSON.stringify(outline.atom.width)+',false);return p?.getState_PrimitiveId();');
     if(typeof fresh!=='string'||!fresh||readRecords(source).some(r=>r.head.id===fresh))throw Error('Outline creation failed');
     outline.head.id=fresh;
     target=serialize(rows);
    }
   }
   for(const {id,pose} of delta.repair||[]){
    if(!await run('return !!await eda.pcb_PrimitiveLine.modify('+JSON.stringify(id)+','+JSON.stringify(pose)+');'))throw Error('Track restoration rejected '+id);
   }
   if(delta.reliefs){
    const obsolete=delta.reliefs.filter(t=>!t.added).map(t=>t.id);
    const ids=await createSolidRegions(run,delta.reliefs.map(t=>t.region));
    if(new Set(ids).size!==delta.reliefs.length||ids.some(t=>!t||rows.some(r=>r.head.id===t))||
       !await run('return !!await eda.pcb_PrimitiveFill.delete('+JSON.stringify(obsolete)+');'))
     throw Error('Copper relief rejected');
    for(const [i,{id:key}] of delta.reliefs.entries()){
     const row=rows.find(r=>r.head.type==='FILL'&&r.head.id===key);
     row.head.id=ids[i];
    }
    target=serialize(rows);
   }
   for(let i=0;i<delta.moved.length;i+=8){
    const ok=await run('for(const p of '+JSON.stringify(delta.moved.slice(i,i+8))+'){if(!await eda.pcb_PrimitiveComponent.modify(p.id,{x:p.x,y:p.y,...(p.layer==null?{}:{layer:p.layer}),...(p.rotation==null?{}:{rotation:p.rotation})}))return p.id;if(!await eda.pcb_PrimitiveAttribute.modify(p.attr,{x:p.ax,y:p.ay,...(p.angle==null?{}:{rotation:p.angle,alignMode:3})}))return p.attr;}return true;');
    if(ok!==true)throw Error('Translation rejected '+ok);
   }
  }
  for(const [kind,data] of [['via',delta?delta.insert.VIA:plan.vias],['line',delta?delta.insert.LINE:plan.lines]]){
   for(let i=0;i<data.length;i+=48){
    const ok=await run('for(const [n,a,b,c,d,e,f] of '+JSON.stringify(data.slice(i,i+48))+'){const o=await eda.'+(kind==='line'?'pcb_PrimitiveLine.create(n,a,c,d,e,f,b,false)':'pcb_PrimitiveVia.create(n,a,b,d,c)')+';if(!o)return [n,a,b];}return true;');
    if(ok!==true)throw Error(kind+' rejected at '+i+' '+JSON.stringify(ok));
   }
   if(kind==='line'&&delta?.pours){
    const lineTarget=serialize(rows.filter(r=>r.head.type!=='POUR'));
    const got=await read();
    try{matchCopper(lineTarget,got,source);}catch(err){log('unfilled',got,lineTarget);throw err;}
   }
   // The editor reports pre-group clearances for a component flipped
   // inside an open group. The assembled board still requires strict
   // DRC after the group commits and before saving, then after reload.
   if(data.length&&!delta?.swap?.alreadyImported&&!delta?.remove.ARC?.length)await drc(kind);
  }
  if(plan.arcs?.length){
   if(!delta||delta.pours||delta.moved.length||delta.swap)throw Error('Round routes separately from component and plane changes');
   for(let i=0;i<plan.arcs.length;i+=36){
    const ok=await run('for(const [n,l,w,x,y,X,Y,a] of '+JSON.stringify(plan.arcs.slice(i,i+36))+'){const arc=await eda.pcb_PrimitiveArc.create(n,l,x,y,X,Y,a,w,1,false);if(!arc)return [n,x,y];}return true;');
    if(ok!==true)throw Error('Arc rejected '+i+' '+JSON.stringify(ok));
   }
  }
  if(delta?.remove.ARC?.length)await drc('arcs');
  if(!delta||delta.pours)for(const {atom:p} of rows.filter(r=>r.head.type==='POUR')){
   if(!await run('const p='+JSON.stringify(p)+';const shape=eda.pcb_MathPolygon.createPolygon(p.path[0]);return !!shape&&!!await eda.pcb_PrimitivePour.create(p.netName,p.layerId,shape,"solid",false,p.name,0,p.width,false);'))throw Error('Pour rejected '+p.name);
  }
  if(!delta||delta.pours)await run('return (await eda.pcb_PrimitivePour.rebuildAllCopperRegions()).length;');
  const actual=await read();log('native',actual,target);
  if(!delta)await drc('pending');
  try{checkNativeFill(matchCopper(target,actual,delta?source:null),actual,canonicalPcbSource);}catch(e){log('geometry',actual,target);throw e;}
  if(await run('return await eda.pcb_Document.commitCommandGroup('+id+');')!==true)throw Error('Copper commit refused');
  committed=true;
  await new Promise(r=>setTimeout(r,1500));
  if(delta){
   await run('return (await eda.pcb_PrimitivePour.rebuildAllCopperRegions()).length;');
   await new Promise(r=>setTimeout(r,1800));
  }
  await drc('fill');
  const after=await read();
  checkNativeFill(matchCopper(target,after,delta?source:null),after,canonicalPcbSource);
  return after;
 }catch(e){
  if(delta?.swap)log('catalog-error',{message:e.message});
  let ok;
  try{ok=committed?await run('return await eda.pcb_Document.undoLastCommandGroup();'):await run('return await eda.pcb_Document.rollbackCommandGroup('+id+');');}
  catch(rollback){
   const actual=await read();
   log('rollback',actual,baseline);
   throw Error(e.message+'; rollback '+rollback.message+'; exact source restored='+String(canonicalPcbSource(actual)===canonicalPcbSource(baseline)));
  }
  let restored=await read();
  const extra=readRecords(restored).filter(r=>r.head.type==='LINE');
  if(!delta&&ok&&extra.length&&canonicalPcbSource(serialize(readRecords(restored).filter(r=>r.head.type!=='LINE')))===canonicalPcbSource(source)){
   const tracks=rows.filter(r=>r.head.type==='LINE').map(r=>r.atom);
   const known=extra.every(({atom:a})=>['start','end'].every(k=>tracks.some(t=>{
    if(t.netName!==a.netName||t.width!==a.width||t.layerId!==a.layerId)return false;
    const d=(x,y)=>Math.hypot(x-a[k+'X'],y-a[k+'Y']);
    return d(t.startX,t.startY)+d(t.endX,t.endY)-Math.hypot(t.endX-t.startX,t.endY-t.startY)<.0001;
   })));
   if(known){
    await run('const src=await eda.sys_FileManager.getDocumentSource();if(('+stableSourceContent.toString()+')(src)!=='+JSON.stringify(stableSourceContent(restored))+')throw Error("Source changed");return await eda.pcb_PrimitiveLine.delete('+JSON.stringify(extra.map(r=>r.head.id))+');');
    restored=await read();
   }
  }
  if(!ok||canonicalPcbSource(restored)!==canonicalPcbSource(baseline)){log('rollback',restored,baseline);throw Error('Copper rollback verification required after '+e.message);}
  throw e;
 }
}
