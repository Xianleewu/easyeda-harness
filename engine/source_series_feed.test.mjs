import test from 'node:test';
import assert from 'node:assert/strict';
import {planSeriesFeed} from './source_series_feed.mjs';
import {inferSeriesFeedCells,shortestWirePath} from './series_feed_roles.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {classOfNet,checkAdjacency,checkNoCross,checkNoThru,checkNoOverlap,checkWireThruText,checkFlagOrient,checkAnnotSide,checkFlagAlign} from './token_conformance.mjs';
import {selectSeriesFeedCell,selectAutomaticRepair} from './category_repair.mjs';
const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY});
function fixture(){
 const records=[],model={components:[],wires:[],netflags:[]};
 const rec=(type,id,atom)=>records.push({head:{type,id,ticket:records.length+1},atom});
 const pin=(num,x,y,rot,len=10,noConnected=false)=>({num:String(num),x,y,rot,len,noConnected});
 const part=(id,ref,x,y,rotation,bbox,pins,ax,ay)=>{
  const attrs=[['Designator',ref],['Name','abc']].map(([key,value],i)=>({key,value,valueVisible:true,x:ax,y:ay+i*10,bbox:box(ax,ay+i*10,ax+value.length*4,ay+i*10+6.75)}));
  model.components.push({id,designator:ref,x,y,rotation,mirror:false,bbox,pins,attrs});
  rec('COMPONENT',id,{partId:id+'-symbol',x,y:-y,rotation});
  for(const a of attrs)rec('ATTR',id+'-'+a.key,{parentId:id,key:a.key,value:a.value,valueVisible:true,x:a.x,y:-a.y,align:'LEFT_TOP',rotation:0});
 };
 part('owner','U9',100,210,0,box(79.5,189.5,120.5,230.5),[pin(1,140,200,0,20),pin(2,140,210,0,20),pin(3,60,200,180,20,true)],80,172);
 part('feed','R9',160,160,270,box(155.5,149.5,164.5,170.5),[pin(1,160,180,90),pin(2,160,140,270)],130,152);
 part('first','C9',190,140,90,box(181.5,129.5,198.5,150.5),[pin(1,190,120,270),pin(2,190,160,90)],160,132);
 part('last','C8',220,140,90,box(211.5,129.5,228.5,150.5),[pin(1,220,120,270),pin(2,220,160,90)],236,132);
 const wire=(id,net,lines)=>{rec('WIRE',id,{});for(const [i,line] of lines.entries()){
  model.wires.push({id:id+'#'+i,net,line});rec('LINE',id+'-'+i,{lineGroup:id,startX:line[0],startY:-line[1],endX:line[2],endY:-line[3]});
 }};
 wire('control','CTRL',[[140,200,160,200],[160,200,160,180]]);
 wire('supply','VDD',[[160,140,160,130],[160,130,170,130],[170,130,170,170],[170,170,170,200],[170,200,170,210],[170,210,140,210],
  [190,160,190,170],[190,170,170,170],[220,160,220,170],[220,170,190,170],[170,200,205,200]]);
 wire('return-first','GND',[[190,120,190,80]]);wire('return-last','GND',[[220,120,220,80]]);
 for(const [id,net,x,y,rotation,bbox,nameBox] of [
  ['power','VDD',205,200,270,box(209.5,194.5,215.5,205.5),box(220.5,196,232.5,204)],
  ['ground-first','GND',190,80,0,box(179.5,60.5,200.5,70.5)],['ground-last','GND',220,80,0,box(209.5,60.5,230.5,70.5)]]){
  model.netflags.push({id,net,x,y,rotation,bbox,nameBox,nameVisible:!!nameBox});rec('COMPONENT',id,{partId:id+'-symbol',x,y:-y,rotation});
  rec('ATTR',id+'-net',{parentId:id,key:'Global Net Name',value:net,valueVisible:!!nameBox,x:nameBox?.minX??x,y:-y,align:'LEFT_MIDDLE',rotation:0});
 }
 return {records,model,nets:{U9:{1:'CTRL',2:'VDD',3:''},R9:{1:'CTRL',2:'VDD'},C9:{1:'GND',2:'VDD'},C8:{1:'GND',2:'VDD'}},cellId:'feed-cell',cellRegions:[{id:'feed-cell',members:['U9','R9','C9','C8']}]};
}
test('static feed diagnostic preserves complete numbered roles and the measured shortest foldback path',()=>{
 const f=fixture(),d=checkAdjacency(f.model,{nets:f.nets}).deviations.find(d=>d.kind==='series-feed-rail-foldback');
 assert.equal(d.overshoot,10);assert.equal(d.path[0][1],140);assert.deepEqual(d.terminalRange,[140,210]);assert.deepEqual(d.refs,['U9','R9','C9','C8']);
 const context={actionQueue:[{priority:3,token:'T-ADJACENCY',deviations:[d]}],regionEvidence:{cellRegions:f.cellRegions}};
 assert.equal(selectSeriesFeedCell(context),'feed-cell');assert.deepEqual(selectAutomaticRepair(context),{category:'series-feed',cell:'feed-cell'});
 assert.throws(()=>selectSeriesFeedCell({...context,actionQueue:[{priority:0,token:'T-DRC'},...context.actionQueue]}),/higher-priority/);
});
test('complete static feed reconstruction preserves numbered nets, removes foldback and passes geometry',()=>{
 const f=fixture(),plan=planSeriesFeed(f.records,f),baseline=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const source=compileSourcePlan(baseline,plan).source,twin=predictSourceCandidate(source,{baselineSource:baseline,baselineGeometry:f.model,baselineNets:f.nets}),model=enrichNetLabels(twin.model,source);
 assert.deepEqual(twin.nets,f.nets);assert.equal(plan.validate(source).pass,true);
 for(const check of [m=>checkAdjacency(m,{nets:twin.nets}),checkNoCross,checkNoThru,checkNoOverlap,checkWireThruText,checkFlagOrient,checkFlagAlign,m=>checkAnnotSide(m,{nets:twin.nets})]){
  const r=check(model);assert.equal(r.conform,true,JSON.stringify(r));
 }
 const resistor=model.components.find(c=>c.designator==='R9');assert.equal(resistor.pins.find(p=>p.num==='1').y,200);
 assert.equal(new Set(model.components.filter(c=>/^C/.test(c.designator)).map(c=>c.y)).size,1);
 assert.throws(()=>planSeriesFeed(f.records,{...f,model,nets:twin.nets}),/measured complete/);
});
test('bias, disconnected labels, missing bypass and ambiguous input ownership do not prove a static feed',()=>{
 for(const change of [f=>f.model.components=f.model.components.filter(c=>!/^C/.test(c.designator)),
  f=>f.nets.C9[2]='CTRL',f=>{f.model.components.push({id:'other',designator:'U8',pins:[{num:'1',x:20,y:20}]});f.nets.U8={1:'CTRL'};},
  f=>f.model.wires=f.model.wires.filter(w=>!w.id.startsWith('control'))]){
  const f=fixture();change(f);assert.deepEqual(inferSeriesFeedCells(f.model,{nets:f.nets,classify:classOfNet}),[]);
 }
});
test('series feed refuses shared physical roots and unsupported terminal banks',()=>{
 const f=fixture();f.model.components.push({id:'extra',designator:'J9',bbox:box(170,199,180,201),pins:[{num:'1',x:175,y:200}]});
 assert.throws(()=>planSeriesFeed(f.records,f),/shared physical/);
 const g=fixture();g.model.components[0].pins[0].rot=180;assert.throws(()=>planSeriesFeed(g.records,g),/ordered right-side/);
 const h=fixture();h.cellRegions[0].members.pop();assert.throws(()=>planSeriesFeed(h.records,h),/complete local cell/);
});
test('wire path recovery splits interior taps and ignores disconnected alternative roots',()=>{
 const model={wires:[{id:'w#0',line:[0,0,30,0]},{id:'w#1',line:[10,0,10,20]},{id:'other',line:[0,0,0,20]}]};
 assert.deepEqual(shortestWirePath(model,'w',{x:0,y:0},{x:10,y:20}),{length:30,points:[{x:0,y:0},{x:10,y:0},{x:10,y:20}]});
 assert.equal(shortestWirePath(model,'w',{x:0,y:0},{x:0,y:20}),null);
});
