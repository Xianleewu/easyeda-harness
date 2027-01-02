import test from 'node:test';
import assert from 'node:assert/strict';
import {checkRailGeometry,retainedCopper,bindReliefs} from './pcb_solid_rail.mjs';
import {fillAtom} from './pcb_solid.mjs';
import {checkSolidProgress,compareSolids} from './pcb_solid_transaction.mjs';
import {canonicalPcbSource} from './pcb_layout_compile.mjs';

const zone=(layer,x=0,width=40,net='power')=>({net,layer,x,width,y:40,height:40,radius:6});
const via=['power',20,20,18,8];
test('solid rail joins complete annuli on distinct layers with a finite shared neck',()=>{
 const check=(fills,vias=[via])=>checkRailGeometry('power',fills,vias,[{id:'a',x:20,y:20,layer:1}]);
 const layers=[zone(1),zone(16)];
 check([...layers,zone(16,34)]);
 assert.throws(()=>check([...layers,zone(16,35)]),/Isolated rail patch/);
 assert.throws(()=>check([zone(1),zone(1,2)]),/two full lands/);
 assert.throws(()=>check([zone(1),zone(16,12)]),/two full lands/);
 assert.throws(()=>check(layers,[via,['power',21,20,18,8]]),/via spacing/);
 assert.throws(()=>check([zone(2),zone(16)]),/misses terminal/);
});
test('a single reference relief stays inside the old corner arcs and preserves a connected bridge',()=>{
 const ref=zone(2,0,80,'plane'),old={id:'r',...fillAtom(ref)};
 const policy={solidCopper:[ref,zone(1)]},a={...ref,width:40};
 assert.deepEqual(retainedCopper(policy,old,[a,{...a,x:30}]),[zone(1)]);
 assert.throws(()=>retainedCopper(policy,old,[a,{...a,x:40}]),/split reference/);
 assert.throws(()=>retainedCopper(policy,old,[{...a,radius:3}]),/exceeds/);
 assert.throws(()=>retainedCopper(policy,{...old,locked:true},[a]),/Unbound/);
 assert.throws(()=>retainedCopper(policy,undefined,[a]),/without a bound fill/);
 const row=(id,r)=>JSON.stringify({type:'FILL',id})+'||'+JSON.stringify(fillAtom(r));
 const plan={remove:[],regions:[a],completeRail:{reliefs:[{id:'r',indices:[0]}]}};
 const before=row('r',ref)+'|\n'+row('s',zone(1));
 const after=row('n',a)+'|\n'+row('s',zone(1));
 compareSolids(before,after,plan,['n'],canonicalPcbSource);
 for(const other of [row('n',a),before+'|\n'+row('n',a)])
  assert.throws(()=>compareSolids(before,other,plan,['n'],canonicalPcbSource),/Unexpected changes|Empty document source/);
});
test('rail readback requires exactly the requested open terminals to disappear with an unchanged plane',()=>{
 const planeTree={net:'plane',planePadIds:['p'],throughPadIds:[],copperEnds:[],airwires:1};
 const marker=obj1=>({obj1,errorType:'No Connection',obj1Type:'SMD Pad',ruleName:'Common'});
 const solids={completeRail:{padIds:['a','b']},prior:planeTree,open:['a','b','c','p'].map(marker)};
 const check=(ids,tree=planeTree)=>checkSolidProgress(solids,{planeTree:tree,findings:ids.map(marker)});
 check(['c','p']);
 assert.throws(()=>check(['a','p']),/terminal change/);
 assert.throws(()=>check(['c','p'],{...planeTree,airwires:2}),/reference contacts/);
 assert.throws(()=>check(['c','p'],{...planeTree,planePadIds:['q']}),/reference contacts/);
});

test('relief maps every replacement once to a unique original on the same layer',()=>{
 const zones=[zone(1,0,40,'plane'),zone(2,0,40,'plane')];
 const prior=zones.map((z,i)=>({...fillAtom(z),id:'f'+i}));
 const bind=reliefs=>bindReliefs(prior,{solidCopper:zones},'plane',zones,reliefs);
 const a={id:'f0',indices:[0]},b={id:'f1',indices:[1]};
 assert.deepEqual(bind([a,b]),[]);
 assert.throws(()=>bind([a]),/Unbound/);
 assert.throws(()=>bind([a,a]),/duplicate/);
 assert.throws(()=>bind([{...a,indices:[1]}]),/exceeds/);
});

import {needsRailUndo} from './pcb_solid_transaction.mjs';
import {verifySolidResidue,verifyPcbReadback} from './pcb_layout_transaction.mjs';
test('repour undo stops on unrecognized changes and accepts only the exact staged rail',()=>{
 const row=(id,r)=>JSON.stringify({type:'FILL',id})+'||'+JSON.stringify(fillAtom(r));
 const prev=row('r',zone(2))+'|\n'+row('keep',zone(1));
 const after=row('n',zone(16))+'|\n'+row('keep',zone(1));
 const plan={kind:'solidCopper',incremental:true,stitches:[],remove:[],regions:[zone(16)],
  completeRail:{padIds:['a','b'],reliefs:[{id:'r',indices:[0]}]}};
 const verify=s=>verifySolidResidue(prev,s,plan,verifyPcbReadback(prev,s));
 verify(after);
 assert.ok(needsRailUndo(prev,after,after,canonicalPcbSource));
 assert.ok(!needsRailUndo(prev,after,prev,canonicalPcbSource));
 for(const x of [after+'|\n'+row('foreign',zone(1)),after.replace('keep','other')]){
  assert.ok(!needsRailUndo(prev,after,x,canonicalPcbSource));
  assert.throws(()=>verify(x));
 }
});

import {anchoredPlaneIssues} from './pcb_solid.mjs';
test('an extension via anchors only patches with full annuli on both outer layers',()=>{
 const pair=[zone(1),zone(2)],barrels=[via],tail=zone(1,34);
 assert.deepEqual(anchoredPlaneIssues([],pair.concat(tail),barrels),[]);
 assert.equal(anchoredPlaneIssues([],pair.concat(zone(1,36)),barrels)[0].kind,'unsupported-plane-extension');
 for(const bad of [zone(1),zone(2,12),zone(2,0,40,'other')])
  assert.equal(anchoredPlaneIssues([],[pair[0],bad],barrels)[0].kind,'missing-extension-land');
});
