import test from 'node:test';
import assert from 'node:assert/strict';
import {isolateNativeSchematicProject} from './native_project_fixture.mjs';
import {readRecords} from './source_transaction.mjs';
const r=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom)+'|\n';
const doc=(type,id,body='')=>r('DOCHEAD',undefined,{docType:type,uuid:id})+body;
const project=doc('SYMBOL','symbol',r('ATTR','s',{value:'original-page'}))+doc('DEVICE','device')+
 doc('BOARD','original-board',r('META','META',{title:'prototype'}))+
 doc('SCH','original-sch',r('META','META',{board:'original-board'}))+
 doc('SCH_PAGE','original-page',r('META','META',{title:'page',schematic:'original-sch'})+'{"type":"LINE","id":"deleted"}|||\n')+
 doc('SCH_PAGE','unrelated-page',r('META','META',{schematic:'original-sch'}))+doc('PCB','unrelated-pcb');
const source=doc('SCH_PAGE','original-page',r('WIRE','wire',{})+r('LINE','line',{lineGroup:'wire',startX:0,startY:0,endX:10,endY:0}));
const options={pageUuid:'original-page',identities:{page:'fixture-page',schematic:'fixture-sch',board:'fixture-board'}};

test('native fixture isolates one real page with fresh document identities and unchanged geometry/library records',()=>{
 const out=isolateNativeSchematicProject(project,source,options);
 assert.equal(out.evidence.pages,1);assert.equal(out.evidence.pcbs,0);
 assert.ok(!out.source.includes('unrelated-pcb'));assert.ok(!out.source.includes('unrelated-page'));
 assert.ok(out.source.includes('"schematic":"fixture-sch"'));assert.ok(out.source.includes('"board":"fixture-board"'));
 assert.ok(out.source.includes(doc('SYMBOL','symbol',r('ATTR','s',{value:'original-page'}))));
 assert.deepEqual(readRecords(out.expectedSource).filter(r=>r.head.type!=='DOCHEAD').map(r=>r.atom),readRecords(source).filter(r=>r.head.type!=='DOCHEAD').map(r=>r.atom));
 assert.equal(readRecords(out.expectedSource)[0].atom.uuid,'fixture-page');
});
test('native fixture preserves library tombstones but replaces the selected page log with complete current source',()=>{
 const tombstone='{"type":"ATTR","id":"old"}|||\n';
 const out=isolateNativeSchematicProject(doc('FOOTPRINT','footprint',tombstone)+project,source,options);
 assert.ok(out.source.includes(tombstone));assert.ok(!out.source.includes('"id":"deleted"'));
});
test('native fixture refuses wrong pages, ambiguous parents and existing or duplicate destination identities',()=>{
 assert.throws(()=>isolateNativeSchematicProject(project,source.replace('original-page','other'),options),/another page/);
 assert.throws(()=>isolateNativeSchematicProject(project,source,{...options,pageUuid:'absent'}),/missing/);
 assert.throws(()=>isolateNativeSchematicProject(project+doc('SCH','original-sch'),source,options),/unique parent/);
 assert.throws(()=>isolateNativeSchematicProject(project,source,{...options,identities:{...options.identities,page:'symbol'}}),/collide/);
 assert.throws(()=>isolateNativeSchematicProject(project,source,{...options,identities:{page:'x',schematic:'x',board:'y'}}),/distinct/);
});
