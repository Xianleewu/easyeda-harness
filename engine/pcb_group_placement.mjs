import {isDeepStrictEqual} from 'node:util';
import {readRecords,stableSourceContent} from './source_transaction.mjs';
import {canonicalPcbSource} from './pcb_layout_compile.mjs';

// Match quarter turns across the editor's signed and unsigned representations.
// Text without coordinates can retain its original angle or follow its parent.
export function checkGroupSource(before,expected,actual){
 const initial=new Map(readRecords(before).map(r=>[r.head.id,r.atom]));
 const target=new Map(readRecords(expected).map(r=>[r.head.id,r.atom]));
 const outline=r=>r.head.type==='POLY'&&r.atom.layerId===11;
 const wanted=readRecords(expected).filter(outline),observed=readRecords(actual).filter(outline);
 const fresh=!readRecords(before).some(outline)&&wanted.length===1&&observed.length===1&&
  observed[0].head.id&&!initial.has(observed[0].head.id)&&!target.has(observed[0].head.id);
 const corrected=readRecords(actual).map(({head,atom})=>{
  if(fresh&&head.id===observed[0].head.id&&outline({head,atom})){
   head.id=wanted[0].head.id;
   if(['NORMAL','BOARD_OUTLINE'].includes(atom.polyType)&&['NORMAL','BOARD_OUTLINE'].includes(wanted[0].atom.polyType))
    atom.polyType=wanted[0].atom.polyType;
   if(Number.isInteger(atom.zIndex))atom.zIndex=wanted[0].atom.zIndex;
  }
  const a=target.get(head.id);
  // Native component moves reset attached text draw order to the editor
  // default. Require a known parent and a non-negative original draw index.
  if(head.type==='ATTR'&&a&&target.has(a.parentId)&&initial.has(a.parentId)&&
    Number.isInteger(a.zIndex)&&a.zIndex>=0&&atom.zIndex===-1)atom.zIndex=a.zIndex;
  if(a&&['ATTR','COMPONENT'].includes(head.type)&&Number.isFinite(atom.angle)&&Number.isFinite(a.angle)){
   const hidden=head.type==='ATTR'&&a.x===null&&a.y===null&&!a.valueVisible&&!a.keyVisible;
   const delta=target.get(a.parentId)?.angle-initial.get(a.parentId)?.angle;
   const turns=atom.angle-a.angle;
   if(turns%360===0||(hidden&&(turns-delta)%360===0))atom.angle=a.angle;
  }
  return JSON.stringify(head)+'||'+JSON.stringify(atom);
 }).join('|\n');
 return {pass:canonicalPcbSource(corrected)===canonicalPcbSource(expected),corrected};
}

export async function applyPcbGroup({source,target,run,diagnose,onlyAttributes=false,sideChange,retireRouting,relocateLocked}){
 const records=readRecords(target),old=new Map(readRecords(source).map(r=>[r.head.id,r]));
 const byType=t=>records.filter(r=>r.head.type===t);
 const outlines=byType('POLY').filter(r=>r.atom.layerId===11);
 const original=readRecords(source).filter(r=>r.head.type==='POLY'&&r.atom.layerId===11);
 const create=!original.length&&!onlyAttributes;
 if(outlines.length!==1||(!create&&(original.length!==1||original[0].head.id!==outlines[0].head.id)))throw Error('Group placement needs one unambiguous outline');
 const outline=outlines[0],ops=[];
 for(const {head,atom:a} of [...byType('COMPONENT'),...byType('ATTR')]){
  if(head.type==='ATTR'&&a.key!=='Designator')continue;
  if(sideChange){
   if(head.type==='COMPONENT'&&head.id===sideChange)ops.push(['Component',head.id,{layer:a.layerId,rotation:a.angle,x:a.x,y:a.y}]);
   if(head.type==='ATTR'&&a.parentId===sideChange)ops.push(['Attribute',head.id,{x:a.x,y:a.y,rotation:a.angle,alignMode:3}]);
   continue;
  }
  if(onlyAttributes){
   const prev=old.get(head.id)?.atom;
   if(head.type!=='ATTR'||(prev?.x===a.x&&prev?.y===a.y))continue;
   if(!prev||a.locked||![a.x,a.y].every(Number.isFinite))throw Error('Invalid label '+head.id);
   ops.push(['Attribute',head.id,{x:a.x,y:a.y}]);
   continue;
  }
  const prev=old.get(head.id)?.atom;
  // Preserve unchanged locked components during incremental placement.
  // Still re-anchor a label if its owner moves under a stationary label.
  if(head.type==='COMPONENT'&&isDeepStrictEqual(prev,a))continue;
  if(head.type==='ATTR'&&isDeepStrictEqual(prev,a)&&
    isDeepStrictEqual(old.get(a.parentId)?.atom,records.find(r=>r.head.id===a.parentId)?.atom))continue;
  const relock=head.type==='COMPONENT'&&a.locked&&prev?.locked&&(relocateLocked??retireRouting?.relocateLocked)?.some(
   p=>p.id===head.id&&p.x===prev.x&&p.y===prev.y&&p.layer===prev.layerId&&p.reason?.trim());
  if(!prev||(a.locked&&!relock)||![a.x,a.y,a.angle].every(Number.isFinite))throw Error('Invalid placement '+head.id);
  if(relock)ops.push(['Component',head.id,{primitiveLock:false}]);
  const hide=head.type==='ATTR'&&a.valueVisible===false&&prev.valueVisible;
  const layer=head.type==='COMPONENT'&&a.layerId!==prev.layerId?{layer:a.layerId}:{};
  const reveal=head.type==='ATTR'&&a.valueVisible&&!old.get(head.id).atom.valueVisible;
  ops.push([head.type==='ATTR'?'Attribute':'Component',head.id,{...layer,x:a.x,y:a.y,rotation:a.angle,...(hide?{valueVisible:false}:{}),...(head.type==='ATTR'?{alignMode:3}:{}),...(reveal?{valueVisible:true}:{})}]);
  if(relock)ops.push(['Component',head.id,{primitiveLock:true}]);
 }
 if(sideChange&&ops.length!==2)throw Error('Expected one side change and one label');
 const read=()=>run('return await eda.sys_FileManager.getDocumentSource();');
 const group=await run('const src=await eda.sys_FileManager.getDocumentSource();if(('+stableSourceContent.toString()+')(src)!=='+JSON.stringify(stableSourceContent(source))+')return null;return await eda.pcb_Document.beginCommandGroup("PCB placement");');
 if(!group?.groupId)throw Error('PCB command group unavailable or source changed');
 const id=JSON.stringify(group.groupId);
 let committed=false;
 try{
  if(retireRouting){
   const targetIds=new Set(records.map(r=>r.head.id));
   for(const {type,id} of retireRouting.objects)
    if(targetIds.has(id)||old.get(id)?.head.type!==type)throw Error('Unexpected removal target '+id);
   // Derived pour and teardrop geometry must disappear with their parent
   // copper. The exact candidate comparison rejects any remnants.
   for(const api of ['Line','Via','Pour','Pad','String','Fill']){
    const ids=retireRouting.objects.filter(r=>r.type===api.toUpperCase()).map(r=>r.id);
    // Partial line removal can merge segments and invalidate later IDs.
    if(ids.length>2048)throw Error('Split large removal by complete nets');
    if(ids.length&&!await run('return !!await eda.pcb_Primitive'+api+'.delete('+JSON.stringify(ids)+');'))
      throw Error('Grouped routing removal rejected: '+api);
   }
  }
  const action=create?'create("",11,shape,'+JSON.stringify(outline.atom.width)+',false)':'modify('+JSON.stringify(outline.head.id)+',{polygon:shape})';
  const line=onlyAttributes||sideChange||isDeepStrictEqual(original[0]?.atom,outline.atom)||await run('const shape=eda.pcb_MathPolygon.createPolygon('+JSON.stringify(outline.atom.path)+');return !!shape && !!await eda.pcb_PrimitivePolyline.'+action+';');
  if(!line)throw Error('PCB outline rejected');
  for(let i=0;i<ops.length;i+=16){
   const r=await run('for(const [type,id,pose] of '+JSON.stringify(ops.slice(i,i+16))+'){try{const changed=type==="Attribute"?await eda.pcb_PrimitiveAttribute.modify(id,pose):await eda.pcb_PrimitiveComponent.modify(id,pose);if(!changed)return id;}catch(e){return id+" "+String(e).slice(0,120);}}return true;');
   if(r!==true)throw Error('PCB placement rejected: '+r);
  }
  const actual=await read(),match=checkGroupSource(source,target,actual);
  if(!match.pass){diagnose(match.corrected);throw Error('PCB command group source differs before save');}
  if(await run('return await eda.pcb_Document.commitCommandGroup('+id+');')!==true)throw Error('PCB group commit rejected');
  committed=true;
  return actual;
 }catch(error){
  if(!committed){
   const undone=await run('return await eda.pcb_Document.rollbackCommandGroup('+id+');');
   const restored=await read();
   if(!undone||canonicalPcbSource(restored)!==canonicalPcbSource(source)){diagnose(restored,source,"rollback");throw Error('PCB group rollback mismatch: '+error.message);}
  }
  throw error;
 }
}
