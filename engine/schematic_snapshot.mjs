// Keep identity, source and pin ownership in one editor invocation. The caller
// still checks DOCHEAD and a later geometry capture rechecks the stable source.
export async function schematicSnapshot(eda, expected) {
  const check=async()=>{
    const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if(!expected.uuid || !expected.parentProjectUuid || doc?.documentType!==1 ||
       doc.uuid!==expected.uuid || doc.parentProjectUuid!==expected.parentProjectUuid ||
       (expected.tabId && doc.tabId!==expected.tabId)) throw Error('Schematic identity changed during source capture');
  };
  await check();
  const source=await eda.sys_FileManager.getDocumentSource();
  const components=await eda.sch_PrimitiveComponent.getAll();
  const owners=[];
  for(const c of components){
    if(c.componentType==='sheet')continue;
    for(const pin of await c.getAllPins() || [])owners.push([pin.primitiveId,c.primitiveId]);
  }
  await check();
  return {source,types:components.map(c=>[c.primitiveId,c.componentType]),owners};
}

export function schematicSnapshotCode({uuid,parentProjectUuid,tabId}) {
  return `return await (${schematicSnapshot.toString()})(eda,${JSON.stringify({uuid,parentProjectUuid,tabId})});`;
}
