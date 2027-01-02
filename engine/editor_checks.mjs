import {callGateway, executeCode} from './bridge_client.mjs';
import {readMcpStatus} from './mcp_status.mjs';

// Canvas consistency and file persistence are different promises. Cloud projects
// can return notApplicable for the second. Reopen and compare source in either case.
export async function waitForSchematic(uuid,{windowId,afterSave=false,run=executeCode}={}) {
  if (!uuid) throw Error('Missing schematic page UUID');
  const check=`const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if(doc?.documentType!==1 || doc.uuid!==${JSON.stringify(uuid)}) throw Error('Schematic page changed');`;
  const code=`${check}
    const canvas=await eda.sch_Document.waitForAllDocsConsistent({timeoutMs:20000});
    if(canvas?.ok!==true) return {canvas:false};
    let persisted=null;
    if (${Boolean(afterSave)}) {
      if(!doc.parentProjectUuid) throw Error('Missing project identity');
      const disk=await eda.sch_SourceDocument.waitForPersistReady({projectId:doc.parentProjectUuid,timeoutMs:20000});
      persisted=disk?.ok===true || disk?.notApplicable===true;
    }
    {${check}}
    return {canvas:true,persisted};`;
  const {result}=await run(code,{windowId,timeoutMs:afterSave?45000:25000});
  if(result?.canvas!==true) throw Error('Schematic canvas did not settle');
  if(afterSave && result.persisted!==true) throw Error('Schematic persistence not confirmed');
}

export async function fullNetlist({windowId,timeoutMs=120000},send=callGateway,run=executeCode) {
  if(windowId && !windowId.startsWith('desktop:')) {
    const data=await send('eda_check',{action:'get_netlist',format:'JLCEDA',window:windowId},timeoutMs);
    if(data?.ok!==true || data.empty || typeof data.netlist!=='string') throw Error('Missing schematic netlist');
    // Gateway shortens netlists above 60k, even when the MCP request succeeded.
    if(data.netlist.length<=60000 && !data.truncated) return data.netlist;
  }
  const {result}=await run('const file=await eda.sch_ManufactureData.getNetlistFile();return await file.text();',{windowId,timeoutMs});
  if(!result || typeof result!=='string') throw Error('Missing full schematic netlist');
  return result;
}

export function detailedPcbFindings(raw) {
  if (!Array.isArray(raw?.violations) || raw.failedItems!==0 ||
      raw.totalCount!==raw.violations.length ||
      raw.state!==(raw.totalCount===0?'passed':'failed') ||
      raw.violations.some(v=>!v?.errorType || v.__truncatedItems!=null))
    throw Error('Incomplete or inconsistent PCB DRC detail');
  return raw.violations;
}

const ratlines=`
  const state=await eda.pcb_Document.getCalculatingRatlineStatus();
  if((state?.state??state)!=='active') throw Error('Ratline calculation is inactive');
  const cursors=new Set();let cursor, count=0;
  do{
    const page=await eda.pcb_Document.getRatlines({cursor,limit:500});
    if(!Array.isArray(page?.items)||cursors.has(page.nextCursor)) throw Error('Invalid ratline page');
    if(page.hasMore && !page.nextCursor) throw Error('Incomplete ratline pagination');
    count+=page.items.length;
    if(!page.nextCursor && Number.isInteger(page.total) && page.total!==count) throw Error('Ratline count mismatch');
    cursors.add(page.nextCursor);cursor=page.nextCursor;
  }while(cursor);
  return {unroutedCount:count};`;

// Lightweight diagnostics cannot issue a receipt, even on a clean board.
export async function diagnostic(option,{status=readMcpStatus,send=callGateway,run=executeCode}={}) {
  if(!['--drc','--netlist','--unrouted'].includes(option)) throw Error('Use wf status for identity, wf lint for preflight, or wf check --drc | --netlist | --unrouted');
  const before=await status();
  const windowId=before.windowId || 'desktop:'+before.sessionId;
  const target=({1:'schematic',sch:'schematic',3:'pcb',pcb:'pcb'})[before.documentType];
  if(!before.documentUuid || !before.projectUuid || !target ||
     (option==='--netlist' && target!=='schematic') || (option==='--unrouted' && target!=='pcb'))
    throw Error('Select the corresponding schematic page or PCB first');
  if(target==='schematic') await waitForSchematic(before.documentUuid,{windowId,run});
  const action={'--drc':'run_drc','--unrouted':'get_unrouted','--netlist':'get_netlist'}[option];
  let result;
  if(option==='--netlist') {
    const text=await fullNetlist({windowId},send,run);
    const {components}=JSON.parse(text);
    if(!components || typeof components!=='object') throw Error('Invalid netlist');
    result={components:Object.keys(components).length,bytes:Buffer.byteLength(text)};
  } else if(before.windowId) {
    const args=option==='--drc'?{target,strict:true}:{};
    const reply=await send('eda_check',{window:windowId,action,...args},310000);
    if(reply?.ok!==true || reply.incomplete) throw Error('Incomplete Gateway diagnostic');
    result=reply;
  } else {
    const code=option==='--unrouted'?ratlines:
      target==='pcb' ? 'return await eda.pcb_Drc.checkDetailed({includeGroups:false});' :
        'return await eda.sch_Drc.check(true,false,true);';
    result=(await run(code,{windowId,timeoutMs:300000})).result;
    if(target==='pcb' && option==='--drc') detailedPcbFindings(result);
    if(!result || typeof result!=='object' || result.failedItems>0) throw Error('Incomplete desktop diagnostic');
  }
  const after=await status();
  for (const key of ['transport','sessionId','windowId','projectUuid','documentUuid','documentType'])
    if(before[key]!==after[key]) throw Error('Target changed during diagnostic: '+key);
  let pass;
  if (action==='get_netlist') pass=result.components>0;
  else if (action==='get_unrouted') {
    if (!Number.isSafeInteger(result.unroutedCount) || result.unroutedCount<0) throw Error('Missing unrouted count');
    pass=result.unroutedCount===0;
  } else if(before.windowId) {
    if(typeof result.passed!=='boolean') throw Error('Missing Gateway DRC verdict');
    pass=result.passed && result.total===0 && !result.failedItems;
  } else if(target==='pcb') pass=result.state==='passed';
  else {
    if(!Array.isArray(result)) throw Error('Missing schematic DRC rows');
    pass=result.every(row=>row?.count===0);
  }
  return {action,target,documentUuid:before.documentUuid,preflight:false,pass,result};
}

export async function taskStatus(id) {
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(id || '')) throw Error('Usage: wf task <taskId>');
  const data=await callGateway('eda_task',{taskId:id});
  if(data?.taskId!==id) throw Error('Gateway task identity mismatch');
  return {taskId:id,state:data.state,status:data.result?.status,lateResultAvailable:data.result?.status==='ok'};
}

// Capture existing client evidence before another check can replace it.
export async function lastPcbDrc(eda, uuid, project) {
  const assertActive=async()=>{
    const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if(!uuid || !project || doc?.documentType!==3 || doc.uuid!==uuid || doc.parentProjectUuid!==project)
      throw Error('PCB changed during DRC inspection');
  };
  await assertActive();
  const result=await eda.pcb_Drc.getDrcResult();
  await assertActive();
  return {uuid,project,source:'last-check',result};
}
