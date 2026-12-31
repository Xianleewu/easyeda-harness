import test from 'node:test';
import assert from 'node:assert/strict';
import {planVerticalBiasBank} from './source_bias_bank.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {checkAdjacency} from './token_conformance.mjs';
const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY});
const R=(type,id,atom)=>({head:{type,id},atom});
function fixture(){
 const records=[R('COMPONENT','owner',{partId:'device-symbol',x:100,y:-50,rotation:0}),
  R('ATTR','owner-ref',{parentId:'owner',key:'Designator',value:'U9'}),
  R('COMPONENT','bias',{partId:'resistor-symbol',x:150,y:-90,rotation:0}),
  R('ATTR','bias-ref',{parentId:'bias',key:'Designator',value:'R9',x:145,y:-75,valueVisible:true}),
  R('ATTR','bias-val',{parentId:'bias',key:'Name',value:'10k',x:145,y:-65,valueVisible:true}),
  R('COMPONENT','flag',{partId:'supply-symbol',x:180,y:-50,rotation:180}),
  R('ATTR','flag-net',{parentId:'flag',key:'Global Net Name',value:'VDD',valueVisible:true,x:180,y:-30}),
  R('WIRE','signal',{}),R('ATTR','label',{parentId:'signal',key:'NET',value:'DATA',valueVisible:true,x:170,y:-60,align:'RIGHT_BOTTOM'}),
  R('LINE','s1',{lineGroup:'signal',startX:120,startY:-60,endX:130,endY:-60}),
  R('LINE','s2',{lineGroup:'signal',startX:130,startY:-60,endX:130,endY:-90}),
  R('LINE','s3',{lineGroup:'signal',startX:130,startY:-90,endX:140,endY:-90}),
  R('LINE','s4',{lineGroup:'signal',startX:130,startY:-60,endX:170,endY:-60}),
  R('WIRE','remote',{}),R('ATTR','remote-label',{parentId:'remote',key:'NET',value:'DATA',valueVisible:true,x:65,y:-60,align:'LEFT_BOTTOM'}),
  R('LINE','remote-line',{lineGroup:'remote',startX:80,startY:-60,endX:65,endY:-60}),
  R('WIRE','rail',{}),R('LINE','r1',{lineGroup:'rail',startX:160,startY:-90,endX:180,endY:-90}),
  R('LINE','r2',{lineGroup:'rail',startX:180,startY:-90,endX:180,endY:-50})];
 const model={components:[{id:'owner',designator:'U9',x:100,y:50,rotation:0,bbox:box(80,30,110,70),attrs:[],pins:[
  {num:'1',x:120,y:60,rot:0},{num:'2',x:80,y:60,rot:180},{num:'3',x:80,y:40,rot:180,noConnected:true}]},
  {id:'bias',designator:'R9',x:150,y:90,rotation:0,bbox:box(145,85,155,95),pins:[{num:'1',x:140,y:90,rot:180},{num:'2',x:160,y:90,rot:0}],
   attrs:[{key:'Designator',value:'R9',x:145,y:75,valueVisible:true,bbox:box(145,75,153,83)},
    {key:'Name',value:'10k',x:145,y:65,valueVisible:true,bbox:box(145,65,155,72)}]}],
  wires:records.filter(r=>r.head.type==='LINE').map(r=>({id:r.atom.lineGroup+'#'+r.head.id,net:r.atom.lineGroup==='rail'?'VDD':'DATA',
   line:[r.atom.startX,-r.atom.startY,r.atom.endX,-r.atom.endY]})),
  netflags:[{id:'flag',kind:'power',net:'VDD',x:180,y:50,rotation:180,bbox:box(175,40,185,45),nameVisible:true,nameBox:box(175,30,185,38)},
   {kind:'sig',net:'DATA',wireId:'signal',x:170,y:60,bbox:box(150,53,170,60)}]};
 // Source twin uses numbered pin geometry; a second signal owner proves bias.
 return {records,model,nets:{U9:{'1':'DATA','2':'DATA','3':''},R9:{'1':'DATA','2':'VDD'}},
  cellId:'support',cellRegions:[{id:'support',module:'module',members:['U9','R9']}],moduleRegions:[]};
}
test('vertical bias bank fixes the whole branch, preserves its named graph and served owner',()=>{
 const f=fixture();
 // Wire group suffixes match the native numeric segment convention.
 f.model.wires.forEach((w,i)=>w.id=w.id.split('#')[0]+'#'+i);
 const plan=planVerticalBiasBank(f.records,f);
 assert.equal(plan.findings.length,1);assert.equal(plan.edit.has('owner'),false);
 assert.equal(plan.edit.get('flag').rotation,0);
 assert.equal(plan.drop.size,6);
 const source=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const candidate=compileSourcePlan(source,plan).source;
 const twin=predictSourceCandidate(candidate,{baselineSource:source,baselineGeometry:f.model,baselineNets:f.nets});
 assert.equal(checkAdjacency(twin.model,{nets:twin.nets}).conform,true);
 assert.equal(plan.validate(candidate).pass,true);
 const c=twin.model.components.find(c=>c.designator==='R9');
 assert.equal(c.pins[0].x,c.pins[1].x);assert.ok(c.pins[1].y>c.pins[0].y);
 assert.deepEqual(twin.nets,f.nets);
});
test('bias bank refuses shared rails and ambiguous owners before source construction',()=>{
 const f=fixture();f.model.wires.forEach((w,i)=>w.id=w.id.split('#')[0]+'#'+i);
 f.model.components.push({id:'extra',designator:'C9',pins:[{num:'1',x:180,y:80}]});
 assert.throws(()=>planVerticalBiasBank(f.records,f),/shared rail/);
});
