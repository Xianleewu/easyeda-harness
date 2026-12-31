import test from 'node:test';
import assert from 'node:assert/strict';
import { planBiasOrientationCleanup } from './source_bias_orientation.mjs';
import { compileSourcePlan } from './source_transaction.mjs';
import { predictSourceCandidate } from './source_candidate_twin.mjs';
import { checkAdjacency } from './token_conformance.mjs';

const R=(type,id,atom)=>({head:{type,id},atom});
const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY});
function fixture(){
  const records=[R('COMPONENT','device',{partId:'device-symbol',x:20,y:-20,rotation:0}),
    R('ATTR','device-ref',{parentId:'device',key:'Designator',value:'U9'}),
    R('COMPONENT','bias',{partId:'resistor-symbol',x:50,y:-40,rotation:270}),
    R('ATTR','bias-ref',{parentId:'bias',key:'Designator',value:'R9',x:30,y:-35,valueVisible:true}),
    R('ATTR','bias-value',{parentId:'bias',key:'Name',value:'100k',x:30,y:-45,valueVisible:true}),
    R('WIRE','signal',{}),R('LINE','s1',{lineGroup:'signal',startX:40,startY:-20,endX:50,endY:-20}),
    R('LINE','s2',{lineGroup:'signal',startX:50,startY:-20,endX:50,endY:-30}),
    R('WIRE','return',{}),R('LINE','g1',{lineGroup:'return',startX:50,startY:-50,endX:50,endY:-80}),
    R('LINE','g2',{lineGroup:'return',startX:50,startY:-80,endX:60,endY:-80}),
    R('COMPONENT','flag',{partId:'ground-symbol',x:60,y:-80,rotation:90}),
    R('ATTR','flag-net',{parentId:'flag',key:'Global Net Name',value:'GND',valueVisible:false})];
  const model={components:[{id:'device',designator:'U9',x:20,y:20,rotation:0,bbox:box(0,0,30,40),attrs:[],
    pins:[{num:'1',x:40,y:20},{num:'2',x:0,y:20,noConnected:true},{num:'3',x:0,y:10,noConnected:true}]},
    {id:'bias',designator:'R9',x:50,y:40,rotation:270,bbox:box(45,35,55,45),
    attrs:[{key:'Designator',value:'R9',valueVisible:true,x:30,y:35,bbox:box(30,35,38,43)},
      {key:'Name',value:'100k',valueVisible:true,x:30,y:45,bbox:box(30,45,45,52)}],
    pins:[{num:'1',x:50,y:30},{num:'2',x:50,y:50}]}],
    wires:[{id:'signal#0',net:'SIG',line:[40,20,50,20]},{id:'signal#1',net:'SIG',line:[50,20,50,30]},
      {id:'return#0',net:'GND',line:[50,50,50,80]},{id:'return#1',net:'GND',line:[50,80,60,80]}],
    netflags:[{id:'flag',kind:'ground',net:'GND',x:60,y:80,rotation:90,bbox:box(70,70,80,90),nameVisible:false}]};
  return {records,model,nets:{U9:{'1':'SIG'},R9:{'1':'SIG','2':'GND'}},cellId:'driver',
    cellRegions:[{id:'driver',module:'output',members:['U9','R9']}]};
}

test('bias branch reversal preserves numbered terminals, complete wire topology and readable annotations',()=>{
  const f=fixture(),plan=planBiasOrientationCleanup(f.records,f);
  assert.deepEqual(plan.edit.get('bias'),{partId:'resistor-symbol',x:50,y:0,rotation:90});
  assert.equal(plan.edit.get('bias-ref').y,5,'annotation stack translates without becoming mirrored text');
  assert.equal(plan.edit.get('g1').endY,40);
  assert.equal(plan.edit.get('flag').y,40);
  assert.equal(plan.edit.has('device'),false,'served symbol remains fixed');
  const source=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
  const candidate=compileSourcePlan(source,plan).source;
  const twin=predictSourceCandidate(candidate,{baselineSource:source,baselineGeometry:f.model,baselineNets:f.nets});
  assert.equal(checkAdjacency(twin.model,{nets:twin.nets}).conform,true);
  assert.equal(plan.validate(candidate).pass,true);
  const pins=twin.model.components.find(c=>c.designator==='R9').pins;
  assert.deepEqual(pins.map(p=>[p.num,p.x,p.y]),[['1',50,10],['2',50,-10]]);
});

test('bias reversal fails before a write when a shared root has an off-axis terminal or wire contact',()=>{
  const f=fixture();f.model.components[0].pins[0].y=25;
  f.model.wires[0].line=[40,25,50,25];f.model.wires[1].line=[50,20,50,30];
  f.model.components[0].pins.push({num:'4',x:50,y:20});f.nets.U9['4']='SIG';
  assert.throws(()=>planBiasOrientationCleanup(f.records,f),/single fixed signal row/);
  const g=fixture();g.model.wires.push({id:'external',net:'OTHER',line:[50,25,70,25]});
  assert.throws(()=>planBiasOrientationCleanup(g.records,g),/off-axis external wire/);
  const h=fixture();h.model.netflags[0].rotation=0;
  assert.throws(()=>planBiasOrientationCleanup(h.records,h),/side-entry rail flag/);
});

test('bias repair shortens a measured free label branch and restores the complete declared module row in one plan',()=>{
  const f=fixture();
  f.records.push(R('LINE','label-line',{lineGroup:'signal',startX:50,startY:-25,endX:10,endY:-25}),
    R('ATTR','label',{parentId:'signal',key:'NET',value:'SIG',x:10,y:-25,valueVisible:true,align:'LEFT_BOTTOM'}));
  f.model.wires.push({id:'signal#2',net:'SIG',line:[50,25,10,25]});
  f.model.netflags.push({kind:'sig',net:'SIG',wireId:'signal',x:10,y:25,bbox:box(10,18,18,25)});
  f.moduleRegions=[{id:'output',members:['U9','R9'],readingRow:{id:'flow',axis:'y',align:'center',at:45}}];
  const plan=planBiasOrientationCleanup(f.records,f);
  assert.equal(plan.edit.get('label').x,40,'stub length derives from measured text width');
  assert.equal(plan.edit.get('label-line').endX,40);
  assert.equal(plan.edit.get('device').y,-70,'whole module shifts once by its new measured envelope');
  const source=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
  const candidate=compileSourcePlan(source,plan).source;
  const twin=predictSourceCandidate(candidate,{baselineSource:source,baselineGeometry:f.model,baselineNets:f.nets});
  assert.equal(checkAdjacency(twin.model,{nets:twin.nets}).conform,true);
  assert.equal(plan.validate(candidate).pass,true);
});
