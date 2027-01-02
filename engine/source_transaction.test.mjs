import test from 'node:test';
import assert from 'node:assert/strict';
import { compileSourcePlan, readRecords, checkSourceIdentity, verifyPersistedSource, planRollbackResidueCleanup, auditRepairScope, stableSourceContent, planSourceReplacement } from './source_transaction.mjs';
const line = (type, id, atom) => JSON.stringify({type, ...(id ? {id} : {})}) + '||' + JSON.stringify(atom);
const header = line('DOCHEAD', null, {docType:'SCH_PAGE',uuid:'test-document',version:1});
test('text import can omit false strikeout without losing true or changing the caption',()=>{
  const page=atom=>[header,line('TEXT','caption',{value:'Title',...atom})].join('|\n')+'|';
  const check=atom=>verifyPersistedSource(page({strikeout:false}),page(atom),'test-document').pass;
  assert.equal(check({}),true);
  assert.equal(check({strikeout:true}),false);
  assert.equal(check({value:'Other'}),false);
});
const source = [header,
  line('COMPONENT','part',{x:10,y:20}),
  line('ATTR','binding',{parentId:'part',key:'Footprint',value:'original-binding'}),
  line('WIRE','wire',{}),
  line('LINE','segment',{lineGroup:'wire',startX:0,startY:0,endX:10,endY:0}),
  line('ATTR','label',{parentId:'wire',key:'NET',value:'signal'})].join('|\n');

test('source plans remove wire descendants and reject edits of removed children', () => {
  const result = compileSourcePlan(source, {drop:new Set(['wire'])});
  assert.deepEqual(result.removed, ['wire','segment','label']);
  assert.equal(readRecords(result.source).length, 3);
  assert.equal(result.source.endsWith('|'), false);
  assert.throws(() => compileSourcePlan(source, {drop:new Set(['wire']),edit:new Map([['label',{}]])}), /removed/);
});
test('complete candidate source compiles to an exact transactional replacement plan',()=>{
  const candidate=[header,line('COMPONENT','part',{x:30,y:40}),line('ATTR','binding',{parentId:'part',key:'Footprint',value:'original-binding'}),line('WIRE','new-wire',{})].join('|\n');
  const plan=planSourceReplacement(readRecords(source),candidate);
  const compiled=compileSourcePlan(source,plan);
  assert.deepEqual(readRecords(compiled.source).map(r=>({head:r.head,atom:r.atom})),readRecords(candidate).map(r=>({head:r.head,atom:r.atom})));
});
test('source plans reject missing targets, duplicate IDs, orphan additions and malformed lines', () => {
  assert.throws(() => compileSourcePlan(source, {edit:new Map([['absent',{}]])}), /Unknown/);
  assert.throws(() => compileSourcePlan(source, {add:[{head:{type:'WIRE',id:'wire'},atom:{}}]}), /new primitive/);
  assert.throws(() => compileSourcePlan(source, {add:[{head:{type:'ATTR',id:'new'},atom:{parentId:'absent'}}]}), /Orphan/);
  assert.throws(() => readRecords(source+'\ncorrupt'), /Malformed/);
  assert.throws(() => readRecords(source+'\n'+line('WIRE','wire',{})), /Duplicate/);
});
test('source compilation rejects creating or hiding nonempty NET attributes before any live write',()=>{
  const hidden={parentId:'wire',key:'NET',value:'signal',valueVisible:false};
  assert.throws(()=>compileSourcePlan(source,{drop:new Set(['label']),add:[{head:{type:'ATTR',id:'new-label'},atom:hidden}]}),/Hidden NET/);
  assert.throws(()=>compileSourcePlan(source,{edit:new Map([['label',hidden]])}),/Hidden NET/);
  assert.doesNotThrow(()=>compileSourcePlan(source,{edit:new Map([['label',{...hidden,value:'',valueVisible:false}]])}));
  assert.doesNotThrow(()=>compileSourcePlan(source,{edit:new Map([['label',{...hidden,valueVisible:true}]])}));
});

test('ordinary source plans cannot move or edit the sheet/title block', () => {
  const types={part:'sheet'};
  assert.throws(()=>compileSourcePlan(source,{edit:new Map([['part',{x:0,y:0}]])},{componentTypes:types}),/write-protected/);
  assert.throws(()=>compileSourcePlan(source,{drop:new Set(['part'])},{componentTypes:types}),/write-protected/);
  assert.doesNotThrow(()=>compileSourcePlan(source,{edit:new Map([['part',{x:0,y:0}]])},{componentTypes:types,allowSheetEdit:true}));
});
test('new attribute overrides cannot duplicate an existing or newly added parent/key', () => {
  const add = [{head:{type:'ATTR',id:'second-binding'},atom:{parentId:'part',key:'Footprint',value:'other'}}];
  assert.throws(() => compileSourcePlan(source,{add}), /Duplicate attribute/);
  assert.doesNotThrow(() => compileSourcePlan(source,{drop:new Set(['binding']),add}));
  const nc = source+'|\n'+line('ATTR','state',{parentId:'virtual-pin',key:'NO_CONNECT',value:'no'});
  const options = {pinOwners:{'virtual-pin':'part'}};
  assert.throws(() => compileSourcePlan(nc,{add:[{head:{type:'ATTR',id:'new-state'},atom:{parentId:'virtual-pin',key:'NO_CONNECT',value:'yes'}}]},options), /Duplicate attribute/);
  assert.doesNotThrow(() => compileSourcePlan(nc,{edit:new Map([['state',{parentId:'virtual-pin',key:'NO_CONNECT',value:'yes'}]])},options));
  assert.throws(() => compileSourcePlan(source,{add:[...add,{...add[0],head:{type:'ATTR',id:'third-binding'}}],drop:new Set(['binding'])}), /Duplicate attribute/);
});
test('persistent verification catches lost edits and changed footprint bindings', () => {
  const candidate = compileSourcePlan(source, {edit:new Map([['part',{x:30,y:40}]])}).source;
  assert.deepEqual(verifyPersistedSource(candidate, source, 'test-document').findings, [{id:'part',kind:'changed'}]);
  const wrong = candidate.replace('original-binding','wrong-binding');
  assert.deepEqual(verifyPersistedSource(candidate, wrong, 'test-document').findings, [{id:'binding',kind:'changed'}]);
  assert.equal(verifyPersistedSource(candidate, candidate.replace('"version":1','"version":2'), 'test-document').pass, true);
});
test('persistent verification requires intended document and all additions to survive', () => {
  assert.throws(() => checkSourceIdentity(source,'other-document'), /identity/);
  const candidate = compileSourcePlan(source, {add:[{head:{type:'TEXT',id:'annotation'},atom:{text:'Note',x:1,y:2}}]}).source;
  assert.deepEqual(verifyPersistedSource(candidate, source, 'test-document').findings, [{id:'annotation',kind:'missing'}]);
});
test('pin overrides use verified ownership and disappear with their component', () => {
  const withPin = source + '|\n' + line('ATTR','pin-state',{parentId:'virtual-pin',key:'NO_CONNECT',value:'yes'});
  const options = {pinOwners:{'virtual-pin':'part'}};
  assert.throws(() => compileSourcePlan(withPin, {}), /Orphan/);
  assert.equal(compileSourcePlan(withPin, {}, options).removed.length, 0);
  assert.deepEqual(compileSourcePlan(withPin, {drop:new Set(['part'])}, options).removed, ['part','binding','pin-state']);
});
test('one transaction can add a component and state on its virtual symbol pin', () => {
  const plan={
    add:[
      {head:{type:'COMPONENT',id:'new-part'},atom:{partId:'GENERIC.1',x:30,y:40}},
      {head:{type:'ATTR',id:'new-state'},atom:{parentId:'new-virtual-pin',key:'NO_CONNECT',value:'yes'}},
    ],
    pinOwners:{'new-virtual-pin':'new-part'},
  };
  assert.match(compileSourcePlan(source,plan).source,/new-virtual-pin/);
  assert.throws(()=>compileSourcePlan(source,{...plan,pinOwners:{'new-virtual-pin':'absent'}}),/Orphan/);
});
test('live transaction mode rejects primitive IDs the EasyEDA runtime cannot instantiate', () => {
  assert.throws(()=>compileSourcePlan(source,{add:[{head:{type:'COMPONENT',id:'not-hex'},atom:{x:1,y:2}}]},{strictPrimitiveIds:true}),/16-digit hexadecimal/);
  assert.doesNotThrow(()=>compileSourcePlan(source,{add:[{head:{type:'COMPONENT',id:'abcdef0123456789'},atom:{x:1,y:2}}]},{strictPrimitiveIds:true}));
});
test('incremental repair cannot touch records outside the declared module', () => {
  const candidate=compileSourcePlan(source,{edit:new Map([['part',{x:30,y:40}]])}).source;
  const result=auditRepairScope(source,candidate,['part']);
  assert.equal(result.outsideUnchanged,true);
  assert.equal(result.deliveryVerified,false);
  assert.equal(readRecords(result.scopedSource).length,2);
  assert.throws(()=>auditRepairScope(source,candidate,['wire']),/outside/);
  assert.equal(readRecords(auditRepairScope(source,source,['wire']).scopedSource).length,3);
});
test('write guard ignores regenerated source header fields but preserves edits and identity', () => {
  assert.equal(stableSourceContent(source),stableSourceContent(source.replace('"version":1','"version":2,"client":"read-session","updateTime":100')));
  assert.notEqual(stableSourceContent(source),stableSourceContent(source.replace('"x":10','"x":11')));
  assert.notEqual(stableSourceContent(source),stableSourceContent(source.replace('test-document','wrong-document')));
  assert.notEqual(stableSourceContent(source),stableSourceContent(source.replace('original-binding','changed-binding')));
});
test('readback tolerates measured importer defaults but rejects visible labels and binding changes', () => {
  const normalized=source.replace('"x":10','"x":10.00000000000002')+'|\n'+line('ATTR','cache',{parentId:'wire',key:'Relevance',value:'[]'});
  assert.equal(verifyPersistedSource(source,normalized,'test-document').pass,true);
  const hidden=source.replace('"key":"NET"','"valueVisible":false,"key":"NET"');
  assert.equal(verifyPersistedSource(hidden,hidden.replace('"valueVisible":false','"valueVisible":true'),'test-document').pass,false);
  assert.equal(verifyPersistedSource(source,source.replace('original-binding','replacement'),'test-document').pass,false);
});
test('readback ignores importer materialized style on hidden bindings', () => {
  const before=source.replace('"key":"Footprint","value":"original-binding"','"key":"Symbol","value":"sym","rotation":null,"fontWeight":null,"italic":null,"underline":null,"valueVisible":null,"keyVisible":null');
  const after=before.replace('"rotation":null,"fontWeight":null,"italic":null,"underline":null','"rotation":0,"fontWeight":false,"italic":false,"underline":false');
  assert.equal(verifyPersistedSource(before,after,'test-document').pass,true);
  assert.equal(verifyPersistedSource(before,after.replace('"value":"sym"','"value":"other"'),'test-document').pass,false);
});
test('readback treats absent and explicit false visibility as the same hidden binding', () => {
  const before=source.replace('"key":"Footprint"','"keyVisible":false,"valueVisible":false,"key":"Footprint"');
  const after=before.replace('"keyVisible":false,"valueVisible":false,','');
  assert.equal(verifyPersistedSource(before,after,'test-document').pass,true);
});
test('derived pin number annotation coordinates do not hide changed pin numbering', () => {
  const pin=source+'|\n'+line('ATTR','pin-text',{parentId:'virtual-pin',key:'Pin Number',value:'1',x:2,y:3});
  assert.equal(verifyPersistedSource(pin,pin.replace('"x":2,"y":3','"x":20,"y":30'),'test-document').pass,true);
  assert.equal(verifyPersistedSource(pin,pin.replace('"value":"1"','"value":"2"'),'test-document').pass,false);
});
test('readback ignores importer geometry for an empty unnamed-wire NET placeholder', () => {
  const before=source+'|\n'+line('ATTR','empty-net',{parentId:'wire',key:'NET',value:'',valueVisible:false,x:null,y:null});
  const after=source+'|\n'+line('ATTR','empty-net',{parentId:'wire',key:'NET',value:'',valueVisible:true,x:25,y:30,zIndex:9});
  assert.equal(verifyPersistedSource(before,after,'test-document').pass,true);
});

test('rollback residue cleanup accepts only hidden importer-added 3D cache attributes',()=>{
  const residue=source+'|\n'+line('ATTR','model-cache',{parentId:'part',key:'3D Model',value:'resolved-model',valueVisible:null,keyVisible:null});
  const plan=planRollbackResidueCleanup(source,residue,'test-document');
  assert.equal(plan.pass,true);assert.deepEqual([...plan.drop],['model-cache']);
  assert.equal(verifyPersistedSource(source,compileSourcePlan(residue,plan).source,'test-document').pass,true);
  const visible=residue.replace('"valueVisible":null','"valueVisible":true');
  assert.equal(planRollbackResidueCleanup(source,visible,'test-document').pass,false);
  const electrical=source+'|\n'+line('ATTR','extra-binding',{parentId:'part',key:'Device',value:'other'});
  assert.equal(planRollbackResidueCleanup(source,electrical,'test-document').pass,false);
});
test('only a resistance with a resistor designator tolerates omitted inactive switch state',()=>{
 const raw=[header,line('COMPONENT','a',{attrs:{isSwitchClose:false}}),line('ATTR','ref',{key:'Designator',value:'R1',parentId:'a'}),line('ATTR','val',{key:'Value',value:'1kΩ',parentId:'a'})].join('|\n');
 const check=s=>verifyPersistedSource(s,s.replace('"isSwitchClose":false',''),'test-document').pass;
 assert.equal(check(raw),true);
 assert.equal(check(raw.replace('R1','SW1')),false);
 assert.equal(check(raw.replace('1kΩ','switch')),false);
 assert.equal(verifyPersistedSource(raw,raw.replace('false','true'),'test-document').pass,false);
});

test('empty hidden binding on reload resolves only from the unchanged matching parent',()=>{
  const uuid='123456789abcdeff';
  const page=(value,cache=uuid,visible=false)=>[header,line('COMPONENT','a',{attrs:{DeviceName:JSON.stringify({uuid:cache,name:'entry'})}}),
    line('ATTR','b',{key:'Device',parentId:'a',value,valueVisible:visible})].join('|\n')+'|';
  assert.equal(verifyPersistedSource(page(uuid),page(''),'test-document').pass,true);
  assert.equal(verifyPersistedSource(page(uuid),page('','023456789abcdeff'),'test-document').pass,false);
  assert.equal(verifyPersistedSource(page('wrong'),page(''),'test-document').pass,false);
  assert.equal(verifyPersistedSource(page(uuid,uuid,true),page('',uuid,true),'test-document').pass,false);
});

test('online save relocates a unique hidden device UUID only to a blank cache',()=>{
  const uuid='123456789abcdeff';
  const page=(value,DeviceName=null,visible=false)=>[header,line('COMPONENT','a',{attrs:{DeviceName}}),
    line('ATTR','b',{key:'Device',parentId:'a',value,valueVisible:visible})].join('|\n')+'|';
  const cache=JSON.stringify({name:'',uuid,source:''});
  const matches=(v,visible=false)=>verifyPersistedSource(page(uuid,null,visible),page('',v,visible),'test-document').pass;
  assert.ok(matches(cache));
  assert.ok(!matches(cache.replace('1234','9999')));
  assert.ok(!matches(cache.replace('""','"new"')));
  assert.ok(!matches(cache,true));
});

test('inactive switch default is conditional on a verified BOM-excluded UUID transfer',()=>{
 const uuid='123456789abcdeff';
 const page=(saved,flag,bom)=>[header,line('COMPONENT','a',{attrs:{
  DeviceName:saved?JSON.stringify({name:'',uuid,source:''}):null,isSwitchClose:flag}}),
  ...[['Device',saved?'':uuid],['Add into BOM',bom],['Supplier Part',''],['Convert to PCB','yes']].map(([key,value],i)=>line('ATTR','p'+i,{key,value,parentId:'a'}))].join('|\n')+'|';
 const matches=(a,b,bom='no')=>verifyPersistedSource(page(false,a,bom),page(true,b,bom),'test-document').pass;
 assert.ok(matches(false,undefined));assert.ok(matches(undefined,false));
 assert.ok(!matches(false,undefined,'yes'));assert.ok(!matches(true,undefined));
});
test('hidden long UUID and inactive diode cache require unchanged identity and type',()=>{
 const uid='0123456789abcdef'.repeat(2);
 const doc=(value,on,pack='SOD-323')=>[header,
  line('COMPONENT','a',{attrs:{DeviceName:JSON.stringify({name:'part',uuid:uid}),isSwitchClose:on}}),
  line('ATTR','type',{key:'Description',value:'Diode Configuration: Single',parentId:'a'}),
  line('ATTR','package',{key:'Supplier Footprint',value:pack,parentId:'a'}),
  line('ATTR','dev',{parentId:'a',key:'Device',value})].join('|\n');
 const check=(a,b)=>verifyPersistedSource(a,b,'test-document').pass;
 assert.equal(check(doc(uid,false),doc('',undefined)),true);
 assert.equal(check(doc(uid,false),doc('',true)),false);
 assert.equal(check(doc('bad',false),doc('',false)),false);
 assert.equal(check(doc(uid,false,'other'),doc('',undefined,'other')),false);
});
