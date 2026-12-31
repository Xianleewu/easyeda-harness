import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {applyVisualReview,VISUAL_CRITERIA,reconcilePriorAcceptance} from './visual_review.mjs';
const sha=value=>createHash('sha256').update(value).digest('hex');
function fixture(){
 const binding={documentUuid:'document',sourceSha256:sha('source'),tokenEvidenceSha256:sha('evidence'),ruleSha256:{rules:sha('rules')}};
 const images=['cell:stage','sheet'].map((id,i)=>({id,path:`${i}.png`,sha256:sha(id),region:{x:i,y:0,width:10,height:10}}));
 const current={conform:true,coverage:{complete:true},drc:{evidence:{verified:true}},tier3:[{token:'T-VISUAL',conform:null}],capturedAt:'2026-10-12T00:01:00Z'};
 const audit={document:{uuid:'document'},visualBinding:binding,live:{...current,capturedAt:'2026-10-12T00:00:00Z',
  shots:images.map(image=>image.path),regionEvidence:{cellRegions:[{id:'stage'}]},visualMatrix:{pass:true,images}}};
 const review={schema:'easyeda-harness-visual-review/v1',reviewer:'reviewer',binding,referenceUrls:['https://example.org/reference'],images:images.map(image=>({id:image.id,sha256:image.sha256,
  criteria:Object.fromEntries(VISUAL_CRITERIA.map(key=>[key,{pass:true,note:'Assessed from the captured geometry and image'}])),findings:[]}))};
 return {audit,current,binding,review,read:file=>images.find(image=>image.path===file).id,now:Date.parse('2026-10-12T00:02:00Z')};
}
test('visual review requires every image and all five commercial criteria',()=>{
 const args=fixture(),result=applyVisualReview(args);
 assert.equal(result.tier3[0].conform,true);assert.equal(result.capturedAt,args.audit.live.capturedAt);
 for(const key of VISUAL_CRITERIA){const f=fixture();delete f.review.images[0].criteria[key];assert.throws(()=>applyVisualReview(f),/unassessed/);}
 const missing=fixture();missing.review.images.pop();assert.throws(()=>applyVisualReview(missing),/each captured image/);
 const duplicate=fixture();duplicate.review.images[1]=duplicate.review.images[0];assert.throws(()=>applyVisualReview(duplicate),/duplicate/);
});
test('a visual defect stays red despite fresh native DRC and complete green geometry',()=>{
 const f=fixture();f.review.images[0].criteria.flow={pass:false,note:'Local chain doubles back'};
 f.review.images[0].findings=[{object:'component',at:[10,20],detail:'Support branch extends past the served stage'}];
 const result=applyVisualReview(f);assert.equal(result.tier3[0].conform,false);
 assert.equal(result.tier3[0].deviations.length,2);assert.deepEqual(result.tier3[0].deviations[1].at,[10,20]);
});
test('review fails closed on changed source, rules, images, document, incomplete gates and old capture',()=>{
 for(const mutate of [f=>f.binding={...f.binding,sourceSha256:sha('changed')},f=>f.binding={...f.binding,ruleSha256:{}},
  f=>f.audit.document.uuid='other',f=>f.read=()=> 'changed',f=>f.current.conform=false,
  f=>f.review.images[0].sha256=sha('other'),f=>f.now+=3600000]){
  const f=fixture();mutate(f);assert.throws(()=>applyVisualReview(f),/Visual review rejected/);
 }
});

test('fresh red evidence revokes a previously accepted visual audit, and a changed judge cannot reuse its green record',()=>{
 const f=fixture(),prior={...f.audit,pass:true,deliveryVerified:true,deliveryGate:{pass:true,accepted:true}};
 const red=reconcilePriorAcceptance(prior,{binding:f.binding,current:{conform:false}});
 assert.equal(red.pass,false);assert.equal(red.deliveryVerified,false);assert.equal(red.deliveryGate.accepted,false);
 assert.equal(red.live.tier3[0].conform,false);assert.equal(prior.deliveryVerified,true,'prior object is immutable');
 assert.equal(reconcilePriorAcceptance(prior,{binding:f.binding,current:f.current}),prior);
 const binding={...f.binding,executionSha256:{detector:'new'}};
 assert.equal(reconcilePriorAcceptance(prior,{binding,current:f.current}).deliveryVerified,false);
 assert.throws(()=>applyVisualReview({...f,binding}),/source, token evidence or rules changed/);
 assert.equal(reconcilePriorAcceptance(prior,{binding:{...binding,documentUuid:'other'},current:{conform:false}}),prior,'other documents cannot revoke this audit');
});
