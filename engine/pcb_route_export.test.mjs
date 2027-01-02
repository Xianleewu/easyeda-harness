import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {exportPcbRoute,exportPcbManufacturing,physicalStackEvidence} from './pcb_route_export.mjs';

function fixture(t){
 const outDir=mkdtempSync(path.join(tmpdir(),'pcb-route-export-'));t.after(()=>rmSync(outDir,{recursive:true,force:true}));
 const document={uuid:'board',documentType:3,parentProjectUuid:'project',tabId:'board@project'};
 const source='{"type":"DOCHEAD"}||{"uuid":"board","docType":"PCB"}|\n{"type":"PAD_NET","id":"pin"}||{"net":"signal"}';
 const sourcePath=path.join(outDir,'source.txt');writeFileSync(sourcePath,source);
 const snapshotPath=path.join(outDir,'snapshot.json');writeFileSync(snapshotPath,JSON.stringify({document,sourceArtifact:sourcePath,board:{bbox:{minX:-100,minY:-100,maxX:100,maxY:100}},components:[{ref:'P1',pads:[{number:'1',net:'signal',x:0,y:0}]}]}));
 writeFileSync(path.join(outDir,'pcb-context.json'),JSON.stringify({document,windowId:'old',artifacts:{source:sourcePath,snapshot:snapshotPath}}));
 const text='(pcb board (resolution mil 1000) (structure (boundary (path signal 0 0 0 200 0 200 200 0 200))) (placement (component virtual (place flat 0 0 front 0))) (library (image virtual (pin stack 1 100 100)) (padstack stack)) (network (net signal (pins flat-1))))';
 const state={source,text,document,exportCalls:0};
 const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>state.document},sys_FileManager:{getDocumentSource:async()=>state.source},
 pcb_ManufactureData:{getDsnFile:async()=>{state.exportCalls++;return {name:'routing.dsn',text:async()=>state.text};}},sys_Environment:{getEditorCurrentVersion:()=> 'installed'}};
 const execute=async code=>{assert.doesNotMatch(code,/setDocumentSource|\.save\(|autoRouting\(|closeDocument|openDocument/);return {result:await new Function('eda','return (async()=>{'+code+'})()')(eda)};};
 return {eda,outDir,pcbUuid:'board',execute,list:async()=>({windows:[{windowId:'new'}]}),state};
}
test('native DSN export is source-bound, read-only and never claims routed acceptance',async t=>{
 const f=fixture(t),r=await exportPcbRoute(f);
 assert.equal(r.sourceUnchanged,true);assert.equal(r.routed,false);assert.equal(r.manufacturingAccepted,false);
 assert.equal(r.connectivityVerified,true);assert.equal(r.routingRulesVerified,false);assert.equal(r.routingReady,false);
 assert.equal(r.windowId,'new');assert.equal(f.state.exportCalls,1);assert.ok(existsSync(r.file));
});
test('native DSN export rejects wrong document, empty native data and drift during export',async t=>{
 for(const kind of ['document','empty','drift']){
  const f=fixture(t),execute=f.execute;
  if(kind==='document')f.pcbUuid='other';
  if(kind==='empty')f.state.text='';
  if(kind==='drift')f.execute=async code=>{const r=await execute(code);if(code.includes('getDsnFile'))r.result.after+='|\n{"type":"PAD_NET","id":"changed"}||{"net":"other"}';return r;};
  await assert.rejects(()=>exportPcbRoute(f),/identity mismatch|malformed|changed during/);
  assert.equal(existsSync(path.join(f.outDir,'routing.dsn')),false);
 }
});
test('native manufacturing exports preserve bytes, never claim CAM acceptance and reject overwrites',async t=>{
 const f=fixture(t);
 const data=Buffer.from('Ref,X,Y\r\nD1,10,20\r\n');
 f.eda.pcb_ManufactureData.getPickAndPlaceFile=async()=>new Blob([data]);
 const r=await exportPcbManufacturing(f,'placement');
 assert.equal(r.sourceUnchanged,true);assert.equal(r.manufacturingAccepted,false);
 assert.equal(r.bytes,data.length);assert.equal(r.contentsVerified,false);
 await assert.rejects(exportPcbManufacturing(f,'placement'),/EEXIST/);
});
test('native Gerber export refuses incomplete archives and source drift',async t=>{
 const f=fixture(t);
 f.eda.pcb_ManufactureData.getGerberFile=async()=>new Blob(['PK\x03\x04bad']);
 await assert.rejects(exportPcbManufacturing(f,'gerber'),/Malformed Gerber/);
 const execute=f.execute;
 f.execute=async code=>{
  const r=await execute(code);
  if(code.includes('getGerberFile'))r.result.after+='|\n{"type":"NET","id":"delta"}||{"name":"x"}';
  return r;
 };
 await assert.rejects(exportPcbManufacturing(f,'gerber'),/changed during/);
 assert.equal(existsSync(path.join(f.outDir,'fabrication.zip')),false);
});
test('placement export recognizes the editor UTF-16 tabular format without transcoding',async t=>{
 const f=fixture(t),data=Buffer.from('\ufeffRef\tX\tY\nD1\t10\t20\n','utf16le');
 f.eda.pcb_ManufactureData.getPickAndPlaceFile=async()=>new Blob([data]);
 const result=await exportPcbManufacturing(f,'placement');
 assert.ok(result.file.endsWith('.tsv'));
 assert.deepEqual((await import('node:fs')).readFileSync(result.file),data);
});

function stackSource(options={}){
 const lines=[];
 function add(type,id,atom){
  lines.push(JSON.stringify({type,id:JSON.stringify([type,id])})+'||'+JSON.stringify(atom));
 }
 for(const [id,layerType,zIndex,mm] of [[2,'BOTTOM',3,.07],[1,'TOP',1,.07],[361,'SUBSTRATE',2,1.46]]){
  add('LAYER',id,{layerId:id,layerType,use:id!==361});
  if(options.missing===id)continue;
  const props={material:id===361?'dielectric':options.material??'Outer layer thickness 2oz',
   thickness:mm/.0254,zIndex:options.same?1:zIndex};
  add('LAYER_PHYS',id,props);
  if(options.twice===id)add('LAYER_PHYS',id,props);
 }
 return lines.join('|\n');
}
test('CAM evidence reports conflicting ounce labels without modifying the numeric stack',()=>{
 const stack=physicalStackEvidence(stackSource({material:'Outer layer thickness 1 oz'}));
 assert.deepEqual(stack.layers.map(r=>r.id),[1,361,2]);
 assert.equal(stack.totalMm,1.6);
 assert.equal(stack.requiresFabricatorConfirmation,true);
 assert.deepEqual(stack.findings.map(r=>[r.id,r.kind,r.thicknessUm,r.labelOz]).sort(),
  [[1,'copper-weight-conflict',70,1],[2,'copper-weight-conflict',70,1]]);
 assert.deepEqual(physicalStackEvidence(stackSource()).findings,[]);
});
test('missing or ambiguous physical rows never produce a confident total',()=>{
 assert.throws(()=>physicalStackEvidence(stackSource({twice:1})),/Duplicate/);
 for(const opts of [{missing:361},{missing:2},{same:true}]){
  const result=physicalStackEvidence(stackSource(opts));
  assert.equal(result.totalMm,null);assert.ok(result.findings.length);
 }
});

import {exportFolderGerber} from './pcb_route_export.mjs';
test('folder CAM read binds the session and checks native PCB source on both sides of export',async t=>{
 const f=fixture(t),document=f.state.document;
 const opts={document,session:'private',outDir:f.outDir,read:async s=>(await f.execute(s)).result};
 const buf=Buffer.concat([Buffer.from('504b0304504b0506','hex'),Buffer.alloc(18)]);buf.writeUInt16LE(1,14);
 f.eda.pcb_ManufactureData.getGerberFile=async()=>new Blob([buf]);
 for(const edit of [r=>r.document={...document,tabId:'else'},r=>r.after+='|\n{"type":"NET","id":"delta"}||{"name":"other"}']){
  await assert.rejects(exportFolderGerber({...opts,read:async s=>{const r=await opts.read(s);edit(r);return r;}}),/changed/);
 }
 await assert.rejects(exportFolderGerber({...opts,capturedSource:'{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"different"}|'}),/between capture/);
 const proof=await exportFolderGerber(opts);assert.equal(proof.session,'private');assert.equal(proof.manufacturingAccepted,false);
});
