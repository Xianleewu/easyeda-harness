import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {stableSourceContent} from './source_transaction.mjs';
import {ruleHashes,executionHashes} from './workflow_receipt.mjs';
import {visualMatrixProblems} from './visual_matrix.mjs';

export const VISUAL_CRITERIA=Object.freeze(['partition','flow','localConnections','alignment','textAndWhitespace']);
const hash=value=>createHash('sha256').update(value).digest('hex');
export function visualBinding({repo,documentUuid,source,tokenEvidenceText}){
 return {documentUuid,sourceSha256:hash(stableSourceContent(source)),tokenEvidenceSha256:hash(tokenEvidenceText),ruleSha256:ruleHashes(repo),executionSha256:executionHashes(repo)};
}

export function reconcilePriorAcceptance(audit,{binding,current,now=new Date().toISOString()}){
 if(audit?.document?.uuid!==binding.documentUuid||audit.deliveryVerified!==true)return audit;
 if(isDeepStrictEqual(audit.visualBinding,binding)&&current?.conform===true)return audit;
 const reason=current?.conform!==true?'fresh deterministic evidence refutes acceptance':'source, evidence, rules or workflow implementation changed';
 const deviation={kind:'acceptance-revoked',detail:reason,at:now};
 return {...audit,pass:false,deliveryVerified:false,
  acceptanceRevocation:{at:now,reason,previousBinding:audit.visualBinding},
  deliveryGate:{...audit.deliveryGate,pass:false,accepted:false,problems:[reason]},
  live:{...audit.live,tier3:[{token:'T-VISUAL',conform:false,deviations:[deviation],detail:{status:'revoked'}}]}};
}

// Capture proves freshness; a separate review proves that every image was
// assessed. Neither a screenshot count nor deterministic green can stand in
// for commercial readability. This record contains private design evidence.
export function applyVisualReview({audit,current,binding,review,read=readFileSync,now=Date.now()}){
 const fail=message=>{throw new Error(`Visual review rejected: ${message}`);};
 if(audit?.document?.uuid!==binding.documentUuid)fail('document identity changed');
 if(!audit?.visualBinding || !isDeepStrictEqual(audit.visualBinding,binding))fail('source, token evidence or rules changed since capture');
 const age=now-Date.parse(audit.live?.capturedAt||'');
 if(!Number.isFinite(age)||age< -60000||age>3600000)fail('capture is not within the current one-hour review window');
 const matrixProblems=visualMatrixProblems(audit.live);
 if(matrixProblems.length)fail(matrixProblems.join('; '));
 if(current?.conform!==true||current?.coverage?.complete!==true||current?.drc?.evidence?.verified!==true)fail('fresh deterministic gates are not green');
 if(review?.schema!=='easyeda-harness-visual-review/v1'||!String(review.reviewer||'').trim())fail('missing schema or reviewer');
 if(!isDeepStrictEqual(review.binding,binding))fail('review is bound to different evidence');
 if(!Array.isArray(review.referenceUrls)||!review.referenceUrls.length||review.referenceUrls.some(url=>!/^https:\/\//.test(url)))fail('reference provenance is missing');
 const images=audit.live.visualMatrix.images;
 if(!Array.isArray(review.images)||review.images.length!==images.length)fail('each captured image needs one review');
 const deviations=[];
 for(const image of images){
  if(hash(read(image.path))!==image.sha256)fail(`image bytes changed: ${image.id}`);
  const rows=review.images.filter(row=>row.id===image.id);
  if(rows.length!==1||rows[0].sha256!==image.sha256)fail(`missing, duplicate or stale review: ${image.id}`);
  const row=rows[0];
  if(!Array.isArray(row.findings))fail(`findings must be explicit: ${image.id}`);
  for(const criterion of VISUAL_CRITERIA){
   const result=row.criteria?.[criterion];
   if(typeof result?.pass!=='boolean'||!String(result.note||'').trim())fail(`unassessed ${criterion}: ${image.id}`);
   if(!result.pass)deviations.push({kind:'visual-criterion-failed',image:image.id,criterion,detail:result.note});
  }
  for(const finding of row.findings){
   if(!String(finding.detail||'').trim())fail(`finding lacks a diagnostic: ${image.id}`);
   deviations.push({...finding,kind:finding.kind||'visual-finding',image:image.id});
  }
 }
 if(current.tier3?.filter(result=>result.token==='T-VISUAL').length!==1)fail('visual token coverage is invalid');
 const visual={token:'T-VISUAL',conform:deviations.length===0,deviations,
  detail:{reviewer:review.reviewer,referenceUrls:review.referenceUrls,binding,reviewedAt:new Date(now).toISOString(),images:review.images}};
 return {...current,shots:audit.live.shots,visualMatrix:audit.live.visualMatrix,captureMode:'final-canvas',
  capturedAt:audit.live.capturedAt,deterministicCheckedAt:current.capturedAt,
  tier3:current.tier3.map(result=>result.token==='T-VISUAL'?visual:result)};
}
