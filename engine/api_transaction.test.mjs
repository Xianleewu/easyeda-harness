import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {normalizeApiBatches,persistSuccessfulTokenEvidence} from './api_transaction.mjs';

test('wf exposes the guarded API transaction and no ad-hoc mutation command',()=>{
  const source=fs.readFileSync(new URL('../wf.mjs',import.meta.url),'utf8');
  assert.match(source,/cmd === 'api'/);
  assert.match(source,/runApiTransaction/);
  assert.doesNotMatch(source,/EASYEDA_ALLOW_AD_HOC/);
});

test('wf exposes lint as the read-only root-cause queue entry point',()=>{
	const source=fs.readFileSync(new URL('../wf.mjs',import.meta.url),'utf8');
	assert.match(source,/cmd === 'lint'/);
	assert.match(source,/workflow-lint\.json/);
});

test('guarded API source writes run full candidate preflight first',()=>{
	const source=fs.readFileSync(new URL('./api_transaction.mjs',import.meta.url),'utf8');
	const preflight=source.indexOf('runCandidatePreflight({candidateSource:compiled.source');
	const write=source.indexOf("setDocumentSource(${JSON.stringify(compiled.source)})");
	assert.ok(preflight>=0&&write>preflight);
});

test('API transactions pin every bridge call to the selected EasyEDA window',()=>{
	const source=fs.readFileSync(new URL('./api_transaction.mjs',import.meta.url),'utf8');
	assert.match(source,/executeCode\(code,\{\.\.\.options,windowId\}\)/);
	assert.doesNotMatch(source,/await executeCode\(`/);
});

test('API transactions restore the original schematic after temporary library tabs',()=>{
	const source=fs.readFileSync(new URL('./api_transaction.mjs',import.meta.url),'utf8');
  assert.match(source,/restoreDocument\.toString\(\)/);
  assert.match(source,/d\.parentProjectUuid/);
  assert.match(source,/const originalTab=d\.tabId/);
	assert.match(source,/ensureOriginalActive/);
});

test('API failures persist their stage and window before rollback',()=>{
	const source=fs.readFileSync(new URL('./api_transaction.mjs',import.meta.url),'utf8');
	assert.match(source,/last-api-failure\.json/);
	assert.match(source,/artifactPrefix:prefix/);
	assert.ok(source.indexOf('last-api-failure.json')<source.lastIndexOf('await restore'));
});

test('API rollback requires two consecutive exact readbacks after importer normalization',()=>{
	const source=fs.readFileSync(new URL('./api_transaction.mjs',import.meta.url),'utf8');
	assert.match(source,/require a second stable read/);
	assert.match(source,/if\(v\.pass\)\{await new Promise/);
});

test('a declared API rollback is reloaded and verified before source restoration is attempted',()=>{
	const source=fs.readFileSync(new URL('./api_transaction.mjs',import.meta.url),'utf8');
	const declared=source.indexOf("mode:'declared-api-rollback'");
	const fallback=source.lastIndexOf('await restore(reason)');
	assert.ok(declared>0&&fallback>declared);
	assert.match(source.slice(declared,fallback),/verification\.pass/);
});

test('API transactions split variable-latency creation into bounded saved checkpoints',()=>{
	assert.deepEqual(normalizeApiBatches({apiCode:'return 1',stage:{name:'single'}}),[{name:'single',code:'return 1'}]);
	assert.deepEqual(normalizeApiBatches({apiBatches:[{name:'a',code:'return 1'},{code:'return 2'}]}),
		[{name:'a',code:'return 1'},{name:'batch-2',code:'return 2'}]);
	assert.throws(()=>normalizeApiBatches({apiBatches:[]}),/1\.\.32/);
	const source=fs.readFileSync(new URL('./api_transaction.mjs',import.meta.url),'utf8');
	assert.match(source,/API batch save failed/);
	assert.match(source,/_stage-\$\{String\(index\+1\)/);
});

test('API transactions advance document-bound token evidence only after a successful gate',()=>{
	const dir=fs.mkdtempSync(path.join(tmpdir(),'api-evidence-')),file=path.join(dir,'evidence.json');
	const oldEvidence={moduleRegions:[{id:'old'}],cellRegions:[{id:'old-cell'}],sheetBounds:{},titleBlockKeepout:{}};
	const newEvidence={moduleRegions:[{id:'new'}],cellRegions:[{id:'new-cell'}],sheetBounds:{},titleBlockKeepout:{}};
	fs.writeFileSync(file,JSON.stringify(oldEvidence));
	assert.throws(()=>persistSuccessfulTokenEvidence(file,newEvidence,{gate:{pass:false}}),/successful transaction gate/);
	assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),oldEvidence);
	persistSuccessfulTokenEvidence(file,newEvidence,{gate:{pass:true}});
	assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),newEvidence);
	assert.deepEqual(fs.readdirSync(dir),['evidence.json']);
});

test('API evidence handoff happens after the repair gate and before success is reported',()=>{
	const source=fs.readFileSync(new URL('./api_transaction.mjs',import.meta.url),'utf8');
	const gateCheck=source.indexOf('if(!gate.pass)');
	const persist=source.lastIndexOf('persistSuccessfulTokenEvidence(');
	const success=source.indexOf('API transaction passed:');
	assert.ok(gateCheck>=0&&persist>gateCheck&&success>persist);
});

test('source transactions use the same successful-gate evidence handoff',()=>{
	const source=fs.readFileSync(new URL('../srccommit.mjs',import.meta.url),'utf8');
	assert.match(source,/persistSuccessfulTokenEvidence/);
	const gateCheck=source.indexOf('if (!rebuild && !deliveryGate.pass)');
	const persist=source.lastIndexOf('persistSuccessfulTokenEvidence(');
	const success=source.indexOf("if (rebuild) console.log");
	assert.ok(gateCheck>=0&&persist>gateCheck&&success>persist);
});

test('wf locks the first successful bridge window for the whole command',()=>{
	const source=fs.readFileSync(new URL('../wf.mjs',import.meta.url),'utf8');
	assert.match(source,/workflowWindowId = actual/);
	assert.match(source,/windowId:workflowWindowId/);
});
