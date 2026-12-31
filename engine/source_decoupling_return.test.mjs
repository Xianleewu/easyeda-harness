import test from 'node:test';
import assert from 'node:assert/strict';
import {planSupplyReturn} from './source_supply_return.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {checkAdjacency,checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkFlagAlign,checkFlagOrient,checkCellSpacing} from './token_conformance.mjs';
import {planVerticalDecoupling} from './source_vertical_decoupling.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {parseSource} from '../assert_source.mjs';
import {buildRegionEvidence} from './region_evidence.mjs';
import {planSupportCellSeparation} from './source_support_partition.mjs';

const B=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY}),R=(type,id,atom)=>({head:{type,id},atom});
function fixture(){
  const model={components:[{id:'owner',designator:'U9',x:100,y:100,rotation:0,bbox:B(79.5,79.5,120.5,120.5),attrs:[],pins:[
    {num:'1',x:60,y:110,rot:180,len:20},{num:'2',x:60,y:100,rot:180,len:20},{num:'3',x:60,y:90,rot:180,len:20}]},
    {id:'support',designator:'C9',x:80,y:170,rotation:270,bbox:B(71.5,159.5,88.5,180.5),pins:[{num:'1',x:80,y:190,rot:90,len:10},{num:'2',x:80,y:150,rot:270,len:10}],attrs:[
      {key:'Designator',value:'C9',x:50,y:165,valueVisible:true,bbox:B(50,165,58,171.75)},
      {key:'Comment',value:'100nF',x:50,y:175,valueVisible:true,bbox:B(50,175,67,181.75)}]}],wires:[],netflags:[]};
  const records=[];for(const c of model.components){records.push(R('COMPONENT',c.id,{partId:c.id+'-symbol',x:c.x,y:-c.y,rotation:c.rotation}));
    if(!c.attrs.length)records.push(R('ATTR',c.id+'-ref',{parentId:c.id,key:'Designator',value:c.designator}));
    for(const a of c.attrs)records.push(R('ATTR',c.id+'-'+a.key,{parentId:c.id,key:a.key,value:a.value,x:a.x,y:-a.y,valueVisible:true,rotation:0,align:'LEFT_BOTTOM'}));}
  const specs=[['supply','VDD',[[60,110,50,110],[60,100,50,100],[50,100,50,110],[50,110,50,130],[50,130,80,130],[80,130,220,130],[80,150,80,130]]],
    ['return','GND',[[80,190,80,220],[80,220,65,220]]],['owner-return','GND',[[60,90,40,90]]]];
  for(const [id,net,lines] of specs){records.push(R('WIRE',id,{}),R('ATTR',id+'-name',{parentId:id,key:'NET',value:net,valueVisible:false}));
    for(const [i,l] of lines.entries()){records.push(R('LINE',id+i,{lineGroup:id,startX:l[0],startY:-l[1],endX:l[2],endY:-l[3]}));model.wires.push({id:id+'#'+i,net,line:l});}}
  for(const [id,net,x,y,rotation,bbox,nameBox] of [['ground','GND',65,220,270,B(45.5,209.5,55.5,230.5),null],
    ['power','VDD',220,130,270,B(224.5,124.5,230.5,135.5),B(235.5,126,248,134)]]){
    records.push(R('COMPONENT',id,{partId:id+'-symbol',x,y:-y,rotation}),R('ATTR',id+'-value',{parentId:id,key:'Global Net Name',value:net,valueVisible:!!nameBox,x:235.5,y:-130,align:'LEFT_MIDDLE'}));
    model.netflags.push({id,net,x,y,rotation,bbox,nameBox,nameVisible:!!nameBox});}
  return {records,model,nets:{U9:{1:'VDD',2:'VDD',3:'GND'},C9:{1:'GND',2:'VDD'}},cellId:'support-cell',cellRegions:[{id:'support-cell',members:['U9','C9']}]};
}
test('decoupling return rebuilds a conventional shared owner supply bank and preserves every numbered net',()=>{
  const f=fixture(),baselineSource=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n'),p=planSupplyReturn(f.records,f);
  const source=compileSourcePlan(baselineSource,p).source,c=predictSourceCandidate(source,{baselineSource,baselineGeometry:f.model,baselineNets:f.nets}),model=enrichNetLabels(c.model,source);
  assert.deepEqual(c.nets,f.nets);assert.equal(p.validate(source).pass,true);assert.equal(p.edit.get('support').rotation,90);
  assert.ok(p.drop.has('supply6')&&p.drop.has('supply5'),'complete old wandering bank is replaced');
  const cap=model.components.find(c=>c.designator==='C9');
  assert.equal(cap.pins[0].x,cap.pins[1].x);assert.ok(cap.pins[1].y>cap.pins[0].y,'supply above return');
  for(const check of [m=>checkAdjacency(m,{nets:c.nets}),checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkFlagAlign,checkFlagOrient]){
    const r=check(model);assert.equal(r.conform,true,JSON.stringify(r));}
});
test('decoupling return refuses an off-bank owner and a ground root shared with another component',()=>{
  const f=fixture();f.model.components[0].pins[0].rot=0;assert.throws(()=>planSupplyReturn(f.records,f),/same-side owner supply bank/);
  const g=fixture();g.model.components.push({designator:'J9',pins:[{num:'1',x:65,y:220}]});
  assert.throws(()=>planSupplyReturn(g.records,g),/another cell or component/);
});

test('horizontal decoupling is diagnosed by numbered rails and reconstructed vertically before a live write',()=>{
 const f=fixture(),cap=f.model.components[1];
 Object.assign(cap,placeGeom(localGeom(cap),cap.x,cap.y,0,false));
 f.records.find(r=>r.head.id==='support').atom.rotation=0;
 const changes={supply6:[100,170,100,130],return0:[60,170,60,220],return1:[60,220,65,220]};
 for(const [id,l] of Object.entries(changes)){
  const r=f.records.find(r=>r.head.id===id);Object.assign(r.atom,{startX:l[0],startY:-l[1],endX:l[2],endY:-l[3]});
  f.model.wires.find(w=>w.id===(id.startsWith('supply')?'supply#6':'return#'+id.slice(-1))).line=l;
 }
 const diagnostic=checkAdjacency(f.model,{nets:f.nets}).deviations.find(d=>d.kind==='supply-shunt-horizontal');
 assert.equal(diagnostic.designator,'C9');assert.deepEqual(diagnostic.pins[0].at,[60,170]);
 const baselineSource=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const plan=planVerticalDecoupling(f.records,f),source=compileSourcePlan(baselineSource,plan).source;
 const twin=predictSourceCandidate(source,{baselineSource,baselineGeometry:f.model,baselineNets:f.nets});
 assert.deepEqual(twin.nets,f.nets);assert.equal(plan.validate(source).pass,true);
 assert.equal(checkAdjacency(twin.model,{nets:twin.nets}).conform,true);
});

test('compact decoupling requires a real cell overlap and keeps its flag above the bus junction',()=>{
 const f=fixture();assert.throws(()=>planVerticalDecoupling(f.records,{...f,compact:true}),/measured overlapping cell/);
 f.cellRegions[0].module='main';f.cellRegions.push({id:'peer',module:'main',members:['U8']});
 f.model.components.push({id:'peer',designator:'U8',x:250,y:160,rotation:0,bbox:B(230,140,270,180),attrs:[],pins:[]});
 f.nets.U8={};
 f.records.push(R('COMPONENT','peer',{partId:'peer-symbol',x:250,y:-160,rotation:0}),R('ATTR','peer-ref',{parentId:'peer',key:'Designator',value:'U8'}));
 assert.ok(checkCellSpacing(f.model,{cellRegions:buildRegionEvidence(f.model,f.cellRegions)}).deviations.some(d=>d.kind==='cell-overlap'));
 const baselineSource=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n'),plan=planVerticalDecoupling(f.records,{...f,compact:true});
 const source=compileSourcePlan(baselineSource,plan).source,twin=predictSourceCandidate(source,{baselineSource,baselineGeometry:f.model,baselineNets:f.nets}),model=enrichNetLabels(twin.model,source);
 assert.deepEqual(twin.nets,f.nets);assert.equal(plan.validate(source).pass,true);
 for(const check of [checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkFlagAlign,checkFlagOrient])assert.equal(check(model).conform,true,JSON.stringify(check(model)));
 assert.equal(checkCellSpacing(model,{cellRegions:buildRegionEvidence(model,f.cellRegions)}).conform,true);
});

test('existing vertical decoupling reflow derives its return floor from the declared upstream cell relation',()=>{
 const f=fixture(),baselineSource=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const goodSource=compileSourcePlan(baselineSource,planVerticalDecoupling(f.records,f)).source;
 const good=predictSourceCandidate(goodSource,{baselineSource,baselineGeometry:f.model,baselineNets:f.nets});
 const model=enrichNetLabels(good.model,goodSource),records=parseSource(goodSource);
 model.components.push({id:'peer',designator:'U8',x:350,y:190,rotation:0,bbox:B(330,170,370,210),attrs:[],pins:[]});
 good.nets.U8={};f.nets.U8={};
 records.push(R('COMPONENT','peer',{partId:'peer-symbol',x:350,y:-190,rotation:0}),R('ATTR','peer-ref',{parentId:'peer',key:'Designator',value:'U8'}));
 const cells=[{id:f.cellId,module:'main',members:['U9','C9'],flowTo:[{cell:'peer',axis:'y',direction:'decreasing'}],relatedTo:['peer']},{id:'peer',module:'main',members:['U8']}];
 const before=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const plan=planVerticalDecoupling(records,{...f,model,nets:good.nets,cellRegions:cells,reflow:true}),source=compileSourcePlan(before,plan).source;
 const twin=predictSourceCandidate(source,{baselineSource:before,baselineGeometry:model,baselineNets:good.nets});
 assert.deepEqual(twin.nets,f.nets);assert.equal(plan.validate(source).pass,true);
 assert.ok(twin.model.netflags.find(f=>f.id==='ground').bbox.minY>=250);
 assert.throws(()=>planVerticalDecoupling(records,{...f,model,nets:good.nets,cellRegions:cells.map(c=>({...c,flowTo:[]})),reflow:true}),/spacing violation/);
});

test('complete upper support separation preserves every numbered graph and removes the measured cell intrusion',()=>{
 const f=fixture(),initial=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const coreSource=compileSourcePlan(initial,planVerticalDecoupling(f.records,f)).source;
 const core=predictSourceCandidate(coreSource,{baselineSource:initial,baselineGeometry:f.model,baselineNets:f.nets});
 const model=enrichNetLabels(core.model,coreSource),coreRecords=parseSource(coreSource),records=[...coreRecords];
 const moveBox=b=>b?{...b,minY:b.minY+160,maxY:b.maxY+160}:b;
 const copied=structuredClone(model);
 for(const c of copied.components){c.id='input-'+c.id;c.designator=c.designator==='U9'?'U8':'C8';c.y+=160;c.bbox=moveBox(c.bbox);
  for(const p of c.pins)p.y+=160;for(const a of c.attrs){if(Number.isFinite(a.y))a.y+=160;a.bbox=moveBox(a.bbox);if(a.key==='Designator')a.value=c.designator;}}
 for(const w of copied.wires){w.id='input-'+w.id;w.line[1]+=160;w.line[3]+=160;}
 for(const a of copied.netflags){a.id='input-'+a.id;if(a.wireId)a.wireId='input-'+a.wireId;a.y+=160;a.bbox=moveBox(a.bbox);a.nameBox=moveBox(a.nameBox);
  for(const attr of a.attrs||[]){if(Number.isFinite(attr.y))attr.y+=160;attr.bbox=moveBox(attr.bbox);}}
 model.components.push(...copied.components);model.wires.push(...copied.wires);model.netflags.push(...copied.netflags);
 for(const r of coreRecords){const c=structuredClone(r);if(c.head.id)c.head.id='input-'+c.head.id;
  if(c.atom.parentId)c.atom.parentId='input-'+c.atom.parentId;if(c.atom.lineGroup)c.atom.lineGroup='input-'+c.atom.lineGroup;
  if(Number.isFinite(c.atom.y))c.atom.y-=160;if(Number.isFinite(c.atom.startY))c.atom.startY-=160;if(Number.isFinite(c.atom.endY))c.atom.endY-=160;
  if(c.head.type==='ATTR'&&c.atom.key==='Designator')c.atom.value=c.atom.value==='U9'?'U8':'C8';records.push(c);}
 const nets={...f.nets,U8:{...f.nets.U9},C8:{...f.nets.C9}},cells=[{id:'core',module:'main',members:['U9','C9'],relatedTo:['input']},
  {id:'input',module:'main',members:['U8','C8'],relatedTo:['core'],flowTo:[{cell:'core',axis:'y',direction:'decreasing'}]}];
 const before=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 assert.ok(checkCellSpacing(model,{cellRegions:buildRegionEvidence(model,cells)}).deviations.some(d=>d.kind==='cell-overlap'));
 const plan=planSupportCellSeparation(records,{model,nets,cellId:'input',cellRegions:cells,
  moduleRegions:[{id:'main',members:['U9','C9','U8','C8'],readingRow:{axis:'y',align:'center',at:270}}]});
 const source=compileSourcePlan(before,plan).source,twin=predictSourceCandidate(source,{baselineSource:before,baselineGeometry:model,baselineNets:nets}),fixed=enrichNetLabels(twin.model,source);
 assert.deepEqual(twin.nets,nets);assert.equal(plan.validate(source).pass,true);
 assert.equal(checkCellSpacing(fixed,{cellRegions:buildRegionEvidence(fixed,cells)}).conform,true);
 for(const check of [m=>checkAdjacency(m,{nets:twin.nets}),checkNoCross,checkNoThru,checkWireThruText,checkTextOverlap,checkFlagAlign,checkFlagOrient])
  assert.equal(check(fixed).conform,true,JSON.stringify(check(fixed)));
});
