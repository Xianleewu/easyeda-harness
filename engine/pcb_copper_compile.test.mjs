import test from 'node:test';
import assert from 'node:assert/strict';
import {checkNativeFill,validateCopper} from './pcb_copper_compile.mjs';
import {canonicalPcbSource as canonical} from './pcb_layout_compile.mjs';
const rec=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom);
const plane=rec('POUR','p',{netName:'ref',layerId:15});
test('generated fills bind one-to-one to unchanged plane identities',()=>{
 const filled=plane+'|\n'+rec('POURED','["POURED","p"]',{pourFill:[{fill:true,path:[[1,2,3]]}]});
 assert.equal(checkNativeFill(plane,filled,canonical),filled);
 for(const bad of [plane,filled.replace('ref','other'),filled.replace('true','false'),filled.replace('POURED\\",','other\\",')])assert.throws(()=>checkNativeFill(plane,bad,canonical));
});
test('manual copper rejects an isolated terminal and mismatched layers',()=>{
 const pads=[0,1].map(i=>({layer:1,net:'ref',number:i,bbox:{minX:30+i*40,minY:30,maxX:45+i*40,maxY:45}}));
 const snapshot={components:[{ref:'X',pads}],board:{bbox:{minX:0,maxX:100,minY:0,maxY:100}}};
 const line=rec('LINE','t',{netName:'ref',layerId:1,width:6,startX:35,startY:35,endX:75,endY:35});
 assert.deepEqual(validateCopper(snapshot,plane+'|\n'+line,{}),[]);
 assert.ok(validateCopper(snapshot,plane,{}).some(d=>d.kind==='open-copper'&&d.id==='X.1'));
 assert.throws(()=>validateCopper(snapshot,plane+'|\n'+line.replace('"layerId":1','"layerId":9'),{}));
});
import {matchCopper} from './pcb_copper_group.mjs';
test('editor may split tracks at junctions, but cannot change width or drop a segment',()=>{
 const line=(id,x,X,width=7)=>rec('LINE',id,{netName:'test',layerId:1,width,startX:x,startY:5,endX:X,endY:5});
 const head=rec('DOCHEAD',undefined,{docType:'PCB',uuid:'a'})+'|\n';
 const a=head+line('a',10,40),b=head+line('b',40,20)+'|\n'+line('c',10,20);
 assert.ok(matchCopper(a,b));assert.throws(()=>matchCopper(a,head+line('d',10,39)));
 assert.throws(()=>matchCopper(a,head+line('c',40,10,6)));
});
test('native via rules store radii, including the drill',()=>{
 const pads=[{layer:1,net:'ref',number:1,bbox:{minX:30,minY:30,maxX:45,maxY:45}}];
 const snapshot={components:[{ref:'X',pads}],board:{bbox:{minX:0,maxX:100,minY:0,maxY:100}}};
 const rule=rec('RULE','["RULE","RADIUS","v"]',{ruleState:'DEFAULT',ruleContext:{minRadius:10,maxRadius:50,minInner:6,maxInner:30}});
 const via=rec('VIA','v',{netName:'ref',centerX:60,centerY:60,holeDiameter:8,viaDiameter:18});
 assert.ok(validateCopper(snapshot,[plane,rule,via].join('|\n'),{}).some(r=>r.kind==='copper-dimension'&&r.id==='v'));
});
import {equivalentPcbSource} from './pcb_layout_compile.mjs';
import {activeCloudCopper} from './pcb_cloud_check.mjs';
test('refill roundoff is limited to generated geometry, archives distinguish inactive caches',()=>{
 const fill=(x,k='p')=>rec('POURED',JSON.stringify(['POURED',k]),{pourFill:[{path:[[x,2,3]]}]});
 assert.ok(equivalentPcbSource(fill(42),fill(42+3e-13)));
 assert.ok(!equivalentPcbSource(fill(42),fill(42.001)));
 assert.ok(!equivalentPcbSource(rec('LINE','l',{startX:1}),rec('LINE','l',{startX:1+1e-13})));
 const expected=plane+'|\n'+fill(42);
 assert.deepEqual(activeCloudCopper(expected+'\n'+fill(42,'old')),{source:expected,unbound:1});
});
test('a merged track connects intermediate pads and checks the entire length for shorts',()=>{
 const snapshot={board:{bbox:{minX:0,minY:0,maxX:200,maxY:150}},components:[{ref:'x',pads:[30,85,140].map((minX,i)=>({number:i,layer:1,net:'ref',bbox:{minX,minY:60,maxX:minX+12,maxY:80}}))}]};
 const source=plane+'|\n'+rec('LINE','t',{netName:'ref',layerId:1,startX:36,startY:70,endX:146,endY:70,width:8});
 assert.deepEqual(validateCopper(snapshot,source,{}),[]);
 snapshot.components[0].pads[1].net='other';
 assert.ok(validateCopper(snapshot,source,{}).some(d=>d.kind==='copper-clearance'));
});
test('two reference layers on six-layer boards must use the same net and inactive pads block tracks',()=>{
 const snapshot={components:[{ref:'X',pads:['ref','', 'supply'].map((net,i)=>({net,number:i,layer:1,bbox:{minX:30+30*i,maxX:40+30*i,minY:30,maxY:40}}))}],board:{bbox:{minX:0,maxX:120,minY:0,maxY:90}}};
 const plan={stack:Array(9).fill(1)};
 const other=rec('POUR','q',{netName:'ref',layerId:18});
 const track=rec('LINE','x',{netName:'ref',startX:35,startY:35,endX:70,endY:35,layerId:1,width:6});
 const check=(...r)=>validateCopper(snapshot,[plane,...r].join('|\n'),plan);
 assert.throws(()=>check(),/single reference/);
 assert.throws(()=>check(other.replace('ref','supply')),/single reference/);
 assert.ok(check(other,track).some(v=>v.kind==='copper-clearance'&&v.b.id==='X.1'));
});
test('rotated mechanical cutouts protect copper on either surface',()=>{
 const snapshot={components:[{ref:'X',footprint:{uuid:'u'},x:100,y:50,rotation:180,layer:1,pads:[{net:'ref',number:1,layer:2,bbox:{minX:30,maxX:40,minY:45,maxY:55}}]}],board:{bbox:{minX:0,maxX:150,minY:0,maxY:90}}};
 const src=plane+'|\n'+rec('LINE','a',{layerId:2,netName:'ref',width:6,startX:35,startY:50,endX:110,endY:50});
 const hole={ref:'X',footprint:'u',id:'h',dx:20,dy:0,radius:6};
 const run=()=>validateCopper(snapshot,src,{mechanicalHoles:[hole]});
 assert.ok(run().some(d=>d.kind==='slot-clearance'&&d.x===80&&d.gap===-9));
 hole.footprint='wrong';assert.throws(run,/Unbound/);
});
test('replacement ground pours require both plane references and both surfaces',()=>{
 const snapshot={components:[{ref:'X',pads:[{net:'ref',number:1,layer:12,bbox:{minX:30,maxX:40,minY:45,maxY:55}}]}],board:{bbox:{minX:0,maxX:150,minY:0,maxY:90}}};
 const source=[1,2,15,16].map(l=>rec('POUR',String(l),{netName:'ref',layerId:l}));
 const run=()=>validateCopper(snapshot,source.join('|\n'),{replacePlanes:true});
 assert.deepEqual(run(),[]);
 source.shift();assert.throws(run,/ground/);
});

test('additive repair identifies the original track and distant pad on each joined island',()=>{
 const pads=[30,130,170].map((x,i)=>({number:i,id:'p'+i,type:0,layer:1,net:i===2?'other':'ref',
  bbox:{minX:x,minY:60,maxX:x+12,maxY:80}}));
 const snapshot={board:{bbox:{minX:0,minY:0,maxX:210,maxY:150}},components:[{ref:'x',pads}]};
 const track=(id,startX,endX)=>rec('LINE',id,{netName:'ref',layerId:1,startX,startY:70,endX,endY:70,width:8});
 const src=[plane,track('old',36,85),track('new',85,136)].join('|\n');
 const repair={insert:[['ref',1,8,85,70,136,70]],joined:new Map(),copperId:m=>m.id};
 assert.deepEqual(validateCopper(snapshot,src,{},repair),[]);
 assert.deepEqual([...repair.joined],[['p0','SMD Pad'],['p1','SMD Pad'],['old','Track']]);
 repair.joined.clear();
 assert.ok(validateCopper(snapshot,src.replace('136','99'),{},repair).length);
 assert.equal(repair.joined.size,0);
});

import {cornerPlane} from './pcb_copper_compile.mjs';
import {bindPowerEntry} from './pcb_copper_group.mjs';
import {fillAtom} from './pcb_solid.mjs';
test('reference plane notch leaves an empty corner and excludes vias by their annulus',()=>{
 const board={bbox:{minX:0,minY:0,maxX:200,maxY:200}},corner={side:'SE',cutX:130,cutY:90};
 const path=cornerPlane(board,corner);
 assert.deepEqual(path,[14,186,'L',186,186,186,90,130,90,130,14,14,14,14,186]);
 for(const cutY of [2,199,NaN])assert.throws(()=>cornerPlane(board,{...corner,cutY}));
 const pad={layer:1,net:'ref',number:1,bbox:{minX:30,minY:30,maxX:45,maxY:45}};
 const snapshot={board,components:[{ref:'X',pads:[pad]}]};
 const via=rec('VIA','via',{netName:'ref',centerX:125,centerY:50,viaDiameter:22,holeDiameter:12});
 const shape=rec('POUR','p',{netName:'ref',layerId:15,path:[path]});
 assert.ok(validateCopper(snapshot,[shape,via].join('|\n'),{planeCorner:corner}).some(d=>d.kind==='via-in-excluded-corner'));
 assert.throws(()=>validateCopper(snapshot,plane,{planeCorner:corner}),/mismatch/);
});
test('power entry rebinds native IDs but rejects any altered fill or unrelated edit',()=>{
 const h=rec('DOCHEAD',undefined,{docType:'PCB',uuid:'a'}),r={net:'ref',x:15,y:40,width:45,height:25,radius:6,layer:1};
 const group=(id,o=r)=>h+'|\n'+rec('FILL',id,fillAtom(o));
 const source=group('old'),target=source+'|\n'+rec('FILL','new',fillAtom(r));
 const real=target.replace('"new"','"native"');
 assert.ok(bindPowerEntry(source,target,real,[r]).includes('native'));
 assert.throws(()=>bindPowerEntry(source,target,real.replaceAll('"ref"','"other"'),[r]));
 assert.throws(()=>bindPowerEntry(source,target,source,[r]));
});
test('an explicitly bound second inner reference supports a bottom-side feed on four layers',()=>{
 const board={bbox:{minX:0,minY:0,maxX:200,maxY:200}},corner={side:'SE',cutX:130,cutY:90};
 const plan={planeCorner:corner,planes:[['ref',16]],stack:[4,1,40,1,4]};
 const pad={layer:2,net:'ref',number:1,bbox:{minX:30,minY:30,maxX:45,maxY:45}};
 const snapshot={board,components:[{ref:'X',pads:[pad]}]};
 const shape=rec('POUR','p',{netName:'ref',layerId:16,path:[cornerPlane(board,corner)]});
 assert.deepEqual(validateCopper(snapshot,shape,plan),[]);
 assert.throws(()=>validateCopper(snapshot,shape,{...plan,planes:[['ref',15]]}));
});

import {pendingAfterAppend} from './pcb_copper_compile.mjs';
test('additive copper repair binds open objects to the scheduled nets and exact types',()=>{
 const rows=['LINE','VIA'].map(type=>({head:{id:type,type},atom:{netName:'a'}}));
 const issue=(obj1,obj1Type)=>({obj1,obj1Type,errorType:'No Connection',ruleName:'Common'});
 const pad=issue('p','SMD Pad');
 const snapshot={components:[{pads:[{id:'p',net:'b'}]}],drc:{verified:true,findings:[pad,issue('VIA','Via'),issue('LINE','Track')]}};
 const nets=new Set(['a']);
 assert.deepEqual(pendingAfterAppend(rows,snapshot,nets),[pad]);
 for(const f of [issue('VIA','Track'),issue('LINE','Via'),issue('foreign','Via'),{...pad,obj2:'q'},{...pad,errorType:'Clearance'}]){
  assert.throws(()=>pendingAfterAppend(rows,{...snapshot,drc:{verified:true,findings:[f]}},nets));
 }
 assert.throws(()=>pendingAfterAppend(rows,snapshot,new Set(['b'])));
});
test('recomputed pour vertices allow rounding noise only in derived geometry',()=>{
 const path=(type,x)=>canonical(rec(type,'p',{pourFill:[{fill:true,path:[[x,1,'L',2,3]]}]}));
 assert.equal(path('POURED',1),path('POURED',1+1e-13));
 assert.notEqual(path('POURED',1),path('POURED',1.000001));
 assert.notEqual(path('POUR',1),path('POUR',1+1e-13));
});
test('clearance to solid copper uses the active track to fill rule',()=>{
 const snapshot={components:[{ref:'A',pads:['p','q'].map((net,i)=>({number:i,net,layer:1,bbox:{minX:31+i*55,maxX:36+i*55,minY:40,maxY:48}}))}],board:{bbox:{minX:0,maxX:120,minY:0,maxY:110}}};
 const rule=rec('RULE',JSON.stringify(['RULE','SAFE','default']),{ruleState:'DEFAULT',ruleContext:{safeSpacing:[{layerId:1,isOpen:true,content:[[],[],[],[],[],[],[12]]}]}});
 const source=[plane.replace('ref','p'),rule,rec('FILL','f',{netName:'p',fillStyle:'SOLID',layerId:1,path:[['R',20,58,35,30,0,4]]}),rec('LINE','t',{netName:'q',layerId:1,width:8,startX:69,startY:44,endX:90,endY:44})].join('|\n');
 assert.ok(validateCopper(snapshot,source,{pairs:[]}).some(i=>i.kind==='copper-clearance'&&i.gap===10&&i.minimum===12));
});
import {outerTrackClearance} from './pcb_route_limits.mjs';
test('outer copper measures parallel and diagonal clearance across distinct nets only',()=>{
 const a={net:'x',layer:1,width:8,x:0,y:0,X:40,Y:0};
 const b={...a,net:'y',y:15,Y:15};
 assert.equal(outerTrackClearance([a,b],8)[0].gap,7);
 assert.equal(outerTrackClearance([a,{...b,y:-20,Y:20}],8)[0].gap,-8);
 for(const change of [{layer:16},{net:'x'},{y:16,Y:16}])assert.deepEqual(outerTrackClearance([a,{...b,...change}],8),[]);
});

import {verifyAppendPlane} from './pcb_copper_compile.mjs';
import {boardFromOutlineSource} from './pcb_placement_qc.mjs';
test('additional native traces preserve a measured full reference plane or reject the batch',()=>{
 const path=['R',0,300,500,300,0,50];
 const snapshot={board:boardFromOutlineSource(path),outlineCoverage:{complete:true}};
 const plan={planes:[['ref',15]],referencePlaneId:'p'};
 const records=[
  {head:{type:'POLY'},atom:{layerId:11,path}},
  {head:{type:'POUR',id:'p'},atom:{layerId:15,netName:'ref',path:[['R',14,286,472,272,0,36]],pourType:{pourType:'SOLID'},keepIsland:false}},
  {head:{type:'POURED',id:JSON.stringify(['POURED','p'])},atom:{pourFill:[{fill:true,path:[[1,2,3,4,5,6]]}]}}
 ];
 verifyAppendPlane(records,snapshot,plan);
 for(const change of [
  (r,s,p)=>delete p.referencePlaneId,(r,s,p)=>p.referencePlaneId='other',
  (r,s,p)=>p.planeCorner={},(r,s,p)=>p.planes[0][1]=16,
  (r,s)=>s.outlineCoverage.complete=false,(r,s)=>s.board.bbox.minX++,
  r=>r[0].atom.path[2]--,r=>r[1].atom.path[0][3]--,
  r=>r[1].atom.keepIsland=true,r=>r[1].atom.pourType.pourType='GRID',
  r=>r[2].head.id='unbound',r=>r[2].atom.pourFill=[],r=>r.pop(),r=>r.push(r[1])
 ]){
  const args=[records,snapshot,plan].map(x=>structuredClone(x));
  change(...args);
  assert.throws(()=>verifyAppendPlane(...args),/plane|manifest/);
 }
});

import {circularLand} from './pcb_copper_compile.mjs';
test('diagonal clearance uses measured circular copper only with matching native shape and diameter',()=>{
 const p={net:'ref',layer:1,type:0,specialPad:[],shape:['ELLIPSE',10,10],bbox:{minX:45,minY:45,maxX:55,maxY:55}};
 assert.deepEqual(circularLand(p),{x:50,y:50,r:5});
 const snap={components:[{ref:'X',pads:[p]}],board:{bbox:{minX:0,minY:0,maxX:120,maxY:120}}};
 const trace=offset=>rec('LINE','t',{netName:'other',layerId:1,width:8,startX:30,startY:30+offset,endX:70,endY:70+offset});
 const other={net:'other',layer:1,bbox:{minX:27,minY:48,maxX:33,maxY:55}};
 snap.components[0].pads.push(other);
 const issues=offset=>validateCopper(snap,plane+'|\n'+trace(offset),{}).filter(x=>x.kind==='copper-clearance');
 assert.equal(issues(22).length,0);
 assert.equal(issues(21).length,1);
 for(const patch of [{shape:['ELLIPSE',9,9]},{shape:['ELLIPSE',10,9]},{shape:['RECT',10,10]},
   {specialPad:[{}]},{specialPad:undefined},{type:2},{hole:{width:1}},{bbox:{...p.bbox,maxY:56}}]){
  snap.components[0].pads[0]={...p,...patch};
  assert.equal(circularLand(snap.components[0].pads[0]),null);
  assert.equal(issues(22).length,1);
 }
});
