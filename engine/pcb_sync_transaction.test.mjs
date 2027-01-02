import test from 'node:test';
import assert from 'node:assert/strict';
import { activateTabAndPoll, materializeEmptyPcbSource, verifyPcbImport } from './pcb_sync_transaction.mjs';

test('PCB import verification requires a nonempty footprint and pad coverage for every symbol pin', () => {
	const expected = [{ ref:'J1', footprint:{uuid:'f1',name:'EDGE'}, pins:['1','2'], nets:{1:'GND',2:'SIG'} }];
	const empty = verifyPcbImport(expected,[{ref:'J1',footprint:{uuid:'f1',name:'EDGE'},pads:[]}]);
	assert.equal(empty.pass,false);
	assert.ok(empty.deviations.some(x=>x.kind==='pcb-footprint-empty'));
	assert.ok(empty.deviations.some(x=>x.kind==='pcb-pad-missing-for-symbol-pin'&&x.pin==='1'));
	const wrong=verifyPcbImport(expected,[{ref:'J1',footprint:{uuid:'f1',name:'EDGE'},pads:[{number:'1',net:'GND'},{number:'2',net:'OTHER'}]}]);
	assert.ok(wrong.deviations.some(x=>x.kind==='pcb-pad-net-mismatch'&&x.pin==='2'));
	assert.equal(verifyPcbImport(expected,[{ref:'J1',footprint:{uuid:'f1',name:'EDGE'},pads:[{number:'1',net:'GND'},{number:'2',net:'SIG'},{number:'3',net:''}]}]).pass,true);
});

test('empty PCB materialization emits catalog-bound components and authoritative pad nets',()=>{
	const source='{"type":"DOCHEAD"}||{"docType":"PCB"}|\n{"type":"CANVAS","ticket":1,"id":"CANVAS"}||{}|\n';
	const out=materializeEmptyPcbSource(source,[{ref:'J1',name:'EDGE',uniqueId:'u1',channelId:'group',footprintOverride:{uuid:'fp',deviceUuid:'dev',pads:[{id:'e80',number:'1'},{id:'e82',number:'1'},{id:'e88',number:'2'}]},nets:{1:'N',2:''}}]);
	assert.match(out,/"type":"COMPONENT"/);
	assert.match(out,/"Channel ID":"group"/);
	assert.match(out,/"key":"Footprint","value":"fp"/);
	assert.match(out,/"key":"Device","value":"dev"/);
	assert.match(out,/"padNet":"N"/);
	assert.doesNotMatch(out,/"padNet":""/);
	const headers=out.trim().split('\n').map(r=>JSON.parse(r.split('||')[0]));
	assert.deepEqual(headers.filter(h=>h.type==='PAD_NET').map(h=>JSON.parse(h.id)[3]),['e80','e82']);
	assert.equal(headers.filter(h=>h.type==='NET').length,1);
	const sample={ref:'X',footprintOverride:{uuid:'fp',deviceUuid:'dev'},nets:{1:'N'}};
	assert.throws(()=>materializeEmptyPcbSource(source,[sample]),/pad evidence missing/);
	sample.footprintOverride.pads=[{id:'e1',number:2}];
	assert.throws(()=>materializeEmptyPcbSource(source,[sample]),/pad missing: X 1/);
	sample.footprintOverride.pads.push({id:'e1',number:1});
	assert.throws(()=>materializeEmptyPcbSource(source,[sample]),/Invalid footprint pad/);
});

test('PCB activation opens the document after a cold application restart', async()=>{
	const calls=[];
	const execute=async code=>{
		calls.push(code);
		if(code.includes('activateDocument'))return {result:false};
		if(code.includes('openDocument'))return {result:'pcb@project'};
		return {result:{uuid:'pcb',documentType:3}};
	};
	const doc=await activateTabAndPoll('pcb@project','pcb',3,{execute,wait:async()=>{},timeoutMs:100});
	assert.equal(doc.uuid,'pcb');
	assert.ok(calls.some(code=>code.includes('openDocument("pcb")')));
});

import { completePcbInventory } from './pcb_sync_transaction.mjs';
test('all sheets contribute pads and each repeated physical pad must carry the expected net',()=>{
 const item=Designator=>({props:{Designator,Footprint:'fp',FootprintName:'part'},pinInfoMap:{1:{net:'return'}}});
 const data={components:{a:item('A'),b:item('B')}};
 const all=completePcbInventory(data,[{ref:'A',pins:['1'],footprint:{uuid:'fp',name:'part'}}],'local');
 assert.deepEqual(all.map(x=>x.ref),['A','B']);
 const actual=all.map(x=>({...x,pads:[{number:'1',net:'return'},{number:'1',net:'return'}]}));
 assert.ok(verifyPcbImport(all,actual).pass);
 actual[1].pads[0]={id:'first',number:'1',net:''};
 assert.equal(verifyPcbImport(all,actual).deviations[0].pad,'first');
 data.components.b=item('A');
 assert.throws(()=>completePcbInventory(data,[],'local'),/duplicate/);
});

import {nativeImportCommand} from './pcb_sync_transaction.mjs';
import {assertPcbSourceIdentity} from './pcb_sync_transaction.mjs';
test('ready PCB tab must have matching loaded source before import',()=>{
 const document={documentType:3,parentProjectUuid:'project',uuid:'board',tabId:'board@project'};
 const check=uuid=>assertPcbSourceIdentity({document,source:'{"type":"DOCHEAD"}||'+JSON.stringify({docType:'PCB',uuid})+'|\n'},'board','project');
 assert.doesNotThrow(()=>check('board'));
 assert.throws(()=>check(''),/blank/);
 assert.throws(()=>check('other'),/stale/);
});
import {assertBridgeWriteAuthorized} from './bridge_client.mjs';
test('native sync checks project, source and tab before saving exactly once',async()=>{
 const doc={documentType:3,parentProjectUuid:'workspace',uuid:'board',tabId:'tab'};
 const code=nativeImportCommand(doc,'schematic','baseline');
 assert.throws(()=>assertBridgeWriteAuthorized(code.split('const imported=')[1].split(';')[0]));
 const run=new Function('eda','return (async()=>{'+code+'})()');
 const calls=[];
 const eda={sys_FileManager:{getDocumentSource:()=> 'baseline'},dmt_SelectControl:{getCurrentDocumentInfo:()=>doc},
 pcb_Document:{importChanges:(id,force)=>{calls.push([id,force]);return true},save:()=>{calls.push('save');return true}}};
 await run(eda);
 assert.deepEqual(calls,[['schematic',true],'save']);
 eda.sys_FileManager.getDocumentSource=()=> 'other';
 await assert.rejects(run(eda),/source changed/);
 await assert.rejects(run({...eda,dmt_SelectControl:{getCurrentDocumentInfo:()=>({...doc,parentProjectUuid:'other'})}}),/identity/);
 assert.equal(calls.length,2);
});

test('gateway import binds session and board, never creates a second board, rejects pending confirmation',async()=>{
 const {importWithGateway}=await import('./pcb_sync_transaction.mjs');
 const doc={documentType:3,uuid:'pcb',parentProjectUuid:'project',tabId:'tab'};
 const send=async(tool,args,timeout,context)=>{
  assert.equal(tool,'eda_pcb');assert.equal(context,'pcb-transaction');
  assert.deepEqual(args,{window:'window',action:'import_changes',pcbUuid:'pcb',schematicUuid:'sch',force:true,createIfMissing:false});
  return {ok:true,applied:true};
 };
 assert.equal((await importWithGateway(doc,'sch','window',send)).applied,true);
 await assert.rejects(importWithGateway(doc,'sch','window',async()=>({ok:true,pendingConfirmation:true})),/unconfirmed/);
 await assert.rejects(importWithGateway(doc,'','window',send),/identity/);
});

import {pcbWriteGuard} from './pcb_sync_transaction.mjs';
test('each catalog operation checks the project, document, tab and editor type before writing',async()=>{
 const doc={uuid:'pcb',parentProjectUuid:'project',tabId:'tab',documentType:3};
 const check=new Function('eda','return (async()=>{'+pcbWriteGuard(doc)+'return true;})()');
 const run=current=>check({dmt_SelectControl:{getCurrentDocumentInfo:()=>current}});
 assert.equal(await run(doc),true);
 for(const field of Object.keys(doc))await assert.rejects(run({...doc,[field]:'other'}),/identity changed/);
 assert.throws(()=>pcbWriteGuard({...doc,tabId:null}),/identity/);
});

import {requireNetlistMismatch} from './pcb_sync_transaction.mjs';
test('metadata-only import requires an explicit matching native PCB finding and exact source',()=>{
 const document={uuid:'board',parentProjectUuid:'project',documentType:3};
 const source='{"type":"CANVAS","id":"a"}||{"x":1}|';
 const evidence={document,drc:{findings:[{errorType:'Netlist Error',ruleName:'Import Changes',obj1Type:'Schematic Netlist',obj2Type:'PCB Netlist'}]}};
 const run=(e,s=source)=>requireNetlistMismatch({document,source},e,s);
 run(evidence);
 assert.throws(()=>run({...evidence,drc:{findings:[]}}),/bound native/);
 assert.throws(()=>run({...evidence,document:{...document,parentProjectUuid:'other'}}),/bound native/);
 assert.throws(()=>run(evidence,source.replace('1','2')),/bound native/);
});
