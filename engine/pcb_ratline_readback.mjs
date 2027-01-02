// Diagnostics only. A ratline is an edge between islands, not a DRC waiver.
export async function readRatlinePages(document,read){
  const seen=new Set(),items=[];
  let cursor,total;
  do{
    const {state,page,after}=await read(cursor);
    if(state!=='active'||!document.uuid||!document.parentProjectUuid||
      ['uuid','parentProjectUuid','documentType','tabId'].some(k=>after?.[k]!==document[k]))
      throw Error('Inactive ratlines or changed PCB');
    if(!Array.isArray(page?.items)||page.items.some(item=>!item||item.__truncatedItems!=null)||!!page.hasMore!==!!page.nextCursor||
      seen.has(page.nextCursor)||page.nextCursor&&!page.items.length)
      throw Error('Incomplete ratline pagination');
    if(total===undefined)total=page.total;
    if(!Number.isSafeInteger(total)||total<0||total!==page.total)throw Error('Invalid ratline total');
    items.push(...page.items);
    if(items.length>total)throw Error('Extra ratline records');
    cursor=page.nextCursor;
    seen.add(cursor);
  }while(cursor);
  if(items.length!==total)throw Error('Missing ratlines');
  return items;
}

// Validate each page in the editor, before crossing the CLI/MCP boundary.
// Pass a serialized array so a large result cannot be silently sliced.
export function ratlineReadCode(document){
  const {uuid,parentProjectUuid,documentType,tabId}=document;
  return `await (${readRatlinePages.toString()})(${JSON.stringify({uuid,parentProjectUuid,documentType,tabId})},async cursor=>{
    const state=await eda.pcb_Document.getCalculatingRatlineStatus();
    const page=await eda.pcb_Document.getRatlines({cursor,limit:100});
    return {state:state?.state??state,page,after:await eda.dmt_SelectControl.getCurrentDocumentInfo()};
  })`;
}

export async function captureRatlines(document,run){
  const items=JSON.parse(await run('return JSON.stringify('+ratlineReadCode(document)+');','ratlines'));
  if(!Array.isArray(items))throw Error('Missing ratlines');
  return items;
}
