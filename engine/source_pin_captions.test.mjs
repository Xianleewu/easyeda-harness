import test from 'node:test';
import assert from 'node:assert/strict';
import {planPinCaptions,projectPinCaptions,verifyPinCaptionReadback} from './source_pin_captions.mjs';
import {checkWireThruText} from './token_conformance.mjs';
import {selectNextBatch} from './actionable_report.mjs';
function fixture(dy,height){
 const pins=[100,110].map((y,i)=>({
  id:'p'+i,num:String(i),x:50,y,rot:180,len:10,pinLabelsVerified:true,
  labels:[{id:'a'+i,key:'Pin Number',value:String(i),x:59,y:y+dy,rotation:0,fontSize:height,alignMode:9,
   bbox:{minX:44,minY:y+dy,maxX:59,maxY:y+dy+height}}]
 }));
 const c={id:'c',designator:'X9',pins},model={components:[c],wires:pins.map(p=>({id:p.id+'w',line:[50,p.y,20,p.y]}))};
 const opts={model,owner:'X9',pinOwners:{p0:'c',p1:'c'},cellRegions:[{id:'bank',members:['X9']}]};
 const index=records=>({records,byId:new Map(records.map(r=>[r.head.id,r]))});
 const project=plan=>projectPinCaptions(index([]),index(plan.add),new Map([['c',c]]));
 return {model,pins,opts,project};
}
for(const [dy,height] of [[-1,8],[1,9.72]])test('visible override fits pin bank at anchor offset '+dy,()=>{
 const {model,pins,opts,project}=fixture(dy,height);
 const t=checkWireThruText(model);assert.ok(t.deviations.length);
 assert.deepEqual(selectNextBatch([{...t,priority:1}]).recipes,['fit-visible-pin-numbers-to-row-pitch']);
 const plan=planPinCaptions([],opts),map=project(plan);
 assert.equal(plan.add.length,2);
 for(const [i,p] of pins.entries())p.labels=[{...map.get(p.id),id:plan.add[i].head.id}];
 assert.deepEqual(checkWireThruText(model).deviations,[]);
 verifyPinCaptionReadback(plan,model);
 pins[0].labels[0].value='different';
 assert.throws(()=>verifyPinCaptionReadback(plan,model),/readback/);
 pins[0].labels=[];
 assert.throws(()=>verifyPinCaptionReadback(plan,model),/caption/);
});
test('a changed terminal number, hidden caption or unverified owner fails closed',()=>{
 const {opts,project}=fixture(1,9.72);
 for(const attr of [{value:'other'},{valueVisible:false},{fontSize:1},{y:-120}]){
  const plan=planPinCaptions([],opts);Object.assign(plan.add[0].atom,attr);
  assert.throws(()=>project(plan),/style/);
 }
 opts.pinOwners.p1='other';
 assert.throws(()=>planPinCaptions([],opts),/Unverified/);
});

test('portable captions require a draw index and preserve live text when restoring an omitted one',()=>{
 const {opts}=fixture(1,9.72),row=planPinCaptions([],opts).add[0];
 assert.ok(Number.isSafeInteger(row.atom.zIndex));
 const old=structuredClone(row);delete old.atom.zIndex;
 const index=r=>({records:[r],byId:new Map([[r.head.id,r]])});
 const project=()=>projectPinCaptions(index(old),index(row),new Map());
 assert.equal(project().size,0);
 row.atom.align='RIGHT_TOP';assert.throws(project,/override/);
});

import {planMarkerClearance} from './source_pin_captions.mjs';
import {checkTextOverlap} from './token_conformance.mjs';
test('marker strokes hit the own and adjacent captions but miss a corner and a boundary',()=>{
 const {opts,pins,model,project}=fixture(1,8);
 pins[1].noConnected=true;
 for(const p of pins){const a=p.labels[0];a.x=59.5;a.bbox.minX=51.5;a.bbox.maxX=59.5;}
 const hits=()=>checkTextOverlap(model).deviations;
 assert.deepEqual(hits().map(d=>d.captionId),['a0','a1']);
 const plan=planMarkerClearance([],opts),map=project(plan);
 assert.equal(plan.add.length,2);
 const bad=structuredClone(plan.add);bad[0].atom.fontSize=1;
 assert.throws(()=>project({add:bad}),/style/);
 for(const [i,p] of pins.entries())p.labels=[{...map.get(p.id),id:plan.add[i].head.id}];
 verifyPinCaptionReadback(plan,model);
 pins[1].labels.push({key:'Pin Name',bbox:{minX:53,minY:110,maxX:54,maxY:111}},
 {key:'Pin Name',bbox:{minX:54,minY:110,maxX:56,maxY:116}});
 assert.deepEqual(hits(),[]);
});
test('vertical caption shrinks around the inherited anchor and keeps its text',()=>{
 const {opts,pins,model,project}=fixture(1,8);
 pins.pop();
 const p=pins[0],a=p.labels[0];
 p.rot=270;p.noConnected=true;
 Object.assign(a,{x:49,y:107.6,rotation:90,bbox:{minX:41,maxX:49,minY:103.7,maxY:107.6}});
 const plan=planMarkerClearance([],opts),map=project(plan);
 assert.equal(map.get(p.id).fontSize,7);
 p.labels=[{...map.get(p.id),id:plan.add[0].head.id}];
 assert.deepEqual(checkTextOverlap(model).deviations,[]);
 verifyPinCaptionReadback(plan,model);
 p.labels[0].value='other';
 assert.throws(()=>verifyPinCaptionReadback(plan,model),/readback/);
});

test('inward vertical number clears corroborated outline and preserves name',()=>{
 const {opts,pins,model,project}=fixture(1,8);
 pins.pop();
 const p=pins[0],a=p.labels[0],c=model.components[0];
 p.rot=90;
 Object.assign(a,{x:49,y:88.6,rotation:90,alignMode:3,bbox:{minX:41,maxX:49,minY:88.6,maxY:92.5}});
 p.labels.push({key:'Pin Name',bbox:{minX:46,maxX:54,minY:80.5,maxY:84.4}});
 c.bbox={minX:35,minY:60,maxX:55,maxY:91};
 assert.equal(checkTextOverlap(model).deviations.length,0);
 c.bbox.maxY=90.5;
 assert.equal(checkTextOverlap(model).deviations[0].kind,'pin-number-through-body-edge');
 const plan=planMarkerClearance([],{...opts,edge:true}),map=project(plan);
 assert.equal(map.get(p.id).fontSize,7);
 const name=p.labels[1];
 name.bbox.maxY=86.6;
 const centered=project(planMarkerClearance([],{...opts,edge:true})).get(p.id);
 assert.equal(centered.alignMode,6);
 assert.ok(centered.bbox.minY>name.bbox.maxY && centered.bbox.maxY<90);
 name.bbox.maxY=87.8;
 assert.throws(()=>planMarkerClearance([],{...opts,edge:true}),/Insufficient space/);
 name.bbox.maxY=84.4;
 const bad=structuredClone(plan.add);bad[0].atom.valueVisible=false;
 assert.throws(()=>project({add:bad}),/style/);
 p.labels[0]={...map.get(p.id),id:plan.add[0].head.id};
 assert.deepEqual(checkTextOverlap(model).deviations,[]);
 verifyPinCaptionReadback(plan,model);
});

test('measured rotated pin number keeps identity and rejects changed text and missing coverage',async()=>{
 const {nativePinCaptions}=await import('./source_pin_captions.mjs');
 const {model,pins}=fixture(1,8);
 const label={...pins[0].labels[0],rotation:90,alignMode:3,fontSize:5,bbox:{minX:54,minY:101,maxX:59,maxY:108}};
 const a={parentId:pins[0].id,key:label.key,value:label.value,x:label.x,y:-label.y,rotation:90,align:'LEFT_BOTTOM',fontSize:5,valueVisible:true};
 const records=[{head:{type:'DOCHEAD'},atom:{uuid:'doc'}},{head:{type:'ATTR',id:label.id},atom:a}];
 const pageSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)+'|').join('\n');
 const geometry=structuredClone(model);
 geometry.components[0].pins[0].labels=[label];
 const run=()=>nativePinCaptions({records:[],byId:new Map()},{records},new Map([['c',model.components[0]]]),{ok:true,value:{doc:{uuid:'doc',documentType:1},pageSource,geometry}});
 assert.deepEqual(run().get(label.id),label);
 label.value='changed';assert.throws(run,/Unverified native/);
 geometry.components[0].pins[0].labels=[];assert.throws(run,/measured caption/);
});

test('a new no-connect marker and measured number clearance can be projected together', async()=>{
 const {planMarkerClearance}=await import('./source_pin_captions.mjs');
 const {pins,opts,project}=fixture(0,8);
 pins[0].noConnected=true;
 pins[0].labels[0].bbox.minX=52;
 const plan=planMarkerClearance([],{...opts});
 pins[0].noConnected=false;
 assert.throws(()=>project(plan),/without marker/);
 plan.add.push({head:{type:'ATTR',id:'marker'},atom:{key:'NO_CONNECT',parentId:'p0',value:'yes'}});
 assert.equal(project(plan).size,1);
 assert.equal(pins[0].noConnected,false);
});
