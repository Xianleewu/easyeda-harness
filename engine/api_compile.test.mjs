import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareOfflineApiCandidate} from './api_compile.mjs';

test('offline API compile validates a simulated stage before transforming it',async()=>{
  const calls=[];
  const staged='{"type":"DOCHEAD","ticket":1}||{"docType":"SCH_PAGE","uuid":"doc"}|';
  const result=await prepareOfflineApiCandidate({
    stage:{name:'generic stage'},
    async simulateStaged(){calls.push('simulate');return{source:staged,apiResult:{ids:['a']},componentTypes:{a:'netflag'}};},
    async validateStaged(source,result){calls.push('validate');return{pass:source===staged&&result.ids[0]==='a'};},
    async transformStaged(records,result){calls.push('transform');assert.equal(records.length,1);return{note:result.ids[0],componentTypes:{b:'part'}};},
  },{baselineSource:'before',baselineReport:{id:'report'},componentTypes:{x:'part'},pinOwners:{p:'x'}});
  assert.deepEqual(calls,['simulate','validate','transform']);
  assert.equal(result.baselineSource,staged);
  assert.deepEqual(result.componentTypes,{x:'part',a:'netflag',b:'part'});
  assert.equal(result.plan.note,'a');
});

test('offline API compile fails closed without a deterministic simulator',async()=>{
  await assert.rejects(()=>prepareOfflineApiCandidate({
    stage:{name:'generic stage'},validateStaged(){},transformStaged(){},
  },{baselineSource:'before'}),/requires simulateStaged/);
});

test('offline API evidence follows the same staged override order as persistence',async()=>{
  const make=async override=>prepareOfflineApiCandidate({
    stage:{name:'library replacement'},tokenEvidenceAfter:{revision:'outer'},
    simulateStaged:()=>({source:'{"type":"CANVAS"}||{}|',apiResult:{}}),
    validateStaged:()=>({pass:true}),transformStaged:()=>({tokenEvidenceAfter:override}),
  });
  assert.deepEqual((await make()).plan.tokenEvidenceAfter,{revision:'outer'});
  assert.deepEqual((await make({revision:'bound'})).plan.tokenEvidenceAfter,{revision:'bound'});
});
