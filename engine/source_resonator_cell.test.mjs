import test from 'node:test';
import assert from 'node:assert/strict';
import {planResonatorCell} from './source_resonator_cell.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {checkAdjacency,checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkLabelAlign,checkFlagAlign} from './token_conformance.mjs';
import {selectResonatorCell,selectAutomaticRepair} from './category_repair.mjs';
import {buildRegionEvidence} from './region_evidence.mjs';
import {parseSource} from '../assert_source.mjs';
import {planResonatorNameRow} from './source_resonator_names.mjs';

const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY}),R=(type,id,atom)=>({head:{type,id},atom});
function fixture(){
  const model={components:[{id:'owner',designator:'U9',x:100,y:200,rotation:0,bbox:box(80,140,120,260),attrs:[],pins:[
    {num:'5',x:70,y:180,rot:180,len:10},{num:'6',x:70,y:170,rot:180,len:10},{num:'7',x:70,y:150,rot:180,len:10}]},
    {id:'resonator',designator:'Y9',x:100,y:40,rotation:0,bbox:box(79.5,19.5,120.5,60.5),attrs:[
      {key:'Designator',value:'Y9',x:80,y:-5,valueVisible:true,bbox:box(80,-5,89,3)},
      {key:'Comment',value:'16MHz',x:80,y:4,valueVisible:true,bbox:box(80,4,102,12)}],pins:[
      {num:'1',x:70,y:30,rot:180,len:10},{num:'3',x:130,y:50,rot:0,len:10},
      {num:'2',x:130,y:30,rot:0,len:10},{num:'4',x:70,y:50,rot:180,len:10}]}],wires:[],netflags:[]};
  const records=[];
  for(const c of model.components){records.push(R('COMPONENT',c.id,{partId:c.id+'-symbol',x:c.x,y:-c.y,rotation:c.rotation}));
    if(!c.attrs.length)records.push(R('ATTR',c.id+'-ref',{parentId:c.id,key:'Designator',value:c.designator}));
    for(const a of c.attrs)records.push(R('ATTR',c.id+'-'+a.key,{parentId:c.id,key:a.key,value:a.value,x:a.x,y:-a.y,valueVisible:true,rotation:0,align:'LEFT_BOTTOM'}));}
  const specs=[['upper','PHASE_A',[70,180,30,180]],['lower','PHASE_B',[70,170,30,170]],['owner-gnd','GND',[70,150,40,150]],
    ['remote-upper','PHASE_A',[130,50,160,50]],['remote-lower','PHASE_B',[70,30,40,30]],['case-right','GND',[130,30,160,30]],['case-left','GND',[70,50,40,50]]];
  for(const [id,net,line] of specs){records.push(R('WIRE',id,{}),R('LINE',id+'-line',{lineGroup:id,startX:line[0],startY:-line[1],endX:line[2],endY:-line[3]}));
    model.wires.push({id,net,line});
    if(net==='GND'){
      const x=line[2],y=line[3],right=x>line[0],rotation=right?90:270;
      records.push(R('COMPONENT',id+'-flag',{partId:'ground-symbol',x,y:-y,rotation}),R('ATTR',id+'-name',{parentId:id+'-flag',key:'Global Net Name',value:'GND',valueVisible:false}));
      model.netflags.push({id:id+'-flag',net:'GND',x,y,rotation,nameVisible:false,bbox:box(x+(right?9.5:-19.5),y-10.5,x+(right?19.5:-9.5),y+10.5)});
    }else{const x=line[2],y=line[3],align=x<line[0]?'LEFT_BOTTOM':'RIGHT_BOTTOM';
      records.push(R('ATTR',id+'-name',{parentId:id,key:'NET',value:net,x,y:-y,valueVisible:true,align,rotation:0}));
      model.netflags.push({kind:'sig',wireId:id,net,x,y,align,alignMode:align==='LEFT_BOTTOM'?6:8,bbox:box(x,y-7,x+25,y)});}
  }
  const cellRegions=[{id:'core',module:'main',members:['U9'],compactWith:['clock']},{id:'clock',module:'main',members:['Y9'],compactWith:['core']}];
  return {model,records,nets:{U9:{5:'PHASE_A',6:'PHASE_B',7:'GND'},Y9:{1:'PHASE_B',3:'PHASE_A',2:'GND',4:'GND'}},cellId:'clock',cellRegions,
    moduleRegions:[{id:'main',members:['U9','Y9']}]};
}
const baseline=f=>f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
function candidate(f){const plan=planResonatorCell(f.records,f),source=compileSourcePlan(baseline(f),plan).source;
  const twin=predictSourceCandidate(source,{baselineSource:baseline(f),baselineGeometry:f.model,baselineNets:f.nets});
  return {plan,source,...twin,model:enrichNetLabels(twin.model,source)};}

test('resonator detector reports both numbered complementary ends despite four-pad package and remote labels',()=>{
  const f=fixture(),r=checkAdjacency(f.model,{nets:f.nets});assert.equal(r.deviations.length,1);
  const d=r.deviations[0];assert.equal(d.kind,'local-resonator-not-direct');assert.equal(d.component,'U9');
  assert.deepEqual(d.pins.map(p=>p.direct),[false,false]);assert.deepEqual(d.pins[0].servedAt,[70,170]);
  const q=selectResonatorCell({actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:[d]}],regionEvidence:{cellRegions:f.cellRegions}});
  assert.equal(q,'clock');
});

test('complete resonator cell preserves every numbered net and constructs clear signal, flag and annotation corridors',()=>{
  const f=fixture(),c=candidate(f);assert.equal(c.plan.validate(c.source).pass,true);
  assert.ok(c.model.components.find(c=>c.designator==='Y9').bbox.maxX<c.model.components.find(c=>c.designator==='U9').pins[0].x);
  assert.deepEqual(c.nets,f.nets);assert.ok(c.plan.drop.has('remote-upper')&&c.plan.drop.has('remote-lower'));
  for(const check of [m=>checkAdjacency(m,{nets:c.nets}),checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkLabelAlign,checkFlagAlign]){
    const r=check(c.model);assert.equal(r.conform,true,JSON.stringify(r));}
});

test('resonator batch translates added paths with the complete module to retain its declared reading row',()=>{
  const f=fixture();f.moduleRegions[0].readingRow={id:'row',axis:'y',align:'center',at:130};
  const c=candidate(f),region=buildRegionEvidence(c.model,f.moduleRegions)[0];
  assert.ok(Math.abs((region.contentBox.minY+region.contentBox.maxY)/2-130)<=2.5);
  assert.equal(c.plan.validate(c.source).pass,true);assert.deepEqual(c.nets,f.nets);
});

test('resonator repair refuses shared source roots, cross-module owners and incompatible pin banks',()=>{
  const f=fixture();f.model.components.push({designator:'J9',pins:[{num:'1',x:160,y:50}]});
  assert.throws(()=>planResonatorCell(f.records,f),/shared physical corridor/);
  const g=fixture();g.cellRegions[0].module='other';assert.throws(()=>planResonatorCell(g.records,g),/same module/);
  const h=fixture();h.model.components[0].pins[0].rot=0;assert.throws(()=>planResonatorCell(h.records,h),/common left-side/);
});

test('connected resonator presentation tails produce object evidence and a complete net-preserving repair',()=>{
  const f=fixture(),good=candidate(f),records=parseSource(good.source),add=[];
  for(const label of records.filter(r=>r.head.type==='ATTR'&&r.atom.key==='NET'&&r.atom.valueVisible)){
    const a=label.atom,host=records.find(r=>r.head.type==='LINE'&&r.atom.lineGroup===a.parentId&&r.atom.startY===r.atom.endY&&r.atom.startY===a.y&&[r.atom.startX,r.atom.endX].includes(a.x));
    assert.ok(host);const l=host.atom,x=a.x,y=a.y,outer=x+(a.align==='LEFT_BOTTOM'?-40:40);
    a.y+=30;a.x=outer;
    add.push(R('LINE',host.head.id+'-tail',{...l,startX:x,endX:x,startY:y,endY:y+30}),
      R('LINE',host.head.id+'-name-leaf',{...l,startX:x,endX:outer,startY:y+30,endY:y+30}));
  }
  records.push(...add);const source=baseline({records});
  const bad=predictSourceCandidate(source,{baselineSource:good.source,baselineGeometry:good.model,baselineNets:good.nets});
  bad.model=enrichNetLabels(bad.model,source);
  const finding=checkAdjacency(bad.model,{nets:bad.nets}).deviations.find(d=>d.kind==='local-resonator-label-tail');
  assert.ok(finding);assert.equal(finding.labels.length,2);assert.ok(finding.labels.every(l=>l.at[1]<finding.expectedRow&&l.bbox));
  assert.equal(selectResonatorCell({actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:[finding]}],regionEvidence:{cellRegions:f.cellRegions}}),'clock');
  const plan=planResonatorNameRow(records,{...f,model:bad.model,nets:bad.nets,designator:'Y9'});
  const fixedSource=compileSourcePlan(source,plan).source,fixed=predictSourceCandidate(fixedSource,{baselineSource:source,baselineGeometry:bad.model,baselineNets:bad.nets});
  fixed.model=enrichNetLabels(fixed.model,fixedSource);assert.deepEqual(fixed.nets,f.nets);assert.equal(plan.validate(fixedSource).pass,true);
  for(const check of [m=>checkAdjacency(m,{nets:fixed.nets}),checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkLabelAlign,checkFlagAlign])
    assert.equal(check(fixed.model).conform,true,JSON.stringify(check(fixed.model)));
});

test('a physically connected resonator with a wire crossing the case flag shaft is rejected and repaired as a complete cell',()=>{
  const f=fixture(),good=candidate(f),records=parseSource(good.source);
  const flag=good.model.netflags.find(p=>p.kind!=='sig'&&p.rotation===270&&p.y<150);
  const wire=records.find(r=>r.head.type==='ATTR'&&r.atom.key==='NET'&&r.atom.value==='PHASE_A').atom.parentId;
  records.push(R('LINE','cross-case-shaft',{lineGroup:wire,startX:flag.x-5,endX:flag.x-5,startY:-(flag.y-5),endY:-(flag.y+5)}));
  const source=baseline({records}),bad=predictSourceCandidate(source,{baselineSource:good.source,baselineGeometry:good.model,baselineNets:good.nets});
  bad.model=enrichNetLabels(bad.model,source);
  const findings=checkNoThru(bad.model).deviations;
  assert.equal(findings.length,1);assert.equal(findings[0].kind,'wire-through-flag-terminal');assert.deepEqual(findings[0].refs,['Y9']);
  const context={actionQueue:[{token:'T-NOTHRU',priority:1,deviations:findings}],regionEvidence:{cellRegions:f.cellRegions}};
  assert.deepEqual(selectAutomaticRepair(context),{category:'resonator-cell',cell:'clock'});
  assert.throws(()=>selectResonatorCell({...context,actionQueue:[{priority:0,token:'T-DRC'},...context.actionQueue]}),/higher-priority/);
  assert.throws(()=>selectResonatorCell({...context,actionQueue:[{token:'T-NOTHRU',priority:1,deviations:[{...findings[0],refs:['J9']}]}]}),/exclusive resonator/);
  const plan=planResonatorCell(records,{...f,model:bad.model,nets:bad.nets}),fixedSource=compileSourcePlan(source,plan).source;
  const fixed=predictSourceCandidate(fixedSource,{baselineSource:source,baselineGeometry:bad.model,baselineNets:bad.nets});
  fixed.model=enrichNetLabels(fixed.model,fixedSource);assert.deepEqual(fixed.nets,f.nets);assert.equal(plan.validate(fixedSource).pass,true);
  for(const check of [m=>checkAdjacency(m,{nets:fixed.nets}),checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkLabelAlign,checkFlagAlign])
    assert.equal(check(fixed.model).conform,true,JSON.stringify(check(fixed.model)));
  assert.ok(fixed.model.netflags.filter(p=>p.kind==='sig').every(label=>fixed.model.components.find(c=>c.designator==='Y9').pins
    .some(p=>fixed.nets.Y9[p.num]===label.net&&Math.abs(p.y-label.y)<1e-6)));
});
