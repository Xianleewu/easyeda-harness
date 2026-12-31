import {timed} from './efficiency.mjs';
import {waitForSchematic} from './editor_checks.mjs';
import {listEdaWindows,executeCode} from './bridge_client.mjs';
import {verifyPersistedSource,stableSourceContent,checkSourceIdentity} from './source_transaction.mjs';
import {restoreDocument} from './document_restore.mjs';
import {equivalentPcbSource} from './pcb_layout_compile.mjs';

// Reload can replace the extension socket even though the same saved page is
// open. Rebind only after the former socket has disappeared, and only to a
// unique connection proving project, document and exact persisted source.
// This helper performs no navigation and no mutation.
export async function bindReloadedSource({windowId,document,expectedSource,list=listEdaWindows,execute=executeCode,
 pause=ms=>new Promise(resolve=>setTimeout(resolve,ms)),retry=true}={}){
 if(!windowId||!document?.uuid||!expectedSource)throw new Error('Reload binding requires the exact transaction identity and source');
 let windows=[];
 for(let attempt=0;attempt<10;attempt++){
  const discovered=await list({});
  windows=(discovered.windows?.windows||discovered.windows||[]).filter(w=>w.connected!==false);
  if(windows.length)break;
  if(attempt<9)await pause(200);
 }
 const original=windows.find(w=>w.windowId===windowId);
 const candidates=original?[original]:windows;
 if(!candidates.length)throw new Error('Reload binding has no connected extension');
 const matches=[],rejected=[];
 for(const candidate of candidates){
  let response;
  try{response=await execute('return {document:await eda.dmt_SelectControl.getCurrentDocumentInfo(),source:await eda.sys_FileManager.getDocumentSource()};',
   {windowId:candidate.windowId,timeoutMs:15000});}
  catch(error){
   if(!retry||!/disconnected|no longer connected|not found in connected/i.test(error.message))throw error;
   const fresh=await list({}),current=(fresh.windows?.windows||fresh.windows||[]).filter(w=>w.connected!==false);
   if(current.some(w=>w.windowId===candidate.windowId))throw error;
   return bindReloadedSource({windowId,document,expectedSource,list,execute,pause,retry:false});
  }
  const current=response.result?.document;
  if(current?.uuid!==document.uuid||current.documentType!==(document.documentType??1)||
   (document.parentProjectUuid&&current.parentProjectUuid!==document.parentProjectUuid))continue;
  let persistence;
  try{persistence=current.documentType===3?{pass:equivalentPcbSource(expectedSource,response.result?.source)}:verifyPersistedSource(expectedSource,response.result?.source,document.uuid);}catch{continue;}
  if(!persistence.pass){
   if(current.documentType===1)rejected.push({windowId:candidate.windowId,findings:persistence.findings,source:response.result.source});
   continue;
  }
  matches.push({windowId:candidate.windowId,document:current,persistence,rebound:candidate.windowId!==windowId,
   sourceContent:current.documentType===3?response.result.source:stableSourceContent(response.result.source)});
 }
 if(matches.length!==1){
  const ids=rejected.flatMap(c=>c.findings.map(f=>f.kind+' '+f.id)).slice(0,6);
  const error=new Error('Reload binding requires one exact document/project/source match'+(ids.length?' ('+ids.join(', ')+')':''));
  Object.defineProperty(error,'rejectedReadbacks',{value:rejected});
  throw error;
 }
 return matches[0];
}

// An openDocument request can complete while its extension socket disappears.
// Never repeat that navigation or a source write blindly: accept only an exact
// saved document found on the replacement connection.
export async function reopenSavedSource(options){
 const execute=options.execute||executeCode;
 try{
  const opened=await execute(`return await eda.dmt_EditorControl.openDocument(${JSON.stringify(options.document.uuid)});`,
   {windowId:options.windowId,timeoutMs:20000});
  if(typeof opened.result!=='string'||!opened.result)throw new Error('Saved schematic reopen failed');
 }catch(error){
  if(!/disconnected|no longer connected|not found in connected/i.test(error.message))throw error;
 }
 return bindReloadedSource(options);
}

// Recovery after a transaction closed its page and openDocument failed. This
// is navigation only, bound to a recorded candidate and post-close phase.
// A different active page/project, stale phase or source mismatch cannot be
// replaced. Never writes or saves, and verifies the reopened saved source.
export async function recoverClosedSavedSource({windowId,current,phase,candidate,expectedSource,
 execute=executeCode,now=Date.now(),...options}){
 const document=candidate?.document;
 if(current?.documentType!==0||String(current?.uuid)!=='0'||phase?.phase!=='reopen-bound-document'||
  !document?.parentProjectUuid||document.documentType!==1||
  phase.document?.uuid!==document.uuid||phase.document?.parentProjectUuid!==document.parentProjectUuid||
  !Number.isFinite(Date.parse(phase.time))||now-Date.parse(phase.time)<0||now-Date.parse(phase.time)>3600000)
  throw Error('Closed-page recovery lacks a fresh exact transaction identity and reopen phase');
 checkSourceIdentity(expectedSource,document.uuid);
 const project=await execute('return await eda.dmt_Project.getCurrentProjectInfo();',{windowId,timeoutMs:15000});
 const contains=value=>!!value&&typeof value==='object'&&(value.uuid===document.uuid||Object.values(value).some(contains));
 if(project.result?.uuid!==document.parentProjectUuid||!Array.isArray(project.result.data)||!contains(project.result.data))
  throw Error('Closed-page recovery project/document tree mismatch');
 await execute(`return await (${restoreDocument.toString()})(eda,${JSON.stringify(document)});`,{windowId,timeoutMs:20000});
 return bindReloadedSource({...options,windowId,document,expectedSource,execute});
}

// A saved source may have replaced the socket before the tab is closed.
// Resolve identity first; navigation never repeats a source write or save.
export async function reloadSavedSource(options){
 const phase=options.onPhase||(()=>{});phase('bind-saved-source');
 const binding=await bindReloadedSource(options),execute=options.execute||executeCode;
 const code=`const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
 if(d?.uuid!==${JSON.stringify(options.document.uuid)}||d.documentType!==${options.document.documentType??1}||d.parentProjectUuid!==${JSON.stringify(options.document.parentProjectUuid)}||!d.tabId)throw Error('Saved document identity changed');
 const source=await eda.sys_FileManager.getDocumentSource(),stable=${stableSourceContent.toString()};
 if(stable(source)!==${JSON.stringify(stableSourceContent(binding.sourceContent))})throw Error('Saved source changed before reload');
 return await eda.dmt_EditorControl.closeDocument(d.tabId);`;
 phase('close-bound-document');
 const closed=await execute(code,{windowId:binding.windowId,timeoutMs:15000});
 if(closed.result!==true)throw Error('Saved document close failed');
 phase('reopen-bound-document');
 return reopenSavedSource({...options,expectedSource:options.reopenedSource??options.expectedSource,windowId:binding.windowId});
}

// Importing source can replace the socket before the save reply arrives.
// Issue the mutation ONCE. A lost reply permits navigation only after a new
// connection proves the exact candidate; reopen/readback must then prove it
// survived. Timeout, failed save, mismatched source or the same socket stop.
export async function writeOnceThenReload({write,bind=bindReloadedSource,reload=reloadSavedSource,
 pause=ms=>new Promise(resolve=>setTimeout(resolve,ms)),...options}){
 const phase=options.onPhase||(()=>{});let replyLost=null,windowId=options.windowId;
 try{await timed('write',write);}
 catch(error){
  if(!/disconnected|no longer connected|not found in connected/i.test(error.message))throw error;
  phase('bind-after-lost-save-reply');
  const binding=await bind({...options,windowId});
  if(binding.windowId===windowId)throw error;
  windowId=binding.windowId;replyLost=error.message;
 }
 phase('saved-settle');
 await timed('settle',()=>options.document?.documentType===1&&!replyLost
   ? waitForSchematic(options.document.uuid,{windowId,afterSave:true}) : pause(3000));
 phase('reload-saved-document');
 const binding=await timed('reload',()=>reload({...options,windowId}));
 return {...binding,replyLost};
}

// Only for reads/canvas evidence. A reconnect retry needs new connection
// evidence and exact unchanged source; timeouts and mutation calls never use it.
export async function readAcrossReconnect({windowId,document,expectedSource,read,bind=bindReloadedSource}){
 try{return {value:await read(windowId),windowId};}
 catch(error){
  if(!/disconnected|no longer connected|not found in connected/i.test(error.message))throw error;
  const binding=await bind({windowId,document,expectedSource});
  if(binding.windowId===windowId)throw error;
  return {value:await read(binding.windowId),windowId:binding.windowId};
 }
}
