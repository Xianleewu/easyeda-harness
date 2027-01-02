// Native page management, separate from content edits. A backup lives in a
// detached schematic so its duplicate designators do not join the board.
import {readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {readRecords} from './source_transaction.mjs';
import {executeCode} from './bridge_client.mjs';
import {loadAndVerifyWorkflowReceipt} from './workflow_receipt.mjs';

export function validatePagePlan(p,d) {
  if(p?.action==='retirePage'&&(!/^[a-f0-9]{16,32}$/i.test(p.target)||p.target===p.page||
     !Array.isArray(p.members)||!p.members.length||p.members.some(r=>!r?.trim())||
     new Set(p.members).size!==p.members.length))throw Error('Unsafe page retirement');
  if(p?.action==='removeDetached'&&(!/^[a-f0-9]{16,32}$/i.test(p.target)||p.target===p.schematic||
     !Array.isArray(p.pages)||!p.pages.length||new Set(p.pages).size!==p.pages.length||
     p.pages.some(v=>v===p.page||!/^[a-f0-9]{16,32}$/i.test(v))))throw Error('Unsafe detached schematic request');
  if(!d?.uuid||!d.parentProjectUuid||d.documentType!==1||p?.page!==d.uuid||
    p.project!==d.parentProjectUuid||!['backup','append','activate','snapshot','removeDetached','retirePage'].includes(p.action)||
    (p.resumeParent!=null&&(p.action!=='backup'||p.resumeParent===p.schematic||!/^[a-f0-9]{16,32}$/i.test(p.resumeParent)))||
    !/^[a-f0-9]{16,32}$/i.test(p.schematic||'')||
    (p.action==='activate'?!/^[a-f0-9]{16,32}$/i.test(p.target||''):!/^[-\p{L}\p{N} _+.]{1,60}$/u.test(p.name||'')))
    throw Error('Page plan requires matching source page, project, schematic and destination');
}
export async function nativePage(plan,{outDir,documentUuid,windowId,repo,receiptPath,contextPath}){
  const ctx=JSON.parse(readFileSync(contextPath));
  validatePagePlan(plan,ctx.document);
  if(!windowId||plan.page!==documentUuid)throw Error('Missing page context');
  const guard=`const p=${JSON.stringify(plan)},s=eda.dmt_Schematic;
    const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if(!eda.sys_Environment.isOnlineMode()||d?.parentProjectUuid!==p.project||d.uuid!==p.page||
      (await s.getSchematicPageInfo(p.page))?.parentSchematicUuid!==p.schematic)throw Error('Changed schematic or project');`;
  const run=async(code,write=false)=>(await executeCode(guard+'try{'+code+'}catch(e){return {failed:String(e).slice(0,250)}}',{windowId,timeoutMs:25000,...write?{writeContext:'api-transaction'}:{}})).result;
  const source=await run('return await eda.sys_FileManager.getDocumentSource();');
  loadAndVerifyWorkflowReceipt({receiptPath,contextPath,repo,documentUuid,source,tokenEvidencePath:process.env.EASYEDA_TOKEN_EVIDENCE});
  const file=path.join(outDir,'page-'+Date.now());
  const save=(name,data)=>writeFileSync(file+name+'.json',JSON.stringify(data,null,2),{flag:'wx',mode:0o600});
  save('-request',plan);
  if(plan.action==='retirePage'){
    const refs=readRecords(source).filter(r=>r.head.type==='ATTR'&&r.atom.key==='Designator'&&r.atom.value).map(r=>r.atom.value);
    if(JSON.stringify(refs.sort())!==JSON.stringify([...plan.members].sort()))throw Error('Schematic membership changed');
    writeFileSync(file+'-original.txt',source,{flag:'wx',mode:0o600});
  }
  const result=await run(`
    const wait=async f=>{for(let i=0;i<25;i++){const x=await f();if(x)return x;await new Promise(r=>setTimeout(r,200));}throw Error('Page update not confirmed');};
    const docs=await s.getAllSchematicsInfo();
    if(!Array.isArray(docs)||!docs.some(t=>t.uuid===p.schematic))throw Error('Schematic missing');
    if(p.action==='retirePage'){
      const tree=docs.find(a=>a.uuid===p.schematic);
      if(!tree.parentBoardName||tree.parentProjectUuid!==p.project||
         !tree.page.some(v=>v.uuid===p.page&&v.name===p.name)||!tree.page.some(v=>v.uuid===p.target)||
         docs.some(a=>a!==tree&&a.page.some(v=>v.uuid===p.page))||typeof s.deleteSchematicPage!=='function')
        throw Error('Page ownership, name or removal API mismatch');
      const inventory=(ds,skip)=>JSON.stringify(ds.map(a=>[a.uuid,a.name,a.parentBoardName,a.page.filter(v=>v.uuid!==skip).map(v=>[v.uuid,v.name]).sort()]).sort());
      const expected=inventory(docs,p.page);
      const latest=await eda.sys_FileManager.getDocumentSource();
      const rows=text=>text.trim().split(String.fromCharCode(10)).slice(1).sort().join(String.fromCharCode(10));
      if(!latest.startsWith('{"type":"DOCHEAD"')||!latest.split(String.fromCharCode(10))[0].includes(p.page)||
         rows(latest)!==${JSON.stringify(plan.action==='retirePage'?source.trim().split('\n').slice(1).sort().join('\n'):'')})throw Error('Page source changed before retirement');
      if(!await s.deleteSchematicPage(p.page))throw Error('Page retirement rejected');
      await wait(async()=>inventory(await s.getAllSchematicsInfo())===expected);
      await eda.dmt_EditorControl.openDocument(p.target);
      await wait(async()=>{const t=await eda.dmt_SelectControl.getCurrentDocumentInfo();return t?.uuid===p.target&&t.parentProjectUuid===p.project});
      return {uuid:p.page,remaining:tree.page.length-1,active:p.target};
    }
    if(p.action==='removeDetached'){
      const current=docs.find(a=>a.uuid===p.schematic);
      const target=docs.find(a=>a.uuid===p.target);
      if(!current.parentBoardName||!target||target.parentBoardName||target.name!==p.name||
        target.parentProjectUuid!==p.project||target.page?.length!==p.pages.length||
        !target.page.every(page=>p.pages.includes(page.uuid))||
        docs.some(other=>other.uuid!==p.target&&other.page?.some(page=>p.pages.includes(page.uuid))))
        throw Error('Detached target or ownership changed');
      const inventory=list=>JSON.stringify(list.map(a=>[a.uuid,a.name,a.parentBoardName,
        a.page.map(page=>page.uuid).sort()]).sort());
      const expected=inventory(docs.filter(a=>a.uuid!==p.target));
      if(!await s.deleteSchematic(p.target))throw Error('Detached deletion rejected');
      await wait(async()=>inventory(await s.getAllSchematicsInfo())===expected);
      return {uuid:p.target,removed:p.pages.length,remaining:docs.length-1};
    }
    if(p.action==='snapshot'){
      if(docs.some(t=>t.name===p.name))throw Error('Existing snapshot');
      const id=await s.copySchematic(p.schematic);
      if(!id||docs.some(t=>t.uuid===id))throw Error('Cannot copy schematic '+String(id));
      await new Promise(r=>setTimeout(r,1600));
      const original=docs.find(t=>t.uuid===p.schematic);
      const backup=await wait(()=>s.getSchematicInfo(id));
      if(backup.parentBoardName||backup.page?.length!==original.page?.length)throw Error('Incomplete detached copy');
      if(!await s.modifySchematicName(id,p.name))throw Error('Snapshot rename failed');
      return await wait(async()=>{const t=await s.getSchematicInfo(id);return t?.name===p.name?t:null});
    }
    let parent=p.schematic;
    if(p.action==='backup'&&p.resumeParent){
      const found=docs.find(t=>t.name===p.name&&t.uuid===p.resumeParent);
      if(!found||found.parentBoardName||found.page?.length!==1)throw Error('No detached incomplete backup');
      parent=p.resumeParent;
    }else if(p.action==='backup'){
      if(docs.some(t=>t.name===p.name))throw Error('Backup already exists');
      parent=await s.createSchematic();
      if(!parent||docs.some(t=>t.uuid===parent))throw Error('Missing new backup schematic');
      await new Promise(r=>setTimeout(r,1500));
      const info=await wait(()=>s.getSchematicInfo(parent));
      if(info.parentBoardName||!await s.modifySchematicName(parent,p.name))throw Error('Backup schematic not detached or named');
    }
    const before=await wait(async()=>{const x=await s.getSchematicInfo(parent);return x?.page?.length?x:null;});
    if(!Array.isArray(before?.page))throw Error('Missing page tree');
    if(p.action==='activate'){
      if(!before.page.some(t=>t.uuid===p.target))throw Error('Unknown destination');
      if(!await eda.dmt_EditorControl.openDocument(p.target))throw Error('Activation failed');
      return await wait(async()=>{const x=await eda.dmt_SelectControl.getCurrentDocumentInfo();return x?.uuid===p.target&&x.parentProjectUuid===p.project&&x.documentType===1?x:null;});
    }
    if(before.page.some(t=>t.name===p.name))throw Error('Existing page name');
    if(p.action==='backup'){
      const src=await s.getSchematicPageInfo(p.page);
      if(before.page.length===1&&before.page[0].name===src.name){
        const first=before.page[0].uuid;
        if(!await s.modifySchematicPageName(first,'Index')) throw Error('Cannot disambiguate default page');
        await wait(async()=>(await s.getSchematicPageInfo(first))?.name==='Index');
      }
    }
    const id=p.action==='backup'?await s.copySchematicPage(p.page,parent):await s.createSchematicPage(parent);
    if(!id||id===p.page||before.page.some(t=>t.uuid===id))throw Error('No new page: '+String(id));
    await new Promise(r=>setTimeout(r,1500));
    const page=await wait(()=>s.getSchematicPageInfo(id));
    if(page.parentSchematicUuid!==parent||!await s.modifySchematicPageName(id,p.name))throw Error('Page name or binding failed');
    const actual=await wait(async()=>{const t=await s.getSchematicInfo(parent);return t?.page?.find(x=>x.uuid===id&&x.name===p.name);});
    return {project:p.project,parent,uuid:actual.uuid,name:actual.name,action:p.action};`,true);
  save('-result',result);
  if(!result?.uuid)throw Error('Page operation unconfirmed: '+JSON.stringify(result));
  console.log(JSON.stringify(result));
}
