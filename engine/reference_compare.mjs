import {mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {listWindows,readCompleteGeometry,regionFromParts,captureRegion} from './bridge_windows.mjs';
import {executeCode} from './bridge_client.mjs';
import {stableSourceContent} from './source_transaction.mjs';
import {parseSource} from '../assert_source.mjs';

// Reference windows are read-only. Do not activate/open/close documents or
// save them. A view zoom is the only UI change used for one diagnostic image.
export async function compareOpenSchematics({outDir,list=listWindows,execute=executeCode,geometry=readCompleteGeometry,capture=captureRegion}={}){
 const listed=await list(),windows=Array.isArray(listed)?listed:listed.windows;
 if(!Array.isArray(windows)||!windows.length)throw Error('No connected reference windows');
 mkdirSync(outDir,{recursive:true});const rows=[];
 const read=async windowId=>(await execute('const document=await eda.dmt_SelectControl.getCurrentDocumentInfo();const source=await eda.sys_FileManager.getDocumentSource();return {document,source};',{windowId,timeoutMs:25000})).result;
 for(const window of windows.filter(w=>w.connected)){
  const windowId=window.windowId,before=await read(windowId),doc=before?.document;
  if(doc?.documentType!==1||!doc.uuid||parseSource(before.source).find(r=>r.head.type==='DOCHEAD')?.atom.uuid!==doc.uuid)throw Error('Reference source/document mismatch');
  const model=await geometry({windowId}),dir=path.join(outDir,doc.uuid);mkdirSync(dir,{recursive:true});
  const region=regionFromParts(model.components,{pad:30});if(!region)throw Error('Reference has no measurable parts');
  const image=path.join(dir,'overview.png');await capture({windowId,documentUuid:doc.uuid,region,outFile:image});
  const after=await read(windowId);
  if(after.document.uuid!==doc.uuid||after.document.parentProjectUuid!==doc.parentProjectUuid||stableSourceContent(after.source)!==stableSourceContent(before.source))throw Error('Reference changed during comparison');
  writeFileSync(path.join(dir,'source.txt'),before.source);writeFileSync(path.join(dir,'geometry.json'),JSON.stringify(model,null,2));
  rows.push({windowId,document:doc,image,parts:model.components.length,flags:model.netflags.filter(f=>f.id).length,
   sourceSha256:createHash('sha256').update(stableSourceContent(before.source)).digest('hex'),sourceUnchanged:true,qualityVerdict:'reference-only; no acceptance claimed'});
 }
 writeFileSync(path.join(outDir,'comparison.json'),JSON.stringify(rows,null,2));return rows;
}
