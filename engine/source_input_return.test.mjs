import test from 'node:test';
import assert from 'node:assert/strict';
import {planInputReturn} from './source_input_return.mjs';
import {inputReturnFindings} from './input_return_roles.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {classOfNet,checkAdjacency,checkNoCross,checkNoThru,checkNoOverlap,checkWireThruText,checkFlagOrient,checkFlagAlign} from './token_conformance.mjs';
import {selectInputReturnCell,selectAutomaticRepair} from './category_repair.mjs';

const B=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY});
function fixture(supply=true){
 const records=[],model={components:[],netflags:[],wires:[]};
 const rec=(type,id,atom)=>records.push({head:{type,id,ticket:records.length+1},atom});
 const pin=(num,x,y,rot,len=10)=>({num:String(num),x,y,rot,len});
 const part=(id,designator,x,y,rotation,bbox,pins,ax,ay)=>{
  const attrs=[['Designator',designator],['Name','generic']].map(([key,value],i)=>({key,value,valueVisible:true,x:ax,y:ay+i*9,bbox:B(ax,ay+i*9,ax+value.length*4,ay+i*9+6.75)}));
  model.components.push({id,designator,x,y,rotation,mirror:false,bbox,pins,attrs});
  rec('COMPONENT',id,{partId:id+'-symbol',x,y:-y,rotation,isMirror:false});
  for(const a of attrs)rec('ATTR',id+'-'+a.key,{parentId:id,key:a.key,value:a.value,valueVisible:true,x:a.x,y:-a.y,align:'LEFT_TOP',rotation:0});
 };
 const wire=(id,net,lines)=>{rec('WIRE',id,{});for(const [i,l]of lines.entries()){
  model.wires.push({id:id+'#'+i,net,line:l});rec('LINE',id+'-'+i,{lineGroup:id,startX:l[0],startY:-l[1],endX:l[2],endY:-l[3]});
 }};
 const flag=(id,net,x,y,rotation,bbox,nameBox)=>{
  model.netflags.push({id,net,x,y,rotation,mirror:false,bbox,nameBox,nameVisible:!!nameBox});
  rec('COMPONENT',id,{partId:id+'-symbol',x,y:-y,rotation,isMirror:false});
  rec('ATTR',id+'-net',{parentId:id,key:'Global Net Name',value:net,valueVisible:!!nameBox,x:nameBox?.minX??x,y:-(nameBox?.minY??y),align:'LEFT_TOP',rotation:0});
 };
 if(supply){
  part('input','J9',100,200,180,B(89.5,184.5,110.5,215.5),[pin(1,120,195,0),pin(2,120,205,0)],42,166);
  part('series','D9',160,200,180,B(154.5,191.5,167.5,208.5),[pin(2,140,200,180,15),pin(1,180,200,0,15)],154.5,173.5);
  wire('feed','VIN',[[120,195,130,195],[130,195,130,200],[130,200,140,200],[130,195,140,195],[140,195,140,155],[140,155,170,155]]);
  wire('out','VDD',[[180,200,215,200]]);
  wire('return','GND',[[120,205,130,205],[130,205,130,245],[130,245,145,245]]);
  flag('input-rail','VIN',170,155,270,B(174.5,149.5,180.5,160.5),B(185.5,151,197.5,159));
  flag('output-rail','VDD',215,200,270,B(219.5,194.5,225.5,205.5),B(230.5,196,242.5,204));
  flag('ground','GND',145,245,90,B(154.5,234.5,164.5,255.5));
 }else{
  part('input','SW9',100,100,0,B(89.5,97.5,110.5,106.5),[pin(1,80,100,180),pin(2,120,100,0)],89.5,79.5);
  wire('signal','CTRL',[[80,100,40,100]]);wire('return','GND',[[120,100,155,100]]);
  rec('ATTR','signal-name',{parentId:'signal',key:'NET',value:'CTRL',valueVisible:true,x:40,y:-100,align:'LEFT_BOTTOM',rotation:0});
  flag('ground','GND',155,100,90,B(164.5,89.5,174.5,110.5));
 }
 return {records,model,nets:supply?{J9:{1:'VIN',2:'GND'},D9:{1:'VDD',2:'VIN'}}:{SW9:{1:'CTRL',2:'GND'}},
  cellId:'input-cell',cellRegions:[{id:'input-cell',members:supply?['J9','D9']:['SW9']}]};
}
function compile(f){
 const baselineSource=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const plan=planInputReturn(f.records,f),source=compileSourcePlan(baselineSource,plan).source;
 const twin=predictSourceCandidate(source,{baselineSource,baselineGeometry:f.model,baselineNets:f.nets});
 const model=enrichNetLabels(twin.model,source);
 assert.equal(plan.validate(source).pass,true);assert.deepEqual(twin.nets,f.nets);
 for(const check of [m=>checkAdjacency(m,{nets:twin.nets}),checkNoCross,checkNoThru,checkNoOverlap,checkWireThruText,checkFlagOrient,checkFlagAlign])
  assert.equal(check(model).conform,true,JSON.stringify(check(model)));
 return {plan,source,twin,model};
}
test('supply input reconstructs the entire protected feed above its numbered local ground',()=>{
 const f=fixture(),d=inputReturnFindings(f.model,{nets:f.nets,classify:classOfNet})[0];
 assert.equal(d.kind,'supply-input-return-above-feed');assert.equal(d.pin,'2');assert.deepEqual(d.at,[120,205]);assert.ok(d.path.length>2);
 const {model,plan}=compile(f),part=model.components.find(c=>c.designator==='J9');
 assert.ok(part.pins.find(p=>p.num==='1').y>part.pins.find(p=>p.num==='2').y);
 assert.equal(model.netflags.find(f=>f.id==='ground').rotation,0);
 assert.equal(model.netflags.find(f=>f.id==='input-rail').rotation,0);
 assert.equal(model.components.find(c=>c.designator==='D9').pins[0].y,part.pins[0].y);
 assert.ok(plan.drop.has('feed-5')&&plan.drop.has('return-2'));
 assert.throws(()=>planInputReturn(f.records,{...f,model}),/measured supply or switch/);
});
test('switch return becomes a short downward branch while its signal label and part remain fixed',()=>{
 const f=fixture(false),{model,plan}=compile(f),ground=model.netflags.find(f=>f.id==='ground');
 assert.equal(ground.rotation,0);assert.ok(ground.y<100);assert.ok(ground.x>120);
 assert.ok(!plan.edit.has('input'));assert.ok(!plan.edit.has('signal-name'));
 const numberedGeometry=pins=>pins.map(({num,x,y,rot,len})=>({num,x,y,rot,len}));
 assert.deepEqual(numberedGeometry(model.components[0].pins),numberedGeometry(f.model.components[0].pins));
 assert.ok(model.netflags.some(f=>f.net==='CTRL'&&f.x===40&&f.y===100));
});
test('input return category consumes exact object diagnostics and respects higher-priority gates',()=>{
 const f=fixture(),deviations=inputReturnFindings(f.model,{nets:f.nets,classify:classOfNet});
 const context={actionQueue:[{priority:3,token:'T-ADJACENCY',deviations}],regionEvidence:{cellRegions:f.cellRegions}};
 assert.equal(selectInputReturnCell(context),'input-cell');assert.deepEqual(selectAutomaticRepair(context),{category:'input-return',cell:'input-cell'});
 assert.throws(()=>selectInputReturnCell({...context,actionQueue:[{priority:0,token:'T-DRC'},...context.actionQueue]}),/higher-priority/);
});
test('input return refuses shared roots, missing ground binding and protection outside the declared cell',()=>{
 const f=fixture();f.model.components.push({id:'other',designator:'U9',pins:[{num:'1',x:130,y:245}]});
 assert.throws(()=>planInputReturn(f.records,f),/shared external root/);
 const g=fixture();g.model.netflags=g.model.netflags.filter(f=>f.id!=='ground');
 assert.throws(()=>planInputReturn(g.records,g),/unique bound ground/);
 const h=fixture();h.cellRegions[0].members.pop();assert.throws(()=>planInputReturn(h.records,h),/cross functional cells/);
 const j=fixture();j.model.components[0].pins[0].rot=180;assert.throws(()=>planInputReturn(j.records,j),/right-facing pin column/);
});
