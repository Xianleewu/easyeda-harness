import test from 'node:test';import assert from 'node:assert/strict';import {auditSourceCatalogBindings} from './source_catalog_audit.mjs';
const L=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom);
const part=(id,ref,value='1uF')=>[L('COMPONENT',id,{partId:'catalog.1'}),L('ATTR',id+'d',{parentId:id,key:'Designator',value:ref}),
  L('ATTR',id+'s',{parentId:id,key:'Symbol',value:'symbol'}),L('ATTR',id+'v',{parentId:id,key:'Device',value:'device'}),
  L('ATTR',id+'p',{parentId:id,key:'Supplier Part',value:'supplier-id'}),L('ATTR',id+'n',{parentId:id,key:'Name',value}),L('ATTR',id+'x',{parentId:id,key:'Value',value})];
const src=items=>items.flat().join('|\n');
test('an added placement passes only as an exact catalog clone of one verified donor',()=>{
  const before=src([part('a','C1')]),candidate=src([part('a','C1'),part('b','C2')]);
  const result=auditSourceCatalogBindings(before,candidate);assert.equal(result.pass,true);assert.equal(result.rows.at(-1).donor,'C1');
});
test('catalog clone audit catches the value mismatch that creates supplier warnings',()=>{
  const before=src([part('a','C1')]),candidate=src([part('a','C1'),part('b','C2','1uF / 50V')]);
  const result=auditSourceCatalogBindings(before,candidate);assert.equal(result.pass,false);assert.equal(result.findings[0].kind,'added-catalog-clone-unproven');
});
test('an intentional functional-branch removal needs exact object evidence and a reason',()=>{
  const before=src([part('p','Q2')]),candidate=src([]);
  assert.equal(auditSourceCatalogBindings(before,candidate).pass,false);
  assert.equal(auditSourceCatalogBindings(before,candidate,{authorizedRemovals:[{id:'p',designator:'Q2',reason:'variant branch removed'}]}).pass,true);
});

test('a seeded catalog component with a null designator may receive its first stable reference',()=>{
  const before=[L('COMPONENT','p',{partId:'catalog.1'}),L('ATTR','sym',{parentId:'p',key:'Symbol',value:'sym'}),
    L('ATTR','dev',{parentId:'p',key:'Device',value:'dev'}),L('ATTR','des',{parentId:'p',key:'Designator',value:null})].join('|\n');
  const after=before.replace('"value":null','"value":"SW1"');
  const report=auditSourceCatalogBindings(before,after);
  assert.equal(report.pass,true,JSON.stringify(report.findings));
  assert.equal(report.rows[0].designator,'SW1');
  assert.equal(report.rows[0].disposition,'existing');
});
test('existing binding changes and removed fitted parts fail closed',()=>{
  const before=src([part('a','C1')]);
  assert.equal(auditSourceCatalogBindings(before,src([part('a','C1','2uF')])).pass,false);
  assert.equal(auditSourceCatalogBindings(before,src([])).findings[0].kind,'catalog-part-removed');
});
test('a catalog binding repair passes only with exact before/after values and verification source',()=>{
  const before=src([part('a','C1')]);
  const candidate=before.replace('"key":"Device","value":"device"','"key":"Device","value":"device-fixed"');
  const repairs={C1:{verified:true,source:'catalog readback',changes:{Device:{before:'device',current:'device-fixed'}}}};
  const ok=auditSourceCatalogBindings(before,candidate,{bindingRepairs:repairs});
  assert.equal(ok.pass,true);assert.equal(ok.rows[0].disposition,'verified-binding-repair');
  assert.equal(auditSourceCatalogBindings(before,candidate,{bindingRepairs:{C1:{...repairs.C1,source:''}}}).pass,false);
  assert.equal(auditSourceCatalogBindings(before,candidate,{bindingRepairs:{C1:{...repairs.C1,changes:{Device:{before:'other',current:'device-fixed'}}}}}).pass,false);
});

test('online component UUID is explicit even with an empty hidden companion field',()=>{
 const value='abcdef1234567890';
 const raw=part('a','C1');
 raw[0]=lineWith(value);
 function lineWith(uuid){return L('COMPONENT','a',{partId:'catalog.1',attrs:{DeviceName:JSON.stringify({name:'catalog',uuid})}})}
 const explicit=src(raw).replace('"value":"device"',JSON.stringify({value}).slice(1,-1));
 const blank=src(raw).replace('"value":"device"','"value":""');
 assert.ok(auditSourceCatalogBindings(explicit,blank).pass);
 assert.ok(!auditSourceCatalogBindings(blank,blank.replace(value,'abcdef1234567891')).pass);
 assert.ok(!auditSourceCatalogBindings(explicit,blank.replace('"value":""','"value":"","valueVisible":true')).pass);
 assert.ok(!auditSourceCatalogBindings(explicit,blank.replace(value,'')).pass);
});

test('a new variant requires an explicit reference, unchanged footprint and exhaustive verified bindings',()=>{
  const make=(id,ref,fp='package')=>[...part(id,ref),...['Footprint','Manufacturer Part'].map((key,i)=>
    L('ATTR',id+i,{parentId:id,key,value:i?'series':fp}))];
  const before=src([make('a','C1')]);
  const after=fp=>src([before,src([make('b','C2',fp)]).replace('supplier-id','other').replace('"device"','"next"')]);
  const repair={verified:true,donorId:'a',source:'catalog',changes:{Device:{before:'device',current:'next'},'Supplier Part':{before:'supplier-id',current:'other'}}};
  const ok=(changes,fp)=>auditSourceCatalogBindings(before,after(fp),{bindingRepairs:{C2:{...repair,...changes}}}).pass;
  assert.equal(ok({}),true);
  for(const changes of [{donorId:'x'},{verified:false},{changes:{}},{source:''}])assert.equal(ok(changes),false);
  assert.equal(ok({changes:{...repair.changes,Footprint:{before:'package',current:'larger'}}},'larger'),false);
});
