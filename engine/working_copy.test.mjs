import test from 'node:test';
import assert from 'node:assert/strict';
import {workingDestination,verifyWorkingCopy} from './working_copy.mjs';

test('online branch preserves existing findings and rejects supplied content or alternate destinations',()=>{
  const plan={team:'a'.repeat(32),project:'b'.repeat(32),title:'Draft-2'};
  const ctx={document:{parentProjectUuid:plan.project,uuid:'doc',tabId:'tab'},
    state:{tokenCoverage:{complete:true},drc:{verified:true,error:1},commercialConform:false}};
  const dest=workingDestination(plan,ctx,'doc');
  assert.equal(dest.operation,'New Project');
  assert.equal(ctx.state.commercialConform,false);
  for(const extra of [{title:'../draft'},{operation:'Existing Project'},{file:'other'},{project:'c'.repeat(32)}])
    assert.throws(()=>workingDestination({...plan,...extra},ctx,'doc'));
  assert.throws(()=>workingDestination(plan,ctx,'other'));
  ctx.state.drc.verified=false;
  assert.throws(()=>workingDestination(plan,ctx,'doc'));
  const result={uuid:'c'.repeat(32),team:plan.team,name:plan.title};
  verifyWorkingCopy(plan,[plan.project],result);
  for(const change of [{uuid:plan.project},{team:'other'},{name:'other'}])
    assert.throws(()=>verifyWorkingCopy(plan,[plan.project],{...result,...change}));
});
