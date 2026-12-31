import test from 'node:test';
import assert from 'node:assert/strict';
import {planPassiveSubstitution,restorePassiveBinding} from './source_passive_substitution.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {auditSourceCatalogBindings} from './source_catalog_audit.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';

function fixture(){
  const records=[],model={components:[],wires:[],netflags:[],texts:[],rectangles:[],_requireRenderedText:true};
  const add=(type,id,atom)=>records.push({head:{type,id,ticket:records.length},atom});
  function component(id,x,literal){
    const part=id+'.1',attrs=[],pins=[-10,10].map((dx,i)=>({num:String(i+1),name:String(i+1),type:'IN',x:x+dx,y:50,
      len:5,rot:i?0:180,pinLabelsVerified:true,labels:[]}));
    add('COMPONENT',id,{partId:part,x,y:-50,attrs:{DeviceName:JSON.stringify({name:id,uuid:id})}});
    for(const [key,value]of Object.entries({'Unique ID':'u'+id,'Supplier Part':'s'+id,'Manufacturer Part':id,
      Designator:id,Footprint:'shared',Symbol:'symbol'+id,Device:id,Value:literal,Specification:literal})){
      const show=['Designator','Specification'].includes(key);
      const y=key==='Designator'?70:60,width=literal.length*4;
      const align=id==='W1'?'CENTER_MIDDLE':'LEFT_MIDDLE',left=x-(id==='W1'?width/2:0);
      const a={key,value,parentId:id,valueVisible:show,x,y:-y,align};
      add('ATTR',id+key,a);
      attrs.push({...a,y,bbox:show?{minX:left,maxX:left+width,minY:y-4,maxY:y+4}:null});
    }
    model.components.push({id,designator:id,x,y:50,rotation:0,bbox:{minX:x-5,maxX:x+5,minY:47,maxY:53},attrs,pins});
  }
  component('W1',50,'a');component('W2',150,'bcde');
  const opts={model,cell:{id:'region',members:['W1']},ref:'W1',donor:'W2',source:'measured donor'};
  const src=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  return {records,opts,src};
}
test('passive substitution preserves instance and geometry while using the measured new caption width',()=>{
  const {records,opts,src}=fixture();
  const plan=planPassiveSubstitution(records,opts),s=compileSourcePlan(src,plan).source;
  assert.ok(plan.validate(s).pass&&!plan.validate(src).pass);
  assert.ok(auditSourceCatalogBindings(src,s,{bindingRepairs:plan.catalogBindingRepairs}).pass);
  assert.ok(!auditSourceCatalogBindings(src,s).pass);
  const predict=candidate=>predictSourceCandidate(candidate,{baselineSource:src,baselineGeometry:opts.model,
    baselineNets:{W1:{1:'',2:''},W2:{1:'',2:''}}});
  const part=predict(s).model.components[0],attr=k=>part.attrs.find(a=>a.key===k);
  assert.equal(attr('Unique ID').value,'uW1');
  assert.equal(attr('Device').value,'W2');
  assert.deepEqual(attr('Specification').bbox,{minX:42,maxX:58,minY:56,maxY:64});
  for(const changed of [s.replace('"value":"sW2"','"value":"other"'),
    s.replace('"key":"Specification"','"key":"Specification","fontSize":19')])
    assert.throws(()=>predict(changed),/VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN/);
});
test('cross-page substitution checks measured caption, package, full netlist identity and local pins',()=>{
  const {records,opts}=fixture();
  const donor=opts.model.components.pop(),remoteRecords=records.splice(records.findIndex(r=>r.head.id===donor.id));
  const src=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  remoteRecords[0].atom.attrs.FootprintName=JSON.stringify({name:'small',uuid:'other'});
  remoteRecords.find(r=>r.atom.key==='Footprint').atom.value='other';
  donor.attrs.find(a=>a.key==='Footprint').value='other';
  const props=Object.fromEntries(donor.attrs.map(a=>[a.key,a.value]));
  opts.remote={records:remoteRecords,model:{components:[donor],_requireRenderedText:true},projectId:'p',
    netlist:{projectId:'p',components:{uW2:{props}}},
    footprintEvidence:[{verified:true,footprintUuid:'other',resolvedLibraryUuid:'p'}]};
  const plan=planPassiveSubstitution(records,opts),s=compileSourcePlan(src,plan).source;
  assert.ok(auditSourceCatalogBindings(src,s,{bindingRepairs:plan.catalogBindingRepairs}).pass);
  const predict=()=>predictSourceCandidate(s,{baselineSource:src,baselineGeometry:opts.model,
    baselineNets:{W1:{1:'',2:''}},remoteParts:{W2:props},remoteDonors:{W1:plan.catalogBindingRepairs.W1.remoteDonor}});
  const part=predict().model.components[0],attr=k=>part.attrs.find(a=>a.key===k);
  assert.equal(attr('Footprint').value,'other');
  assert.deepEqual(attr('Specification').bbox,{minX:42,maxX:58,minY:56,maxY:64});
  props.Value='changed';
  assert.throws(predict,/identity/);
  assert.throws(()=>planPassiveSubstitution(records,opts),/Unverified/);
  props.Value='bcde';
  donor.pins[1].x++;
  assert.throws(predict,/geometry/);
  assert.throws(()=>planPassiveSubstitution(records,opts),/geometry/);
  donor.pins[1].x--;
  opts.remote.footprintEvidence[0].verified=false;
  assert.throws(()=>planPassiveSubstitution(records,opts),/Unverified/);
});
test('passive substitution rejects incompatible numbered pins and stale identities',()=>{
  const {records,opts}=fixture();
  const donor=opts.model.components[1];
  donor.pins[0].x++;
  assert.throws(()=>planPassiveSubstitution(records,opts),/geometry/);
  donor.pins[0].x--;
  donor.attrs.find(a=>a.key==='Supplier Part').value='other';
  assert.throws(()=>planPassiveSubstitution(records,opts),/Stale W2 Supplier Part/);
});
test('hidden binding recovery only restores a verified catalog match and refuses visible residue',()=>{
  const {records,opts}=fixture();
  const head={head:{type:'DOCHEAD'},atom:{uuid:'page',docType:'SCH_PAGE'}};
  const a=opts.model.components[0],b=opts.model.components[1];
  const component=records.find(r=>r.head.id===a.id);
  component.atom.attrs.isSwitchClose=false;
  const replacement=planPassiveSubstitution(records,opts);
  for(const r of records)if(replacement.edit.has(r.head.id))r.atom=replacement.edit.get(r.head.id);
  const text=()=>[head,...records].map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  opts.expectedSource=text();
  delete component.atom.attrs.isSwitchClose;
  for(const r of records)if(r.atom.parentId===a.id){
    a.attrs.find(t=>t.key===r.atom.key).value=r.atom.value;
    if(['Footprint','Device'].includes(r.atom.key))r.atom.value='';
  }
  const field={key:'Supplier',value:'vendor'};
  for(const part of [a,b])part.attrs.push(field);
  const extra={head:{id:'cache',type:'ATTR'},atom:{parentId:a.id,...field}};
  records.push(extra);
  const restore=()=>restorePassiveBinding([head,...records],opts);
  const plan=restore();
  assert.ok(plan.validate(compileSourcePlan(text(),plan).source).pass);
  extra.atom.valueVisible=true;
  assert.throws(restore,/extra field/);
  extra.atom.valueVisible=false;extra.atom.value='other';
  assert.throws(restore,/extra field/);
  extra.atom.value='vendor';component.atom.x++;
  assert.throws(restore,/changed passive/);
});
