import test from 'node:test';
import assert from 'node:assert/strict';
import {assertBridgeWriteAuthorized, assertBridgeWindow, bridgeMutationSignatures} from './bridge_client.mjs';

test('read-only bridge calls need no write context', () => {
  assert.deepEqual(bridgeMutationSignatures('return await eda.sch_PrimitiveWire.getAll();'), []);
  assert.equal(assertBridgeWriteAuthorized('return await eda.sch_Drc.check(true,true,true);').mutating, false);
});

test('direct live mutation is blocked unless a workflow transaction authorizes it', () => {
  const code = 'await eda.sch_PrimitiveWire.create([0,0,10,0],"N");await eda.sch_Document.save();';
  assert.throws(() => assertBridgeWriteAuthorized(code), /LIVE_WRITE_BLOCKED/);
  assert.equal(assertBridgeWriteAuthorized(code, 'api-transaction').mutating, true);
	assert.throws(() => assertBridgeWriteAuthorized(code, 'ad-hoc-script'), /LIVE_WRITE_BLOCKED/);
	assert.throws(()=>assertBridgeWriteAuthorized('return await eda.lib_Footprint.updateDocumentSource("f","l",source);'),/LIVE_WRITE_BLOCKED/);
	assert.throws(()=>assertBridgeWriteAuthorized('return await eda.pcb_Document.save();'),/LIVE_WRITE_BLOCKED/);
	assert.throws(()=>assertBridgeWriteAuthorized('return await eda.pcb_Document.autoRouting();'),/LIVE_WRITE_BLOCKED/);
	assert.equal(assertBridgeWriteAuthorized('return await eda.lib_Footprint.create("l","name",[]);','api-transaction').mutating,true);
});

test('an explicit EasyEDA window cannot silently fall through to another window',()=>{
	assert.equal(assertBridgeWindow('',{windowId:'actual'}),'actual');
	assert.equal(assertBridgeWindow('actual',{windowId:'actual'}),'actual');
	assert.throws(()=>assertBridgeWindow('expected',{windowId:'other'}),/BRIDGE_WINDOW_MISMATCH/);
	assert.throws(()=>assertBridgeWindow('expected',{}),/BRIDGE_WINDOW_MISMATCH/);
});

test('project creation and native import require the same workflow transaction as schematic writes',()=>{
	for(const code of ['return await eda.dmt_Project.createProject("fixture");',
		'return await eda.dmt_Project.renameProject("id","fixture");',
		'return await eda.sys_FileManager.importProjectByProjectFile(file,"EasyEDA Pro");']){
		assert.throws(()=>assertBridgeWriteAuthorized(code),/LIVE_WRITE_BLOCKED/);
		assert.equal(assertBridgeWriteAuthorized(code,'api-transaction').mutating,true);
	}
	assert.equal(assertBridgeWriteAuthorized('return await eda.dmt_Project.getProjectInfo("id");').mutating,false);
});

import {decodeGatewayReply, runtimeWindows} from './bridge_client.mjs';
import {mkdtempSync, writeFileSync, rmSync, symlinkSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('gateway ignores display panels and offline runtimes',()=>{
  const rows=runtimeWindows({windows:[
    {clientId:'a',online:true,consumer:false},
    {clientId:'b',online:false,consumer:true},
    {clientId:'c',online:true,consumer:true},
  ]});
  assert.deepEqual(rows.map(w=>w.windowId),['c']);
});

test('large source replies must resolve inside the Gateway blob directory with the complete byte length',t=>{
  const base=mkdtempSync(join(tmpdir(),'gateway-reply-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const root=join(base,'blobs');mkdirSync(root);
  const value={workflowResponse:true,value:'中文'.repeat(50000)};
  const bytes=Buffer.from(JSON.stringify(value));
  const reply={__largeResult:true,path:join(root,'result'),bytes:bytes.length,preview:'partial'};
  writeFileSync(reply.path,bytes);
  assert.deepEqual(decodeGatewayReply(reply,root),value);
  assert.throws(()=>decodeGatewayReply({...reply,bytes:1},root),/SIZE_MISMATCH/);
  writeFileSync(join(base,'outside'),bytes);
  symlinkSync(join(base,'outside'),join(root,'link'));
  assert.throws(()=>decodeGatewayReply({...reply,path:join(root,'link')},root),/OUTSIDE_ROOT/);
});

test('semantic Gateway writes and raw calls cannot bypass workflow transactions',async()=>{
  const {callGateway}=await import('./bridge_client.mjs');
  for(const [tool,args] of [['eda_script',{code:'return 1'}],['eda_call',{className:'pcb_Document',method:'save'}],
    ['eda_pcb',{action:'move_components'}],['eda_project',{action:'close_document'}],
    ['eda_schematic',{action:'delete_primitives'}],['eda_order',{}]])
    assert.throws(()=>callGateway(tool,args),/LIVE_WRITE_BLOCKED/);
});

test('source primitives and asynchronous routing require a transaction',()=>{
  for(const code of ['eda.sch_SourcePrimitiveWire.add([])','eda.sch_SourcePin.addNetFlag()',
    'eda.sch_PrimitiveComponent.createNetFlag()','eda.pcb_Document.startAutoRouting()',
    'eda.dmt_Schematic.createSchematic()']) {
    assert.throws(()=>assertBridgeWriteAuthorized(code),/LIVE_WRITE_BLOCKED/);
  }
  assert.equal(assertBridgeWriteAuthorized('eda.sch_SourceDocument.waitForPersistReady()').mutating,false);
});
