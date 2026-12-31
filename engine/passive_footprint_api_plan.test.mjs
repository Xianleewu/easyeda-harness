import test from 'node:test';
import assert from 'node:assert/strict';
import { createPassiveFootprintSanitizePlan } from './passive_footprint_api_plan.mjs';

const rec = (type, atom, ticket = 1) => `${JSON.stringify({ type, ticket })}||${JSON.stringify(atom)}|`;
const source = [
	rec('DOCHEAD', { docType: 'FOOTPRINT', uuid: 'old' }),
	rec('META', { title: 'generic passive' }, 2),
	rec('PAD', { pinNumber: '1', layerId: 1, centerX: -30, centerY: 0, defaultPad: { width: 40, height: 30 } }, 3),
	rec('PAD', { pinNumber: '2', layerId: 1, centerX: 30, centerY: 0, defaultPad: { width: 40, height: 30 } }, 4),
	rec('POLY', { layerId: 3, width: 2, path: [[-60, -20, 'L', 60, -20]] }, 5),
].join('\n');

test('passive footprint API plan simulates a green shared-library update without changing schematic source', async () => {
	const plan = createPassiveFootprintSanitizePlan({ targets: [{ uuid: 'fp', libraryUuid: 'lib', source }] });
	assert.equal(plan.apiBatches.length, 2);
	assert.match(plan.apiBatches[0].code, /updateDocumentSource/);
	assert.match(plan.apiBatches[0].code, /openInEditor/);
	assert.match(plan.apiBatches[1].code, /typeof eda\.lib_Footprint\.getDocumentSource==='function'/);
	const baselineReport = { footprintEvidence: [{ footprintUuid: 'fp', sourceText: source, verified: true }] };
	const simulated = await plan.simulateStaged({ baselineSource: 'schematic', baselineReport });
	assert.equal(simulated.source, 'schematic');
	assert.equal(plan.validateStaged(simulated.source, simulated.apiResult).pass, true);
	assert.doesNotMatch(simulated.baselineReport.footprintEvidence[0].sourceText, /"type":"POLY"/);
	assert.match(simulated.baselineReport.footprintEvidence[0].sourceText, /"relativeAngle":null/);
	const transform = plan.transformStaged();
	assert.equal(transform.drop.size, 0);
	assert.equal(transform.edit.size, 0);
	assert.deepEqual(transform.add, []);
});

test('passive footprint API plan rejects changed pad geometry and emits reverse rollback batches', () => {
	const plan = createPassiveFootprintSanitizePlan({ targets: [{ uuid: 'fp', libraryUuid: 'lib', source }] });
	const bad = source.replace('"centerX":-30', '"centerX":-29').replace(/\n\{"type":"POLY"[^\n]+/, '');
	const evidence = plan.validateStaged('', [{ uuid: 'fp', updated: true, afterSource: bad }]);
	assert.equal(evidence.pass, false);
	assert.match(evidence.errors.join(' '), /pad geometry changed/);
	const rollback = plan.rollbackApiBatches([{ value: { phase: 'update', uuid: 'fp', libraryUuid: 'lib', submitted: true, beforeSource: source } }]);
	assert.equal(rollback.length, 1);
	assert.match(rollback[0].code, /updateDocumentSource/);
	assert.match(rollback[0].code, /transplant\(liveTemplate,source,footprintUuid\)/);
	assert.equal(plan.rollbackApiBatches([]), undefined);
});

test('passive footprint API plan predicts the importer quarter-turn normalization', async () => {
	const rotated = source.replace('"defaultPad":{"width":40,"height":30}', '"defaultPad":{"width":32,"height":30},"relativeAngle":90');
	const plan = createPassiveFootprintSanitizePlan({ targets: [{ uuid: 'fp', libraryUuid: 'lib', source: rotated }] });
	const simulated = await plan.simulateStaged({ baselineSource: 'schematic', baselineReport: { footprintEvidence: [{ footprintUuid: 'fp' }] } });
	assert.match(simulated.baselineReport.footprintEvidence[0].sourceText, /"defaultPad":\{"width":32,"height":30\}.*"relativeAngle":null/);
	assert.equal(plan.validateStaged('', simulated.apiResult).pass, true);
});

test('passive footprint API plan rejects importer axis normalization for materially rectangular pads', () => {
	const rotated = source.replace('"defaultPad":{"width":40,"height":30}', '"defaultPad":{"width":50,"height":30},"padAngle":90');
	assert.throws(() => createPassiveFootprintSanitizePlan({ targets: [{ uuid: 'fp', libraryUuid: 'lib', source: rotated }] }), /axis normalization exceeds/);
});

test('wrong active library document closes without a mutation',async()=>{
 const plan=createPassiveFootprintSanitizePlan({targets:[{uuid:'fp',libraryUuid:'lib',source}]});
 const batch=new (async()=>{}).constructor('eda','originalTab','setTimeout',plan.apiBatches[0].code);
 const actions=[];
 const eda={lib_Footprint:{openInEditor:async()=>'tab',updateDocumentSource:async()=>actions.push('write')},
  sys_FileManager:{getDocumentSource:async()=>source},dmt_EditorControl:{
   closeDocument:async t=>actions.push('close '+t),activateDocument:async t=>actions.push('restore '+t)}};
 await assert.rejects(()=>batch(eda,'orig',f=>f()),/identity changed/);
 assert.deepEqual(actions,['close tab','restore orig']);
});

test('editor save and rollback both reject unconfirmed persistence',async()=>{
 const plan=createPassiveFootprintSanitizePlan({targets:[{uuid:'old',libraryUuid:'lib',source,editorSave:true}]});
 let saved=false;
 const eda={lib_Footprint:{openInEditor:async()=>'tab'},sys_FileManager:{
  getDocumentSource:async()=>source,setDocumentSource:async()=>true},
  pcb_Document:{save:async()=>saved},dmt_EditorControl:{closeDocument:async()=>true,activateDocument:async()=>true,
  getCurrentDocumentInfo:async()=>({tabId:'orig'})},dmt_SelectControl:{getCurrentDocumentInfo:async()=>({tabId:'orig'})}};
 const run=b=>new (async()=>{}).constructor('eda','origTab','setTimeout','const originalTab=origTab;return (async()=>{'+b.code+'})();')(eda,'orig',f=>f());
 const value=await run(plan.apiBatches[0]);
 assert.equal(plan.validateBatch('',value,0).pass,false);
 const [undo]=plan.rollbackApiBatches([{value}]);
 await assert.rejects(()=>run(undo),/rollback save rejected/);
 saved=true;
 assert.ok((await run(undo)).restored);
 assert.ok(plan.validateBatch('',await run(plan.apiBatches[0]),0).pass);
});
