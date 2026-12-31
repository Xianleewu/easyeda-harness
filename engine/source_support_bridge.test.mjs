import test from 'node:test';
import assert from 'node:assert/strict';
import {planLocalSupportBridge} from './source_support_bridge.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {checkAdjacency} from './token_conformance.mjs';

const R=(type,id,atom)=>({head:{type,id},atom}),box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY});
function fixture(){
  const records=[R('COMPONENT','owner',{partId:'owner-symbol',x:100,y:-100,rotation:0}),
    R('ATTR','owner-ref',{parentId:'owner',key:'Designator',value:'U9'}),
    R('COMPONENT','cap',{partId:'cap-symbol',x:140,y:-160,rotation:90}),
    R('ATTR','cap-ref',{parentId:'cap',key:'Designator',value:'C9',x:156,y:-151,valueVisible:true}),
    R('ATTR','cap-value',{parentId:'cap',key:'Comment',value:'100nF',x:156,y:-160,valueVisible:true})];
  const wires=[['left',[[70,100,30,100]]],['remote',[[140,180,140,200],[140,200,115,200]]],
    ['right',[[130,100,135,100],[135,100,135,120],[135,120,95,120],[135,120,140,120],[140,120,140,140]]]];
  const geometry=[];
  for(const [root,lines] of wires){records.push(R('WIRE',root,{}));for(const [i,l] of lines.entries()){
    records.push(R('LINE',root+i,{lineGroup:root,startX:l[0],startY:-l[1],endX:l[2],endY:-l[3]}));
    geometry.push({id:root+'#'+i,net:root==='right'?'RIGHT':'LEFT',line:l});
  }}
  const labels=[['left',30,100,'LEFT'],['remote',115,200,'LEFT'],['right',95,120,'RIGHT']];
  for(const [parentId,x,y,value] of labels)records.push(R('ATTR',parentId+'-label',{parentId,key:'NET',x,y:-y,value,valueVisible:true,align:'LEFT_BOTTOM'}));
  const model={components:[{id:'owner',designator:'U9',x:100,y:100,rotation:0,bbox:box(80,80,120,120),attrs:[],
    pins:[{num:'1',x:70,y:100,rot:180},{num:'2',x:130,y:100,rot:0},{num:'3',x:70,y:90,rot:180,noConnected:true}]},
    {id:'cap',designator:'C9',x:140,y:160,rotation:90,bbox:box(131.5,149.5,148.5,170.5),
      attrs:[{key:'Designator',value:'C9',valueVisible:true,x:156,y:151,bbox:box(156,151,164,158)},
        {key:'Comment',value:'100nF',valueVisible:true,x:156,y:160,bbox:box(156,160,173,167)}],
      pins:[{num:'1',x:140,y:140,rot:270},{num:'2',x:140,y:180,rot:90}]}],wires:geometry,
    netflags:labels.map(([wireId,x,y,net])=>({kind:'sig',wireId,x,y,net,bbox:box(x,y-7,x+25,y)}))};
  return {records,model,nets:{U9:{'1':'LEFT','2':'RIGHT'},C9:{'1':'RIGHT','2':'LEFT'}},cellId:'support',
    cellRegions:[{id:'support',members:['U9','C9'],contentBox:box(0,0,210,240)}]};
}

test('complete local support repair reuses electrical roots and preserves both numbered end nets',()=>{
  const f=fixture(),plan=planLocalSupportBridge(f.records,f);
  assert.equal(plan.edit.get('cap').rotation,180);
  assert.equal(plan.edit.get('cap').x,100);
  assert.ok(plan.drop.has('remote'));
  assert.ok(plan.drop.has('right3')&&plan.drop.has('right4'),'only the exclusive old limb is peeled');
  assert.equal(plan.drop.has('right2'),false,'the shared named branch stays');
  assert.equal(plan.add.length,4);
  const baseline=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
  const candidate=compileSourcePlan(baseline,plan).source;
  const twin=predictSourceCandidate(candidate,{baselineSource:baseline,baselineGeometry:f.model,baselineNets:f.nets});
  assert.equal(checkAdjacency(twin.model,{nets:twin.nets}).conform,true);
  assert.equal(plan.validate(candidate).pass,true);
  assert.equal(twin.nets.C9['1'],'RIGHT');assert.equal(twin.nets.C9['2'],'LEFT');
});

test('support bridge refuses a shared remote root, nonmatching anchor rows, or an unallocated upper corridor',()=>{
  const f=fixture();f.model.components[0].pins[1].y=105;
  f.model.wires.find(w=>w.id==='right#0').line=[130,105,135,105];
  f.model.wires.find(w=>w.id==='right#1').line=[135,105,135,120];
  assert.throws(()=>planLocalSupportBridge(f.records,f),/opposing horizontal/);
  const g=fixture();g.cellRegions[0].contentBox.maxY=130;
  assert.throws(()=>planLocalSupportBridge(g.records,g),/allocated upper corridor/);
  const h=fixture();h.model.components.push({designator:'J9',pins:[{num:'1',x:140,y:200}]});
  assert.throws(()=>planLocalSupportBridge(h.records,h),/remote root serves another/);
});
