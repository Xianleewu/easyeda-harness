import {readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {executeCode,listEdaWindows} from './bridge_client.mjs';
import {bindReloadedSource,readAcrossReconnect} from './reload_binding.mjs';
import {canonicalPcbSource,pcbHash} from './pcb_layout_compile.mjs';
import {verifyPcbDsn} from './pcb_dsn_check.mjs';
import {readRecords} from './source_transaction.mjs';

// The editor can retain an old copper weight in a material name after
// switching thickness. Keep the two sources of evidence separate.
export function physicalStackEvidence(source){
 const rows=readRecords(source),layers=[],findings=[];
 const physical=new Map();
 for(const {head,atom} of rows.filter(r=>r.head.type==='LAYER_PHYS')){
  const id=JSON.parse(head.id)[1];
  if(physical.has(id)) findings.push({kind:'duplicate-physical-layer',id});
  physical.set(id,atom);
 }
 const seen=new Set(),order=new Set();
 for(const {atom} of rows.filter(r=>r.head.type==='LAYER')){
  const {layerId:id,layerType:type}=atom;
  const dielectric=type==='SUBSTRATE';
  if(dielectric?!physical.has(id):(!atom.use||!['TOP','BOTTOM','SIGNAL','PLANE'].includes(type)))continue;
  if(seen.has(id))findings.push({kind:'duplicate-layer',id});
  seen.add(id);
  const p=physical.get(id);
  if(!Number.isFinite(p?.thickness)||p.thickness<=0||!Number.isFinite(p.zIndex)){
   findings.push({kind:'unknown-physical-layer',id,type});continue;
  }
  if(order.has(p.zIndex))findings.push({kind:'ambiguous-layer-order',id,zIndex:p.zIndex});
  order.add(p.zIndex);
  const thicknessUm=Number((p.thickness*25.4).toFixed(5));
  const r={id,type,zIndex:p.zIndex,material:p.material,thicknessUm};
  if(!dielectric){
   const label=String(p.material??'').match(/(\d+(?:\.\d+)?)\s*oz\b/i);
   if(label){
    r.labelOz=Number(label[1]);
    // Allow variation between the customary 34 and 35 micrometre conventions.
    if(Math.abs(thicknessUm-r.labelOz*35)>Math.max(1,r.labelOz*1.2))
     findings.push({kind:'copper-weight-conflict',...r});
   }
  }
  layers.push(r);
 }
 layers.sort((a,b)=>a.zIndex-b.zIndex);
 const complete=layers.length>=3&&layers.length%2===1&&layers[0].type==='TOP'&&
  layers.at(-1).type==='BOTTOM'&&layers.slice(1,-1).every((r,i)=>i%2?['SIGNAL','PLANE'].includes(r.type):r.type==='SUBSTRATE');
 if(!complete)findings.push({kind:'incomplete-stack',ids:layers.map(r=>r.id)});
 const totalMm=complete&&!findings.some(f=>f.kind!=='copper-weight-conflict')
  ?Number((layers.reduce((a,r)=>a+r.thicknessUm,0)/1000).toFixed(6)):null;
 return {layers,totalMm,findings,requiresFabricatorConfirmation:true};
}

// Native interchange only: this operation neither routes nor changes a PCB.
async function readNativeExport({outDir,pcbUuid,execute=executeCode,list=listEdaWindows},body){
 const context=JSON.parse(readFileSync(path.join(outDir,'pcb-context.json'),'utf8'));
 const document=context.document;
 if(!pcbUuid||document?.uuid!==pcbUuid||document.documentType!==3||!document.parentProjectUuid)throw Error('PCB export context identity mismatch');
 const expectedSource=readFileSync(context.artifacts.source,'utf8');
 const bind=options=>bindReloadedSource({...options,execute,list});
 const binding=await bind({windowId:context.windowId,document,expectedSource});
 const identity=`const document=await eda.dmt_SelectControl.getCurrentDocumentInfo();if(document?.uuid!==${JSON.stringify(document.uuid)}||document.documentType!==3||document.parentProjectUuid!==${JSON.stringify(document.parentProjectUuid)})throw Error('PCB export identity changed');`;
 const read=await readAcrossReconnect({windowId:binding.windowId,document,expectedSource,bind,read:windowId=>execute(identity+`
 const before=await eda.sys_FileManager.getDocumentSource();
 ${body}
 const after=await eda.sys_FileManager.getDocumentSource(),current=await eda.dmt_SelectControl.getCurrentDocumentInfo();
 return {document:current,before,after,...payload,name:file.name,editorVersion:eda.sys_Environment.getEditorCurrentVersion()};`,{windowId,timeoutMs:20000})});
 const result=read.value.result;
 if(result?.document?.uuid!==document.uuid||result.document.documentType!==3||result.document.parentProjectUuid!==document.parentProjectUuid||
 canonicalPcbSource(result.before)!==canonicalPcbSource(expectedSource)||canonicalPcbSource(result.after)!==canonicalPcbSource(expectedSource))throw Error('PCB changed during native export');
 return {result,document,context,expectedSource,windowId:read.windowId};
}

export async function exportPcbRoute(options){
 const {outDir}=options;
 const {result,document,context,expectedSource,windowId}=await readNativeExport(options,`
 if(typeof eda.pcb_ManufactureData?.getDsnFile!=='function')throw Error('Installed PCB DSN export is unavailable');
 const file=await eda.pcb_ManufactureData.getDsnFile('routing');
 if(!file||typeof file.text!=='function')throw Error('Native PCB DSN export returned no file');
 const text=await file.text();
 const payload={text};`);
 if(typeof result.text!=='string'||!/^\s*\(pcb\s/i.test(result.text)||result.text.length<100)throw Error('Native PCB DSN export is empty or malformed');
 const file=path.join(outDir,'routing.dsn');
 writeFileSync(file,result.text);
 const snapshot=JSON.parse(readFileSync(context.artifacts.snapshot,'utf8'));
 if(snapshot.document?.uuid!==document.uuid||snapshot.document?.documentType!==3||snapshot.document?.parentProjectUuid!==document.parentProjectUuid||
  !snapshot.sourceArtifact||canonicalPcbSource(readFileSync(snapshot.sourceArtifact,'utf8'))!==canonicalPcbSource(expectedSource))throw Error('PCB export snapshot/source binding mismatch');
 const verification=verifyPcbDsn(result.text,snapshot);
 writeFileSync(path.join(outDir,'routing-dsn-check.json'),JSON.stringify(verification,null,2));
 const proof={schema:'easyeda-harness-pcb-routing-export/v1',document,windowId,exportedAt:new Date().toISOString(),
  editorVersion:result.editorVersion,sourceSha256:pcbHash(canonicalPcbSource(expectedSource)),dsnSha256:pcbHash(result.text),
  bytes:Buffer.byteLength(result.text),file,sourceUnchanged:true,connectivityVerified:verification.pass,
  verificationScope:'outline envelope, measured pad centers and exact pad-net membership',routingRulesVerified:false,routingReady:false,
  coverage:{components:verification.components,pads:verification.pads,nets:verification.netCount},routed:false,manufacturingAccepted:false};
 writeFileSync(path.join(outDir,'routing-export.json'),JSON.stringify(proof,null,2));
 if(!verification.pass)throw Error('Native DSN differs from live PCB; see routing-dsn-check.json');
 return proof;
}

// Capture native files for CAM inspection. Never give the editor a filesystem
// destination, rebuild copper, modify the board or infer production approval.
function manufacturingCode(format) {
 const gerber=format==='gerber';
 if(!gerber && format!=='placement')throw Error('Unknown PCB manufacturing export');
 const call=gerber?"getGerberFile('fabrication')":"getPickAndPlaceFile('placement','csv')";
 return `
 const file=await eda.pcb_ManufactureData.${call};
 if(!file||typeof file.arrayBuffer!=='function')throw Error('Missing native manufacturing file');
 const raw=new Uint8Array(await file.arrayBuffer());
 let encoded='';
 for(let i=0;i<raw.length;i+=16384)encoded+=String.fromCharCode(...raw.subarray(i,i+16384));
 const payload={base64:btoa(encoded),bytes:raw.length};`;
}

export async function exportPcbManufacturing(options,format) {
 const capture=await readNativeExport(options,manufacturingCode(format));
 return storeManufacturing(options,format,capture);
}

export async function exportFolderGerber({document,read,outDir,session,capturedSource}) {
 if(!session||!document?.uuid||document.documentType!==3||!document.parentProjectUuid||!document.tabId)
  throw Error('Missing folder PCB identity');
 const result=await read(`
 const active=()=>eda.dmt_SelectControl.getCurrentDocumentInfo();
 const first=await active();
 if(first?.tabId!==${JSON.stringify(document.tabId)}||first?.uuid!==${JSON.stringify(document.uuid)}||
  first?.parentProjectUuid!==${JSON.stringify(document.parentProjectUuid)}||first.documentType!==3)
  throw Error('Folder PCB changed before export');
 const before=await eda.sys_FileManager.getDocumentSource();
 ${manufacturingCode('gerber')}
 const after=await eda.sys_FileManager.getDocumentSource();
 return {...payload,before,after,document:await active(),editorVersion:eda.sys_Environment.getEditorCurrentVersion()};`);
 if(!result.before||['tabId','uuid','parentProjectUuid','documentType'].some(k=>result.document?.[k]!==document[k])||
    canonicalPcbSource(result.before)!==canonicalPcbSource(result.after))
  throw Error('Folder PCB changed during export');
 const doc=readRecords(result.before).find(r=>r.head.type==='DOCHEAD')?.atom;
 if(doc?.uuid!==document.uuid||doc.docType!=='PCB')throw Error('Folder PCB source mismatch');
 if(capturedSource!==undefined&&canonicalPcbSource(result.before)!==canonicalPcbSource(capturedSource))
  throw Error('Folder PCB changed between capture and Gerber export');
 return storeManufacturing({outDir},'gerber',{result,document,expectedSource:result.before,session});
}

function storeManufacturing(options,format,{result,document,expectedSource,windowId,session}){
 const gerber=format==='gerber';
 const data=Buffer.from(result.base64??'','base64');
 if(!data.length||data.length!==result.bytes||data.toString('base64')!==result.base64)
  throw Error('Truncated PCB manufacturing payload');
 // The Pro CSV option can return a BOM-prefixed UTF-16LE tab-separated file.
 const wide=!gerber && data.length>=2 && data.readUInt16LE(0)===0xfeff;
 if(gerber){
  const end=data.lastIndexOf(Buffer.from('504b0506','hex'));
  if(data.length<22||data.readUInt32LE()!==0x04034b50||end<0||end+22>data.length||
    end+22+data.readUInt16LE(end+20)!==data.length||!data.readUInt16LE(end+10))
   throw Error('Malformed Gerber ZIP envelope');
 }else{
  const text=new TextDecoder(wide?'utf-16le':'utf-8',{fatal:true}).decode(data);
  if(text.includes('\0')||!text.includes(wide?'\t':',')||!text.includes('\n'))
   throw Error('Expected native placement table');
 }
 const file=path.join(options.outDir,gerber?'fabrication.zip':wide?'placement.tsv':'placement.csv');
 const proof={schema:'easyeda-harness-pcb-cam-export/v1',document,windowId,session,format,file,
  exportedAt:new Date().toISOString(),editorVersion:result.editorVersion,bytes:data.length,
  sourceSha256:pcbHash(canonicalPcbSource(expectedSource)),fileSha256:pcbHash(data),
  stack:physicalStackEvidence(expectedSource),
  sourceUnchanged:true,contentsVerified:false,manufacturingAccepted:false};
 writeFileSync(file,data,{flag:'wx',mode:0o600});
 writeFileSync(file+'.json',JSON.stringify(proof,null,2),{mode:0o600});
 return proof;
}
