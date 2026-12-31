import test from 'node:test';
import assert from 'node:assert/strict';
import {checkCellSpacing} from './token_conformance.mjs';
import {planCellFlow} from './source_cell_flow.mjs';
import {selectCellFlow} from './category_repair.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {buildRegionEvidence} from './region_evidence.mjs';

const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY});
const R=(type,id,atom)=>({head:{type,id},atom});
function fixture(){
  const components=[['a','P7',60,50],['b','P8',100,150]].map(([id,designator,x,y])=>({id,designator,x,y,rotation:0,
    bbox:box(x-10,y-10,x+10,y+10),pins:[{num:'1',x:x+20,y,rot:0,len:10}],attrs:[]}));
  const records=[],wires=[];
  for(const c of components){records.push(R('COMPONENT',c.id,{partId:'generic',x:c.x,y:-c.y,rotation:0}),
    R('ATTR',c.id+'-ref',{parentId:c.id,key:'Designator',value:c.designator}),R('WIRE',c.id+'-wire',{}),
    R('LINE',c.id+'-line',{lineGroup:c.id+'-wire',startX:c.x+20,startY:-c.y,endX:c.x+40,endY:-c.y}),
    R('ATTR',c.id+'-net',{parentId:c.id+'-wire',key:'NET',value:'BUS',valueVisible:false}));
    wires.push({id:c.id+'-wire',net:'BUS',line:[c.x+20,c.y,c.x+40,c.y]});}
  return {records,model:{components,wires,netflags:[]},nets:{P7:{1:'BUS'},P8:{1:'BUS'}},cellId:'entry',
    cellRegions:[{id:'entry',module:'chain',members:['P7'],compactWith:['stage'],flowTo:[{cell:'stage',axis:'y',direction:'decreasing'}]},
      {id:'stage',module:'chain',members:['P8']}],moduleRegions:[{id:'chain',members:['P7','P8'],readingRow:{id:'row',axis:'y',align:'center',at:100}}]};
}
test('cell flow reports reversed measured boxes before compact spacing can waive the check',()=>{
  const f=fixture(),regions=buildRegionEvidence(f.model,f.cellRegions),r=checkCellSpacing(f.model,{cellRegions:regions});
  assert.equal(r.deviations.length,1);const d=r.deviations[0];
  assert.equal(d.kind,'cell-flow-reversed');assert.equal(d.gap,-120);assert.equal(d.suggestedShift,160);
  assert.deepEqual(d.peerBox,regions[1].contentBox);
  assert.equal(selectCellFlow({actionQueue:[{token:r.token,priority:5,deviations:r.deviations}]}),'entry');
  assert.throws(()=>selectCellFlow({actionQueue:[{token:'T-NOTHRU',priority:1},{token:r.token,priority:5,deviations:r.deviations}]}),/higher-priority/);
  for(const [axis,direction] of [['x','increasing'],['x','decreasing'],['y','increasing'],['y','decreasing']]){
    const cell={id:'a',module:'m',box:box(-10,-10,30,30),contentBox:box(0,0,20,20),compactWith:['b'],flowTo:[{cell:'b',axis,direction}]};
    const peer={id:'b',module:'m',box:box(60,60,100,100),contentBox:box(70,70,90,90)};
    const result=checkCellSpacing({cellRegions:[cell,peer]});
    assert.equal(result.conform,direction==='increasing');
    if(!result.conform)assert.equal(result.deviations[0].axis,axis);
  }
});
test('cell flow rigidly moves full source roots, preserves nets, and restores the module row in one batch',()=>{
  const f=fixture(),baselineSource=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
  const p=planCellFlow(f.records,f),source=compileSourcePlan(baselineSource,p).source;
  const c=predictSourceCandidate(source,{baselineSource,baselineGeometry:f.model,baselineNets:f.nets});
  const cells=buildRegionEvidence(c.model,f.cellRegions),module=buildRegionEvidence(c.model,f.moduleRegions)[0];
  assert.equal(checkCellSpacing(c.model,{cellRegions:cells}).conform,true);
  assert.equal(cells[0].contentBox.minY-cells[1].contentBox.maxY,40);
  assert.equal((module.contentBox.minY+module.contentBox.maxY)/2,100);
  assert.deepEqual(c.nets,f.nets);assert.equal(p.validate(source).pass,true);
  assert.equal(p.add.length,0);assert.equal(p.drop.size,0);
  assert.ok(p.edit.has('a-line')&&p.edit.has('b-line'));
});
test('cell flow rejects malformed, duplicate, missing and cross-module peer contracts',()=>{
  for(const flowTo of [null,{},[{cell:'absent',axis:'y',direction:'decreasing'}],[{cell:'entry',axis:'y',direction:'decreasing'}],
    [{cell:'stage',axis:'z',direction:'decreasing'}],[{cell:'stage',axis:'y',direction:'wrong'}],
    [{cell:'stage',axis:'y',direction:'decreasing'},{cell:'stage',axis:'y',direction:'decreasing'}]]){
    const f=fixture();f.cellRegions[0].flowTo=flowTo;
    assert.ok(checkCellSpacing(f.model,{cellRegions:buildRegionEvidence(f.model,f.cellRegions)}).deviations.some(d=>d.kind==='cell-flow-invalid'));
  }
  const f=fixture();f.cellRegions[1].module='other';
  assert.ok(checkCellSpacing(f.model,{cellRegions:buildRegionEvidence(f.model,f.cellRegions)}).deviations.some(d=>d.kind==='cell-flow-invalid'));
});

test('cell reconstruction retains the actual functional anchor row without centering its enlarged support envelope',()=>{
 const f=fixture();f.moduleRegions[0].readingRow.anchor='P8';
 const baselineSource=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const plan=planCellFlow(f.records,f),source=compileSourcePlan(baselineSource,plan).source;
 const twin=predictSourceCandidate(source,{baselineSource,baselineGeometry:f.model,baselineNets:f.nets});
 assert.equal(twin.model.components.find(c=>c.designator==='P8').y,100);
 const region=buildRegionEvidence(twin.model,f.moduleRegions)[0];
 assert.notEqual((region.contentBox.minY+region.contentBox.maxY)/2,100);
 assert.deepEqual(twin.nets,f.nets);assert.equal(plan.validate(source).pass,true);
 assert.equal(checkCellSpacing(twin.model,{cellRegions:buildRegionEvidence(twin.model,f.cellRegions)}).conform,true);
});
test('cell flow refuses a shared physical root or more than one reversed relation',()=>{
  const f=fixture();
  // Add an orthogonal branch that explicitly contacts both cells.
  f.model.wires[0].line=[120,50,120,150];f.model.components[0].pins[0].x=120;
  assert.throws(()=>planCellFlow(f.records,f),/shared physical corridor/);
  const g=fixture();g.cellRegions[0].flowTo.push({cell:'stage',axis:'x',direction:'decreasing'});
  assert.throws(()=>planCellFlow(g.records,g),/one measured reversed relation/);
});
