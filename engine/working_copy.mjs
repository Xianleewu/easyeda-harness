// Branch an existing online design without accepting it for delivery. Only the
// editor's current export is eligible. No supplied files or source transforms.
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {executeCode} from './bridge_client.mjs';
import {loadAndVerifyWorkflowReceipt} from './workflow_receipt.mjs';

export function workingDestination(plan,ctx,documentUuid){
  const {project,team,title}=plan;
  if(![team,project].every(id=>typeof id==='string'&&/^[a-f0-9]{32}$/i.test(id))||
     typeof title!=='string'||!/^\p{L}[\p{L}\p{N} _.-]{0,98}[\p{L}\p{N}]$/u.test(title)||
     Object.keys(plan).some(k=>!['team','project','title'].includes(k)))
    throw Error('Expected an online project, team and new title only');
  const doc=ctx.document;
  if(!documentUuid||doc?.uuid!==documentUuid||doc.parentProjectUuid!==project||
     !doc.tabId||!ctx.state?.tokenCoverage?.complete||!ctx.state.drc?.verified)
    throw Error('Missing bound project baseline');
  return {operation:'New Project',newProjectOwnerTeamUuid:team,newProjectName:title,
    newProjectFriendlyName:title,newProjectDescription:'Working copy / 设计中，未通过投板验收'};
}

export function verifyWorkingCopy(plan,before,result){
  if(!Array.isArray(before)||!before.includes(plan.project)||!result?.uuid||
     !/^[a-f0-9]{32}$/i.test(result.uuid)||before.includes(result.uuid)||
     result.team!==plan.team||result.name!==plan.title)
    throw Error('Unconfirmed working copy, reconcile destination before retrying');
}

export async function copyOnlineProject(plan,{outDir,documentUuid,windowId,repo,receiptPath,contextPath}){
  const ctx=JSON.parse(readFileSync(contextPath,'utf8'));
  const dest=workingDestination(plan,ctx,documentUuid);
  if(!windowId)throw Error('Missing editor window');
  const guard=`const check=async()=>{
    const project=await eda.dmt_Project.getCurrentProjectInfo();
    const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if(!eda.sys_Environment.isOnlineMode()||project?.uuid!==${JSON.stringify(plan.project)}||
      project.teamUuid!==${JSON.stringify(plan.team)}||project.friendlyName===${JSON.stringify(plan.title)}||
      doc?.tabId!==${JSON.stringify(ctx.document.tabId)}||doc.parentProjectUuid!==project.uuid)
      throw Error('Online source changed');
    return project;
  }; const project=await check();`;
  const {result:{source,before}}=await executeCode(guard+`
    const before=await eda.dmt_Project.getAllProjectsUuid(project.teamUuid);
    return {before,source:await eda.sys_FileManager.getDocumentSource()};`,{windowId,timeoutMs:15000});
  if(!Array.isArray(before)||!before.includes(plan.project))throw Error('Missing original project');
  loadAndVerifyWorkflowReceipt({receiptPath,contextPath,repo,documentUuid,source,
    tokenEvidencePath:process.env.EASYEDA_TOKEN_EVIDENCE});
  const record=path.join(outDir,'branch-'+plan.title);
  const persist=(suffix,data)=>writeFileSync(record+suffix,JSON.stringify(data),{flag:'wx',mode:0o600});
  persist('.pending.json',{plan,before,documentUuid,baseline:ctx.state});
  const {result}=await executeCode(guard+`
    const file=await eda.sys_FileManager.getProjectFile(undefined,undefined,'epro2');
    if(!file?.size)throw Error('Missing export');
    await check();
    const p=await eda.sys_FileManager.importProjectByProjectFile(file,'JLCEDA Pro',
      {importOption:'ImportDocument'},${JSON.stringify(dest)});
    return p?{uuid:p.uuid,name:p.friendlyName,team:p.teamUuid}:null;`,
    {windowId,timeoutMs:45000,writeContext:'api-transaction'});
  persist('.result.json',result);
  verifyWorkingCopy(plan,before,result);
  console.log(JSON.stringify({workingCopy:result,deliveryVerified:false}));
}
