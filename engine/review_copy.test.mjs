import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewDestination} from './review_copy.mjs';

test('review snapshot cannot overwrite a project, extract libraries or use unverified source',()=>{
  const p={team:'a'.repeat(32),onlineProject:'b'.repeat(32),onlineWindow:'window',title:'Review',
    localProject:'c'.repeat(64),operation:'Existing Project',projectUuid:'unrelated'};
  const state={sourcePass:true,tokenCoverage:{complete:true},drc:{verified:true,error:0,warning:0,info:0}};
  const context={document:{parentProjectUuid:p.localProject},state};
  const target=reviewDestination(p,context);
  assert.equal(target.operation,'New Project');
  assert.equal(target.projectUuid,undefined);
  assert.throws(()=>reviewDestination({...p,title:'../other'},context));
  assert.throws(()=>reviewDestination({...p,localProject:p.onlineProject},context));
  assert.throws(()=>reviewDestination(p,{...context,state:{...state,drc:{...state.drc,error:1}}}));
});

import {checkReviewPages} from './review_archive.mjs';
test('single window review requires exact schematic coverage and unchanged geometry',()=>{
  const line=(type,atom,id)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom)+'|';
  const header=line('DOCHEAD',{docType:'SCH_PAGE',uuid:'abcd'});
  const source=header+'\n'+line('LINE',{startX:12},'a');
  const pages=[{uuid:'abcd',source}];
  checkReviewPages(source+'\n'+line('META',{title:'sheet'},'META'),pages);
  assert.throws(()=>checkReviewPages(source.replace('12','13'),pages),/differs.*abcd.*"a"/);
  assert.throws(()=>checkReviewPages(source+'\n'+source,pages),/duplicate/);
  assert.throws(()=>checkReviewPages(source,[...pages,{uuid:'def0',source}]),/Missing/);
  assert.throws(()=>checkReviewPages(source+'\n'+line('DOCHEAD',{docType:'PCB'}),pages),/Unsupported/);
});
