import {readRecords} from './source_transaction.mjs';

export async function prepareOfflineApiCandidate(apiPlan,{baselineSource,baselineReport,componentTypes={},pinOwners={}}={}){
  if(!apiPlan?.stage?.name||typeof apiPlan.validateStaged!=='function'||typeof apiPlan.transformStaged!=='function')
    throw Error('Offline API compile requires stage.name, validateStaged, and transformStaged');
  if(typeof apiPlan.simulateStaged!=='function')
    throw Error('Offline API compile requires simulateStaged; live API staging cannot be used as a compiler');
  const staged=await apiPlan.simulateStaged({baselineSource,baselineReport,componentTypes,pinOwners});
  if(!staged?.source||!staged?.apiResult)throw Error('simulateStaged must return {source, apiResult}');
  const stageEvidence=await apiPlan.validateStaged(staged.source,staged.apiResult);
  if(stageEvidence?.pass!==true)
    throw Error(`Simulated API stage semantics failed: ${JSON.stringify(stageEvidence?.errors||[])}`);
  const sourcePlan=await apiPlan.transformStaged(readRecords(staged.source),staged.apiResult);
  if(sourcePlan.tokenEvidenceAfter==null&&apiPlan.tokenEvidenceAfter!=null)sourcePlan.tokenEvidenceAfter=apiPlan.tokenEvidenceAfter;
  return {
    plan:sourcePlan,
    baselineSource:staged.source,
    baselineReport:staged.baselineReport||baselineReport,
    gateBaselineReport:baselineReport,
    componentTypes:{...componentTypes,...(staged.componentTypes||{}),...(sourcePlan.componentTypes||{})},
    pinOwners:{...pinOwners,...(staged.pinOwners||{}),...(sourcePlan.pinOwners||{})},
    stageEvidence,
    apiResult:staged.apiResult,
  };
}
