import test from 'node:test';
import assert from 'node:assert/strict';
import {planLocalSignalNames} from './source_local_names.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {checkAdjacency,checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkLabelAlign,checkFlagAlign,checkLabelCrowd} from './token_conformance.mjs';
import {selectLocalNameCell,selectAutomaticRepair} from './category_repair.mjs';
const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY}),R=(type,id,atom)=>({head:{type,id},atom});
function fixture(){
 const components=[{id:'owner',designator:'U9',x:100,y:100,rotation:0,bbox:box(80,80,120,120),attrs:[],pins:[
  {num:'1',x:70,y:100,rot:180,len:10},{num:'2',x:130,y:100,rot:0,len:10},{num:'3',x:70,y:90,rot:180,len:10,noConnected:true}]},
  {id:'support',designator:'C9',x:100,y:160,rotation:180,bbox:box(89.5,151.5,110.5,168.5),pins:[
   {num:'1',x:80,y:160,rot:180,len:10},{num:'2',x:120,y:160,rot:0,len:10}],attrs:[
   {key:'Designator',value:'C9',x:116,y:151,valueVisible:true,bbox:box(116,151,124,158)},
   {key:'Comment',value:'100nF',x:116,y:160,valueVisible:true,bbox:box(116,160,136,167)}]}];
 const records=[];for(const c of components){records.push(R('COMPONENT',c.id,{partId:c.id+'-symbol',x:c.x,y:-c.y,rotation:c.rotation}));
  if(!c.attrs.length)records.push(R('ATTR',c.id+'-ref',{parentId:c.id,key:'Designator',value:c.designator}));
  for(const a of c.attrs)records.push(R('ATTR',c.id+'-'+a.key,{parentId:c.id,key:a.key,value:a.value,x:a.x,y:-a.y,valueVisible:true,align:'LEFT_BOTTOM',rotation:0}));}
 const specs=[['left','N_A',[[70,100,50,100],[50,100,50,160],[50,160,80,160],[50,120,20,120]],[20,120],'LEFT_BOTTOM'],
  ['right','N_B',[[130,100,145,100],[145,100,145,160],[145,160,120,160],[145,120,180,120]],[180,120],'RIGHT_BOTTOM']],wires=[];
 for(const [wire,net,lines,at,align] of specs){records.push(R('WIRE',wire,{}),R('ATTR',wire+'-name',{parentId:wire,key:'NET',value:net,x:at[0],y:-at[1],valueVisible:true,rotation:0,align}));
  lines.forEach((l,i)=>{records.push(R('LINE',wire+i,{lineGroup:wire,startX:l[0],startY:-l[1],endX:l[2],endY:-l[3]}));wires.push({id:wire+'#'+i,net,line:l});});}
 const source=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 return {records,source,model:enrichNetLabels({components,wires,netflags:[]},source),nets:{U9:{1:'N_A',2:'N_B'},C9:{1:'N_A',2:'N_B'}},
  cellId:'support-cell',cellRegions:[{id:'support-cell',members:['U9','C9']}]};
}
test('direct local bridge names have terminal-row evidence and repair preserves both complete numbered graphs',()=>{
 const f=fixture(),findings=checkAdjacency(f.model,{nets:f.nets}).deviations;
 const tails=findings.filter(d=>d.kind==='local-support-name-tail');
 assert.equal(tails.length,2);assert.ok(tails.every(d=>d.wireId&&d.bbox&&d.expectedRows.includes(160)));
 assert.equal(findings.filter(d=>d.kind==='local-support-bridge-slack').length,1);
 const context={actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:findings}],regionEvidence:{cellRegions:f.cellRegions}};
 assert.equal(selectLocalNameCell(context),'support-cell');assert.deepEqual(selectAutomaticRepair(context),{category:'local-names',cell:'support-cell'});
 const plan=planLocalSignalNames(f.records,f),source=compileSourcePlan(f.source,plan).source;
 const twin=predictSourceCandidate(source,{baselineSource:f.source,baselineGeometry:f.model,baselineNets:f.nets}),model=enrichNetLabels(twin.model,source);
 assert.deepEqual(twin.nets,f.nets);assert.equal(plan.validate(source).pass,true);
 const support=model.components.find(c=>c.id==='support');
 assert.equal(model.netflags.filter(f=>f.kind==='sig').length,2);assert.ok(model.netflags.every(f=>f.y===support.y));
 assert.equal(checkAdjacency(model,{nets:twin.nets}).deviations.some(d=>d.kind==='local-support-bridge-slack'),false,
  'the complete annotation reflow and bridge normalization leave no reducible corridor');
 for(const check of [m=>checkAdjacency(m,{nets:twin.nets}),checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkLabelAlign,checkFlagAlign])
  assert.equal(check(model).conform,true,JSON.stringify(check(model)));
});
test('a naming leaf that serves another part cannot be peeled and incomplete allocation cannot authorize a batch',()=>{
 const f=fixture();f.model.components.push({designator:'J9',pins:[{num:'1',x:20,y:120}]});
 assert.throws(()=>planLocalSignalNames(f.records,f),/contains a component terminal/);
 const g=fixture();g.cellRegions[0].members=['C9'];assert.throws(()=>planLocalSignalNames(g.records,g),/crosses functional cells/);
 const h=fixture();h.model.netflags[0].bbox.minX-=80;assert.throws(()=>planLocalSignalNames(h.records,h),/do not fit/);
});

function inlineFixture(){
 const f=fixture();f.records=f.records.filter(r=>!['left3','right3'].includes(r.head.id));
 for(const [wire,x,width,align] of [['left',80,14,'RIGHT_BOTTOM'],['right',120,36,'LEFT_BOTTOM']]){
  const r=f.records.find(r=>r.head.id===wire+'-name');Object.assign(r.atom,{x,y:-160,align});
 }
 f.source=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const labels=enrichNetLabels({netflags:[]},f.source).netflags;
 f.model._netLabelGeometry=labels.map(l=>({id:l.sourceAttrId,net:l.net,x:l.x,y:l.y,align:l.align,rotation:l.rotation,style:l.style,
  bbox:box(l.net==='N_A'?66:120,160,l.net==='N_A'?80:156,168)}));
 f.model._requireRenderedLabels=true;f.model.wires=f.model.wires.filter(w=>!['left#3','right#3'].includes(w.id));
 f.records.find(r=>r.head.id==='left1').atom.endY=-130;
 f.records.push(R('LINE','left-split',{lineGroup:'left',startX:50,startY:-130,endX:50,endY:-160}));
 f.model.wires.find(w=>w.id==='left#1').line[3]=130;
 f.model.wires.push({id:'left#9',net:'N_A',line:[50,130,50,160]});
 f.records.push(R('LINE','right4',{lineGroup:'right',startX:145,startY:-160,endX:145,endY:-180}));
 f.model.wires.push({id:'right#4',net:'N_B',line:[145,160,145,180]});
 f.source=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 f.model=enrichNetLabels({...f.model,netflags:[]},f.source);
 f.cellRegions[0].box=box(0,0,220,220);return f;
}
test('measured inline names allocate both bridge limbs together, widening only an exclusive spine when the grid has no feasible translation',()=>{
 const f=inlineFixture(),crowd=checkLabelCrowd(f.model,{nets:f.nets});
 assert.ok(crowd.deviations.some(d=>d.kind==='local-support-name-corridor'&&d.designator==='C9'&&d.wireId==='right'));
 assert.equal(checkWireThruText(f.model).conform,false);
 const context={actionQueue:[{priority:1,token:'T-NOTHRU-TEXT',deviations:checkWireThruText(f.model).deviations},
  {priority:2,token:'T-LABEL-CROWD',deviations:crowd.deviations}],regionEvidence:{cellRegions:f.cellRegions}};
 assert.deepEqual(selectAutomaticRepair(context),{category:'local-names',cell:'support-cell'});
 const plan=planLocalSignalNames(f.records,f),source=compileSourcePlan(f.source,plan).source;
 const twin=predictSourceCandidate(source,{baselineSource:f.source,baselineGeometry:f.model,baselineNets:f.nets}),model=enrichNetLabels(twin.model,source);
 assert.deepEqual(twin.nets,f.nets);assert.equal(plan.validate(source).pass,true);
 assert.equal(model.components.find(c=>c.id==='support').x,85);
 assert.ok(model.wires.some(w=>w.id.startsWith('left#')&&w.line[0]===45&&w.line[2]===45));
 for(const check of [m=>checkLabelCrowd(m,{nets:twin.nets}),checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkLabelAlign,checkFlagAlign])
  assert.equal(check(model).conform,true,JSON.stringify(check(model)));
 const shared=inlineFixture();shared.records.push(R('LINE','tap',{lineGroup:'left',startX:50,startY:-130,endX:40,endY:-130}));
 assert.throws(()=>planLocalSignalNames(shared.records,shared),/shared or noncanonical/);
 const unallocated=inlineFixture();delete unallocated.cellRegions[0].box;
 assert.throws(()=>planLocalSignalNames(unallocated.records,unallocated),/allocated lateral space/);
 const unrelated=structuredClone(context);unrelated.actionQueue[0].deviations.push({kind:'wire-through-text',net:'OTHER'});
 assert.throws(()=>selectAutomaticRepair(unrelated),/unrelated higher-priority/);
});
