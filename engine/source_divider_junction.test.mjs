import test from 'node:test';
import assert from 'node:assert/strict';
import {planDividerJunction} from './source_divider_junction.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {checkAdjacency} from './token_conformance.mjs';
import {enrichNetLabels} from './source_labels.mjs';

const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY}),R=(type,id,atom)=>({head:{type,id},atom});
function fixture(){
  const model={components:[{id:'owner',designator:'U9',x:220,y:100,rotation:0,bbox:box(210,80,230,120),attrs:[],pins:[
    {num:'1',x:190,y:90,rot:180},{num:'2',x:190,y:100,rot:180,noConnected:true},{num:'3',x:190,y:110,rot:180,noConnected:true}]}],wires:[],netflags:[]};
  const records=[R('COMPONENT','owner',{partId:'owner-symbol',x:220,y:-100,rotation:0}),R('ATTR','owner-ref',{parentId:'owner',key:'Designator',value:'U9'})];
  for(const [ref,y,net] of [['R9',70,'VDD'],['R8',130,'GND']]){
    const attrs=[{key:'Designator',value:ref,x:89.5,y:y-22.5,valueVisible:true,bbox:box(89.5,y-22.5,98.5,y-14.5)},
      {key:'Comment',value:'10k',x:89.5,y:y-13.5,valueVisible:true,bbox:box(89.5,y-13.5,103.5,y-6.5)}];
    model.components.push({id:ref,designator:ref,x:100,y,rotation:0,bbox:box(89.5,y-4.5,110.5,y+4.5),attrs,
      pins:[{num:'1',x:80,y,rot:180},{num:'2',x:120,y,rot:0}]});
    records.push(R('COMPONENT',ref,{partId:'resistor-symbol',x:100,y:-y,rotation:0}));
    for(const a of attrs)records.push(R('ATTR',ref+'-'+a.key,{parentId:ref,key:a.key,value:a.value,x:a.x,y:-a.y,valueVisible:true,rotation:0,align:'LEFT_BOTTOM'}));
    for(const [root,line,name] of [[ref+'-node',[80,y,50,y],'CTRL'],[ref+'-rail',[120,y,150,y],net]]){
      records.push(R('WIRE',root,{}),R('LINE',root+'-line',{lineGroup:root,startX:line[0],startY:-line[1],endX:line[2],endY:-line[3]}));
      model.wires.push({id:root,net:name,line});
      if(name==='CTRL'){
        records.push(R('ATTR',root+'-label',{parentId:root,key:'NET',value:name,x:50,y:-y,valueVisible:true,align:'LEFT_BOTTOM'}));
        model.netflags.push({kind:'sig',wireId:root,net:name,x:50,y,bbox:box(50,y-7,66,y)});
      }else{
        const ground=net==='GND';
        records.push(R('COMPONENT',root+'-flag',{partId:ground?'ground-symbol':'supply-symbol',x:150,y:-y,rotation:ground?90:270}),
          R('ATTR',root+'-name',{parentId:root+'-flag',key:'Global Net Name',value:net,x:165,y:-y,valueVisible:!ground,align:'LEFT_MIDDLE'}));
        model.netflags.push({id:root+'-flag',net,x:150,y,rotation:ground?90:270,nameVisible:!ground,
          bbox:ground?box(159.5,y-10.5,169.5,y+10.5):box(154.5,y-5.5,160.5,y+5.5),nameBox:ground?null:box(165,y-4,181,y+4)});
      }
    }
  }
  records.push(R('WIRE','owner-node',{}),R('LINE','owner-node-line',{lineGroup:'owner-node',startX:190,startY:-90,endX:170,endY:-90}),
    R('ATTR','owner-node-label',{parentId:'owner-node',key:'NET',value:'CTRL',x:170,y:-90,valueVisible:true,align:'LEFT_BOTTOM'}));
  model.wires.push({id:'owner-node',net:'CTRL',line:[190,90,170,90]});model.netflags.push({kind:'sig',wireId:'owner-node',net:'CTRL',x:170,y:90,bbox:box(170,83,186,90)});
  return {records,model,nets:{U9:{1:'CTRL'},R9:{1:'CTRL',2:'VDD'},R8:{1:'CTRL',2:'GND'}},cellId:'divider',cellRegions:[{id:'divider',members:['R9','R8','U9'],contentBox:box(0,-30,240,200)}]};
}

test('divider repair preserves numbered rails and joins both resistor ends into one labelled source root',()=>{
  const f=fixture(),plan=planDividerJunction(f.records,f);
  const baseline=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
  const source=compileSourcePlan(baseline,plan).source;
  const twin=predictSourceCandidate(source,{baselineSource:baseline,baselineGeometry:f.model,baselineNets:f.nets});
  assert.equal(plan.validate(source).pass,true);
  const adjacency=checkAdjacency(enrichNetLabels(twin.model,source),{nets:twin.nets});
  assert.equal(adjacency.conform,true,JSON.stringify(adjacency.deviations));
  assert.deepEqual(twin.nets.R9,f.nets.R9);assert.deepEqual(twin.nets.R8,f.nets.R8);
  assert.ok(plan.drop.has('R8-node'));
  assert.equal(plan.edit.get('R9').rotation,90);assert.equal(plan.edit.get('R8').rotation,270);
});

test('divider repair rejects physical sharing with another cell before producing a source candidate',()=>{
  const f=fixture();f.model.components.push({designator:'J9',pins:[{num:'1',x:50,y:70}]});
  assert.throws(()=>planDividerJunction(f.records,f),/shared physical corridor/);
});
