import test from 'node:test';
import assert from 'node:assert/strict';
import {applyReviewRepour,assertRepourImprovement} from './pcb_review_repour.mjs';
import {canonicalPcbSource} from './pcb_layout_compile.mjs';

test('review repour compares open object identities, including repeated objects',()=>{
 const open=id=>({errorType:'Connection Error',net:'n',objs:[id]});
 const a=open('x'),b=open('y');
 assert.equal(assertRepourImprovement([a,b],[b]).length,1);
 for(const result of [[open('z')],[a,b],[{...a,errorType:'Short'}],[{...a,net:'other'}]])
  assert.throws(()=>assertRepourImprovement([a,b],result));
 assert.throws(()=>assertRepourImprovement([a,b,b],[a,a]));
});
test('generated fill must leave all authored primitives intact or roll back before saving',async()=>{
 const source='{"type":"POUR","id":"p"}||{"width":1}|';
 const calls=[];
 let changed=false;
 const run=async code=>{
  calls.push(code);
  if(code.includes('beginCommandGroup'))return {groupId:'one'};
  if(code.includes('rebuildAllCopperRegions'))changed=true;
  if(code.includes('rollbackCommandGroup'))changed=false;
  if(code.includes('getDocumentSource'))return changed?source.replace('":1','":2'):source;
  return true;
 };
 await assert.rejects(applyReviewRepour({source,run,expected:[],canonical:canonicalPcbSource}),/outside the pour/);
 assert.equal(changed,false);
 assert.ok(calls.every(c=>!c.includes('.save(')&&!c.includes('setDocumentSource')));
});
