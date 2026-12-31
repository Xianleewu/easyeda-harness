import test from 'node:test';
import assert from 'node:assert/strict';
import {planLocalClamp} from './source_local_clamp.mjs';
import {checkAdjacency,checkWireThruText} from './token_conformance.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';

const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY}),R=(type,id,atom)=>({head:{type,id},atom});
function fixture(){
  const model={components:[
    {id:'owner',designator:'U9',x:100,y:100,rotation:0,bbox:box(80,80,120,120),attrs:[],pins:[{num:'1',x:130,y:100,rot:0},{num:'2',x:70,y:100,rot:180},{num:'3',x:70,y:90,rot:180}]},
    {id:'series',designator:'L9',x:170,y:100,rotation:0,bbox:box(154,99,186,105),attrs:[],pins:[{num:'1',x:150,y:100,rot:180},{num:'2',x:190,y:100,rot:0}]},
    {id:'output',designator:'C9',value:'22uF',x:230,y:150,rotation:270,bbox:box(221.5,139.5,238.5,160.5),attrs:[],pins:[{num:'1',x:230,y:170,rot:90},{num:'2',x:230,y:130,rot:270}]},
    {id:'diode',designator:'D9',x:40,y:50,rotation:180,bbox:box(34.5,41.5,47.5,58.5),pins:[{num:'1',name:'K',x:60,y:50,rot:0},{num:'2',name:'A',x:20,y:50,rot:180}],attrs:[
      {key:'Designator',value:'D9',x:34.5,y:23.5,valueVisible:true,bbox:box(34.5,23.5,44,31.5)},
      {key:'Comment',value:'Schottky',x:34.5,y:32.5,valueVisible:true,bbox:box(34.5,32.5,58.5,39.25)}]}
  ],wires:[],netflags:[]};
  const records=[];
  for(const c of model.components){
    records.push(R('COMPONENT',c.id,{partId:c.id+'-symbol',x:c.x,y:-c.y,rotation:c.rotation}),R('ATTR',c.id+'-ref',{parentId:c.id,key:'Designator',value:c.designator}));
    for(const a of c.attrs){const id=a.key==='Designator'?c.id+'-ref':c.id+'-value';
      const old=records.findIndex(r=>r.head.id===id);if(old>=0)records.splice(old,1);
      records.push(R('ATTR',id,{parentId:c.id,key:a.key,value:a.value,x:a.x,y:-a.y,valueVisible:true,align:'LEFT_BOTTOM',rotation:0}));}
  }
  const wires=[['junction','SWITCH',[[130,100,140,100],[140,100,150,100],[140,100,140,160]]],
    ['remote','SWITCH',[[60,50,90,50]]],['old-return','GND',[[20,50,0,50]]],
    ['output-net','VDD',[[190,100,230,100],[230,100,230,130]]],['return','GND',[[230,170,230,220],[230,220,250,220]]],
    ['owner-supply','VDD',[[70,100,50,100]]],['owner-return','GND',[[70,90,50,90]]]];
  for(const [id,net,lines] of wires){records.push(R('WIRE',id,{}));for(const [i,l] of lines.entries()){
    records.push(R('LINE',id+i,{lineGroup:id,startX:l[0],startY:-l[1],endX:l[2],endY:-l[3]}));model.wires.push({id:id+'#'+i,net,line:l});}
    records.push(R('ATTR',id+'-net',{parentId:id,key:'NET',value:net,valueVisible:false}));
  }
  for(const [id,wireId,x,y] of [['old-flag','old-return',0,50],['return-flag','return',250,220]]){
    records.push(R('COMPONENT',id,{partId:'ground-symbol',x,y:-y,rotation:90}),R('ATTR',id+'-name',{parentId:id,key:'Global Net Name',value:'GND',valueVisible:false}));
    model.netflags.push({id,net:'GND',x,y,rotation:90,nameVisible:false,bbox:box(x+9.5,y-10.5,x+19.5,y+10.5)});
  }
  return {model,records,nets:{U9:{1:'SWITCH',2:'VDD',3:'GND'},L9:{1:'SWITCH',2:'VDD'},C9:{1:'GND',2:'VDD'},D9:{1:'SWITCH',2:'GND'}},
    cellId:'catch',cellRegions:[{id:'catch',members:['U9','L9','C9','D9'],contentBox:box(-30,0,280,250)}]};
}

test('catch detector identifies the numbered remote branch only for a proven device/inductor junction',()=>{
  const f=fixture(),report=checkAdjacency(f.model,{nets:f.nets});report.deviations=report.deviations.filter(d=>d.kind.startsWith('local-clamp'));
  assert.equal(report.deviations.length,1);const d=report.deviations[0];
  assert.equal(d.kind,'local-clamp-not-direct');assert.equal(d.pin,'1');assert.equal(d.railPin,'2');assert.equal(d.series,'L9');
  assert.deepEqual(d.at,[60,50]);assert.deepEqual(d.servedAt,[130,100]);
  f.model.components=f.model.components.filter(c=>c.designator!=='L9');
  assert.equal(checkAdjacency(f.model,{nets:f.nets}).deviations.some(d=>d.kind.startsWith('local-clamp')),false);
  const g=fixture();g.nets.D9[1]='VDD';
  assert.equal(checkAdjacency(g.model,{nets:g.nets}).deviations.some(d=>d.kind.startsWith('local-clamp')),false);
});

test('catch repair keeps cathode/anode nets, uses existing local roots and reflows the complete annotation pair',()=>{
  const f=fixture(),plan=planLocalClamp(f.records,f);
  const baseline=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
  const source=compileSourcePlan(baseline,plan).source,twin=predictSourceCandidate(source,{baselineSource:baseline,baselineGeometry:f.model,baselineNets:f.nets});
  assert.equal(plan.edit.get('diode').rotation,0);assert.ok(plan.drop.has('old-flag')&&plan.drop.has('remote')&&plan.drop.has('old-return'));
  assert.equal(plan.drop.has('return-flag'),false);assert.equal(plan.validate(source).pass,true);
  assert.deepEqual(twin.nets.D9,f.nets.D9);
  assert.equal(checkAdjacency(twin.model,{nets:twin.nets}).deviations.filter(d=>d.kind.startsWith('local-clamp')).length,0);
  assert.ok(checkAdjacency(twin.model,{nets:twin.nets}).deviations.some(d=>d.kind==='supply-shunt-wrong-side'),'catch repair does not silently accept the separately inverted supply shunt');
  assert.equal(checkWireThruText(enrichNetLabels(twin.model,source)).conform,true);
});

test('catch repair refuses shared old roots, a nonlocal output cap and absent return corridor',()=>{
  const f=fixture();f.model.components.push({designator:'J9',pins:[{num:'1',x:90,y:50}]});
  assert.throws(()=>planLocalClamp(f.records,f),/shared physical corridor/);
  const g=fixture();g.model.wires=g.model.wires.filter(w=>w.id!=='output-net#1');
  assert.throws(()=>planLocalClamp(g.records,g),/not physically connected/);
  const h=fixture();h.model.wires=h.model.wires.filter(w=>w.id!=='return#0');
  assert.throws(()=>planLocalClamp(h.records,h),/roots are ambiguous/);
});
