import test from 'node:test';
import assert from 'node:assert/strict';
import {planConnectorReturn} from './source_connector_return.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {checkConnectorMountingPins,checkNoCross,checkNoThru,checkNoOverlap,checkWireThruText} from './token_conformance.mjs';
import {rootsAt} from './series_feed_roles.mjs';
import {stageSourceGroundFlags} from './source_netflag_stage.mjs';
import {prepareOfflineApiCandidate} from './api_compile.mjs';
import {auditSourcePrimitiveInstantiation} from './candidate_preflight.mjs';
const R=(type,id,atom)=>({head:{type,id},atom});
function fixture(){
 const c={id:'connector',designator:'J9',x:10,y:20,rotation:0,bbox:{minX:0,minY:0,maxX:20,maxY:40},attrs:[],pins:[
  {num:'1',name:'1',x:-10,y:20,rot:180,noConnected:true},{num:'2',name:'2',x:10,y:50,rot:90},{num:'3',name:'3',x:10,y:-10,rot:270}]};
 const paths=[[10,50,10,60],[10,60,30,60],[10,-10,10,-20],[10,-20,30,-20],[30,-20,30,60],[30,60,30,80],[30,80,10,80]];
 const records=[R('COMPONENT',c.id,{partId:'connector-symbol',x:10,y:-20,rotation:0}),
  R('ATTR','ref',{parentId:c.id,key:'Designator',value:'J9'}),R('WIRE','return',{}),
  ...paths.map((p,i)=>R('LINE','line'+i,{lineGroup:'return',startX:p[0],startY:-p[1],endX:p[2],endY:-p[3]})),
  R('COMPONENT','flag',{partId:'ground-symbol',x:10,y:-80,rotation:270}),
  R('ATTR','flag-net',{parentId:'flag',key:'Global Net Name',value:'GND',valueVisible:false})];
 const model={components:[c],wires:paths.map((p,i)=>({id:'return#'+i,net:'',line:p})),
  netflags:[{id:'flag',net:'GND',x:10,y:80,rotation:270,bbox:{minX:-9.5,minY:69.5,maxX:0.5,maxY:90.5},nameVisible:false}]};
 return {records,model,nets:{J9:{1:'',2:'GND',3:'GND'}},profiles:[{ref:'J9',pins:{2:{role:'mount'},3:{role:'mount'}}}],
  cellId:'interface',cellRegions:[{id:'interface',members:['J9']}]};
}
test('mount return reconstruction preserves every numbered net and all outward pin escapes',()=>{
 const f=fixture(),plan=planConnectorReturn(f.records,f);
 assert.equal(plan.drop.size,7);
 assert.equal(plan.edit.has('connector'),false);
 const source=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const candidate=compileSourcePlan(source,plan).source;
 const twin=predictSourceCandidate(candidate,{baselineSource:source,baselineGeometry:f.model,baselineNets:f.nets});
 assert.deepEqual(twin.nets,f.nets);assert.equal(plan.validate(candidate).pass,true);
 assert.equal(checkConnectorMountingPins(twin.model,{nets:twin.nets,profiles:f.profiles}).conform,true);
 for(const check of [checkNoCross,checkNoThru,checkNoOverlap,checkWireThruText])assert.equal(check(twin.model).conform,true,JSON.stringify(check(twin.model)));
 const flag=twin.model.netflags.find(g=>g.id==='flag');assert.deepEqual([flag.x,flag.y,flag.rotation],[10,-25,0]);
 assert.equal(twin.model.netflags.length,2);assert.ok(twin.model.netflags.every(f=>f.nameVisible===false));
 assert.notDeepEqual(rootsAt(twin.model,twin.model.components[0].pins[1]),rootsAt(twin.model,twin.model.components[0].pins[2]));
});
test('mount return refuses a shared component corridor before editing',()=>{
 const f=fixture();f.model.components.push({id:'other',designator:'U9',pins:[{num:'1',x:30,y:30}]});
 assert.throws(()=>planConnectorReturn(f.records,f),/shared ground root/);
});
test('two tabs on one side share one local bus while the opposite side stays separate',()=>{
 const f=fixture(),p={num:'4',name:'4',x:-5,y:50,rot:90};
 f.model.components[0].pins.push(p);f.nets.J9[4]='GND';f.profiles[0].pins[4]={role:'mount'};
 for(const [i,l] of [[-5,50,-5,60],[-5,60,10,60]].entries()){
  f.records.push(R('LINE','extra'+i,{lineGroup:'return',startX:l[0],startY:-l[1],endX:l[2],endY:-l[3]}));
  f.model.wires.push({id:'return#'+(7+i),line:l,net:''});
 }
 const baseline=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const plan=planConnectorReturn(f.records,f),source=compileSourcePlan(baseline,plan).source;
 const twin=predictSourceCandidate(source,{baselineSource:baseline,baselineGeometry:f.model,baselineNets:f.nets});
 assert.deepEqual(twin.nets,f.nets);assert.equal(twin.model.netflags.length,2);
 const pins=twin.model.components[0].pins;
 assert.deepEqual(rootsAt(twin.model,pins[1]),rootsAt(twin.model,pins[3]));
 assert.notDeepEqual(rootsAt(twin.model,pins[1]),rootsAt(twin.model,pins[2]));
 for(const check of [m=>checkConnectorMountingPins(m,{nets:twin.nets,profiles:f.profiles}),checkNoCross,checkNoThru,checkNoOverlap,checkWireThruText])
  assert.equal(check(twin.model).conform,true,JSON.stringify(check(twin.model)));
});
test('ground staging compiles offline and substitutes the actual API identity without bypassing instantiation gates',async()=>{
 const f=fixture();f.records.unshift({head:{type:'DOCHEAD'},atom:{docType:'SCH_PAGE',uuid:'example',version:1}});
 const baseline=f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const api=stageSourceGroundFlags(f.records,planConnectorReturn(f.records,f));
 assert.equal(api.apiBatches.length,1);assert.match(api.apiBatches[0].code,/createNetFlag\('Ground'/);
 const prepared=await prepareOfflineApiCandidate(api,{baselineSource:baseline});
 const final=compileSourcePlan(prepared.baselineSource,prepared.plan).source;
 assert.equal(auditSourcePrimitiveInstantiation(prepared.baselineSource,final).pass,true);
 assert.equal(auditSourcePrimitiveInstantiation(baseline,final).pass,false);
 const simulated=api.simulateStaged(),synthetic=simulated.apiResult.ids[0],real='actual-api-ground';
 const staged=simulated.source.replaceAll(synthetic,real).replace('"version":1','"version":2'),result={ids:[real]};
 assert.equal(api.validateStaged(staged,result).pass,true);
 const actual=api.transformStaged((await import('./source_transaction.mjs')).readRecords(staged),result);
 const candidate=compileSourcePlan(staged,actual).source;
 assert.equal(candidate.includes(synthetic),false);assert.equal(actual.validate(candidate).pass,true);
 assert.equal(actual.edit.has(undefined),false);assert.match(candidate,/"version":2/);
 const twin=predictSourceCandidate(candidate,{baselineSource:baseline,baselineGeometry:f.model,baselineNets:f.nets});
 assert.deepEqual(twin.nets,f.nets);
 assert.equal(checkConnectorMountingPins(twin.model,{nets:twin.nets,profiles:f.profiles}).conform,true);
 assert.equal(api.validateStaged(staged,{ids:['missing']}).pass,false);
 assert.throws(()=>api.transformStaged(f.records,{ids:['missing']}),/unproven/);
});
