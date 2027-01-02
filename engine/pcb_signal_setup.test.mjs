import test from 'node:test';
import assert from 'node:assert/strict';
import {setupDelta} from './pcb_signal_setup.mjs';
import {assertBridgeWriteAuthorized} from './bridge_client.mjs';
test('differential setup demands distinct matching endpoints and preserves existing pairs',()=>{
 const rows=['TOP','BOTTOM'].map((layerType,i)=>[{type:'LAYER',id:String(i)},{use:true,layerType}]);
 for(const n of ['a','b'])rows.push([{type:'NET',id:JSON.stringify(['NET',n])},{}]);
 const src=()=>rows.map(([h,a])=>JSON.stringify(h)+'||'+JSON.stringify(a)).join('|\n');
 const snapshot={components:['u','v'].map(ref=>({ref,pads:[{net:'a'},{net:'b'}]}))};
 const pair={name:'sample',p:'a',n:'b'},plan={layers:6,pairs:[pair]};
 const check=()=>setupDelta(src(),plan,snapshot);
 assert.equal(check().count,2);
 rows[2][1]={differentialName:'sample',isPositiveNet:true};
 assert.throws(check,/conflict/);
 rows[3][1]={differentialName:'sample',isPositiveNet:false};
 assert.equal(check().count,1);
 plan.pairs.push(pair);assert.throws(check,/repeated/);plan.pairs.pop();
 snapshot.components[1].pads.pop();assert.throws(check,/endpoints/);
 assert.throws(()=>assertBridgeWriteAuthorized('eda.pcb_Drc.createDifferentialPair()'),/BLOCKED/);
});
import {cloudSerializationOnly} from './pcb_signal_setup.mjs';
test('cloud differences never erase a physical dielectric or a net constraint',()=>{
 const expected={permittivity:0,lossTangent:0,material:null,thickness:1};
 const actual={...expected,permittivity:null,lossTangent:null};
 const d={type:'LAYER_PHYS',actual,expected};
 assert.ok(cloudSerializationOnly(d));
 actual.thickness=2;assert.ok(!cloudSerializationOnly(d));
 assert.ok(!cloudSerializationOnly({type:'RULE_SELECTOR',id:'["RULE_SELECTOR",["NET","a"]]',expected:{ruleKeyValue:{a:1}}}));
});
import {stackDifferences} from './pcb_signal_setup.mjs';
test('physical stack checks ordered dielectric and metal thickness and Dk',()=>{
 const physical=[[1,.035,0],[361,1.45,4],[2,.035,0]],plan={layers:2,physical};
 const source=physical.map(([id,mm,permittivity])=>JSON.stringify({type:'LAYER_PHYS',id:JSON.stringify(['LAYER_PHYS',id])})+'||'+JSON.stringify({thickness:mm/.0254,permittivity})).join('|\n');
 assert.deepEqual(stackDifferences(source,plan),[]);
 physical[1][2]=4.1;assert.equal(stackDifferences(source,plan).length,1);
 physical.pop();assert.throws(()=>stackDifferences(source,plan),/Incomplete/);
});
import {checkRetainedCopper} from './pcb_signal_setup.mjs';
test('removal of unused inner layers refuses copper, blind vias and missing references',()=>{
 const row=(type,layerId)=>({head:{type,id:'object'},atom:{use:true,layerId,layerType:'SIGNAL',netName:'ref'}});
 const rows=[1,2,15,16,17,18].map(id=>row('LAYER',id)).concat([1,2,15,16].map(id=>row('POUR',id)));
 const check=r=>checkRetainedCopper(r,{layers:4,physical:Array(7),previousStack:'a',stackName:'b'});
 check(rows);
 for(const extra of [row('VIA',12),row('LINE',17),row('POUR',18)])assert.throws(()=>check([...rows,extra]),/Incompatible/);
 assert.throws(()=>check(rows.slice(0,-1)),/ground/);
});

import {stackWindowHelper} from './pcb_signal_setup.mjs';
import {resolve} from 'node:path';
test('stack confirmation requires an explicitly configured helper outside the plan',()=>{
 for(const helper of [undefined,'relative/script.py'])
  assert.throws(()=>stackWindowHelper({EASYEDA_STACK_WINDOW_HELPER:helper}),/EASYEDA_STACK_WINDOW_HELPER/);
 const helper=resolve('private window helper.py');
 assert.equal(stackWindowHelper({EASYEDA_STACK_WINDOW_HELPER:helper}),helper);
});

import {verifyPhysicalSetup as verifySelectedStack} from './pcb_signal_setup.mjs';
test('custom stack transition binds both the previous null selection and the new name',()=>{
 const plan={stackName:'custom',previousStack:null};
 const src=v=>JSON.stringify({type:'PREFERENCE',id:'p'})+'||'+JSON.stringify({preferenceConfig:v})+'|';
 const run=(a,b)=>verifySelectedStack(src(a),src(b),plan,x=>x);
 assert.equal(run(null,'custom'),src('custom'));
 assert.throws(()=>run(null,'other'),/stack name/);
 assert.throws(()=>run('other','custom'),/stack name/);
});
