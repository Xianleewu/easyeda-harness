import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {compareOpenSchematics} from './reference_compare.mjs';

function fixture(){
 const outDir=mkdtempSync(path.join(tmpdir(),'schematic-compare-'));
 const document={uuid:'reference',documentType:1,parentProjectUuid:'project'};
 const source='{"type":"DOCHEAD"}||{"uuid":"reference","docType":"SCH_PAGE"}';
 const calls=[];
 return {outDir,calls,source,document,options:{outDir,list:async()=>({windows:[{windowId:'window',connected:true}]}),
  execute:async(code,opts)=>{calls.push({code,opts});return {result:{document,source}};},
  geometry:async()=>({components:[{bbox:{minX:0,minY:0,maxX:40,maxY:40}}],netflags:[]}),
  capture:async({outFile})=>writeFileSync(outFile,'image')}};
}
test('window comparison proves unchanged source and captures once without edit, save or navigation calls',async()=>{
 const f=fixture(),rows=await compareOpenSchematics(f.options);
 assert.equal(rows.length,1);assert.equal(rows[0].sourceUnchanged,true);
 assert.equal(readFileSync(path.join(f.outDir,'reference','source.txt'),'utf8'),f.source);
 assert.equal(f.calls.length,2);
 for(const call of f.calls){assert.equal(call.opts.windowId,'window');assert.doesNotMatch(call.code,/save\(|create\(|delete\(|activateDocument|openDocument|closeDocument/);}
});
test('comparison rejects source or project drift rather than publishing a trusted reference',async()=>{
 for(const projectDrift of [false,true]){
  const f=fixture();let n=0;
  f.options.execute=async()=>({result:{document:projectDrift&&n++?{...f.document,parentProjectUuid:'other'}:f.document,
   source:!projectDrift&&n++?f.source+'\n{"type":"TEXT","id":"new"}||{"text":"changed"}':f.source}});
  await assert.rejects(()=>compareOpenSchematics(f.options),/changed during comparison/);
 }
});
