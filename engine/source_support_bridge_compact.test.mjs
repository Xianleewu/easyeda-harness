import test from 'node:test';
import assert from 'node:assert/strict';
import {supportBridgeCompactFindings} from './support_bridge_geometry.mjs';
import {planLocalSupportBridge} from './source_support_bridge.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {classOfNet,checkAdjacency,checkNoCross,checkNoThru,checkWireThruText,checkLabelAlign,checkAnnotSide} from './token_conformance.mjs';
import {selectSupportBridgeCell,selectAutomaticRepair} from './category_repair.mjs';
import {shortestWirePath} from './series_feed_roles.mjs';

const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY});
function fixture(){
 const records=[],model={components:[],wires:[],netflags:[]},rec=(type,id,atom)=>records.push({head:{type,id},atom});
 const owner={id:'owner',designator:'U9',x:100,y:100,rotation:0,bbox:box(80,80,120,120),attrs:[],
  pins:[{num:'1',x:60,y:110,rot:180,len:20},{num:'2',x:140,y:110,rot:0,len:20},{num:'3',x:60,y:90,rot:180,len:20,noConnected:true}]};
 const part={id:'bridge',designator:'C9',x:100,y:230,rotation:180,bbox:box(89.5,221.5,110.5,238.5),
  attrs:[{key:'Designator',value:'C9',x:90,y:200,valueVisible:true,bbox:box(90,200,98,207)},
   {key:'Comment',value:'47nF',x:90,y:210,valueVisible:true,bbox:box(90,210,107,217)}],
  pins:[{num:'1',x:120,y:230,rot:0,len:10},{num:'2',x:80,y:230,rot:180,len:10}]};
 const peer={id:'peer',designator:'J9',x:175,y:190,rotation:0,bbox:box(169,184,181,196),attrs:[],pins:[{num:'1',x:160,y:190,rot:180,len:9}]};
 for(const c of [owner,part,peer]){model.components.push(c);rec('COMPONENT',c.id,{partId:c.id+'-symbol',x:c.x,y:-c.y,rotation:c.rotation});
  rec('ATTR',c.id+'-ref',{parentId:c.id,key:'Designator',value:c.designator,valueVisible:false});
  for(const a of c.attrs){const id=c.id+(a.key==='Designator'?'-ref':'-value');
   const old=records.find(r=>r.head.id===id);if(old)old.atom={...a,parentId:c.id,y:-a.y};else rec('ATTR',id,{...a,parentId:c.id,y:-a.y});}
 }
 for(const [root,net,lines] of [['left','PH_A',[[60,110,50,110],[50,110,50,230],[50,230,80,230]]],
  ['right','PH_B',[[140,110,150,110],[150,110,150,190],[150,190,150,230],[120,230,150,230],[150,190,160,190]]]]){
  rec('WIRE',root,{});for(const [i,line] of lines.entries()){model.wires.push({id:root+'#'+i,net,line});
   rec('LINE',root+i,{lineGroup:root,startX:line[0],startY:-line[1],endX:line[2],endY:-line[3]});}
 }
 for(const [root,net,x,align] of [['left','PH_A',80,'RIGHT_BOTTOM'],['right','PH_B',120,'LEFT_BOTTOM']]){
  rec('ATTR',root+'-name',{parentId:root,key:'NET',value:net,x,y:-230,valueVisible:true,align,rotation:0});
  model.netflags.push({kind:'sig',wireId:root,net,x,y:230,align,alignMode:align==='LEFT_BOTTOM'?6:8,
   bbox:box(align==='LEFT_BOTTOM'?x:x-18,223,align==='LEFT_BOTTOM'?x+18:x,230)});
 }
 return {records,model,nets:{U9:{1:'PH_A',2:'PH_B'},C9:{1:'PH_B',2:'PH_A'},J9:{1:'PH_B'}},classify:classOfNet,
  cellId:'support',cellRegions:[{id:'support',members:['U9','C9','J9']}]};
}
const source=f=>f.records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');

test('already connected bridge compacts both paths, annotations and names while retaining a shared tap above the new bridge',()=>{
 const f=fixture(),d=supportBridgeCompactFindings(f.model,f);
 assert.equal(d.length,1);assert.deepEqual(d[0].target,[100,160]);assert.equal(d[0].saving,140);
 assert.equal(checkAdjacency(f.model,{nets:f.nets}).deviations.some(d=>d.kind==='local-support-bridge-slack'),true);
 const plan=planLocalSupportBridge(f.records,f),before=source(f),after=compileSourcePlan(before,plan).source;
 const twin=predictSourceCandidate(after,{baselineSource:before,baselineGeometry:f.model,baselineNets:f.nets});twin.model=enrichNetLabels(twin.model,after);
 assert.deepEqual(twin.nets,f.nets);assert.equal(plan.validate(after).pass,true);
 assert.deepEqual(supportBridgeCompactFindings(twin.model,{...f,nets:twin.nets}),[]);
 for(const c of [f.model.components[0],f.model.components[2]]){
  const actual=twin.model.components.find(p=>p.id===c.id),terminals=p=>p.pins.map(q=>({num:q.num,x:q.x,y:q.y,rot:q.rot,len:q.len,noConnected:!!q.noConnected}));
  assert.deepEqual(terminals(actual),terminals(c));assert.equal(actual.y,c.y);
 }
 assert.equal(plan.drop.has('right2'),true);assert.equal(plan.edit.has('right4'),false);assert.equal(plan.drop.has('right4'),false);
 assert.equal(plan.add.length,1,'the shared spine is split once at the new branch endpoint');
 assert.equal(plan.edit.get('bridge-ref').y,-130);assert.equal(plan.edit.get('bridge-value').y,-140);
 for(const root of ['left','right'])assert.equal(plan.edit.get(root+'-name').y,-160);
 const part=twin.model.components.find(p=>p.id==='bridge'),owner=twin.model.components.find(p=>p.id==='owner');
 const length=part.pins.reduce((sum,p)=>sum+shortestWirePath(twin.model,p.num==='1'?'right':'left',p,owner.pins.find(q=>q.num===(p.num==='1'?'2':'1'))).length,0);
 assert.equal(d[0].branches.reduce((sum,b)=>sum+b.pathLength,0)-length,d[0].saving);
 for(const check of [checkNoCross,checkNoThru,checkWireThruText,checkLabelAlign,checkAnnotSide])assert.equal(check(twin.model).conform,true,JSON.stringify(check(twin.model)));
});

test('bridge compaction fails closed on remote connections, ambiguous owner, blocked corridor and shared terminal limb',()=>{
 const f=fixture(),remote=structuredClone(f.model);remote.wires.find(w=>w.id==='left#0').id='remote#0';
 assert.deepEqual(supportBridgeCompactFindings(remote,f),[]);
 const blocked=structuredClone(f.model);blocked.texts=[{id:'note',bbox:box(85,210,115,220)}];
 assert.deepEqual(supportBridgeCompactFindings(blocked,f),[]);
 const shared=structuredClone(f.model);shared.components[2].pins[0]={num:'1',x:135,y:230,rot:180,len:9};
 assert.deepEqual(supportBridgeCompactFindings(shared,f),[]);
 const ambiguous=structuredClone(f.model);ambiguous.components.push({...structuredClone(ambiguous.components[0]),id:'other',designator:'U8'});
 assert.deepEqual(supportBridgeCompactFindings(ambiguous,{...f,nets:{...f.nets,U8:f.nets.U9}}),[]);
 assert.throws(()=>planLocalSupportBridge(f.records,{...f,cellRegions:[{id:'support',members:['C9']}]}),/cross functional cells/);
});

test('automatic support category selects the whole compactable bridge cell',()=>{
 const f=fixture(),context={actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:supportBridgeCompactFindings(f.model,f)}],regionEvidence:{cellRegions:f.cellRegions}};
 assert.equal(selectSupportBridgeCell(context),'support');assert.deepEqual(selectAutomaticRepair(context),{category:'support-bridge',cell:'support'});
});
