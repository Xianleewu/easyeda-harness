import test from 'node:test';
import assert from 'node:assert/strict';
import {resonatorCompactFindings} from './resonator_compact_geometry.mjs';
import {planResonatorCompact} from './source_resonator_compact.mjs';
import {classOfNet,checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkLabelAlign} from './token_conformance.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {selectResonatorCompactCell,buildResonatorCompactTransform,selectAutomaticRepair} from './category_repair.mjs';
import {resonatorServiceSideFindings} from './resonator_service_side.mjs';
import {planResonatorSide} from './source_resonator_side.mjs';
import {checkAdjacency,checkFlagAlign} from './token_conformance.mjs';
const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY});
function fixture(){
 const records=[],model={components:[],wires:[],netflags:[]},rec=(type,id,atom)=>records.push({head:{type,id},atom});
 const owner={id:'owner',designator:'U9',x:205,y:200,rotation:0,mirror:false,bbox:box(109.5,139.5,300.5,260.5),attrs:[],
  pins:[{num:'1',x:100,y:180,rot:180,len:10},{num:'2',x:100,y:170,rot:180,len:10},{num:'3',x:100,y:150,rot:180,len:10}]};
 const part={id:'resonator',designator:'Y9',x:115,y:80,rotation:0,mirror:false,bbox:box(94.5,59.5,135.5,100.5),attrs:[],
  pins:[{num:'1',x:145,y:90,rot:0,len:10},{num:'3',x:85,y:70,rot:180,len:10},{num:'2',x:85,y:90,rot:180,len:10},{num:'4',x:145,y:70,rot:0,len:10}]};
 for(const c of [owner,part]){model.components.push(c);rec('COMPONENT',c.id,{partId:c.id+'-symbol',x:c.x,y:-c.y,rotation:0});
  rec('ATTR',c.id+'-ref',{parentId:c.id,key:'Designator',value:c.designator,valueVisible:false});}
 for(const [root,net,lines] of [['left','PH_A',[[100,180,50,180],[50,180,50,70],[50,70,85,70]]],
  ['right','PH_B',[[100,170,80,170],[80,170,80,105],[80,105,185,105],[185,105,185,90],[185,90,145,90]]],
  ['caseL','GND',[[85,90,75,90]]],['caseR','GND',[[145,70,160,70]]],['ground','GND',[[100,150,95,150],[95,150,95,135]]]]){
  rec('WIRE',root,{});for(const [i,line] of lines.entries()){model.wires.push({id:root+'#'+i,net,line});
   rec('LINE',root+i,{lineGroup:root,startX:line[0],startY:-line[1],endX:line[2],endY:-line[3]});}
 }
 for(const [id,x,y,rotation,bbox] of [['caseLf',75,90,270,box(55.5,79.5,65.5,100.5)],['caseRf',160,70,90,box(169.5,59.5,179.5,80.5)],
  ['ownerGnd',95,135,0,box(84.5,115.5,105.5,125.5)]]){
  model.netflags.push({id,type:'netflag',net:'GND',x,y,rotation,mirror:false,bbox,nameVisible:false});
  rec('COMPONENT',id,{partId:'ground-symbol',x,y:-y,rotation});rec('ATTR',id+'net',{parentId:id,key:'Global Net Name',value:'GND',valueVisible:false});
 }
 for(const [root,net,x,y,align] of [['left','PH_A',50,70,'LEFT_BOTTOM'],['right','PH_B',185,90,'RIGHT_BOTTOM']]){
  rec('ATTR',root+'net',{parentId:root,key:'NET',value:net,valueVisible:true,x,y:-y,align,rotation:0});
  model.netflags.push({kind:'sig',wireId:root,net,x,y,align,alignMode:align==='LEFT_BOTTOM'?6:8,bbox:box(align==='LEFT_BOTTOM'?x:x-24,y-8,align==='LEFT_BOTTOM'?x+24:x,y)});
 }
 return {model,records,nets:{U9:{1:'PH_A',2:'PH_B',3:'GND'},Y9:{1:'PH_B',3:'PH_A',2:'GND',4:'GND'}},classify:classOfNet,
  cellId:'clock',cellRegions:[{id:'clock',module:'main',members:['Y9'],compactWith:['core']},{id:'core',module:'main',members:['U9'],compactWith:['clock']}]};
}
const source=f=>f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
test('measured owner ground corridor compacts every resonator branch and name with fixed numbered service ends',()=>{
 const f=fixture(),d=resonatorCompactFindings(f.model,f);assert.equal(d.length,1);assert.deepEqual(d[0].target,[115,95]);assert.equal(d[0].saving,40);
 const plan=planResonatorCompact(f.records,f),before=source(f),after=compileSourcePlan(before,plan).source;
 const twin=predictSourceCandidate(after,{baselineSource:before,baselineGeometry:f.model,baselineNets:f.nets});twin.model=enrichNetLabels(twin.model,after);
 assert.deepEqual(twin.nets,f.nets);assert.equal(plan.validate(after).pass,true);
 assert.equal(twin.model.components.find(c=>c.designator==='Y9').y,95);
 assert.equal(twin.model.netflags.find(c=>c.id==='ownerGnd').y,145);
 const terminals=c=>c.pins.map(({num,x,y,rot,len})=>({num,x,y,rot,len}));
 assert.deepEqual(terminals(twin.model.components.find(c=>c.designator==='U9')),terminals(f.model.components[0]));
 assert.deepEqual(resonatorCompactFindings(twin.model,f),[]);
 for(const check of [checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkLabelAlign])assert.equal(check(twin.model).conform,true,JSON.stringify(check(twin.model)));
 assert.equal(plan.edit.get('leftnet').y,-85);assert.equal(plan.edit.get('rightnet').y,-105);
});
test('compaction dispatch requires complete compact-cell ownership and exclusive physical roots',()=>{
 const f=fixture(),context={actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:resonatorCompactFindings(f.model,f)}],regionEvidence:{cellRegions:f.cellRegions}};
 assert.equal(selectResonatorCompactCell(context),'clock');assert.deepEqual(selectAutomaticRepair(context),{category:'resonator-compact',cell:'clock'});
 assert.ok(buildResonatorCompactTransform('/generic/repo').includes('planResonatorCompact'));
 assert.throws(()=>planResonatorCompact(f.records,{...f,cellRegions:f.cellRegions.map(c=>({...c,compactWith:[]}))}),/compact relationship/);
 const shared={...f.model,components:[...f.model.components,{designator:'J9',pins:[{num:'1',x:95,y:140}]}]};
 assert.deepEqual(resonatorCompactFindings(shared,f),[]);
 assert.deepEqual(resonatorCompactFindings({...f.model,wires:f.model.wires.map(w=>w.id==='left#0'?{...w,id:'remote#0'}:w)},f),[]);
});

test('service-side diagnostic locates both numbered paths and the offending body edge; the complete repair preserves nets',()=>{
 const f=fixture(),findings=resonatorServiceSideFindings(f.model,f);
 assert.equal(findings.length,1);assert.equal(findings[0].serviceAxis,100);assert.equal(findings[0].actualBodyEdge,135.5);
 assert.deepEqual(findings[0].pins.map(p=>p.servedPin),['2','1']);assert.ok(findings[0].pins.every(p=>p.path.length>=3));
 f.moduleRegions=[{id:'main',members:['U9','Y9']}];
 const plan=planResonatorSide(f.records,f),before=source(f),after=compileSourcePlan(before,plan).source;
 const twin=predictSourceCandidate(after,{baselineSource:before,baselineGeometry:f.model,baselineNets:f.nets});twin.model=enrichNetLabels(twin.model,after);
 assert.deepEqual(twin.nets,f.nets);assert.equal(plan.validate(after).pass,true);
 assert.deepEqual(resonatorServiceSideFindings(twin.model,{...f,nets:twin.nets}),[]);
 const part=twin.model.components.find(c=>c.designator==='Y9'),owner=twin.model.components.find(c=>c.designator==='U9');
 assert.ok(part.bbox.maxX<owner.pins[0].x);
 for(const check of [m=>checkAdjacency(m,{nets:twin.nets}),checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkLabelAlign,checkFlagAlign])
  assert.equal(check(twin.model).conform,true,JSON.stringify(check(twin.model)));
 assert.deepEqual(selectAutomaticRepair({actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:findings}],regionEvidence:{cellRegions:f.cellRegions}}),{category:'resonator-cell',cell:'clock'});
});

test('service-side construction refuses external terminals, missing allocation and an undeclared compact relationship',()=>{
 const f=fixture();f.moduleRegions=[{id:'main',members:['U9','Y9']}];
 assert.throws(()=>planResonatorSide(f.records,{...f,moduleRegions:[]}),/allocated module/);
 assert.throws(()=>planResonatorSide(f.records,{...f,cellRegions:f.cellRegions.map(c=>({...c,compactWith:[]}))}),/compact service/);
 const shared={...f,model:structuredClone(f.model)};shared.model.components.push({designator:'J9',pins:[{num:'1',x:50,y:180}]});
 assert.throws(()=>planResonatorSide(shared.records,shared),/shared external signal/);
});
