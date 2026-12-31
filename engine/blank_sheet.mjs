// Page size belongs to the editor's sheet definition. Restrict setup to
// pristine, newly created documents and keep the original sheet as backup.
import {readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {readRecords,verifyPersistedSource} from './source_transaction.mjs';
import {callGateway,executeCode} from './bridge_client.mjs';
import {loadAndVerifyWorkflowReceipt} from './workflow_receipt.mjs';

export function assertBlankSheet(source,uuid){
  const records=readRecords(source);
  const components=records.filter(r=>r.head.type==='COMPONENT');
  const id=components[0]?.head.id;
  if(!id||components.length!==1||records[0]?.atom.uuid!==uuid||records[0]?.atom.docType!=='SCH_PAGE'||
    records.some(({head,atom})=>!['DOCHEAD','CANVAS','COMPONENT','ATTR'].includes(head.type)||
      head.type==='ATTR'&&(atom.parentId!==id||atom.key==='Designator'))||
    !records.some(r=>r.atom.key==='Page Size')||!records.some(r=>r.atom.key==='Title Block'))
    throw Error('Only the original empty sheet is eligible for setup');
}

export async function prepareBlankSheet({page,project,size},{outDir,documentUuid,windowId,repo,receiptPath,contextPath}){
  if(!windowId||!page||!project||page!==documentUuid||!['A3','A4'].includes(size))throw Error('Bad sheet plan');
  const api=(tool,args)=>callGateway(tool,{...args,window:windowId},20000,'api-transaction');
  const guard=async()=>{
    const s=await api('eda_project',{action:'get_status'});
    if(s.project?.uuid!==project||!s.documents?.some(d=>d.active&&d.type==='sch'&&d.uuid===page))
      throw Error('Changed project or page');
  };
  const read=async()=>{
    await guard();
    const {result:source}=await executeCode('return await eda.sys_FileManager.getDocumentSource();',{windowId,timeoutMs:20000});
    assertBlankSheet(source,page);
    return source;
  };
  const source=await read();
  loadAndVerifyWorkflowReceipt({receiptPath,contextPath,tokenEvidencePath:process.env.EASYEDA_TOKEN_EVIDENCE,
    repo,documentUuid,source});
  const save=(file,data)=>writeFileSync(path.join(outDir,file),data,{flag:'wx'});
  save('original-sheet.txt',source);
  const {result:backup}=await executeCode(`const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if(d?.parentProjectUuid!==${JSON.stringify(project)}||d.uuid!==${JSON.stringify(page)})throw Error("Changed page");
    return await eda.dmt_Schematic.copySchematicPage(d.uuid);`,{windowId,writeContext:'api-transaction',timeoutMs:20000});
  if(!backup||backup===page)throw Error('Missing blank backup');
  save('sheet-backup.json',JSON.stringify({project,page,backup}));
  if(!verifyPersistedSource(source,await read(),page).pass)throw Error('Original sheet changed');
  const changed=await api('eda_schematic',{action:'set_page_size',size,pageUuid:page});
  if(!changed.ok)throw Error('Sheet size unconfirmed');
  const candidate=await read();
  save('configured-sheet.txt',candidate);
  if(!(await api('eda_project',{action:'save_document',uuid:page})).ok)throw Error('Sheet save unconfirmed');
  await guard();
  if(!(await api('eda_project',{action:'close_document',uuid:page})).ok)throw Error('Sheet close failed');
  if(!(await api('eda_project',{action:'open_page',uuid:page})).ok)throw Error('Sheet reopen failed');
  const persisted=await read();
  save('configured-sheet-readback.txt',persisted);
  const verified=verifyBlankSheet(candidate,persisted,page);
  if(!verified.pass)throw Error('Sheet reload mismatch: '+JSON.stringify(verified.findings.slice(0,3)));
  console.log(JSON.stringify({page,backup,changed,reloaded:true}));
}

// The editor materializes these two alignment defaults on first reopen.
// Compare every other field with the normal source verifier.
export function verifyBlankSheet(candidate,persisted,page){
  assertBlankSheet(candidate,page);
  assertBlankSheet(persisted,page);
  const old=new Map(readRecords(candidate).map(r=>[r.head.id,r.atom]));
  const normalized=readRecords(persisted).map(({head,atom,raw})=>{
    const before=old.get(head.id);
    if(head.type!=='ATTR'||!before||before.symbolAlign!=null||atom.keyVisible||atom.valueVisible)return raw;
    const defaults=atom.key==='Symbol'?{hAlign:1,vAlign:1}:atom.key==='Device'?{hAlign:null,vAlign:null}:null;
    if(!defaults||JSON.stringify(atom.symbolAlign)!==JSON.stringify(defaults))return raw;
    if(Object.hasOwn(before,'symbolAlign'))atom.symbolAlign=before.symbolAlign;
    else delete atom.symbolAlign;
    return JSON.stringify(head)+'||'+JSON.stringify(atom)+'|';
  }).join('\n');
  return verifyPersistedSource(candidate,normalized,page);
}
