import {readRecords} from './source_transaction.mjs';
import {judgePcbPlacement} from './pcb_placement_qc.mjs';
import {projectedEditorOrder} from './pcb_route_edit.mjs';

export function compileModel(source,snapshot,{ref,footprint,libraryUuid,uuid,name,transform,policy,previous}){
 const next=structuredClone(snapshot),c=next.components.find(p=>p.ref===ref);
 if(!c||c.footprint?.uuid!==footprint||!libraryUuid||!name||!uuid||
    policy.models?.[ref]!==uuid||!Array.isArray(transform)||transform.length!==9||
    !transform.every(Number.isFinite)||Math.min(...transform.slice(0,2))<=0)
   throw Error('Invalid binding or existing model '+ref);
 const props={'3D Model':uuid+'|'+libraryUuid,'3D Model Title':name,'3D Model Transform':transform.join(',')};
 const rows=readRecords(source);
 const component=rows.find(r=>r.head.id===c.id&&r.head.type==='COMPONENT'&&!r.atom.locked);
 if(!component||
    rows.some(r=>r.atom.parentId===c.id&&Object.hasOwn(props,r.atom.key)))throw Error('Stale model source');
 const attrs=component.atom.attrs||{};
 if(previous){
  if(!Array.isArray(previous)||previous.length!==9||previous.join(',')===props['3D Model Transform']||
   attrs['3D Model']!==props['3D Model']||attrs['3D Model Title']!==name||
   attrs['3D Model Transform']!==previous.join(',')||![uuid,props['3D Model']].includes(c.model?.uuid))
    throw Error('Stale model pose');
  policy={...policy,modelTransforms:{...policy.modelTransforms,[ref]:transform.join(',')}};
 }else if(c.model?.uuid||Object.keys(props).some(k=>Object.hasOwn(attrs,k)))throw Error('Existing model');
 c.model={libraryUuid,uuid,name};
 c.modelTransform=transform.join(',');
 return {source,snapshot:next,policy,model:{ref,id:c.id,footprint,...c.model,props,previous},
  baselineReport:judgePcbPlacement(snapshot,policy),report:judgePcbPlacement(next,policy)};
}

export function verifyAttributes(source,actual,b,canonical){
 const fields=new Map(Object.entries(b.props));
 const kept=readRecords(projectedEditorOrder(source,actual,[b])).filter(r=>{
  const a=r.atom;
  if(r.head.type==='COMPONENT'&&r.head.id===b.id){
   for(const [key,value] of fields)if(a.attrs?.[key]===value){
    if(b.previous){if(key==='3D Model Transform')a.attrs[key]=b.previous.join(',');}
    else delete a.attrs[key];
    fields.delete(key);
   }
  }
  if(r.head.type!=='ATTR'||a.parentId!==b.id||!fields.has(a.key))return true;
  if(a.keyVisible||a.valueVisible||a.value!==fields.get(a.key))throw Error('Wrong model property '+a.key);
  fields.delete(a.key);return false;
 });
 if(fields.size||canonical(kept.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n'))!==canonical(source))
  throw Error('Unexpected model delta '+JSON.stringify({missing:[...fields.keys()],added:kept.length-readRecords(source).length,attrs:kept.find(r=>r.head.id===b.id)?.atom.attrs}));
}
export async function applyModel(source,b,run,canonical){
 if(b.suppress)return suppressModels(source,b,run,canonical);
 const read=()=>run('return await eda.sys_FileManager.getDocumentSource();');
 const fetch='const m='+JSON.stringify(b)+';const c=await eda.pcb_PrimitiveComponent.get(m.id);';
 if(!await run(fetch+'if(!eda.sys_Environment.isOnlineMode()||c.getState_Footprint()?.uuid!==m.footprint||c.getState_Designator()!==m.ref||(!m.previous&&c.getState_Model3D()?.uuid))return false;const lib=await eda.lib_3DModel.get(m.uuid,m.libraryUuid);return lib?.uuid===m.uuid&&lib.name===m.name;')||
    canonical(await read())!==canonical(source))throw Error('Unverified catalog model or stale component');
 const group=await run('return await eda.pcb_Document.beginCommandGroup("Component model");');
 if(!group?.groupId)throw Error('Missing group');
 const gid=JSON.stringify(group.groupId);
 let committed=false;
 try {
  const result=await run(fetch+'const p=await eda.pcb_PrimitiveComponent.modify(m.id,{otherProperty:m.props});return {ok:!!p,model:p?.getState_Model3D()};');
  if(!result?.ok)throw Error('Native model edit rejected');
  verifyAttributes(source,await read(),b,canonical);
  if(!await run('return await eda.pcb_Document.commitCommandGroup('+gid+');'))throw Error('Model commit failed');
  committed=true;
  const actual=await read();
  verifyAttributes(source,actual,b,canonical);
  const resolved=await run(fetch+'return c.getState_Model3D();');
  if(![b.uuid,b.props['3D Model']].includes(resolved?.uuid))throw Error('Model did not resolve '+JSON.stringify(resolved));
  return actual;
 }catch(e){
  await run(committed?'return await eda.pcb_Document.undoLastCommandGroup();':'return await eda.pcb_Document.rollbackCommandGroup('+gid+');');
  if(canonical(await read())!==canonical(source))throw Error('Model rollback mismatch after '+e.message);
  throw e;
 }
}

// Suppress a library model only on verified unpopulated instances. Never
// change a shared library object or discard an explicit model override.
export function compileModelSuppression(source,snapshot,{policy,items}){
 if(!Array.isArray(items)||!items.length||items.length>16||
    new Set(items.map(p=>p.ref)).size!==items.length)throw Error('Expected distinct model targets');
 const next=structuredClone(snapshot),rows=readRecords(source);
 const props={'3D Model':'','3D Model Title':'','3D Model Transform':''};
 const suppress=items.map(({ref,footprint,previous})=>{
  const c=next.components.find(p=>p.ref===ref);
  const component=rows.find(r=>r.head.type==='COMPONENT'&&r.head.id===c?.id);
  const a=component?.atom;
  if(!c||!footprint||!previous||c.footprint?.uuid!==footprint||c.model?.uuid!==previous||
     !a||a.locked||a.attrs?.['Add into BOM']!=='no'||!a.attrs?.['Unique ID']||
     !policy.noModels?.includes(ref)||Object.keys(props).some(k=>Object.hasOwn(a.attrs,k))||
     rows.some(r=>r.atom.parentId===c.id&&Object.hasOwn(props,r.atom.key)))
   throw Error('Unverified inherited model '+ref);
  c.model=null;c.modelTransform='';
  return {id:c.id,ref,footprint,previous};
 });
 return {source,snapshot:next,policy,model:{suppress,props},
   baselineReport:judgePcbPlacement(snapshot,policy),report:judgePcbPlacement(next,policy)};
}

export function verifyModelSuppression(source,actual,{suppress,props},canonical){
 const fields=new Map(suppress.map(o=>[o.id,new Set(Object.keys(props))]));
 const restored=readRecords(projectedEditorOrder(source,actual,suppress)).filter(({head,atom:a})=>{
  if(head.type==='COMPONENT'&&fields.has(head.id)){
   const keys=fields.get(head.id);
   for(const k of keys)if(a.attrs?.[k]===''){delete a.attrs[k];keys.delete(k);}
  }
  if(head.type!=='ATTR'||!fields.get(a.parentId)?.has(a.key)||a.value!==''||a.valueVisible||a.keyVisible)return true;
  fields.get(a.parentId).delete(a.key);
  return false;
 });
 const missing=[...fields].filter(([,s])=>s.size).map(([id,s])=>[id,...s]);
 if(missing.length||canonical(restored.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n'))!==canonical(source))
  throw Error('Unexpected model clear delta '+JSON.stringify(missing.slice(0,2)));
}

async function suppressModels(source,b,run,canonical){
 const read=()=>run('return await eda.sys_FileManager.getDocumentSource();');
 const header='const spec='+JSON.stringify(b)+';';
 const probe=async before=>run(header+`
  if(!eda.sys_Environment.isOnlineMode())return false;
  for(const p of spec.suppress){
   const c=await eda.pcb_PrimitiveComponent.get(p.id);
   if(c?.getState_Footprint()?.uuid!==p.footprint||c.getState_Designator()!==p.ref)return false;
   const id=c.getState_Model3D()?.uuid;
   if(${before?'id!==p.previous':'!!id'})return false;
  }return true;`);
 if(!await probe(true)||canonical(await read())!==canonical(source))throw Error('Stale model selection');
 const group=await run('return await eda.pcb_Document.beginCommandGroup("Unpopulated footprints");');
 if(!group?.groupId)throw Error('Missing group');
 const gid=JSON.stringify(group.groupId);
 let committed=false;
 try{
  if(!await run(header+'for(const p of spec.suppress){if(!await eda.pcb_PrimitiveComponent.modify(p.id,{otherProperty:spec.props}))return false;}return true;'))
   throw Error('Model clear rejected');
  verifyModelSuppression(source,await read(),b,canonical);
  if(!await probe(false))throw Error('Library model still resolves');
  if(!await run('return await eda.pcb_Document.commitCommandGroup('+gid+');'))throw Error('Model group failed');
  committed=true;
  const actual=await read();
  verifyModelSuppression(source,actual,b,canonical);
  if(!await probe(false))throw Error('Model restored on commit');
  return actual;
 }catch(e){
  const ok=await run(committed?'return await eda.pcb_Document.undoLastCommandGroup();':'return await eda.pcb_Document.rollbackCommandGroup('+gid+');');
  if(!ok||canonical(await read())!==canonical(source))throw Error('Model rollback mismatch after '+e.message);
  throw e;
 }
}
