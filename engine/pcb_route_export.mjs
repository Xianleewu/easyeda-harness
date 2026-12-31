import {readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {executeCode,listEdaWindows} from './bridge_client.mjs';
import {bindReloadedSource,readAcrossReconnect} from './reload_binding.mjs';
import {canonicalPcbSource,pcbHash} from './pcb_layout_compile.mjs';
import {verifyPcbDsn} from './pcb_dsn_check.mjs';

// Native interchange only: this operation neither routes nor changes a PCB.
export async function exportPcbRoute({outDir,pcbUuid,execute=executeCode,list=listEdaWindows}){
 const context=JSON.parse(readFileSync(path.join(outDir,'pcb-context.json'),'utf8'));
 const document=context.document;
 if(!pcbUuid||document?.uuid!==pcbUuid||document.documentType!==3||!document.parentProjectUuid)throw Error('PCB export context identity mismatch');
 const expectedSource=readFileSync(context.artifacts.source,'utf8');
 const bind=options=>bindReloadedSource({...options,execute,list});
 const binding=await bind({windowId:context.windowId,document,expectedSource});
 const identity=`const document=await eda.dmt_SelectControl.getCurrentDocumentInfo();if(document?.uuid!==${JSON.stringify(document.uuid)}||document.documentType!==3||document.parentProjectUuid!==${JSON.stringify(document.parentProjectUuid)})throw Error('PCB export identity changed');`;
 const read=await readAcrossReconnect({windowId:binding.windowId,document,expectedSource,bind,read:windowId=>execute(identity+`
 const before=await eda.sys_FileManager.getDocumentSource();
 if(typeof eda.pcb_ManufactureData?.getDsnFile!=='function')throw Error('Installed PCB DSN export is unavailable');
 const file=await eda.pcb_ManufactureData.getDsnFile('routing');
 if(!file||typeof file.text!=='function')throw Error('Native PCB DSN export returned no file');
 const text=await file.text();
 const after=await eda.sys_FileManager.getDocumentSource(),current=await eda.dmt_SelectControl.getCurrentDocumentInfo();
 return {document:current,before,after,text,name:file.name,editorVersion:eda.sys_Environment.getEditorCurrentVersion()};`,{windowId,timeoutMs:20000})});
 const result=read.value.result;
 if(result?.document?.uuid!==document.uuid||result.document.documentType!==3||result.document.parentProjectUuid!==document.parentProjectUuid||
 canonicalPcbSource(result.before)!==canonicalPcbSource(expectedSource)||canonicalPcbSource(result.after)!==canonicalPcbSource(expectedSource))throw Error('PCB changed during DSN export');
 if(typeof result.text!=='string'||!/^\s*\(pcb\s/i.test(result.text)||result.text.length<100)throw Error('Native PCB DSN export is empty or malformed');
 const file=path.join(outDir,'routing.dsn');
 writeFileSync(file,result.text);
 const snapshot=JSON.parse(readFileSync(context.artifacts.snapshot,'utf8'));
 if(snapshot.document?.uuid!==document.uuid||snapshot.document?.documentType!==3||snapshot.document?.parentProjectUuid!==document.parentProjectUuid||
  !snapshot.sourceArtifact||canonicalPcbSource(readFileSync(snapshot.sourceArtifact,'utf8'))!==canonicalPcbSource(expectedSource))throw Error('PCB export snapshot/source binding mismatch');
 const verification=verifyPcbDsn(result.text,snapshot);
 writeFileSync(path.join(outDir,'routing-dsn-check.json'),JSON.stringify(verification,null,2));
 const proof={schema:'easyeda-harness-pcb-routing-export/v1',document,windowId:read.windowId,exportedAt:new Date().toISOString(),
  editorVersion:result.editorVersion,sourceSha256:pcbHash(canonicalPcbSource(expectedSource)),dsnSha256:pcbHash(result.text),
  bytes:Buffer.byteLength(result.text),file,sourceUnchanged:true,connectivityVerified:verification.pass,
  verificationScope:'outline envelope, measured pad centers and exact pad-net membership',routingRulesVerified:false,routingReady:false,
  coverage:{components:verification.components,pads:verification.pads,nets:verification.netCount},routed:false,manufacturingAccepted:false};
 writeFileSync(path.join(outDir,'routing-export.json'),JSON.stringify(proof,null,2));
 if(!verification.pass)throw Error('Native DSN differs from live PCB; see routing-dsn-check.json');
 return proof;
}
