// Diagnostics only. A ratline is an edge between islands, not a DRC waiver.
export async function readRatlinePages(document,read){
  const seen=new Set(),items=[];
  let cursor,total;
  do{
    const {state,page,after}=await read(cursor);
    if(state!=='active'||!document.uuid||!document.parentProjectUuid||
      ['uuid','parentProjectUuid','documentType','tabId'].some(k=>after?.[k]!==document[k]))
      throw Error('Inactive ratlines or changed PCB');
    if(!Array.isArray(page?.items)||!!page.hasMore!==!!page.nextCursor||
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

export function captureRatlines(document,run){
  return readRatlinePages(document,async cursor=>JSON.parse(await run(`
    const state=await eda.pcb_Document.getCalculatingRatlineStatus();
    const page=await eda.pcb_Document.getRatlines({cursor:${JSON.stringify(cursor)},limit:100});
    return JSON.stringify({state:state?.state??state,page,after:await eda.dmt_SelectControl.getCurrentDocumentInfo()});`,'ratlines')));
}
