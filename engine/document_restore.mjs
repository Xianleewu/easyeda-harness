// Self-contained so the same navigation runs inside a bounded bridge request.
// Restoring a closed tab requires its project first, then its document UUID.
export async function restoreDocument(eda, target, {attempts=10, pause=()=>new Promise(r=>setTimeout(r,250))}={}) {
  if(!target?.uuid||!target.parentProjectUuid||!Number.isInteger(target.documentType))
    throw Error('Document restoration requires document and project identity');
  const matches=d=>d?.uuid===target.uuid&&d.documentType===target.documentType&&d.parentProjectUuid===target.parentProjectUuid;
  const current=()=>eda.dmt_SelectControl.getCurrentDocumentInfo().catch(()=>null);
  let doc=await current();
  if(matches(doc))return doc;
  const project=()=>eda.dmt_Project.getCurrentProjectInfo().catch(()=>null);
  const containsDocument=value=>!!value&&typeof value==='object'&&
    (value.uuid===target.uuid||Object.values(value).some(item=>typeof item==='object'&&containsDocument(item)));
  const projectReady=p=>p?.uuid===target.parentProjectUuid&&Array.isArray(p.data)&&containsDocument(p.data);
  let activeProject=await project();
  if(activeProject?.uuid!==target.parentProjectUuid){
    if(await eda.dmt_Project.openProject(target.parentProjectUuid)!==true)
      throw Error('Could not reopen original project');
  }
  for(let i=0;i<attempts;i++){
    activeProject=await project();
    if(projectReady(activeProject))break;
    await pause();
  }
  if(!projectReady(activeProject))throw Error(`Original project document tree unavailable: project=${target.parentProjectUuid}, document=${target.uuid}; reconnect the editor session before retrying`);
  // A remembered tab ID is not evidence the tab still exists. Some clients
  // never settle activateDocument for a closed tab. openDocument also focuses
  // an already-open page and resolves the stable UUID in the active project.
  if(!await eda.dmt_EditorControl.openDocument(target.uuid))throw Error('Could not reopen original document');
  for(let i=0;i<attempts;i++){
    doc=await current();
    if(matches(doc))return doc;
    await pause();
  }
  throw Error('Original document and project identity not restored');
}
