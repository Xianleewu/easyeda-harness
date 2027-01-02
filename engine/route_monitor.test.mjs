import test from 'node:test';
import assert from 'node:assert/strict';
import {monitorRoute,waitBudget} from './route_monitor.mjs';
import {routeJobEvidence} from './folder_readback.mjs';

function fixture(rows,timeoutMs=60000){
  const jobId='test',events=[],delays=[];
  let time=0,latest,logs=0;
  const run=options=>monitorRoute({jobId,timeoutMs,now:()=>time,
    sleep:async ms=>{delays.push(ms);time+=ms;},
    record:(observation,status)=>events.push({observation,status}),
    status:()=>latest={jobId,state:'running',...rows.shift()},
    diagnose:()=>{logs++;return routeJobEvidence(jobId,latest,{logs:[{message:'PAIR FAIL group A/.1 > B/.2 same part'}]});},
    ...options});
  return {events,delays,run,logs:()=>logs};
}

test('adaptive polling reads one terminal log and never accepts log progress as completion',async()=>{
  const f=fixture([{}, {}, {state:'completed'}]);
  const outcome=await f.run();
  assert.equal(outcome.polls,3);
  assert.equal(outcome.pairFailures,1);
  assert.equal(f.logs(),1);
  assert.deepEqual(f.delays,[1500,2250]);
  assert.equal(f.events.at(-1).observation.outcome,'completed');
});

test('partial, failed, mismatched, disconnected and expired observations cannot advance',async()=>{
  for(const [status,outcome] of [[{state:'completed',partial:true},'partial'],[{state:'failed'},'failed'],
    [{state:'cancelled'},'cancelled'],[{jobId:'wrong'},'uncertain'],[{},'timeout']]){
    const f=fixture([status],900);
    await assert.rejects(f.run(),e=>e.outcome===outcome);
    assert.equal(f.events.at(-1).observation.outcome,outcome);
    assert.equal(f.logs(),['uncertain','timeout'].includes(outcome)?0:1);
  }
  await assert.rejects(fixture([]).run({status:()=>{throw Error('disconnected');}}),/uncertain.*disconnected/);
  await assert.rejects(fixture([{state:'completed'}]).run({diagnose:()=>({state:'failed',jobId:'test'})}),/uncertain/);
  for(const v of ['0','NaN','-1','0.1','86401'])assert.throws(()=>waitBudget(['--timeout',v]));
});
