import test from 'node:test';
import assert from 'node:assert/strict';
import {parallelAnnotationBanks,parallelAnnotationFindings} from './parallel_annotation_geometry.mjs';
import {planParallelAnnotations} from './source_parallel_annotations.mjs';
import {classOfNet,checkAnnotSide,checkNoCross,checkNoThru,checkWireThruText,checkNoOverlap} from './token_conformance.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {selectParallelAnnotationCell,selectAutomaticRepair,buildParallelAnnotationTransform} from './category_repair.mjs';
import {bankSupplyFindings} from './bank_supply_geometry.mjs';
import {planBankSupply} from './source_bank_supply.mjs';
import {selectBankSupplyCell,buildBankSupplyTransform} from './category_repair.mjs';
const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY});
function fixture(){
 const records=[],model={components:[],netflags:[],wires:[]},nets={};
 const rec=(type,id,atom)=>records.push({head:{type,id},atom});
 for(const [i,x] of [100,130].entries()){
  const ref='C'+(i+9),id='cap'+i,y=100,ax=x+15,ay=i?70:90;
  const attrs=[{key:'Designator',value:ref,x:ax,y:ay,valueVisible:true,bbox:box(ax,ay,ax+12,ay+7)},
   {key:'Comment',value:'100nF',x:ax,y:ay+10,valueVisible:true,bbox:box(ax,ay+10,ax+17,ay+17)}];
  model.components.push({id,designator:ref,x,y,rotation:0,mirror:false,bbox:box(x-8.5,y-10.5,x+8.5,y+10.5),attrs,
   pins:[{num:'1',x,y:80,rot:270,len:10},{num:'2',x,y:120,rot:90,len:10}]});
  nets[ref]={1:'GND',2:'VDD'};rec('COMPONENT',id,{partId:id+'-symbol',x,y:-y,rotation:0});
  for(const a of attrs)rec('ATTR',id+a.key,{parentId:id,key:a.key,value:a.value,valueVisible:true,x:a.x,y:-a.y,align:'LEFT_TOP'});
 }
 for(const [id,net,lines] of [['power','VDD',[[100,120,100,140],[100,140,130,140],[130,140,130,120]]],
  ['return','GND',[[100,80,100,60],[100,60,130,60],[130,60,130,80]]]]){
  rec('WIRE',id,{});for(const [i,l] of lines.entries()){
   model.wires.push({id:id+'#'+i,net,line:l});rec('LINE',id+i,{lineGroup:id,startX:l[0],startY:-l[1],endX:l[2],endY:-l[3]});}
 }
 return {records,model,nets,classify:classOfNet,cellId:'bank',cellRegions:[{id:'bank',members:['C9','C10']}]};
}
const source=f=>f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
test('one physical bank exposes mixed sides and relative rows; remote same-net stubs do not form a bank',()=>{
 const f=fixture(),findings=parallelAnnotationFindings(f.model,f);assert.equal(findings.length,1);
 assert.deepEqual(findings[0].refs,['C9','C10']);assert.equal(findings[0].members.length,2);assert.ok(findings[0].rowOffsetSpread[0]>5);
 assert.equal(checkAnnotSide(f.model).conform,true);assert.equal(checkAnnotSide(f.model,{nets:f.nets}).conform,false);
 const remote={...f.model,wires:f.model.wires.map(w=>w.id==='power#2'?{...w,id:'remote#0'}:w)};
 assert.deepEqual(parallelAnnotationBanks(remote,f),[]);
});
test('complete annotation bank widens columns, preserves numbered nets and clears full local geometry',()=>{
 const f=fixture(),plan=planParallelAnnotations(f.records,f),before=source(f),after=compileSourcePlan(before,plan).source;
 const twin=predictSourceCandidate(after,{baselineSource:before,baselineGeometry:f.model,baselineNets:f.nets});
 assert.deepEqual(twin.nets,f.nets);assert.equal(plan.validate(after).pass,true);
 assert.equal(twin.model.components.find(c=>c.designator==='C10').x,145);
 assert.deepEqual(parallelAnnotationFindings(twin.model,{...f,model:twin.model}),[]);
 for(const check of [checkNoCross,checkNoThru,checkWireThruText,checkNoOverlap])assert.equal(check(twin.model).conform,true,JSON.stringify(check(twin.model)));
});
test('bank constructor refuses cross-cell ownership and unrelated terminals sharing the moved column',()=>{
 const f=fixture();assert.throws(()=>planParallelAnnotations(f.records,{...f,cellRegions:[{id:'bank',members:['C9']}]}),/inconsistent physical shunt/);
 const other={id:'owner',designator:'U9',pins:[{num:'1',x:130,y:140,rot:0}]};
 assert.throws(()=>planParallelAnnotations(f.records,{...f,model:{...f.model,components:[...f.model.components,other]}}),/shared physical corridor|shares its axis/);
});
test('parallel annotation category selects the complete cell and respects higher-priority gates',()=>{
 const f=fixture(),context={actionQueue:[{token:'T-ANNOT-SIDE',priority:4,deviations:parallelAnnotationFindings(f.model,f)}],regionEvidence:{cellRegions:f.cellRegions}};
 assert.equal(selectParallelAnnotationCell(context),'bank');assert.deepEqual(selectAutomaticRepair(context),{category:'parallel-annotations',cell:'bank'});
 assert.throws(()=>selectParallelAnnotationCell({...context,actionQueue:[{token:'T-NOTHRU',priority:1},...context.actionQueue]}),/higher-priority/);
 assert.ok(buildParallelAnnotationTransform('/generic/repo').includes('planParallelAnnotations'));
});
test('a same-axis supply endpoint beyond the actual capacitor branch is retained in place',()=>{
 const f=fixture();
 for(const [i,l] of [[100,140,100,170],[100,170,130,170]].entries()){
  f.model.wires.push({id:'power#'+(i+3),net:'VDD',line:l});
  f.records.push({head:{type:'LINE',id:'extra'+i},atom:{lineGroup:'power',startX:l[0],startY:-l[1],endX:l[2],endY:-l[3]}});
 }
 f.model.netflags.push({id:'flag',kind:'power',type:'netflag',net:'VDD',x:130,y:170,rotation:0,bbox:box(125,175,135,181)});
 f.records.push({head:{type:'COMPONENT',id:'flag'},atom:{partId:'power-symbol',x:130,y:-170,rotation:0}},
  {head:{type:'ATTR',id:'flagnet'},atom:{parentId:'flag',key:'Global Net Name',value:'VDD',valueVisible:false}});
 const plan=planParallelAnnotations(f.records,f);
 assert.equal(plan.edit.has('flag'),false);assert.equal(plan.edit.has('flagnet'),false);
 assert.equal(plan.edit.has('extra1'),false);assert.equal(plan.edit.get('power2').startX,145);
});
function supplyFixture(){
 const f=fixture();
 for(const [i,c] of f.model.components.entries())for(const [j,a] of c.attrs.entries()){
  const x=i?145:70,y=90+j*10,width=a.bbox.maxX-a.bbox.minX,height=a.bbox.maxY-a.bbox.minY;
  Object.assign(a,{x,y,bbox:box(x,y,x+width,y+height)});
  Object.assign(f.records.find(r=>r.head.id===c.id+a.key).atom,{x,y:-y});
 }
 for(const [i,l] of [[130,140,150,140],[150,140,150,150],[150,150,160,150]].entries()){
  f.model.wires.push({id:'power#'+(i+3),net:'VDD',line:l});
  f.records.push({head:{type:'LINE',id:'flagline'+i},atom:{lineGroup:'power',startX:l[0],startY:-l[1],endX:l[2],endY:-l[3]}});
 }
 f.model.netflags.push({id:'flag',type:'netflag',kind:'power',net:'VDD',x:160,y:150,rotation:270,mirror:false,
  bbox:box(164.5,144.5,170.5,155.5),nameBox:box(175.5,146,187.5,154),nameVisible:true});
 f.records.push({head:{type:'COMPONENT',id:'flag'},atom:{partId:'power-symbol',x:160,y:-150,rotation:270}},
  {head:{type:'ATTR',id:'flagnet'},atom:{parentId:'flag',key:'Global Net Name',value:'VDD',valueVisible:true,x:175.5,y:-150,align:'LEFT_MIDDLE',rotation:0}});
 return f;
}
test('bank supply removes the entire exclusive detour, keeps shared rail vertices and preserves numbered nets',()=>{
 const f=supplyFixture(),d=bankSupplyFindings(f.model,f);assert.equal(d.length,1);assert.equal(d[0].turns,3);assert.deepEqual(d[0].target,[130,145]);
 const plan=planBankSupply(f.records,f);assert.equal(plan.drop.size,3);
 const before=source(f),after=compileSourcePlan(before,plan).source;
 const twin=predictSourceCandidate(after,{baselineSource:before,baselineGeometry:f.model,baselineNets:f.nets});
 assert.deepEqual(twin.nets,f.nets);assert.equal(plan.validate(after).pass,true);assert.deepEqual(bankSupplyFindings(twin.model,f),[]);
 assert.equal(twin.model.netflags.find(f=>f.id==='flag').rotation,0);
 for(const check of [checkNoCross,checkNoThru,checkWireThruText,checkNoOverlap])assert.equal(check(twin.model).conform,true,JSON.stringify(check(twin.model)));
});
test('bank supply dispatch is bounded to its functional owner and does not classify isolated side entries',()=>{
 const f=supplyFixture(),context={actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:bankSupplyFindings(f.model,f)}],regionEvidence:{cellRegions:f.cellRegions}};
 assert.equal(selectBankSupplyCell(context),'bank');assert.deepEqual(selectAutomaticRepair(context),{category:'bank-supply',cell:'bank'});
 assert.ok(buildBankSupplyTransform('/generic/repo').includes('planBankSupply'));
 assert.deepEqual(bankSupplyFindings({...f.model,components:[f.model.components[1]]},f),[]);
 const shared={...f.model,components:[...f.model.components,{designator:'U9',pins:[{num:'1',x:150,y:150}]}]};
 assert.throws(()=>planBankSupply(f.records,{...f,model:shared}),/shared physical corridor|numbered terminal/);
});
