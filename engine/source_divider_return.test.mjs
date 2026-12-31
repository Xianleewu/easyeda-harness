import test from 'node:test';
import assert from 'node:assert/strict';
import {planDirectDividerReturn} from './source_divider_return.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {checkAdjacency,checkLabelAlign,checkNoCross,checkNoThru,checkNoOverlap,checkWireThruText} from './token_conformance.mjs';
import {selectDividerReturnCell,selectAutomaticRepair} from './category_repair.mjs';

const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY});
function fixture(blocked=true){
 const records=[],model={components:[],wires:[],netflags:[],_labelCoverage:{complete:true}};
 const rec=(type,id,atom)=>records.push({head:{type,id,ticket:records.length+1},atom});
 const part=(id,ref,x,y,bbox,pins)=>{model.components.push({id,designator:ref,x,y,rotation:0,mirror:false,bbox,pins,attrs:[]});
  rec('COMPONENT',id,{partId:id+'-symbol',x,y:-y,rotation:0});rec('ATTR',id+'-ref',{parentId:id,key:'Designator',value:ref});};
 part('owner','U9',230,110,box(220,90,240,130),[{num:'1',x:200,y:100,rot:180,len:20},{num:'2',x:200,y:110,rot:180,len:20},{num:'3',x:200,y:120,rot:180,len:20,noConnected:true}]);
 part('upper','R9',60,130,box(55.5,119.5,64.5,140.5),[{num:'1',x:60,y:110,rot:270,len:10},{num:'2',x:60,y:150,rot:90,len:10}]);
 part('lower','R8',60,70,box(55.5,59.5,64.5,80.5),[{num:'1',x:60,y:90,rot:90,len:10},{num:'2',x:60,y:50,rot:270,len:10}]);
 const wire=(id,net,lines,label)=>{rec('WIRE',id,{});lines.forEach((line,i)=>{
  model.wires.push({id:id+'#'+i,net,line});rec('LINE',id+'-line'+i,{lineGroup:id,startX:line[0],startY:-line[1],endX:line[2],endY:-line[3]});
 });if(label){const [x,y,align]=label;
  rec('ATTR',id+'-net',{parentId:id,key:'NET',value:net,valueVisible:true,x,y:-y,align,rotation:0});
  model.netflags.push({kind:'sig',wireId:id,net,x,y,align,alignMode:align==='LEFT_BOTTOM'?6:8,bbox:align==='LEFT_BOTTOM'?box(x,y-7,x+18,y):box(x-18,y-7,x,y)});
 }};
 wire('divider','CTRL',[[60,110,60,100],[60,90,60,100],[60,100,100,100]],[100,100,'RIGHT_BOTTOM']);
 wire('feedback','CTRL',[[200,100,180,100]],[180,100,'LEFT_BOTTOM']);
 wire('supply','VDD',[[60,150,60,165]]);wire('return','GND',[[60,50,60,35]]);
 const fy=blocked?110:125;wire('device-return','GND',blocked?[[200,110,155,110]]:[[200,110,180,110],[180,110,180,fy],[180,fy,155,fy]]);
 for(const [id,net,x,y,rotation,bbox] of [['supply-flag','VDD',60,165,0,box(54.5,174.5,65.5,180.5)],
  ['return-flag','GND',60,35,0,box(49.5,15.5,70.5,25.5)],['device-ground','GND',155,fy,270,box(135.5,fy-10.5,145.5,fy+10.5)]]){
  model.netflags.push({id,net,x,y,rotation,bbox,nameVisible:false});rec('COMPONENT',id,{partId:id+'-symbol',x,y:-y,rotation});
  rec('ATTR',id+'-name',{parentId:id,key:'Global Net Name',value:net,valueVisible:false});
 }
 return {records,model,nets:{U9:{1:'CTRL',2:'GND'},R9:{1:'CTRL',2:'VDD'},R8:{1:'CTRL',2:'GND'}},cellId:'support',cellRegions:[{id:'support',members:['U9','R9','R8']}]};
}
test('local divider gap diagnostic identifies both real names and its owned ground-glyph obstacle',()=>{
 const f=fixture(),d=checkAdjacency(f.model,{nets:f.nets}).deviations.find(d=>d.kind==='local-divider-label-gap');
 assert.equal(d.gap,80);assert.deepEqual(d.line,[100,100,180,100]);assert.equal(d.blockingReturns[0].id,'device-ground');
 assert.equal(d.servedPin,'1');assert.deepEqual(d.refs,['R9','R8']);
 const context={actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:[d]}],regionEvidence:{cellRegions:f.cellRegions}};
 assert.equal(selectDividerReturnCell(context),'support');assert.deepEqual(selectAutomaticRepair(context),{category:'divider-return',cell:'support'});
 assert.throws(()=>selectDividerReturnCell({...context,actionQueue:[{token:'T-PAGE',priority:1},...context.actionQueue]}),/higher-priority/);
});
test('direct divider return joins the physical roots, clears the ground glyph, and preserves every numbered net',()=>{
 for(const blocked of [false,true]){
  const f=fixture(blocked),plan=planDirectDividerReturn(f.records,f),baseline=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
  const source=compileSourcePlan(baseline,plan).source,twin=predictSourceCandidate(source,{baselineSource:baseline,baselineGeometry:f.model,baselineNets:f.nets});
  const model=enrichNetLabels(twin.model,source);model._labelCoverage={complete:true};
  assert.equal(plan.validate(source).pass,true);assert.deepEqual(twin.nets,f.nets);
  for(const check of [m=>checkAdjacency(m,{nets:twin.nets}),checkLabelAlign,checkNoCross,checkNoThru,checkNoOverlap,checkWireThruText]){
   const result=check(model);assert.equal(result.conform,true,JSON.stringify(result));
  }
  assert.ok(plan.drop.has('divider'));assert.equal(model.netflags.filter(f=>f.net==='CTRL').length,1);
  if(blocked)assert.equal(model.netflags.find(f=>f.id==='device-ground').y,115);
 }
});
test('offset, long, unrelated obstacles and incomplete geometry never become an asserted clear local corridor',()=>{
 const scenarios=[f=>{f.model.netflags[1].y+=5;},f=>{f.model.netflags[1].x=230;},
  f=>{f.model.netflags.push({id:'other-ground',net:'GND',x:135,y:110,rotation:270,bbox:box(110,95,125,115)});},
  f=>{f.model.components[0].bbox=null;},f=>{f.model.wires.push({id:'foreign',net:'OTHER',line:[120,80,120,130]});}];
 for(const change of scenarios){const f=fixture();change(f);
  assert.ok(!checkAdjacency(f.model,{nets:f.nets}).deviations.some(d=>d.kind==='local-divider-label-gap'));
  assert.throws(()=>planDirectDividerReturn(f.records,f),/proven clear local corridor/);
 }
});
test('direct divider return refuses shared source roots and unknown source attributes',()=>{
 const f=fixture();f.records.push({head:{type:'ATTR',id:'unexpected'},atom:{parentId:'divider',key:'Custom',value:'kept'}});
 assert.throws(()=>planDirectDividerReturn(f.records,f),/unrecognized source attributes/);
 const g=fixture();g.model.components.push({id:'extra',designator:'J9',bbox:box(30,85,40,95),pins:[{num:'1',x:60,y:100}],attrs:[]});
 assert.throws(()=>planDirectDividerReturn(g.records,g),/shares physical source/);
});
test('the transaction scope includes the whole declared cell and rejects physical sharing outside it',()=>{
 const f=fixture();f.model.components.push({id:'other-support',designator:'C9',bbox:box(200,145,210,155),pins:[{num:'1',x:200,y:110}],attrs:[]});
 f.records.push({head:{type:'COMPONENT',id:'other-support'},atom:{x:205,y:-150,partId:'other-support-symbol'}});
 assert.throws(()=>planDirectDividerReturn(f.records,f),/shared physical corridor/);
 f.cellRegions[0].members.push('C9');
 assert.ok(planDirectDividerReturn(f.records,f).roots.includes('other-support'));
});
