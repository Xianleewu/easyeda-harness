import test from 'node:test';
import assert from 'node:assert/strict';
import {checkSensePairs} from './pcb_route_limits.mjs';
import {recessSolids,fillAtom} from './pcb_solid.mjs';
function measured(){
 const lanes=['a','b'].map((net,i)=>({net,from:String(i),to:String(i),maxLengthMm:3}));
 const rules=[{source:'a',receiver:'b',layer:1,lanes}];
 const components=['a','b'].map((ref,i)=>({ref,pads:lanes.map(({net,from:number},j)=>({
  id:ref+number,net,number,layer:1,x:i*100,y:j*100,
  bbox:{minX:i*100-15,maxX:i*100+15,minY:j*100-15,maxY:j*100+15}
 }))}));
 const routeLines=lanes.map(({net},i)=>({id:net,net,layer:1,width:8,x:9,y:i*100,X:100,Y:i*100}));
 const regions=lanes.map(({net},i)=>({net,layer:1,x:-44,y:i*100+15,width:40,height:30,radius:4}));
 const fills=regions.map((r,i)=>({...fillAtom(r),id:'area'+i}));
 return {snapshot:{components,routeLines,viaDrills:[],fills},regions,rules};
}
test('sense leads must reach the exact two terminals without a branch, force fill, via or shared voltage pin',()=>{
 const {snapshot,rules}=measured();
 const check=patch=>checkSensePairs({...snapshot,...patch},rules).map(d=>d.kind);
 assert.deepEqual(check({}),[]);
 assert.ok(check({routeLines:[]}).includes('missing-or-branched-sense'));
 assert.ok(check({viaDrills:[{id:'hole',x:30,y:0,outer:12}]}).includes('via-on-sense'));
 assert.ok(check({routeLines:[...snapshot.routeLines,{id:'tap',net:'a',layer:1,width:8,x:44,y:0,X:44,Y:20}]}).includes('shared-sense-track'));
 const extra={...snapshot.components[0].pads[0],id:'third',bbox:{minX:40,maxX:60,minY:-10,maxY:10}};
 assert.ok(check({components:[...snapshot.components,{ref:'c',pads:[extra]}]}).includes('shared-sense-pad'));
 snapshot.fills[0].path[0][3]+=19;
 assert.ok(check({}).includes('sense-on-force-copper'));
 snapshot.components[1].pads[0].net='b';
 assert.ok(check({}).includes('sense-pad-binding'));
});
test('a force area relief requires the original unlocked fill, same net and a strictly inset declared edge',()=>{
 const {snapshot,regions}=measured();
 const rows=snapshot.fills.map(f=>({head:{type:'FILL',id:f.id},atom:structuredClone(f)}));
 const apply=patch=>{
  const region={...regions[0],width:31,...patch};
  return recessSolids(rows,snapshot,[{id:'area0',region}],{solidCopper:[region]});
 };
 assert.throws(()=>apply({net:'other'}),/Unsafe/);
 assert.throws(()=>apply({width:44}),/Unsafe/);
 assert.throws(()=>apply({radius:regions[0].radius+1,x:regions[0].x-1}),/Unsafe/);
 rows[0].atom.locked=true;
 assert.throws(()=>apply({}),/Unbound/);
 rows[0].atom.locked=false;
 apply({});
 assert.equal(snapshot.fills[0].path[0][3],31);
 apply({radius:regions[0].radius+1});
 assert.equal(snapshot.fills[0].path[0][6],regions[0].radius+1);
 assert.deepEqual(rows[0].atom.path,snapshot.fills[0].path);
});

test('rounding a power corner can retain only a bound overlapping strip within the original area',()=>{
 const run=overrides=>{
  const {snapshot,regions}=measured();
  const rows=snapshot.fills.map(f=>({head:{type:'FILL',id:f.id},atom:structuredClone(f)}));
  const region={...regions[0],radius:10},retain={...regions[0],height:18,...overrides};
  const out=recessSolids(rows,snapshot,[{id:'area0',region,retain}],{solidCopper:[region,retain]});
  assert.equal(rows.length,3);
  assert.deepEqual(snapshot.fills[2].path,fillAtom(retain).path);
  assert.equal(out[1].id,rows[2].head.id);
  assert.equal(out[1].added,true);
 };
 for(const bad of [{layer:2},{net:'other'},{x:-45},{height:31},{radius:3}])
  assert.throws(()=>run(bad),/Unbound retained/);
 run({});
});
import {padInteriorTees,branchesFirst} from './pcb_route_edit.mjs';
test('two branch endpoints precede a shared collinear trunk without changing any segments',()=>{
 const rail=[[0,12],[12,20],[20,39]].map(([a,b])=>['a',2,8,10,a,10,b]);
 const taps=[12,20].map(y=>['a',2,6,30,y,10,y]);
 const lines=[...rail,...taps];
 assert.deepEqual(branchesFirst(lines),[...taps,...rail]);
 const different=lines.map(t=>[...t]);
 different[3][1]=1;different[4][0]='b';
 assert.deepEqual(branchesFirst(different),different);
});
test('a tee offset from the auto-snapped pad centre would leave an internal stub on a through span',()=>{
 const pads=[{id:'p',x:12.02,y:15,layer:1,net:'a',type:0,bbox:{minX:7,maxX:17,minY:0,maxY:30}}];
 const leg=['a',1,5,12,18,40,18],through=['a',1,5,12,-10,12,46];
 assert.deepEqual(padInteriorTees([leg,through],[through],pads)[0].stub,[12.02,15]);
 const separate=[['a',1,5,12,-10,12,6],['a',1,5,12,25,12,46]];
 assert.deepEqual(padInteriorTees([leg,...separate],separate,pads),[]);
});
