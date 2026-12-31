// Sync the unmodified editor export for review. No source transforms,
// overwrite, library extraction, or change to a document's acceptance state.
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {auditedArchive} from './review_archive.mjs';
import {executeCode,listEdaWindows} from './bridge_client.mjs';
import {loadAndVerifyWorkflowReceipt} from './workflow_receipt.mjs';

export function reviewDestination(plan,context) {
  if(!/^[a-f0-9]{32}$/i.test(plan.team)||!/^[a-f0-9]{32}$/i.test(plan.onlineProject)||
     !plan.onlineWindow||!plan.title||!/^[\p{L}\p{N} _.-]{1,100}$/u.test(plan.title))
    throw Error('Expected a specific team, online window, project and copy title');
  if(context.document?.parentProjectUuid!==plan.localProject||!/^[a-f0-9]{64}$/i.test(plan.localProject))
    throw Error('Review copies require a bound local folder project');
  const s=context.state;
  if(!s?.sourcePass||!s.tokenCoverage?.complete||!s.drc?.verified||
    ['error','warning','info'].some(k=>s.drc[k]!==0))throw Error('Unverified source or native DRC');
  return {operation:'New Project',newProjectOwnerTeamUuid:plan.team,newProjectName:plan.title,
    newProjectFriendlyName:plan.title,newProjectDescription:'Review snapshot / 原理图审查稿，未完成投板验收'};
}
export async function copyForReview(plan,{outDir,documentUuid,windowId,repo,receiptPath,contextPath}){
  const ctx=JSON.parse(readFileSync(contextPath,'utf8'));
  let archive,dest;
  if(plan.archive){
    const {windows}=await listEdaWindows();
    if(windows.length!==1||windows[0].windowId!==windowId||windowId!==plan.onlineWindow||
       ctx.document.uuid!==documentUuid||ctx.document.parentProjectUuid!==plan.onlineProject)
      throw Error('Expected one verified online workspace');
    const {result:source}=await executeCode(`
      const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
      if(!eda.sys_Environment.isOnlineMode()||doc?.tabId!==${JSON.stringify(ctx.document.tabId)})
        throw Error('Online document changed');
      return await eda.sys_FileManager.getDocumentSource();`,{windowId});
    loadAndVerifyWorkflowReceipt({receiptPath,contextPath,tokenEvidencePath:process.env.EASYEDA_TOKEN_EVIDENCE,
      repo,documentUuid,source});
    const verified=auditedArchive(plan);
    dest=reviewDestination(plan,verified.context);
    archive=verified.bytes;
  }else{
    dest=reviewDestination(plan,ctx);
    if(!windowId||windowId===plan.onlineWindow||ctx.document.uuid!==documentUuid)throw Error('Window identity mismatch');
    const local=await executeCode(`
      const current=()=>eda.dmt_SelectControl.getCurrentDocumentInfo();
      const d=await current();
      if(d?.uuid!==${JSON.stringify(documentUuid)}||d.parentProjectUuid!==${JSON.stringify(plan.localProject)})throw Error('Wrong folder project');
      const source=await eda.sys_FileManager.getDocumentSource();
      const f=await eda.sys_FileManager.getProjectFile(undefined,undefined,'epro2');
      if(!f||f.size>1048576)throw Error('Missing or oversized review archive');
      const a=new Uint8Array(await f.arrayBuffer());let s='';
      for(let i=0;i<a.length;i+=32768)s+=String.fromCharCode(...a.subarray(i,i+32768));
      if((await current())?.tabId!==d.tabId)throw Error('Project changed');
      return {source,data:btoa(s),size:a.length};
    `,{windowId,timeoutMs:35000});
    loadAndVerifyWorkflowReceipt({receiptPath,contextPath,tokenEvidencePath:process.env.EASYEDA_TOKEN_EVIDENCE,
      repo,documentUuid,source:local.result.source});
    archive=Buffer.from(local.result.data,'base64');
    if(archive.length!==local.result.size||archive.readUInt32LE(0)!==0x04034b50)throw Error('Incomplete review archive');
  }
  const id=createHash('sha256').update(archive).digest('hex');
  const guard=`const project=await eda.dmt_Project.getCurrentProjectInfo();
    if(project?.uuid!==${JSON.stringify(plan.onlineProject)}||project.teamUuid!==${JSON.stringify(plan.team)})
      throw Error('Online team or project mismatch');`;
  const target={windowId:plan.onlineWindow,timeoutMs:15000};
  const {result:before}=await executeCode(guard+'return await eda.dmt_Project.getAllProjectsUuid(project.teamUuid);',target);
  if(!Array.isArray(before)||!before.includes(plan.onlineProject))throw Error('Cannot verify destination project list, count '+before?.length);
  const record=path.join(outDir,'review-'+plan.title);
  writeFileSync(record+'.epro2',archive,{flag:'wx',mode:0o600});
  writeFileSync(record+'.pending.json',JSON.stringify({dest,id,before}),{flag:'wx',mode:0o600});
  const {result}=await executeCode(guard+`
    const bytes=Uint8Array.from(atob(${JSON.stringify(archive.toString('base64'))}),c=>c.charCodeAt(0));
    const file=new File([bytes],${JSON.stringify(plan.title+'.epro2')},{type:'application/octet-stream'});
    const p=await eda.sys_FileManager.importProjectByProjectFile(file,'JLCEDA Pro',
      {importOption:'ImportDocument'},${JSON.stringify(dest)});
    return p?{uuid:p.uuid,name:p.friendlyName,team:p.teamUuid}:null;
  `,{windowId:plan.onlineWindow,timeoutMs:45000,writeContext:'api-transaction'});
  if(!result?.uuid||before.includes(result.uuid)||result.team!==plan.team||result.name!==plan.title)throw Error('No new project identity; verify cloud list before further work');
  writeFileSync(record+'.result.json',JSON.stringify(result),{flag:'wx',mode:0o600});
  console.log(JSON.stringify({reviewCopy:result,archiveSha256:id}));
}
