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
// The tab list omits newly imported boards until their first open.
export async function focusProjectPcb(eda,target,restore) {
  const p=await eda.dmt_Project.getCurrentProjectInfo();
  const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if(!target?.uuid||!target.parentProjectUuid||target.documentType!==3||
     !eda.sys_Environment.isOnlineMode()||p?.uuid!==target.parentProjectUuid||
     d?.parentProjectUuid!==p.uuid||
     (await eda.dmt_Board.getAllBoardsInfo()).filter(b=>b.pcb?.uuid===target.uuid).length!==1)
    throw Error('Expected a unique PCB in the current online project');
  return restore(eda,target);
}

// Navigation is session-only. A cloud comparison alone cannot protect other
// tabs, a different active board, or an edit made during that comparison.
export function assertPcbSwitch(state,from,target,comparison,destinationType=3) {
  const tabs=state?.documents;
  if(!state?.ok||!Array.isArray(tabs)||tabs.length!==1||!tabs[0]?.active||
     tabs[0].type!=='pcb'||!from?.uuid||from.documentType!==3||tabs[0].uuid!==from.uuid||
     !from.parentProjectUuid||state.project?.uuid!==from.parentProjectUuid||
     ['dirty','modified','unsaved','isModified','isDirty'].some(k=>tabs[0][k])||
     tabs[0].saved===false||tabs[0].isSaved===false||comparison?.pass!==true)
    throw Error('Switch blocked: single unchanged cloud-matched PCB required');
  if(![1,3].includes(destinationType)||!target?.uuid||target.documentType!==destinationType||!target.parentProjectUuid)
    throw Error('Switch blocked: expected a bound destination for the requested document type');
}
