import test from 'node:test';
import assert from 'node:assert/strict';
import {railRows,railTip} from './source_rail_bank.mjs';
import {stageSourceRailFlags} from './source_netflag_stage.mjs';
import {verifyPagePartition,withStagedCaptions} from './project_page_twin.mjs';

test('reserve space for the supply caption before a facing signal label',()=>{
 for(const sign of [-1,1]){
  const bank=[{y:100,end:sign*55,net:'VDD',label:{bbox:{minX:0,maxX:28,minY:100,maxY:107}}}];
  const args={x:0,sign,bank,rows:railRows(bank)};
  const box=(d,y)=>({minX:sign*d-10,maxX:sign*d+10,minY:y,maxY:y+7});
  assert.equal(railTip({...args,obstacles:[box(45,90),box(85,100)]}),sign*25);
  assert.equal(railTip({...args,obstacles:[box(45,90)]}),sign*55);
  assert.equal(railTip({...args,obstacles:[box(85,130)]}),sign*55);
  assert.throws(()=>railTip({...args,obstacles:[box(65,100)]}),/lacks clearance/);
 }
});

test('a connector bank shares one tap per adjacent equal net and respects the nearest signal',()=>{
 const bank=railRows([{net:'GND',y:20},{net:'GND',y:30},{net:'VCC',y:40}],[50]);
 assert.equal(bank.length,2);
 assert.equal(bank[0].pins.length,2);
 assert.equal(bank[1].tap,40);
 assert.ok(bank[0].tap<=15);
 const rising=railRows([{net:'VCC',y:20},{net:'VDD',y:30},{net:'GND',y:40}],[10]);
 assert.ok(rising[2].escape<rising[1].escape);
 assert.throws(()=>railRows([{net:'VCC',y:20},{net:'GND',y:30}],[10,40]),/No free/);
});

const item=(type,id,atom)=>({head:{type,id},atom});
const draw=id=>[item('COMPONENT',id,{partId:'rail',x:40,y:0,rotation:0}),
 ...['Symbol','Device','Global Net Name','Name'].map((key,i)=>item('ATTR',id+i,
 {parentId:id,key,value:i<2?key:'VDD',x:40,y:-10,rotation:0,valueVisible:i===3,keyVisible:false}))];

test('a shifted supply stages on its original same-net terminal before the bus moves',()=>{
 const records=[...draw('a'),item('WIRE','w',{}),item('LINE','l',{lineGroup:'w',endX:60,endY:-20}),
  item('ATTR','n',{parentId:'w',key:'NET',valueVisible:true,value:'VDD',x:60,y:-20})];
 const plan=()=>stageSourceRailFlags(records,{stage:{name:'bank'},roots:['b','w'],add:draw('b'),drop:new Set(['n'])},
  {stageAnchors:new Map([['b','n']])});
 const p=plan(),{source,apiResult}=p.simulateStaged();
 assert.match(p.apiBatches[0].code,/60,20,0,false/);
 assert.ok(p.validateStaged(source,apiResult).pass);
 const rs=source.split('\n').map(s=>s.split('||').map(JSON.parse)).map(([head,atom])=>({head,atom}));
 const moved=p.transformStaged(rs,apiResult).edit.get('b');
 assert.deepEqual([moved.x,moved.y],[40,0]);
 records.at(-1).atom.value='GND';
 assert.throws(plan,/Unverified staging/);
});

test('a measured sibling rail must match library, pose, caption style and relative placement',()=>{
 const encode=rs=>rs.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const box={minX:38,maxX:42,minY:6,maxY:10};
 const f={type:'netflag',id:'a',nameVisible:true,net:'VDD',x:40,y:0,rotation:0,bbox:box,nameBox:box};
 const staged=draw('b');
 staged[0].atom.x=60;staged[4].atom.x=60;
 const read=()=>withStagedCaptions({baselineSource:encode(staged),baselineGeometry:{netflags:[]},
  siblings:[{source:encode(draw('a')),geometry:{netflags:[f]}}]}).netflags;
 assert.equal(read()[0].nameBox.minX,58);
 staged[4].atom.fontSize=12;assert.equal(read().length,0);
 delete staged[4].atom.fontSize;staged[1].atom.value='other';assert.equal(read().length,0);
});

test('named rail staging keeps its visible name and rejects substitutions',async()=>{
 const plan=stageSourceRailFlags(draw('a'),{stage:{name:'bank'},roots:['b'],add:draw('b')});
 const {source,apiResult}=plan.simulateStaged();
 assert.ok(plan.validateStaged(source,apiResult).pass);
 assert.match(plan.apiBatches[0].code,/createNetFlag\('Power'/);
 assert.equal(plan.validateStaged(source.replaceAll('"partId":"rail"','"partId":"other"'),apiResult).pass,false);
 const add=draw('b');add[3].atom.valueVisible=true;
 assert.throws(()=>stageSourceRailFlags(draw('a'),{stage:{name:'bank'},roots:['b'],add}),/one horizontal/);
});

test('preserve a native flag only with API-confirmed binding and exact symbol',()=>{
 const plan=stageSourceRailFlags(draw('a'),{stage:{name:'bank'},roots:['b'],add:draw('b')},
   {retainNativeRailBinding:true});
 assert.equal(plan.reloadNativeFlags,true);
 const {source,apiResult}=plan.simulateStaged();
 const rows=source.split('\n').map(s=>s.split('||').map(JSON.parse)).map(([head,atom])=>({head,atom}));
 const encode=()=>rows.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const dev=rows.find(r=>r.head.id==='b1');
 dev.atom.value='1111111111111111';
 assert.equal(plan.validateStaged(encode(),apiResult).pass,false);
 apiResult.bindings=[{id:'b',type:'netflag',device:dev.atom.value}];
 assert.equal(plan.validateStaged(encode(),apiResult).pass,true);
 assert.equal(plan.transformStaged(rows,apiResult).edit.has('b1'),false);
 const normal=stageSourceRailFlags(draw('a'),{stage:{name:'bank'},roots:['b'],add:draw('b')});
 assert.equal(normal.reloadNativeFlags,false);
 assert.equal(normal.validateStaged(encode(),apiResult).pass,false);
 dev.atom.value='';
 assert.equal(plan.validateStaged(encode(),apiResult).pass,false);
 dev.atom.value=apiResult.bindings[0].device;
 rows.find(r=>r.head.id==='b0').atom.value='unknown';
 assert.equal(plan.validateStaged(encode(),apiResult).pass,false);
});

test('project page partition requires an exact independent owner for every remote pin',()=>{
 const sheet=id=>[item('DOCHEAD',undefined,{docType:'SCH_PAGE',uuid:id}),item('COMPONENT',id,{}),
  item('ATTR','d',{parentId:id,key:'Designator',value:id}),item('ATTR','u',{parentId:id,key:'Unique ID',value:id})]
  .map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const component=id=>({props:{Designator:id},pinInfoMap:{1:{net:'line'}}});
 const netlist={projectId:'one',components:{a:component('a'),b:component('b')}};
 const geo=id=>({components:[{designator:id}]});
 const sibling={source:sheet('b'),netlist:structuredClone(netlist),document:{uuid:'b',parentProjectUuid:'one'},geometry:geo('b')};
 const opts={baselineSource:sheet('a'),candidateSource:sheet('a'),baselineGeometry:geo('a'),authoritativeNetlist:netlist,
  candidateExpectedNets:{a:{1:'line'},b:{1:'line'}},siblings:[sibling]};
 assert.deepEqual(verifyPagePartition(opts),{local:{a:{1:'line'}},remote:{b:{1:'line'}}});
 assert.throws(()=>verifyPagePartition({...opts,candidateSource:sheet('b')}),/ownership/);
 assert.throws(()=>verifyPagePartition({...opts,siblings:[sibling,sibling]}),/Duplicate/);
 sibling.netlist.components.b.pinInfoMap[1].net='changed';
 assert.throws(()=>verifyPagePartition(opts),/Unverified/);
});

import {flankedRailColumn} from './source_rail_bank.mjs';
test('paired free data labels clear a supply glyph and preserve the same column',()=>{
 for(const sign of [1,-1]){
  const signals=[90,110].map(y=>({y,x:100+sign*55,bbox:{minX:10,maxX:34.4}}));
  const args={x:100,y:100,sign,signals,distance:35};
  assert.equal(flankedRailColumn(args),100+sign*30);
  assert.throws(()=>flankedRailColumn({...args,distance:25}),/intrude/);
  assert.equal(flankedRailColumn({...args,signals:signals.slice(1)}),null);
 }
});
