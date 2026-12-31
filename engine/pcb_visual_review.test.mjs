import test from 'node:test';
import assert from 'node:assert/strict';
import {pcbVisualCells,buildPcbVisualAudit,applyPcbVisualReview} from './pcb_visual_review.mjs';
import {VISUAL_CRITERIA} from './visual_review.mjs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const repo=fileURLToPath(new URL('..',import.meta.url)),bytes=Buffer.from('measured-canvas'),sha256=createHash('sha256').update(bytes).digest('hex');
const box={minX:0,minY:0,maxX:10,maxY:10},source='{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"pcb"}';
test('PCB visual matrix includes actual designator extent beyond the footprint',()=>{
 const s={components:[{ref:'P1',id:'part',bbox:box}],designators:[{parent:'part',bbox:{...box,maxY:30}}]};
 assert.equal(pcbVisualCells(s,{cells:[{id:'cell',members:['P1']} ]})[0].contentBox.maxY,30);
});
test('source-bound placement review cannot accept an unrouted PCB or trust policy claims',()=>{
 const snapshot={capturedAt:new Date().toISOString(),document:{uuid:'pcb'},outlineCoverage:{complete:true},components:[{ref:'P1',id:'part',bbox:box,pads:[{}]}],designators:[],drc:{verified:true,findings:[{errorType:'Connection Error'}]}};
 const policy={stage:'placement',cells:[{id:'cell',members:['P1']}]},report={deterministicPass:true};
 const images=['cell:cell','sheet'].map((id,i)=>({id,path:id,sha256:i?sha256:sha256,region:{left:i}}));
 // Unique bytes/hash per region is checked independently by the matrix gate;
 // this fixture supplies distinct hashes and matching read evidence.
 const other=Buffer.from('cell-canvas');images[0].sha256=createHash('sha256').update(other).digest('hex');
 const audit=buildPcbVisualAudit({repo,snapshot,source,policy,report,matrix:{pass:true,images}});
 const review={schema:'easyeda-harness-visual-review/v1',reviewer:'reviewer',binding:audit.visualBinding,referenceUrls:['https://example.org/reference'],
  images:images.map(i=>({...i,findings:[],criteria:Object.fromEntries(VISUAL_CRITERIA.map(c=>[c,{pass:true,note:'inspected'}]))}))};
 const opts={repo,audit,snapshot,source,policy,report,review,read:file=>file==='cell:cell'?other:bytes};
 const result=applyPcbVisualReview(opts);assert.equal(result.placementAccepted,true);assert.equal(result.accepted,false);
 assert.throws(()=>applyPcbVisualReview({...opts,source:source+'|\n{"type":"PAD_NET","id":"extra"}||{"padNet":"other"}'}),/changed since capture/);
 assert.throws(()=>applyPcbVisualReview({...opts,report:{deterministicPass:false}}),/not green/);
});
