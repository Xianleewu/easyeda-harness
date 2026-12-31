import {compileSourcePlan,readRecords,stableSourceContent} from './source_transaction.mjs';
import {netflagCreateRotation} from './preserve_deliver.mjs';
import {classOfNet} from './token_conformance.mjs';

const serialize=records=>records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
const value=(records,id,key)=>records.find(r=>r.head.type==='ATTR'&&r.atom.parentId===id&&r.atom.key===key)?.atom.value;

// A source candidate may predict a cloned glyph, but EasyEDA requires an API
// instance before it can persist. Stage only those new built-in ground glyphs,
// then apply the original complete functional repair using the real returned IDs.
export function stageSourceGroundFlags(records,plan,options={}){
 return stageFlags(records,plan,options,false);
}

// Named rail instances must retain the measured caption of their exact
// donor. A creation API that returns a different library binding, caption
// key, or identity is not interchangeable with the compiled candidate.
export function stageSourceRailFlags(records,plan,options={}){
 return stageFlags(records,plan,options,true);
}
function stageFlags(records,plan,options,named){
 const before=serialize(records),desired=readRecords(compileSourcePlan(before,plan,options).source);
 const old=new Set(records.map(r=>r.head.id));
 const flags=desired.filter(r=>r.head.type==='COMPONENT'&&!old.has(r.head.id)&&value(desired,r.head.id,'Global Net Name'));
 if(!flags.length)throw Error('Ground staging requires new flag instances');
 for(const flag of flags){
  const donor=records.find(r=>r.head.type==='COMPONENT'&&r.atom.partId===flag.atom.partId&&
   value(records,r.head.id,'Symbol')===value(desired,flag.head.id,'Symbol')&&
   value(records,r.head.id,'Device')===value(desired,flag.head.id,'Device')&&
   (value(records,r.head.id,'Global Net Name')===value(desired,flag.head.id,'Global Net Name')||
     (named&&classOfNet(value(records,r.head.id,'Global Net Name'))==='power'&&
      classOfNet(value(desired,flag.head.id,'Global Net Name'))==='power'&&
      records.some(t=>t.head.type==='ATTR'&&t.atom.key==='NET'&&t.atom.valueVisible&&
       t.atom.value===value(desired,flag.head.id,'Global Net Name')&&plan.drop.has(t.head.id)))));
  if(!donor)throw Error('Ground staging requires an exact bound donor');
  const labels=desired.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===flag.head.id&&(r.atom.valueVisible||r.atom.keyVisible));
  if(named){
   const net=value(desired,flag.head.id,'Global Net Name'),a=labels[0]?.atom;
   if(!['ground','power'].includes(classOfNet(net))||labels.length!==1||a.value!==net||
      !['Name','Global Net Name'].includes(a.key)||!a.valueVisible||a.keyVisible||a.rotation!==0||
      ![a.x,a.y].every(Number.isFinite))throw Error('Rail staging requires exactly one horizontal net caption');
  }else if(labels.length)
   throw Error('Ground staging requires glyph-only local endpoints');
 }
 const requests=flags.map(f=>{
  const net=value(desired,f.head.id,'Global Net Name');
  let {x,y}=f.atom;
  // Stage on the original labelled endpoint. The final tip may still
  // carry another rail until the entire wire bank has been replaced.
  if(options.stageAnchors){
   const id=options.stageAnchors.get(f.head.id),a=records.find(r=>r.head.id===id&&r.head.type==='ATTR')?.atom;
   if(!a||a.key!=='NET'||!a.valueVisible||a.value!==net||!plan.drop.has(id)||
      !records.some(r=>r.head.type==='LINE'&&r.atom.lineGroup===a.parentId&&r.atom.endX===a.x&&r.atom.endY===a.y))
    throw Error('Unverified staging endpoint for '+net+' at '+id);
   x=a.x;y=a.y;
  }
  return {id:f.head.id,net,x,y:-y,rotation:f.atom.rotation||0,mirror:!!f.atom.isMirror};
 });
 // Folder projects can allocate a new Device UUID for a built-in glyph.
 // Keep the native binding for an API-created flag only after verifying it.
 // Reload the API stage to let the editor resolve its own DeviceName
 // before compiling the final source. Reject empty or changed bindings.
 const retainNative=named&&options.retainNativeRailBinding===true;
 const validateStaged=(source,result)=>{
  const rs=readRecords(source),errors=[];
  if(result?.ids?.length!==flags.length||new Set(result.ids).size!==flags.length)errors.push('instance count or uniqueness');
  for(const [i,f] of flags.entries()){
   const id=result?.ids?.[i],actual=rs.find(r=>r.head.type==='COMPONENT'&&r.head.id===id);
   const devices=rs.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===id&&r.atom.key==='Device');
   const device=devices[0]?.atom;
   const native=retainNative&&result?.bindings?.[i]?.id===id&&result?.bindings?.[i]?.type==='netflag'&&result.bindings[i].device===device?.value&&devices.length===1&&!device.valueVisible&&!device.keyVisible&&
     /^[a-f0-9]{16}$/i.test(device.value||'')&&value(desired,f.head.id,'Device')&&
     !value(rs,id,'Designator')&&value(rs,id,'Symbol')&&
     !rs.some(r=>r.atom.parentId===id&&old.has(r.head.id));
   if(!actual||old.has(id)||actual.atom.x!==requests[i].x||actual.atom.y!==-requests[i].y||actual.atom.rotation!==f.atom.rotation||
    value(rs,id,'Global Net Name')!==requests[i].net||value(rs,id,'Symbol')!==value(desired,f.head.id,'Symbol')||
    (!native&&value(rs,id,'Device')!==value(desired,f.head.id,'Device')))errors.push('unproven staged flag '+id);
   if(named){
    if(actual?.atom.partId!==f.atom.partId||!!actual?.atom.isMirror!==!!f.atom.isMirror)errors.push('staged rail pose or part mismatch '+id);
    const children=rs.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===id);
    for(const r of desired.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===f.head.id&&r.atom.valueVisible)){
     const found=children.filter(c=>c.atom.key===r.atom.key);
     if(found.length!==1||found[0].atom.value!==r.atom.value)errors.push('staged rail caption mismatch '+id);
    }
   }
  }
  return {pass:errors.length===0,errors,expected:flags.length};
 };
 return {
  reloadNativeFlags:retainNative,
  stage:{name:plan.stage.name,roots:plan.roots},note:plan.note,
  apiBatches:requests.map(q=>({name:named?'instantiate-rail':'instantiate-local-ground',code:`const f=await eda.sch_PrimitiveComponent.createNetFlag('${named&&classOfNet(q.net)==='power'?'Power':'Ground'}',${JSON.stringify(q.net)},${q.x},${q.y},${netflagCreateRotation(q.rotation)},${q.mirror});if(!f)throw Error('Rail instance creation failed');const id=f.getState_PrimitiveId(),source=await eda.sys_FileManager.getDocumentSource();const device=source.split('\\n').filter(l=>l.includes(id)&&l.includes('Device')).map(l=>JSON.parse(l.slice(l.indexOf('||')+2).replace(/\\|$/,''))).find(a=>a.parentId===id&&a.key==='Device')?.value;return {id,type:f.getState_ComponentType(),device};`})),
  combineApiResults:rows=>({ids:rows.map(r=>r.value.id),bindings:rows.map(r=>r.value)}),
  validateStaged,
  simulateStaged(){
   const ids=flags.map(f=>f.head.id),children=desired.filter(r=>ids.includes(r.head.id)||ids.includes(r.atom.parentId))
    .map(r=>{
     const q=requests[ids.indexOf(r.head.id)];
     return q?{...r,atom:{...r.atom,x:q.x,y:-q.y}}:r;
    });
   return {source:serialize([...records,...children]),apiResult:{ids},componentTypes:Object.fromEntries(ids.map(id=>[id,'netflag']))};
  },
  transformStaged(staged,result){
   const check=validateStaged(serialize(staged),result);if(!check.pass)throw Error(check.errors.join('; '));
   const synthetic=new Set(flags.map(f=>f.head.id)),actualIds=new Set(result.ids);
   // DOCHEAD has no primitive id and changes while API instances are staged.
   // Preserve all stage metadata; it is never a geometry edit target.
   const final=desired.filter(r=>!synthetic.has(r.head.id)&&!synthetic.has(r.atom.parentId))
    .map(r=>r.head.id?r:staged.find(s=>s.head.type===r.head.type&&!s.head.id)||r);
   for(const r of staged)if(actualIds.has(r.head.id)||actualIds.has(r.atom.parentId)){
    // The instance's editor-managed cache belongs to the created id.
    // Do not transplant the source donor's cached display strings.
    if(r.head.type==='COMPONENT'){
     const {x,y}=flags[result.ids.indexOf(r.head.id)].atom;
     final.push({...r,atom:{...r.atom,x,y}});
     continue;
    }
    const parent=r.atom.parentId;
    const template=named&&parent&&flags[result.ids.indexOf(parent)];
    if(retainNative&&template&&r.atom.key==='Device'){
     final.push(r);
     continue;
    }
    const label=template&&desired.find(c=>c.head.type==='ATTR'&&c.atom.parentId===template.head.id&&
      c.atom.key===r.atom.key&&c.atom.valueVisible);
    final.push({...r,atom:r.head.type!=='ATTR'?r.atom:label?{...label.atom,parentId:parent}:
      {...r.atom,valueVisible:false,keyVisible:false}});
   }
   const after=new Map(final.map(r=>[r.head.id,r])),prior=new Map(staged.map(r=>[r.head.id,r]));
   const edit=new Map(),drop=new Set(),add=[];
   for(const r of staged){if(!r.head.id)continue;const n=after.get(r.head.id);if(!n)drop.add(r.head.id);else if(JSON.stringify(n.atom)!==JSON.stringify(r.atom))edit.set(r.head.id,n.atom);}
   for(const r of final)if(r.head.id&&!prior.has(r.head.id))add.push(r);
   const roots=[...new Set([...plan.roots.filter(id=>!synthetic.has(id)),...result.ids])];
   const expected=stableSourceContent(compileSourcePlan(serialize(staged),{edit,drop,add},options).source);
   return {edit,drop,add,roots,stage:{...plan.stage,roots},note:plan.note,
    validate:source=>({pass:stableSourceContent(source)===expected}),
    componentTypes:Object.fromEntries(result.ids.map(id=>[id,'netflag']))};
  },
 };
}
