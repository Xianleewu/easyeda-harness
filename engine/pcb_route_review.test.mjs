import test from 'node:test';
import assert from 'node:assert/strict';
import {findBuriedTracks,reviewPcbCopper,inspectViaPadRisk,inspectRetracedCopper,inspectPairContinuity} from './pcb_route_review.mjs';

test('reject a short segment covered by the next round cap in either order',()=>{
 const line=(id,startX,endX,width,layerId=1)=>JSON.stringify({id,type:'LINE'})+'||'+
  JSON.stringify({netName:'sample',startX,startY:0,endX,endY:0,width,layerId});
 const wide=line('w',0,50,24),narrow=line('n',-8,0,6);
 for(const pair of [[wide,narrow],[narrow,wide]]){
  const [hit]=inspectRetracedCopper(pair.join('|\n'));
  assert.equal(hit.kind,'track-inside-endcap');
  assert.deepEqual(hit.ids,['n','w']);
  assert.equal(hit.endpoints[0].x,-8);
 }
 for(const other of [line('long',-10,0,6),line('back',-8,0,6,2)])
  assert.deepEqual(inspectRetracedCopper(wide+'|\n'+other),[]);
});

test('native per-pad opens block pair length even when other diagnostics share the object',()=>{
 const metrics=[{name:'pair',p:'plus',n:'minus',deltaMil:0}];
 const components=['a','b'].map(ref=>({ref,pads:['plus','minus'].map((net,x)=>({id:ref+x,number:x,net,x,y:3}))}));
 const inspect=findings=>inspectPairContinuity(metrics,{components,drc:{verified:true,findings}})[0];
 const f={errorType:'No Connection',ruleName:'Common',obj1:'a1',obj1Type:'SMD Pad'};
 const other={...f,errorType:'Safe Spacing'};
 assert.equal(inspect([other]).connectedDeltaMil,0);
 for(const obj1Type of ['SMD Pad','TH Pad']){
  const hit=inspect([other,{...f,obj1Type,objs:[]}]);
  assert.equal(hit.status,'open');
  assert.equal(hit.connectedDeltaMil,null);
  assert.deepEqual(hit.legs[1].opens[0].ids,['a1']);
  assert.equal(hit.legs[1].opens[0].terminals[0].ref,'a');
 }
 assert.equal(inspect([{...f,obj1:'unknown'}]).status,'unverified');
 assert.deepEqual(inspect([{...f,objs:['a1'],obj2:'b1'}]).legs[1].opens[0].ids,['a1','b1']);
});

test('equal stubs never count as connected, even if native evidence lacks a net label',()=>{
 const metrics=[{name:'sample',p:'plus',n:'minus',deltaMil:0}];
 const components=['a','b'].map(ref=>({ref,pads:['plus','minus'].map((net,x)=>({id:ref+x,number:x,net,x,y:3}))}));
 const inspect=findings=>inspectPairContinuity(metrics,{components,drc:{verified:true,findings}})[0];
 const f={errorType:'Connection Error',objs:['a0']};
 const r=inspect([f]);
 assert.equal(r.status,'open');
 assert.equal(r.connectedDeltaMil,null);
 assert.deepEqual(r.legs[0].opens[0].terminals,[{ref:'a',pad:'a0',net:'plus',number:0,x:0,y:3}]);
 assert.equal(inspect([{...f,objs:['wire']}]).status,'unverified');
 assert.equal(inspect([{...f,objs:['wire'],net:'minus'}]).status,'open');
 assert.equal(inspect([{...f,objs:['wire'],net:'elsewhere'}]).connectedDeltaMil,0);
 assert.equal(inspect([]).connectedDeltaMil,0);
 assert.throws(()=>inspectPairContinuity(metrics,{components}),/verified/);
 components.pop();
 assert.equal(inspect([]).status,'unverified');
});

test('same-net retrace evidence distinguishes shared endpoints, unrelated layers and crossings',()=>{
 const line=(id,startX,startY,endX,endY,layerId=1,netName='sample')=>
  JSON.stringify({type:'LINE',id})+'||'+JSON.stringify({startX,startY,endX,endY,layerId,netName,width:5})+'|';
 const src=[line('a',1,1,11,11),line('b',15,15.01,6,6.01),line('c',1,1,11,11,2),
  line('d',1,1,11,11,1,'other'),line('e',0,0,1,1),line('f',0,10,10,0),line('g',1,2,10,11)].join('\n');
 const hits=inspectRetracedCopper(src);
 assert.equal(hits.length,1);
 assert.deepEqual(hits[0].ids,['a','b']);
 assert.equal(hits[0].net,'sample');
 assert.equal(hits[0].layer,1);
 assert.ok(Math.abs(hits[0].overlapMil-4.995*Math.SQRT2)<1e-6);
 assert.ok(Math.abs(hits[0].endpoints[1].x-6)<0.01);
 assert.throws(()=>inspectRetracedCopper(line('bad',1,1,1,1)),/bad/);
});

test('SMD drill screen reports centers and edge hits with both identities and layers',()=>{
 const bbox={minX:0,minY:0,maxX:10,maxY:8};
 const snap={components:[{ref:'X',pads:[1,2,12].map(layer=>({layer,bbox,id:'p'+layer,
  number:'1',net:'s',hole:{width:0,height:0}}))}]};
 const source=[5,11,12.1].map((centerX,i)=>JSON.stringify({type:'VIA',id:'v'+i})+'||'+
  JSON.stringify({centerX,centerY:4,holeDiameter:4,netName:'n'})+'|').join('\n');
 const hits=inspectViaPadRisk(source,snap);
 assert.deepEqual(hits.map(h=>[h.id,h.pad,h.centerInBox]),[
  ['v0','p1',true],['v0','p2',true],['v1','p1',false],['v1','p2',false]]);
 assert.equal(hits[2].clearanceMil,-1);
 assert.throws(()=>inspectViaPadRisk(source.replace('"holeDiameter":4','"holeDiameter":0'),snap),/Invalid via/);
 bbox.maxY=NaN;
 assert.throws(()=>inspectViaPadRisk(source,snap),/Invalid SMD/);
});

test('redundant native copper requires a physical pad including both stroke caps',()=>{
 const pad={id:'part1',number:'A',net:'s',bbox:{minX:0,maxX:20,minY:0,maxY:10},layer:1};
 const snap={components:[{ref:'X',id:'part',footprint:{uuid:'f'},layer:1,rotation:0,pads:[pad]}]};
 const def={defaultPad:{padType:'RECT',width:20,height:10},padAngle:0,layerId:1,num:'A'};
 const fp=new Map([['f',new Map([['1',def]])]]);
 const source=[{},{endX:19},{netName:'g'},{layerId:2},{locked:true},{endY:9},{startX:1.1,startY:1.1}]
  .map((x,i)=>JSON.stringify({type:'LINE',id:String(i)})+'||'+JSON.stringify({
   netName:'s',layerId:1,width:2,startX:8,startY:5,endX:11,endY:4,...x})+'|').join('\n');
 const ids=()=>findBuriedTracks(source,snap,fp).map(r=>r.id);
 assert.deepEqual(ids(),['0','6']);
 def.defaultPad.padType='OVAL';assert.deepEqual(ids(),['0']);
 def.defaultPad.padType='POLYGON';assert.deepEqual(ids(),[]);
 def.defaultPad.padType='RECT';def.hole={width:3,height:3};assert.deepEqual(ids(),[]);
 delete def.hole;def.defaultPad.width=18;assert.deepEqual(ids(),[]);
 pad.number='missing';assert.throws(ids,/pad identity/);
 assert.throws(()=>findBuriedTracks(source,snap,new Map()),/Missing bound/);
});

test('native copper audit rejects arbitrary slopes and square corners on the same layer',()=>{
 const source=[[0,0,4,0,1],[4,0,4,4,1],[4,4,9,6,16],[4,4,9,6,3]].map(([startX,startY,endX,endY,layerId],i)=>
  JSON.stringify({type:'LINE',id:String(i)})+'||'+JSON.stringify({startX,startY,endX,endY,layerId,netName:'sample',width:6})+'|').join('\n');
 const result=reviewPcbCopper(source,[{name:'pair',p:'sample',n:'missing'}]);
 assert.equal(result.trackCount,3);
 assert.deepEqual(result.deviations.map(d=>d.kind),['non-45-track','abrupt-corner','missing-pair-copper']);
 assert.equal(result.deviations[0].segment.id,'2');
 assert.equal(result.pairs[0].deltaMil,null);
});
