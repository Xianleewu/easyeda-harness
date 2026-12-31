import test from 'node:test';
import assert from 'node:assert/strict';
import {planSupplyReturn} from './source_supply_return.mjs';
import {checkAdjacency,checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkLabelAlign,checkFlagAlign,checkFlagOrient} from './token_conformance.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {selectSupplyReturnCell} from './category_repair.mjs';

const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY}),R=(type,id,atom)=>({head:{type,id},atom});
function fixture(){
  const components=[{id:'device',designator:'U9',x:100,y:100,rotation:0,bbox:box(79.5,79.5,120.5,120.5),attrs:[],pins:[
    {num:'1',x:60,y:110,rot:180,len:20},{num:'2',x:60,y:100,rot:180,len:20},{num:'3',x:60,y:90,rot:180,len:20},
    {num:'4',x:140,y:110,rot:0,len:20},{num:'5',x:140,y:100,rot:0,len:20},{num:'6',x:140,y:90,rot:0,len:20}]},
    {id:'series',designator:'L9',x:170,y:110,rotation:0,bbox:box(153.5,109.5,186.5,114.5),attrs:[],pins:[{num:'1',x:150,y:110,rot:180,len:4},{num:'2',x:190,y:110,rot:0,len:4}]},
    {id:'bridge',designator:'C11',x:100,y:160,rotation:180,bbox:box(89.5,151.5,110.5,168.5),attrs:[],pins:[{num:'1',x:120,y:160,rot:0,len:10},{num:'2',x:80,y:160,rot:180,len:10}]},
    {id:'clamp',designator:'D9',x:170,y:175,rotation:0,bbox:box(162.5,166.5,175.5,183.5),pins:[{num:'1',x:150,y:175,rot:180,len:15},{num:'2',x:190,y:175,rot:0,len:15}],attrs:[
      {key:'Designator',value:'D9',x:150,y:145,valueVisible:true,bbox:box(150,145,159.11,153)},
      {key:'Comment',value:'Schottky',x:150,y:155,valueVisible:true,bbox:box(150,155,174,161.75)}]},
    ...[200,240].map((x,i)=>({id:'cap'+i,designator:'C'+(9+i),x,y:150,rotation:270,bbox:box(x-8.5,139.5,x+8.5,160.5),attrs:[],
      pins:[{num:'1',x,y:170,rot:90,len:10},{num:'2',x,y:130,rot:270,len:10}]}))];
  const records=[];for(const c of components){records.push(R('COMPONENT',c.id,{partId:c.id+'-symbol',x:c.x,y:-c.y,rotation:c.rotation}));
    if(!c.attrs.length)records.push(R('ATTR',c.id+'-ref',{parentId:c.id,key:'Designator',value:c.designator}));
    for(const a of c.attrs)records.push(R('ATTR',c.id+'-'+a.key,{parentId:c.id,key:a.key,value:a.value,x:a.x,y:-a.y,valueVisible:true,rotation:0,align:'LEFT_BOTTOM'}));}
  const wires=[],netflags=[];
  const specs=[['switch','PHASE',[[140,110,145,110],[145,110,150,110],[145,110,145,140],[145,140,105,140],[145,140,145,160],[145,160,120,160],[145,160,145,175],[145,175,150,175]],true,[105,140]],
    ['bridge-wire','BOOST',[[60,110,20,110],[50,110,50,160],[50,160,80,160]],true,[20,110]],
    ['output','VDD',[[190,110,200,110],[200,110,240,110],[240,110,250,110],[250,110,250,80],[200,110,200,130],[240,110,240,130]]],
    ['return0','GND',[[200,170,200,205],[200,205,185,205],[190,175,200,175]]],
    ['return1','GND',[[240,170,240,205],[240,205,225,205]]],
    ['input','VIN',[[140,100,160,100],[160,100,160,70],[160,70,210,70]]],
    ['owner-ground','GND',[[60,100,30,100]]],['feedback','BIAS',[[60,90,20,90]],true,[20,90]],['enable','ENABLE',[[140,90,150,90]]]];
  for(const [id,net,lines,visible=false,at] of specs){records.push(R('WIRE',id,{}));
    for(const [i,l] of lines.entries()){records.push(R('LINE',id+i,{lineGroup:id,startX:l[0],startY:-l[1],endX:l[2],endY:-l[3]}));wires.push({id:id+'#'+i,net,line:l});}
    records.push(R('ATTR',id+'-name',{parentId:id,key:'NET',value:net,valueVisible:visible,...(at?{x:at[0],y:-at[1],rotation:0,align:'LEFT_BOTTOM'}:{})}));
    if(visible)netflags.push({kind:'sig',wireId:id,net,x:at[0],y:at[1],align:'LEFT_BOTTOM',alignMode:6,bbox:box(at[0],at[1],at[0]+24,at[1]+6.75)});
  }
  for(const [id,net,x,y,rotation,bbox] of [['ground0','GND',185,205,270,box(165.5,194.5,175.5,215.5)],['ground1','GND',225,205,270,box(205.5,194.5,215.5,215.5)],
    ['supply','VDD',250,80,180,box(244.5,69.5,255.5,75.5)]]){
    records.push(R('COMPONENT',id,{partId:net==='GND'?'ground-symbol':'supply-symbol',x,y:-y,rotation}),
      R('ATTR',id+'-name',{parentId:id,key:'Global Net Name',value:net,valueVisible:net!=='GND',x,y:-60,rotation:0,align:'CENTER_TOP'}));
    netflags.push({id,net,x,y,rotation,nameVisible:net!=='GND',bbox,...(net==='GND'?{}:{nameBox:box(244,53.25,256,60)})});
  }
  return {records,model:{components,wires,netflags},nets:{U9:{1:'BOOST',2:'GND',3:'BIAS',4:'PHASE',5:'VIN',6:'ENABLE'},
    L9:{1:'PHASE',2:'VDD'},D9:{1:'PHASE',2:'GND'},C11:{1:'PHASE',2:'BOOST'},C9:{1:'GND',2:'VDD'},C10:{1:'GND',2:'VDD'}},
    cellId:'conversion',cellRegions:[{id:'conversion',members:components.map(c=>c.designator)}]};
}
test('supply shunt detector uses numbered rail roles rather than a flag-distance window',()=>{
  const f=fixture(),defects=checkAdjacency(f.model,{nets:f.nets}).deviations.filter(d=>d.kind==='supply-shunt-wrong-side');
  assert.equal(defects.length,2);assert.equal(defects[0].groundPin,'1');assert.equal(defects[0].powerPin,'2');
  assert.deepEqual(defects[0].pins[0].at,[200,170]);
  assert.equal(selectSupplyReturnCell({actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:defects}],regionEvidence:{cellRegions:f.cellRegions}}),'conversion');
  f.model.components[4].pins[0].x+=5;
  assert.equal(checkAdjacency(f.model,{nets:f.nets}).deviations.filter(d=>d.kind==='supply-shunt-wrong-side').length,1,'horizontal/non-collinear support is outside this vertical rule');
});
test('supply return constructs the full local cell without changing any numbered net',()=>{
  const f=fixture(),baselineSource=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n'),p=planSupplyReturn(f.records,f);
  const source=compileSourcePlan(baselineSource,p).source,c=predictSourceCandidate(source,{baselineSource,baselineGeometry:f.model,baselineNets:f.nets});
  const model=enrichNetLabels(c.model,source);assert.deepEqual(c.nets,f.nets);assert.equal(p.validate(source).pass,true);
  assert.ok(p.drop.has('return1')&&p.drop.has('ground1'));assert.equal(p.edit.get('cap0').rotation,90);
  for(const check of [m=>checkAdjacency(m,{nets:c.nets}),checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkLabelAlign,checkFlagAlign,checkFlagOrient]){
    const r=check(model);assert.equal(r.conform,true,JSON.stringify(r));}
});
test('supply return refuses shared source roots, unsupported pin banks and ambiguous topology',()=>{
  const f=fixture();f.model.components.push({designator:'J9',pins:[{num:'1',x:250,y:110}]});
  assert.throws(()=>planSupplyReturn(f.records,f),/shared external corridor/);
  const g=fixture();g.model.components[0].pins[0].rot=0;assert.throws(()=>planSupplyReturn(g.records,g),/opposing horizontal/);
  const h=fixture();h.nets.D9[1]='OTHER';assert.throws(()=>planSupplyReturn(h.records,h),/one local clamp/);
});
