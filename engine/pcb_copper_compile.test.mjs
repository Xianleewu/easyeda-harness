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
