import test from 'node:test';
import assert from 'node:assert/strict';
import {planOutputCell} from './source_output_cell.mjs';
import {inferLowSideOutputCells} from './output_cell_roles.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {classOfNet,checkAdjacency,checkLabelAlign,checkNoCross,checkNoThru,checkNoOverlap,checkWireThruText,checkLabelCrowd,checkFlagOrient,checkConnectorMountingPins} from './token_conformance.mjs';
import {selectOutputCell,selectAutomaticRepair} from './category_repair.mjs';

const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY});
function fixture(){
 const records=[],model={components:[],wires:[],netflags:[]};
 const rec=(type,id,atom)=>records.push({head:{type,id,ticket:records.length+1},atom});
 const part=(id,designator,x,y,bbox,pins,ax,ay)=>{
  const attrs=[['Designator',designator],['Name','abc']].map(([key,value],i)=>({key,value,valueVisible:true,x:ax,y:ay+10*i,bbox:box(ax,ay+10*i,ax+value.length*4,ay+10*i+6.75)}));
  model.components.push({id,designator,x,y,rotation:0,mirror:false,bbox,pins,attrs});
  rec('COMPONENT',id,{partId:id+'-symbol',x,y:-y,rotation:0});
  for(const a of attrs)rec('ATTR',id+'-'+a.key,{parentId:id,key:a.key,value:a.value,valueVisible:true,x:a.x,y:-a.y,align:'LEFT_TOP',rotation:0});
 };
 const pin=(num,x,y,rot,len=10,noConnected=false)=>({num:String(num),x,y,rot,len,noConnected});
 part('switch','Q9',100,200,box(90,190,120,210),[pin(1,80,200,180),pin(2,110,180,270),pin(3,110,220,90)],80,165);
 part('series','R9',50,200,box(40,195,60,205),[pin(1,30,200,180),pin(2,70,200,0)],40,174);
 part('bias','R8',75,150,box(70.5,139.5,79.5,160.5),[pin(1,75,130,270),pin(2,75,170,90)],52,145);
 part('clamp','D9',130,280,box(122,272,138,288),[pin(1,110,280,180,12),pin(2,150,280,0,12)],122,252);
 part('connector','J9',180,240,box(174.5,219.5,200.5,260.5),[
  pin(1,165,250,180),pin(2,165,240,180),pin(3,165,230,180,10,true),pin(4,195,270,90),pin(5,195,210,270)],170,190);
 const wire=(id,net,lines,label)=>{
  rec('WIRE',id,{});for(const [i,line] of lines.entries()){
   model.wires.push({id:id+'#'+i,net,line});rec('LINE',id+'-'+i,{lineGroup:id,startX:line[0],startY:-line[1],endX:line[2],endY:-line[3]});
  }if(label){const [x,y,align]=label,width=net.length*4;
   rec('ATTR',id+'-net',{parentId:id,key:'NET',value:net,valueVisible:true,x,y:-y,align,rotation:0});
   model.netflags.push({kind:'sig',wireId:id,net,x,y,align,alignMode:align==='LEFT_BOTTOM'?6:8,bbox:align==='LEFT_BOTTOM'?box(x,y-6.75,x+width,y):box(x-width,y-6.75,x,y)});
  }
 };
 wire('control','CTRL',[[70,200,75,200],[75,200,80,200],[75,170,75,200],[75,200,75,180],[75,180,50,180]],[50,180,'LEFT_BOTTOM']);
 wire('output','OUT',[[110,220,110,250],[110,250,160,250],[160,250,165,250],[150,280,160,280],[160,280,160,250],[160,250,160,350],[160,350,230,350]],[230,350,'RIGHT_BOTTOM']);
 wire('input','INPUT',[[30,200,10,200]]);
 wire('switch-return','GND',[[110,180,110,150]]);
 wire('bias-return','GND',[[75,130,75,80],[75,80,60,80]]);
 wire('mount-return','GND',[[195,210,195,185],[195,185,210,185],[195,270,195,295],[195,295,210,295],[210,165,210,185],[210,185,210,295]]);
 wire('connector-supply','VDD',[[165,240,130,240]]);
 wire('clamp-supply','VDD',[[110,280,100,280],[100,280,100,320]]);
 const flag=(id,net,x,y,rotation,bbox,nameBox)=>{
  model.netflags.push({id,net,x,y,rotation,bbox,nameBox,nameVisible:!!nameBox});
  rec('COMPONENT',id,{partId:id+'-symbol',x,y:-y,rotation});
  const nx=!nameBox?x:rotation===90?nameBox.maxX:(nameBox.minX+nameBox.maxX)/2;
  const ny=!nameBox?y:rotation===90?(nameBox.minY+nameBox.maxY)/2:net==='GND'?nameBox.maxY:nameBox.minY;
  rec('ATTR',id+'-name',{parentId:id,key:'Global Net Name',value:net,valueVisible:!!nameBox,x:nx,y:-ny,rotation:0,align:rotation===90?'RIGHT_MIDDLE':net==='GND'?'CENTER_TOP':'CENTER_BOTTOM'});
 };
 flag('switch-ground','GND',110,150,0,box(99.5,130.5,120.5,140.5));
 flag('bias-ground','GND',60,80,270,box(40.5,69.5,50.5,90.5));
 flag('mount-ground','GND',210,165,0,box(199.5,145.5,220.5,155.5),box(204,132.5,216,140.5));
 flag('connector-power','VDD',130,240,90,box(119.5,234.5,125.5,245.5),box(98,236,110,244));
 flag('clamp-power','VDD',100,320,0,box(94.5,324.5,105.5,330.5),box(94,335.5,106,343.5));
 return {records,model,nets:{Q9:{1:'CTRL',2:'GND',3:'OUT'},R9:{1:'INPUT',2:'CTRL'},R8:{1:'GND',2:'CTRL'},D9:{1:'VDD',2:'OUT'},J9:{1:'OUT',2:'VDD',3:'',4:'GND',5:'GND'}},
  cellId:'output',cellRegions:[{id:'output',members:['Q9','R9','R8','D9','J9']}],
  profiles:[{ref:'J9',pins:{4:{role:'mount'},5:{role:'mount'}}}]};
}

test('output presentation tails identify the complete cell, roots and terminal envelopes',()=>{
 const f=fixture(),d=checkAdjacency(f.model,{nets:f.nets}).deviations.filter(d=>d.kind.endsWith('presentation-tail'));
 assert.equal(d.length,2);assert.deepEqual(d[0].refs,['Q9','R9','R8','D9','J9']);assert.equal(d[1].extraHeight,70);
 const context={actionQueue:[{priority:3,token:'T-ADJACENCY',deviations:d}],regionEvidence:{cellRegions:f.cellRegions}};
 assert.equal(selectOutputCell(context),'output');assert.deepEqual(selectAutomaticRepair(context),{category:'output-cell',cell:'output'});
 assert.throws(()=>selectOutputCell({...context,actionQueue:[{priority:1,token:'T-NOTHRU'},...context.actionQueue]}),/higher-priority/);
 assert.throws(()=>selectOutputCell({...context,regionEvidence:{cellRegions:[]}}),/ownership/);
});
test('whole output reconstruction preserves all numbered nets and clears every local geometry gate',()=>{
 const f=fixture(),baseline=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const plan=planOutputCell(f.records,f),source=compileSourcePlan(baseline,plan).source;
 const twin=predictSourceCandidate(source,{baselineSource:baseline,baselineGeometry:f.model,baselineNets:f.nets});
 const model=enrichNetLabels(twin.model,source);model._labelCoverage={complete:true};
 assert.deepEqual(twin.nets,f.nets);assert.equal(plan.validate(source).pass,true);
 for(const check of [m=>checkAdjacency(m,{nets:twin.nets}),checkNoCross,checkNoThru,checkNoOverlap,checkWireThruText,checkLabelCrowd,checkLabelAlign,checkFlagOrient,
  m=>checkConnectorMountingPins(m,{nets:twin.nets,profiles:f.profiles})]){
  const r=check(model);assert.equal(r.conform,true,JSON.stringify(r));
 }
 const grounds=model.netflags.filter(f=>f.net==='GND');assert.equal(grounds.length,4);
 assert.equal(grounds.filter(f=>f.rotation===90).length,1);
 assert.ok(!checkConnectorMountingPins(model,{nets:twin.nets,profiles:f.profiles}).deviations.some(d=>d.kind==='connector-mount-cross-side-return'));
 assert.ok(plan.add.every(r=>/^[a-f0-9]{16}$/.test(r.head.id)));
 const out=model.netflags.find(f=>f.kind==='sig'&&f.net==='OUT');assert.ok(out.y<=model.components.find(c=>c.designator==='D9').pins[1].y);
 assert.throws(()=>planOutputCell(f.records,{...f,model}),/presentation tails|proven functional cell/);
});
test('output role inference excludes incomplete, differently oriented and high-side patterns',()=>{
 for(const change of [f=>f.nets.Q9[2]='VDD',f=>f.model.components[0].pins[0].rot=0,f=>f.model.components=f.model.components.filter(c=>c.designator!=='D9'),f=>f.model.netflags=f.model.netflags.filter(f=>f.net!=='CTRL')]){
  const f=fixture();change(f);assert.deepEqual(inferLowSideOutputCells(f.model,{nets:f.nets,classify:classOfNet}),[]);
  assert.throws(()=>planOutputCell(f.records,f),/proven functional cell/);
 }
});
test('output reconstruction rejects shared physical roots and unsupported mounting escapes',()=>{
 const f=fixture();f.model.components.push({id:'external',designator:'U9',bbox:box(60,200,65,205),pins:[{num:'1',x:75,y:200}]});
 assert.throws(()=>planOutputCell(f.records,f),/shared physical/);
 const g=fixture();g.model.components.find(c=>c.designator==='J9').pins[4].rot=0;
 assert.throws(()=>planOutputCell(g.records,g),/mounting-return pattern/);
 const h=fixture();h.model.netflags.find(f=>f.id==='connector-power').nameBox.maxX+=10;
 assert.throws(()=>planOutputCell(h.records,h),/escape lane/);
});
