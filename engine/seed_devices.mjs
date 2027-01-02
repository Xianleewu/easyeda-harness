import {trackOutcome,trackRollback} from './efficiency.mjs';
import {waitForSchematic} from './editor_checks.mjs';
import {inheritedFootprint,projectLibrary} from './seed_library.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {executeCode} from './bridge_client.mjs';
import {readRecords,verifyPersistedSource} from './source_transaction.mjs';
import {loadAndVerifyWorkflowReceipt} from './workflow_receipt.mjs';

function componentAttributes(source,componentId){
  return new Map(readRecords(source)
    .filter(r=>r.head.type==='ATTR'&&r.atom.parentId===componentId)
    .map(r=>[r.atom.key,r.atom.value]));
}

export function withoutComponentRoots(source,rootIds,pinOwners={}){
  const records=readRecords(source),removed=new Set(rootIds);
  // Native symbol replacement also deletes pin-level NoConnect attributes.
  for(const {head,atom} of records)if(head.type==='ATTR'&&atom.key==='NO_CONNECT'&&
    rootIds.has(pinOwners[atom.parentId])&&atom.parentId.startsWith(pinOwners[atom.parentId]+'-'))removed.add(head.id);
  let changed=true;
  while(changed){
    changed=false;
    for(const r of records)if(r.head.id&&!removed.has(r.head.id)
      &&(removed.has(r.atom.parentId)||removed.has(r.atom.lineGroup))){
      removed.add(r.head.id);changed=true;
    }
  }
  return records.filter(r=>!removed.has(r.head.id)).map(r=>r.raw).join('\n');
}

// EasyEDA accepts both search and detail records, but some releases lose
// nested detail.property metadata during create. Preserve the verified search
// record, including its top-level otherProperty and association objects.
export function verifiedSeedPlacement(catalog,part){
  const raw=catalog?.placement;
  const hit=raw&&{...raw,name:raw.name||catalog.name,
    manufacturerId:raw.manufacturerId??raw.property?.manufacturerId??raw.otherProperty?.['Manufacturer Part'],
    supplierId:raw.supplierId??raw.property?.supplierId??raw.otherProperty?.['Supplier Part'],
    symbol:raw.symbol||catalog.association?.symbol,
    footprint:raw.footprint||catalog.association?.footprint};
  if(!hit||hit.uuid!==part.deviceUuid||hit.libraryUuid!==part.libraryUuid||
    hit.manufacturerId!==part.mpn||hit.supplierId!==part.supplierId||
    [raw.property?.manufacturerId,raw.otherProperty?.['Manufacturer Part']].some(id=>id!=null&&id!==part.mpn)||
    (raw.property?.supplierId!=null&&raw.property.supplierId!==part.supplierId)||
    (catalog.association?.symbolUuid!=null&&catalog.association.symbolUuid!==hit.symbol?.uuid)||
    (catalog.association?.footprintUuid!=null&&catalog.association.footprintUuid!==hit.footprint?.uuid)||
    !String(hit.name||'').trim()||!hit.otherProperty||String(hit.otherProperty['Supplier Part'])!==part.supplierId||
    !hit.symbol?.uuid||!hit.footprint?.uuid)
    throw Error('Complete verified catalog placement record unavailable: '+part.key);
  return hit;
}

export function auditSeededCatalogBindings(source,created,resolved,library){
  const findings=[],bindings=[];
  for(let i=0;i<created.length;i++){
    const item=created[i],catalog=resolved[i],attrs=componentAttributes(source,item.component.primitiveId);
    const expected={
      designator:item.key,
      supplierPart:item.part.supplierId,
      manufacturerPart:item.part.mpn,
      value:String(catalog?.property?.otherProperty?.Value??catalog?.otherProperty?.Value??'').trim(),
    };
    const actual={
      designator:attrs.get('Designator'),
      supplierPart:attrs.get('Supplier Part'),
      manufacturerPart:attrs.get('Manufacturer Part'),
      value:attrs.get('Value'),
      symbol:attrs.get('Symbol'),device:attrs.get('Device'),footprint:attrs.get('Footprint'),
    };
    if(actual.footprint===null){
      const attr=readRecords(source).find(r=>r.atom.parentId===item.component.primitiveId&&r.atom.key==='Footprint');
      if(attr&&!attr.atom.valueVisible&&!attr.atom.keyVisible){
        const inherited=inheritedFootprint(library,attrs,catalog,item.part);
        if(inherited){actual.footprint=inherited;actual.inherited=true;}
      }
    }
    for(const [field,key] of [['designator','designator'],['supplierPart','supplierPart'],['manufacturerPart','manufacturerPart']])
      if(String(actual[field]??'')!==String(expected[key]))findings.push({designator:item.key,field,expected:expected[key],actual:actual[field]??null});
    if(expected.value&&String(actual.value??'')!==expected.value)
      findings.push({designator:item.key,field:'value',expected:expected.value,actual:actual.value??null});
    for(const field of ['symbol','device','footprint'])if(!String(actual[field]??'').trim())
      findings.push({designator:item.key,field,expected:'nonempty',actual:actual[field]??null});
    bindings.push({designator:item.key,componentId:item.component.primitiveId,expected,actual});
  }
  return {pass:findings.length===0,findings,bindings};
}

// Native placement splits bus segments at existing branch endpoints. Compare
// coverage with multiplicity per wire group, axis, style and fixed coordinate.
export function verifySeedContext(before,after,uuid){
 const proof=verifyPersistedSource(before,after,uuid);
 if(proof.pass)return proof;
 const project=source=>{
  const events=new Map(),rest=[];
  for(const r of readRecords(source)){
   const {startX:x,startY:y,endX:X,endY:Y,...props}=r.atom;
   if(r.head.type!=='LINE'||!props.lineGroup||props.locked||![x,y,X,Y].every(Number.isFinite)||(x===X)===(y===Y)){
    rest.push(r.raw);continue;
   }
   const axis=x===X?'v':'h',a=x===X?y:x,b=x===X?Y:X;
   for(const [at,delta] of [[Math.min(a,b),1],[Math.max(a,b),-1]]){
    const key=JSON.stringify([Object.entries(props).sort(),axis,axis==='v'?x:y,at]);
    events.set(key,(events.get(key)||0)+delta);
   }
  }
  return {events:JSON.stringify([...events].filter(([,n])=>n).sort()),other:rest.join('\n')};
 };
 const a=project(before),b=project(after);
 if(a.events!==b.events)return proof;
 const nonLines=verifyPersistedSource(a.other,b.other,uuid);
 return nonLines.pass?{...nonLines,normalized:proof.findings}:proof;
}

export function verifySeedRestore(before,actual,uuid,removed){
  const rows=readRecords(before);
  for(const r of rows)if(r.head.type==='COMPONENT'&&removed.has(r.head.id)&&r.atom.attrs?.isSwitchClose===false){
    const attr=k=>rows.find(a=>a.atom.parentId===r.head.id&&a.atom.key===k)?.atom.value;
    if(!/^(?:R|L)[A-Z]*\d+$/i.test(attr('Designator'))&&!['降压型','Buck'].includes(attr('Function')))continue;
    const current=readRecords(actual).find(a=>a.head.id===r.head.id);
    if(current?.atom.attrs&&!Object.hasOwn(current.atom.attrs,'isSwitchClose')){
      delete r.atom.attrs.isSwitchClose;
      r.raw=JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)+'|';
    }
  }
  return verifyPersistedSource(rows.map(r=>r.raw).join('\n'),actual,uuid);
}
// A failed legacy replacement can rehydrate hidden catalog metadata on
// rollback. This check authorizes restoring the original only, never acceptance.
export function seedRestoreResidue(original,current,documentUuid,ids){
  const expected=readRecords(original),rows=readRecords(current);
  const before=new Map(expected.map(r=>[r.head.id,r])),parents=new Set(ids);
  const normalized=[];
  for(const r of rows){
    const base=before.get(r.head.id);
    if(!base&&r.head.type==='ATTR'&&parents.has(r.atom.parentId)&&!r.atom.keyVisible&&!r.atom.valueVisible&&
      !['Symbol','Device','NET','NO_CONNECT','Unique ID','Designator'].includes(r.atom.key))continue;
    if(base&&r.head.type==='COMPONENT'&&parents.has(r.head.id)&&r.atom.attrs?.DeviceName===base.atom.attrs?.DeviceName&&
       base.atom.attrs?.isSwitchClose===false&&!Object.hasOwn(r.atom.attrs,'isSwitchClose'))r.atom.attrs.isSwitchClose=false;
    if(base&&r.head.type==='ATTR'&&parents.has(r.atom.parentId)&&r.atom.key==='Device'&&r.atom.value===''&&
       !r.atom.keyVisible&&!r.atom.valueVisible&&base.atom.value&&
       JSON.parse(before.get(r.atom.parentId).atom.attrs.DeviceName)?.uuid===base.atom.value)r.atom.value=base.atom.value;
    normalized.push(JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)+'|');
  }
  return verifyPersistedSource(original,normalized.join('\n'),documentUuid).pass;
}
export function verifySeedReconciliationState(expectedSource,currentSource,documentUuid,createdIds=[]){
  const verification=verifyPersistedSource(expectedSource,currentSource,documentUuid);
  if(verification.pass)return verification;
  const expected=new Map(readRecords(expectedSource).filter(r=>r.head.id).map(r=>[r.head.id,r]));
  const current=new Map(readRecords(currentSource).filter(r=>r.head.id).map(r=>[r.head.id,r]));
  const allowedParents=new Set(createdIds);
  const allowed=verification.findings.every(f=>{
    const before=expected.get(f.id),after=current.get(f.id);
    return f.kind==='changed'&&before?.head.type==='ATTR'&&after?.head.type==='ATTR'
      &&before.atom.key==='Unique ID'&&after.atom.key==='Unique ID'
      &&allowedParents.has(before.atom.parentId)&&before.atom.parentId===after.atom.parentId
      &&String(before.atom.value??'')===''&&String(after.atom.value??'').trim()!==''
      &&before.atom.valueVisible!==true&&before.atom.keyVisible!==true
      &&after.atom.valueVisible!==true&&after.atom.keyVisible!==true;
  });
  return allowed?{pass:true,findings:[],normalized:verification.findings}:{...verification,normalized:[]};
}

// Add catalog primitives only. Connections and final annotations remain source transactions.
export function seedGuard(documentUuid,projectUuid) {
  if(!documentUuid||!projectUuid)throw Error('Seed requires both project and document identity');
  return `const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();if(d?.uuid!==${JSON.stringify(documentUuid)}||d.documentType!==1||d.parentProjectUuid!==${JSON.stringify(projectUuid)})throw Error('Seed document changed');`;
}

export async function seedDevices(manifestFile,documentUuid,outDir,{repo,receiptPath,contextPath}={}) {
  const manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
  if(!Array.isArray(manifest.parts)||!manifest.parts.length)throw Error('No devices to seed');
  if(manifest.documentUuid!==documentUuid)throw Error('Seed document mismatch');
  const digest=crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  const receipt=path.join(outDir,'seed-request-'+digest+'.json');
  const priorReceipt=fs.existsSync(receipt)?JSON.parse(fs.readFileSync(receipt,'utf8')):null;
  if(priorReceipt&&priorReceipt.status!=='requires-reconciliation')
    throw Error('This seed request was already attempted; reconcile its receipt instead of placing duplicates: '+receipt);
  const seen=new Set();
  for(const p of manifest.parts){
    if(!p.key||seen.has(p.key)||!p.deviceUuid||!p.libraryUuid||!p.mpn||!p.supplierId||![p.x,p.y,p.rotation].every(Number.isFinite))throw Error('Incomplete seed manifest');
    if(p.mirror!==undefined&&typeof p.mirror!=='boolean')throw Error('Invalid seed mirror flag: '+p.key);
    if(p.replaceId!=null&&!/^(?:[0-9a-f]{16}|e[0-9]+)$/i.test(p.replaceId))throw Error('Invalid seed replacement ID: '+p.key);
    seen.add(p.key);
  }
  const prefix=path.join(outDir,'seed-'+new Date().toISOString().replace(/[:.]/g,'-'));
  const invoke=async code=>(await executeCode(code,{timeoutMs:60000,writeContext:'catalog-seed'})).result;
  const bound=JSON.parse(fs.readFileSync(contextPath,'utf8')).document;
  if(bound?.uuid!==documentUuid||[process.env.EASYEDA_PROJECT_UUID,manifest.projectUuid].some(id=>id&&id!==bound.parentProjectUuid))
    throw Error('Seed project or page mismatch');
  const guard=seedGuard(documentUuid,bound.parentProjectUuid);
  const source=()=>invoke(guard+'return await eda.sys_FileManager.getDocumentSource();');
  if(priorReceipt){
    const originalFile=priorReceipt.prefix+'-before.txt',failedFile=priorReceipt.prefix+'-after.txt';
    if(!fs.existsSync(originalFile)||!fs.existsSync(failedFile))throw Error('Seed reconciliation source unavailable: '+priorReceipt.prefix);
    const original=fs.readFileSync(originalFile,'utf8'),failed=fs.readFileSync(failedFile,'utf8'),current=await source();
    loadAndVerifyWorkflowReceipt({receiptPath,contextPath,tokenEvidencePath:process.env.EASYEDA_TOKEN_EVIDENCE,
      repo,documentUuid,source:current});
    const createdIds=(priorReceipt.created||[]).map(item=>item?.component?.primitiveId).filter(Boolean);
    const originalState=verifySeedRestore(original,current,documentUuid,new Set(manifest.parts.map(p=>p.replaceId).filter(Boolean)));
    if(originalState.pass){
      fs.writeFileSync(receipt,JSON.stringify({...priorReceipt,status:'reconciled-rolled-back',verification:originalState},null,2));
      console.log(JSON.stringify({reconciled:true,receipt,verification:true}));
      return {reconciled:true,verification:originalState};
    }
    const failedState=verifySeedReconciliationState(failed,current,documentUuid,createdIds);
    if(!failedState.pass&&!seedRestoreResidue(original,current,documentUuid,manifest.parts.map(p=>p.replaceId).filter(Boolean)))throw Error('Seed reconciliation refused: live source differs from recorded failed candidate');
    const closeAndOpen=async()=>{
      const tab=await invoke(guard+'return (await eda.dmt_SelectControl.getCurrentDocumentInfo()).tabId;');
      if(!tab||await invoke(guard+'return await eda.dmt_EditorControl.closeDocument('+JSON.stringify(tab)+');')!==true)
        throw Error('Seed reconciliation could not close document');
      const opened=await invoke('return await eda.dmt_EditorControl.openDocument('+JSON.stringify(documentUuid)+');');
      if(typeof opened!=='string'||!opened)throw Error('Seed reconciliation could not reopen document');
    };
    await closeAndOpen();
    const restored=await invoke(guard+'const original='+JSON.stringify(original)+';if(await eda.sys_FileManager.setDocumentSource(original)!==true)return false;if(await eda.sch_Document.save()!==true)throw Error("Seed reconciliation save failed");return true;');
    if(restored!==true)throw Error('Seed reconciliation source rejected after document reopen');
    await waitForSchematic(documentUuid,{afterSave:true});
    await closeAndOpen();
    const readback=await source(),verification=verifyPersistedSource(original,readback,documentUuid);
    fs.writeFileSync(priorReceipt.prefix+'-reconciled.txt',readback);
    if(!verification.pass)throw Error('Seed reconciliation readback mismatch: '+JSON.stringify(verification.findings));
    fs.writeFileSync(receipt,JSON.stringify({...priorReceipt,status:'reconciled-rolled-back',verification},null,2));
    console.log(JSON.stringify({reconciled:true,receipt,verification:true}));
    return {reconciled:true,verification};
  }
  const before=await source();fs.writeFileSync(prefix+'-before.txt',before);
  loadAndVerifyWorkflowReceipt({receiptPath,contextPath,tokenEvidencePath:process.env.EASYEDA_TOKEN_EVIDENCE,
    repo,documentUuid,source:before});
  const beforeRecords=readRecords(before),beforeById=new Map(beforeRecords.filter(r=>r.head.id).map(r=>[r.head.id,r]));
  const existingRefRecords=beforeRecords.filter(r=>r.head.type==='ATTR'&&r.atom.key==='Designator');
  const existingRefs=new Map(existingRefRecords.map(r=>[r.atom.value,r.atom.parentId]));
  for(const p of manifest.parts){
    if(!p.replaceId&&existingRefs.has(p.key))throw Error('Target designator already exists: '+p.key);
    if(p.replaceId){
      if(beforeById.get(p.replaceId)?.head.type!=='COMPONENT')throw Error('Seed replacement component missing: '+p.key);
      if(existingRefs.get(p.key)!==p.replaceId)throw Error('Seed replacement designator mismatch: '+p.key);
    }
  }
  /* Keep catalog resolution below the bridge request deadline.  A large
   * manifest can make one lib_Device.get loop exceed the HTTP timeout even
   * though each lookup is healthy; resolve one catalog item per bounded
   * request before placement. */
  const devices=[];
  for(const p of manifest.parts){
    const d=await invoke('const p='+JSON.stringify(p)+';const rows=await eda.lib_Device.getByLcscIds([p.supplierId],undefined,true);const hit=(rows||[]).find(x=>x.uuid===p.deviceUuid&&x.libraryUuid===p.libraryUuid);if(!hit)throw Error("Catalog search identity mismatch: "+p.key);const d=await eda.lib_Device.get(hit.uuid,hit.libraryUuid);const mpn=d?.property?.manufacturerId??d?.manufacturerId;const supplier=d?.property?.supplierId??d?.supplierId;const symbol=d?.association?.symbolUuid??d?.otherProperty?.Symbol;const footprint=d?.association?.footprintUuid??d?.footprintUuid??d?.otherProperty?.Footprint;if(!d||mpn!==p.mpn||supplier!==p.supplierId||!symbol||!footprint)throw Error("Catalog detail identity mismatch: "+p.key);return {...d,placement:hit};');
    verifiedSeedPlacement(d,p);
    devices.push(d);
  }
  const archive=()=>invoke(guard+'const f=await eda.sys_FileManager.getProjectFile(undefined,undefined,"epro2");if(!f)throw Error("No project backup");const a=new Uint8Array(await f.arrayBuffer());let s="";for(let i=0;i<a.length;i+=32768)s+=String.fromCharCode(...a.subarray(i,i+32768));return btoa(s);');
  const backup=await archive();
  fs.writeFileSync(prefix+'-backup.epro2',Buffer.from(backup,'base64'));
  const created=[];
  fs.writeFileSync(receipt,JSON.stringify({status:'requires-reconciliation',manifestFile,prefix,created},null,2));
  fs.writeFileSync(prefix+'-catalog.json',JSON.stringify(devices,null,2));
  let mutated=false;
  const rollback=async error=>{
    if(mutated){
      trackRollback(false);
      await invoke(guard+'const source='+JSON.stringify(before)+';if(!await eda.sys_FileManager.setDocumentSource(source))throw Error("Seed rollback source rejected");if(!await eda.sch_Document.save())throw Error("Seed rollback save failed");return true;');
      const restored=await source(),verification=verifyPersistedSource(before,restored,documentUuid);
      fs.writeFileSync(prefix+'-rollback.txt',restored);
      trackRollback(verification.pass);
      if(!verification.pass)throw Error(error.message+'; seed rollback mismatch: '+JSON.stringify(verification.findings));
      fs.writeFileSync(receipt,JSON.stringify({status:'rolled-back',manifestFile,prefix,created,error:error.message},null,2));
    }
    throw error;
  };
  try{
    for(let i=0;i<manifest.parts.length;i++){
      const p=manifest.parts[i];
      if(p.replaceId){
        const removed=await invoke(guard+'const id='+JSON.stringify(p.replaceId)+';const result=await eda.sch_PrimitiveComponent.delete(id);if(!result)throw Error("Seed replacement delete failed: "+id);return true;');
        if(removed!==true)throw Error('Seed replacement delete failed: '+p.key);
        mutated=true;
      }
      const device=verifiedSeedPlacement(devices[i],p);
      const c=await invoke(guard+'const p='+JSON.stringify(p)+';const device='+JSON.stringify(device)+';const c=await eda.sch_PrimitiveComponent.create(device,p.x,p.y,undefined,p.rotation,p.mirror===true,true,true);if(!c)throw Error("Device placement returned empty");const id=c.primitiveId||(c.getState_PrimitiveId&&c.getState_PrimitiveId());if(!id)throw Error("Missing created primitive ID");if(!await eda.sch_PrimitiveComponent.modify(id,{designator:p.key}))throw Error("Device designator update failed: "+p.key);const fresh=await eda.sch_PrimitiveComponent.get(id);const designator=fresh?.designator||(fresh?.getState_Designator&&fresh.getState_Designator());if(designator!==p.key)throw Error("Device designator readback mismatch: "+p.key+" != "+designator);return {primitiveId:id,designator};');
      mutated=true;
      if(!c.primitiveId)throw Error('Missing created primitive ID');
      created.push({key:p.key,part:p,component:c});
      fs.writeFileSync(prefix+'-created.json',JSON.stringify(created,null,2));
      fs.writeFileSync(receipt,JSON.stringify({status:'requires-reconciliation',manifestFile,prefix,created},null,2));
    }
    const saved=await invoke(guard+'return await eda.sch_Document.save();');
    if(saved!==true)throw Error('New devices not saved');
  await waitForSchematic(documentUuid,{afterSave:true});
    const after=await source();fs.writeFileSync(prefix+'-after.txt',after);
    const ids=new Set(created.map(c=>c.component.primitiveId));
    const replacementIds=new Set(manifest.parts.map(p=>p.replaceId).filter(Boolean));
    const expectedStable=withoutComponentRoots(before,replacementIds,
      replacementIds.size?JSON.parse(fs.readFileSync(path.join(outDir,'pin-owners.json'),'utf8')):{});
    const actualStable=withoutComponentRoots(after,ids);
    const unchanged=verifySeedContext(expectedStable,actualStable,documentUuid);
    let library;
    if(readRecords(after).some(r=>ids.has(r.atom.parentId)&&r.atom.key==='Footprint'&&r.atom.value===null)){
      const file=prefix+'-saved.epro2';
      fs.writeFileSync(file,Buffer.from(await archive(),'base64'));
      library=projectLibrary(file);
    }
    const bindings=auditSeededCatalogBindings(after,created,devices,library);
    const report={created,unchanged,bindings,createdAndSaved:unchanged.pass&&bindings.pass,deliveryVerified:false,requiresSourceLayout:true};
    fs.writeFileSync(prefix+'-report.json',JSON.stringify(report,null,2));
    console.log(JSON.stringify({reportFile:prefix+'-report.json',created:created.map(c=>({key:c.key,id:c.component.primitiveId})),unchanged:unchanged.pass,bindings:bindings.pass}));
    if(!unchanged.pass)throw Error('Existing source changed during device seeding');
    if(!bindings.pass)throw Error('Persisted catalog binding mismatch: '+JSON.stringify(bindings.findings));
    fs.writeFileSync(receipt,JSON.stringify({status:'created-and-saved',manifestFile,prefix,created,bindings},null,2));
    trackOutcome('persisted');
    return report;
  }catch(error){return rollback(error);}
}
