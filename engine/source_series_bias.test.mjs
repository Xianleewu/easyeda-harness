import test from 'node:test';
import assert from 'node:assert/strict';
import {planSeriesBiasJunctions} from './source_series_bias.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {checkAdjacency,checkFlagAlign} from './token_conformance.mjs';
import {enrichNetLabels} from './source_labels.mjs';
const box=(x,y,w,h)=>({minX:x-w,maxX:x+w,minY:y-h,maxY:y+h});
const pin=(num,x,y,rot)=>({num:String(num),x,y,rot});
function fixture(){
 const model={components:[],netflags:[],wires:[]},records=[];
 const rec=(type,id,atom)=>records.push({head:{type,id},atom});
 const part=(id,x,y,pins)=>{
  rec('COMPONENT',id,{x,y:-y,rotation:0,partId:id});
  const attrs=[];
  for(const [key,value,dy] of [['Designator',id,22],['Specification','value',12]]){
   rec('ATTR',id+key,{key,value,parentId:id,valueVisible:true,x,y:-y-dy,rotation:0,align:'CENTER_MIDDLE'});
   attrs.push({key,value,valueVisible:true,x,y:y+dy,bbox:box(x,y+dy,7,4)});
  }
  model.components.push({id,designator:id,x,y,bbox:box(x,y,10,5),rotation:0,pins,attrs});
 };
 part('U9',300,150,[pin(1,280,150,180),pin(2,320,150,0),pin(3,300,170,90)]);
 part('R1',100,150,[pin(2,120,150,0),pin(1,80,150,180)]);
 part('R2',100,60,[pin(2,120,60,0),pin(1,80,60,180)]);
 const wire=(id,x,y,end,net)=>{
  rec('WIRE',id,{});rec('LINE',id+'l',{lineGroup:id,startX:x,startY:-y,endX:end,endY:-y});
  model.wires.push({id,line:[x,y,end,y],net});
  if(net==='GND')return;
  const align=end<x?'LEFT_BOTTOM':'RIGHT_BOTTOM';
  rec('ATTR',id+'n',{parentId:id,key:'NET',value:net,valueVisible:true,x:end,y:-y,align,rotation:0});
  model.netflags.push({kind:'sig',wireId:id,sourceAttrId:id+'n',x:end,y,net,bbox:box(end,y,12,4)});
 };
 wire('a',280,150,235,'DATA');wire('b',120,150,165,'DATA');wire('c',80,60,35,'DATA');
 wire('d',80,150,35,'INPUT');wire('e',120,60,145,'GND');
 rec('COMPONENT','flag',{partId:'symbol',x:145,y:-60,rotation:90});
 rec('ATTR','ref',{parentId:'flag',key:'Global Net Name',value:'GND',valueVisible:false});
 rec('ATTR','name',{parentId:'flag',key:'Name',value:'GND',valueVisible:true,x:170,y:-60,align:'LEFT_MIDDLE'});
 model.netflags.push({type:'netflag',id:'flag',net:'GND',x:145,y:60,rotation:90,bbox:box(160,60,5,10),nameBox:box(180,60,10,4)});
 return {model,records,nets:{U9:{1:'DATA',2:'',3:''},R1:{1:'INPUT',2:'DATA'},R2:{1:'DATA',2:'GND'}},
  cellRegions:[{id:'cell',members:['U9','R1','R2']}],cellIds:['cell']};
}
test('separate local series and return labels become a single numbered junction',()=>{
 const f=fixture(),plan=planSeriesBiasJunctions(f.records,f);
 const baselineSource=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
 const {source}=compileSourcePlan(baselineSource,plan,{strictPrimitiveIds:true});
 const p=predictSourceCandidate(source,{baselineSource,baselineGeometry:f.model,baselineNets:f.nets});
 const model=enrichNetLabels(p.model,source);
 assert.deepEqual(p.nets,f.nets);
 assert.equal(plan.validate(source).pass,true);
 assert.equal(checkAdjacency(model,{nets:f.nets}).conform,true);
 assert.equal(checkFlagAlign(model).conform,true);
 assert.equal(model.netflags.filter(t=>t.net==='DATA').length,1);
 assert.equal(model.wires.filter(t=>t.net==='DATA').length,3);
 assert.equal(plan.edit.get('name').align,'CENTER_TOP');
});
test('a shared or ambiguous branch is never silently removed',()=>{
 const f=fixture();
 f.model.components[0].pins.push(pin(4,145,60,0));
 assert.throws(()=>planSeriesBiasJunctions(f.records,f),/Shared escape/);
 const t=fixture();
 t.model.netflags[0].net='OTHER';
 assert.throws(()=>planSeriesBiasJunctions(t.records,t),/measured name/);
});
