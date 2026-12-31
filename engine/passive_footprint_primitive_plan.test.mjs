import test from 'node:test';
import assert from 'node:assert/strict';
import { createPassiveFootprintPadRepairPlan, createPassiveFootprintSilkRepairPlan } from './passive_footprint_primitive_plan.mjs';

const rec = (type, atom, ticket = 1) => `${JSON.stringify({ type, ticket, id: `${type}-${ticket}` })}||${JSON.stringify(atom)}|`;
const source = [
	rec('DOCHEAD', { docType: 'FOOTPRINT', uuid: 'old' }),
	rec('PAD', { num: '1', layerId: 1, centerX: -30, centerY: 0, padAngle: 0, relativeAngle: 90, hole: null, defaultPad: { padType: 'RECT', width: 30, height: 32, radius: 0 } }, 2),
	rec('PAD', { num: '2', layerId: 1, centerX: 30, centerY: 0, padAngle: 0, relativeAngle: 90, hole: null, defaultPad: { padType: 'RECT', width: 30, height: 32, radius: 0 } }, 3),
	rec('POLY', { layerId: 3, width: 2, path: [[-60, -20, 'L', 60, -20]] }, 4),
].join('\n');

test('primitive passive repair compiles two effective SMD pads and simulates persisted evidence', async () => {
	const plan = createPassiveFootprintPadRepairPlan({ target: { uuid: 'fp', libraryUuid: 'lib', source } });
	assert.equal(plan.apiBatches.length, 1);
	assert.match(plan.apiBatches[0].code, /pcb_PrimitivePad\.create/);
	assert.match(plan.apiBatches[0].code, /pcb_Document\.save/);
	const simulated = await plan.simulateStaged({ baselineSource: 'schematic', baselineReport: { footprintEvidence: [{ footprintUuid: 'fp' }] } });
	assert.equal(plan.validateStaged(simulated.source, simulated.apiResult).pass, true);
	assert.doesNotMatch(simulated.apiResult.afterSource, /"type":"POLY"/);
	assert.match(plan.apiBatches[0].code, /"width":30,"height":32/);
	const turned=createPassiveFootprintPadRepairPlan({ target: { uuid: 'fp', libraryUuid: 'lib',
		source:source.replaceAll('"padAngle":0','"padAngle":90') } });
	assert.match(turned.apiBatches[0].code, /"width":32,"height":30/);
});

test('primitive passive repair declares exact created-pad rollback', () => {
	const plan = createPassiveFootprintPadRepairPlan({ target: { uuid: 'fp', libraryUuid: 'lib', source } });
	const batches = plan.rollbackApiBatches([{ value: { uuid: 'fp', libraryUuid: 'lib', repaired: true, createdIds: ['a', 'b'] } }]);
	assert.equal(batches.length, 1);
	assert.match(batches[0].code, /pcb_PrimitivePad\.delete/);
	assert.match(batches[0].code, /\["a","b"\]/);
});

test('primitive silk repair deletes audited top-silk IDs and preserves pad evidence', async () => {
	const plan = createPassiveFootprintSilkRepairPlan({ target: { uuid: 'fp', libraryUuid: 'lib', source } });
	assert.match(plan.apiBatches[0].code, /pcb_PrimitivePolyline/);
	assert.match(plan.apiBatches[0].code, /pcb_Document\.save/);
	const simulated = await plan.simulateStaged({ baselineSource: 'schematic', baselineReport: { footprintEvidence: [{ footprintUuid: 'fp' }] } });
	assert.equal(plan.validateStaged(simulated.source, simulated.apiResult).pass, true);
	const rollback = plan.rollbackApiBatches([{ value: simulated.apiResult }]);
	assert.match(rollback[0].code, /sys_FileManager\.setDocumentSource/);
});

test('primitive silk repair accepts bounded editor normalization before settled library readback', async () => {
	const plan = createPassiveFootprintSilkRepairPlan({ target: { uuid: 'fp', libraryUuid: 'lib', source } });
	const simulated = await plan.simulateStaged({ baselineSource: 'schematic', baselineReport: { footprintEvidence: [{ footprintUuid: 'fp' }] } });
	const normalized = simulated.apiResult.afterSource.replaceAll('"relativeAngle":90', '"relativeAngle":null');
	assert.equal(plan.validateStaged('', { ...simulated.apiResult, afterSource: normalized }).pass, true);
});
