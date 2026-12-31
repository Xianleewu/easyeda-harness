import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {exportPcbRoute} from './pcb_route_export.mjs';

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
 return {outDir,pcbUuid:'board',execute,list:async()=>({windows:[{windowId:'new'}]}),state};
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
