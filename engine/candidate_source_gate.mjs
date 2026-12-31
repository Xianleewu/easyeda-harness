import {assertSource} from '../assert_source.mjs';
import {auditRepairScope} from './source_transaction.mjs';

// Offline compilation and live source commits must reject the same candidate
// before the token twin runs. A repair may retain existing defects elsewhere,
// but its declared functional cell and validator must both pass.
export async function validateCandidateSource({baselineSource,candidateSource,plan,
 componentTypes={},pinOwners={},repair=false,sourceAudit}={}){
 const pre=sourceAudit??assertSource(candidateSource,{componentTypes});
 if(!repair){
  if(pre.findings.length)throw Error(`Candidate source assertions failed: ${JSON.stringify(pre.findings)}`);
  return {pre,stagePreflight:null};
 }
 if(!plan?.stage?.name||typeof plan.validate!=='function')
  throw Error('Repair requires a named functional-cell scope and candidate validator');
 const scope=auditRepairScope(baselineSource,candidateSource,plan.stage.roots,pinOwners);
 const stageSource=assertSource(scope.scopedSource,{componentTypes});
 if(stageSource.findings.length)throw Error(`Repair cell source assertions failed: ${JSON.stringify(stageSource.findings)}`);
 const evidence=await plan.validate(candidateSource);
 if(evidence?.pass!==true)throw Error(`Repair candidate validation failed: ${JSON.stringify(evidence??null)}`);
 return {pre,stagePreflight:{module:plan.stage.name,scope,source:stageSource,evidence,wholeSheetSource:pre,deliveryVerified:false}};
}
