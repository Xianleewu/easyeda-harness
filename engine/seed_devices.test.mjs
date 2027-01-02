import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {auditSeededCatalogBindings,seedDevices,verifySeedReconciliationState,verifiedSeedPlacement} from './seed_devices.mjs';

const L=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom);
test('a previous seed receipt blocks a repeat before any bridge operation',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'seed-receipt-'));
  try{
    const manifest={documentUuid:'test-document',parts:[{key:'part'}]};
    const filename=path.join(dir,'manifest.json');fs.writeFileSync(filename,JSON.stringify(manifest));
    const digest=crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
    fs.writeFileSync(path.join(dir,'seed-request-'+digest+'.json'),JSON.stringify({status:'created-and-saved'}));
    await assert.rejects(seedDevices(filename,'test-document',dir),/already attempted/);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('catalog seeding assigns and verifies the manifest designator before reporting success',()=>{
  const source=fs.readFileSync(new URL('./seed_devices.mjs',import.meta.url),'utf8');
  assert.match(source,/getByLcscIds/);
  assert.match(source,/lib_Device\.get\(hit\.uuid,hit\.libraryUuid\)/);
  assert.match(source,/verifiedSeedPlacement\(devices\[i\],p\)/);
  assert.match(source,/sch_PrimitiveComponent\.create\(device,/);
  assert.match(source,/sch_PrimitiveComponent\.modify\(id,\{designator:p\.key\}\)/);
  assert.match(source,/Device designator readback mismatch/);
  assert.match(source,/Persisted catalog binding mismatch/);
  assert.match(source,/setDocumentSource\(source\)/);
});

test('seed placement preserves complete verified search metadata and rejects reduced or mismatched records',()=>{
  const part={key:'P1',deviceUuid:'device',libraryUuid:'library',mpn:'manufacturer-code',supplierId:'supplier-code'};
  const placement={uuid:'device',libraryUuid:'library',name:'part-name',manufacturerId:'manufacturer-code',supplierId:'supplier-code',
    symbol:{uuid:'symbol'},footprint:{uuid:'footprint'},otherProperty:{'Supplier Part':'supplier-code',Value:'rated-value'}};
  assert.deepEqual(verifiedSeedPlacement({placement},part),placement);
  for(const bad of [{}, {...placement,otherProperty:undefined},{...placement,supplierId:'wrong'},{...placement,footprint:undefined}])
    assert.throws(()=>verifiedSeedPlacement({placement:bad},part),/Complete verified/);
});

test('catalog binding audit rejects the reduced-locator attribute corruption',()=>{
  const source=[
    L('DOCHEAD','doc',{docType:'SCH_PAGE',uuid:'doc'}),L('COMPONENT','c1',{}),
    L('ATTR','a1',{parentId:'c1',key:'Designator',value:'X1'}),
    L('ATTR','a2',{parentId:'c1',key:'Supplier Part',value:'sample-mpn.invalid'}),
    L('ATTR','a3',{parentId:'c1',key:'Manufacturer Part',value:'sample-mpn'}),
    L('ATTR','a4',{parentId:'c1',key:'Value',value:''}),
    L('ATTR','a5',{parentId:'c1',key:'Symbol',value:'symbol'}),
    L('ATTR','a6',{parentId:'c1',key:'Device',value:'device'}),
    L('ATTR','a7',{parentId:'c1',key:'Footprint',value:null}),
  ].join('\n');
  const created=[{key:'X1',part:{supplierId:'C0000',mpn:'sample-mpn'},component:{primitiveId:'c1'}}];
  const resolved=[{property:{otherProperty:{Value:'sample-value'}}}];
  const result=auditSeededCatalogBindings(source,created,resolved);
  assert.equal(result.pass,false);
  assert.deepEqual(result.findings.map(f=>f.field),['supplierPart','value','footprint']);
});

test('catalog binding audit accepts a complete persisted device binding',()=>{
  const source=[
    L('DOCHEAD','doc',{docType:'SCH_PAGE',uuid:'doc'}),L('COMPONENT','c1',{}),
    ...Object.entries({Designator:'X1','Supplier Part':'C0000','Manufacturer Part':'sample-mpn',Value:'sample-value',Symbol:'symbol',Device:'device',Footprint:'footprint'})
      .map(([key,value],i)=>L('ATTR','a'+i,{parentId:'c1',key,value})),
  ].join('\n');
  const created=[{key:'X1',part:{supplierId:'C0000',mpn:'sample-mpn'},component:{primitiveId:'c1'}}];
  const resolved=[{property:{otherProperty:{Value:'sample-value'}}}];
  assert.equal(auditSeededCatalogBindings(source,created,resolved).pass,true);
});

test('seed reconciliation permits only an auto-assigned hidden Unique ID on its created component',()=>{
  const base=[L('DOCHEAD','doc',{docType:'SCH_PAGE',uuid:'doc'}),L('COMPONENT','c1',{}),
    L('ATTR','u1',{parentId:'c1',key:'Unique ID',value:'',valueVisible:false,keyVisible:false}),
    L('ATTR','v1',{parentId:'c1',key:'Value',value:''})];
  const reloaded=[...base.slice(0,2),L('ATTR','u1',{parentId:'c1',key:'Unique ID',value:'abc12',valueVisible:false,keyVisible:false}),base[3]];
  assert.equal(verifySeedReconciliationState(base.join('\n'),reloaded.join('\n'),'doc',['c1']).pass,true);
  assert.equal(verifySeedReconciliationState(base.join('\n'),reloaded.join('\n'),'doc',[]).pass,false);
  const changedValue=[...reloaded.slice(0,3),L('ATTR','v1',{parentId:'c1',key:'Value',value:'sample-value'})];
  assert.equal(verifySeedReconciliationState(base.join('\n'),changedValue.join('\n'),'doc',['c1']).pass,false);
});

test('current device search returns catalog IDs in otherProperty only',()=>{
  const part={key:'P1',deviceUuid:'device',libraryUuid:'lib',mpn:'code',supplierId:'id'};
  const placement={uuid:'device',libraryUuid:'lib',name:'part',symbol:{uuid:'s'},footprint:{uuid:'f'},
    otherProperty:{'Supplier Part':'id','Manufacturer Part':'code'}};
  const hit=verifiedSeedPlacement({placement},part);
  assert.equal(hit.manufacturerId,part.mpn);
  assert.equal(hit.supplierId,part.supplierId);
  for(const bad of [{manufacturerId:'other'},{property:{supplierId:'other'}},{supplierId:'other'}])
    assert.throws(()=>verifiedSeedPlacement({placement:{...placement,...bad}},part),/Complete verified/);
  assert.throws(()=>verifiedSeedPlacement({placement,association:{footprintUuid:'different'}},part),/Complete verified/);
});

import {inheritedFootprint} from './seed_library.mjs';
test('only proven project device inheritance can resolve a null footprint',()=>{
 const c={association:{symbolUuid:'sym',footprintUuid:'fp'}};
 const p={deviceUuid:'dev',mpn:'model',supplierId:'code',libraryUuid:'lib'};
 const attrs=new Map(Object.entries({Device:'d',Symbol:'s',Footprint:null}));
 const docs=new Map([
  ['d',{type:'DEVICE',meta:{source:'dev|lib',attributes:{Symbol:'s',Footprint:'f','Supplier Part':'code','Manufacturer Part':'model'}}}],
  ['s',{type:'SYMBOL',meta:{source:'sym|lib'}}],
  ['f',{type:'FOOTPRINT',meta:{source:'fp|lib'},pads:['1']}]
 ]);
 assert.equal(inheritedFootprint(docs,attrs,c,p),'f');
 for(const key of ['Device','Symbol','Footprint']){
  const other=new Map(attrs);other.delete(key);
  assert.equal(inheritedFootprint(docs,other,c,p),undefined);
 }
 assert.equal(inheritedFootprint(docs,attrs,c,{...p,mpn:'other'}),undefined);
 docs.get('f').pads=[];
 assert.equal(inheritedFootprint(docs,attrs,c,p),undefined);
});

test('catalog guard rejects a different project containing a cloned page',async()=>{
  const {seedGuard}=await import('./seed_devices.mjs');
  assert.throws(()=>seedGuard('page',''),/project/);
  const run=new (async()=>{}).constructor('eda',seedGuard('page','destination')+'return true;');
  const check=parentProjectUuid=>run({dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:'page',documentType:1,parentProjectUuid})}});
  await assert.rejects(check('original'),/document changed/);
  assert.equal(await check('destination'),true);
});

test('mirroring a schematic seed requires an explicit boolean',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mirror-'));
 try{
  const part={key:'A1',deviceUuid:'a',libraryUuid:'b',mpn:'A',supplierId:'1',x:0,y:0,rotation:0,mirror:'false'};
  const file=path.join(dir,'manifest.json');
  fs.writeFileSync(file,JSON.stringify({documentUuid:'test-document',parts:[part]}));
  await assert.rejects(seedDevices(file,'test-document',dir),/Invalid seed mirror/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

import {withoutComponentRoots} from './seed_devices.mjs';
test('only measured pin marks belong to a replaced component',()=>{
 const input=['a-e1','a-e2','b-e1'].map((parentId,i)=>JSON.stringify({type:'ATTR',id:String(i)})+'||'+JSON.stringify({parentId,key:'NO_CONNECT'})+'|').join('\n');
 const result=withoutComponentRoots(input,new Set(['a']),{'a-e1':'a','b-e1':'b'});
 assert.doesNotMatch(result,/a-e1/);assert.match(result,/a-e2/);assert.match(result,/b-e1/);
});

import {currentLibraryRecords} from './seed_library.mjs';
import {verifySeedContext} from './seed_devices.mjs';
test('project library drops deleted pads and preserves current copper',()=>{
 const entries=['{"type":"PAD","id":"a"}||{"num":"1"}|','{"type":"PAD","id":"a"}|||','{"type":"PAD","id":"b"}||{"num":"2"}|'];
 assert.deepEqual(currentLibraryRecords(entries.join('\n')).map(r=>r.atom.num),['2']);
});
test('native branch splits must preserve exact group, style and multiplicity',()=>{
 const line=(id,x,y,g='g')=>JSON.stringify({type:'LINE',id})+'||'+JSON.stringify({lineGroup:g,startX:x,endX:y,startY:2,endY:2})+'|';
 const doc='{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"x"}|\n';
 const verify=t=>verifySeedContext(doc+line('a',0,10),doc+line('a',0,5)+'\n'+t,'x').pass;
 assert.ok(verify(line('b',10,5)));
 assert.ok(!verify(line('b',4,10)));assert.ok(!verify(line('b',6,10)));assert.ok(!verify(line('b',5,10,'other')));
});
