import test from 'node:test';
import assert from 'node:assert/strict';
import { actionableQueue, buildWorkflowContext, deviationMagnitude, formatActionableQueue, selectNextBatch } from './actionable_report.mjs';

const live = {
	tier1: { token: 'T-DRC', conform: false, deviations: [{ kind: 'drc-error', got: 1 }], detail: { error: 1 } },
	tier2: [
		{ token: 'T-DENSITY', conform: false, deviations: [{ kind: 'too-sparse' }], detail: {} },
		{ token: 'T-NOCROSS', conform: false, deviations: [{ kind: 'crossing', n: 2, examples: ['AxB@(1,2)'] }], detail: {} },
	],
	drc: { error: 1, warn: 0, info: 0, evidence: { verified: true } },
	coverage: { complete: true, expected: 2, checked: 2 }, deviationCount: 4, conform: false,
};

test('deterministic green with pending visual review never claims commercial acceptance',()=>{
	const report={...live,conform:true,deviationCount:0,tier3:[{token:'T-VISUAL',conform:null}]};
	const context=buildWorkflowContext({document:{uuid:'doc'},sourceAudit:{sourcePass:true},live:report});
	assert.equal(context.state.deterministicConform,true);
	assert.equal(context.state.commercialConform,false);
	assert.equal(context.state.visualReview,'required');
});

test('action queue preserves aggregate magnitude and prioritizes electrical geometry', () => {
	assert.equal(deviationMagnitude(live.tier2[1]), 2);
	const q = actionableQueue(live);
	assert.deepEqual(q.map(x => x.token), ['T-DRC', 'T-NOCROSS', 'T-DENSITY']);
	assert.equal(q[1].magnitude, 2);
});

test('console report includes directly actionable examples', () => {
	assert.match(formatActionableQueue(live).join('\n'), /examples=AxB@\(1,2\)/);
});

test('topology diagnostics preserve structured pin coordinates in console and handoff targets',()=>{
	const pins=[{designator:'R9',pin:'1',railPin:'2',railClass:'power',at:[20,30]}];
	const report={tier2:[{token:'T-ADJACENCY',conform:false,deviations:[{kind:'divider-junction-not-direct',refs:['R9','R8'],component:'U9',pins}]}]};
	const text=formatActionableQueue(report).join('\n');
	assert.match(text,/"designator":"R9"/);assert.match(text,/"at":\[20,30\]/);
	assert.doesNotMatch(text,/\[object Object\]/);
	assert.deepEqual(selectNextBatch(actionableQueue(report)).targets[0].pins,pins);
});

test('local catch queue retains the served terminal and series-role proof with its construction recipe',()=>{
	const d={kind:'local-clamp-not-direct',designator:'D9',pin:'1',component:'U9',servedAt:[130,100],series:'L9',at:[60,50]};
	const report={tier2:[{token:'T-ADJACENCY',conform:false,deviations:[d]}]},batch=selectNextBatch(actionableQueue(report));
	assert.deepEqual(batch.recipes,['construct-complete-local-catch-branch']);
	assert.deepEqual(batch.targets[0].servedAt,[130,100]);assert.equal(batch.targets[0].series,'L9');
	assert.match(formatActionableQueue(report).join('\n'),/servedAt=130,100 series=L9/);
});

test('context pack records evidence paths and deterministic decision boundary', () => {
	const c = buildWorkflowContext({ document: { uuid: 'doc' }, sourceAudit: { sourcePass: true }, live,
		artifacts: { geometry: '/outside/complete_geometry.json' } });
	assert.equal(c.schema, 'easyeda-harness-context/v2');
	assert.equal(c.schemaVersion, 2);
	assert.equal(c.state.drc.verified, true);
	assert.equal(c.artifacts.geometry, '/outside/complete_geometry.json');
	assert.ok(c.deterministicResponsibilities.length >= 8);
	assert.match(c.repairContract.acceptanceRule, /persisted readback/);
	assert.deepEqual(c.nextBatch.tokens, ['T-DRC']);
	assert.deepEqual(c.deviationVector, {'T-DRC':1,'T-NOCROSS':2,'T-DENSITY':1});
	assert.equal(c.evidenceGaps[0].kind, 'drc-object-attribution');
});

test('next batch resolves native DRC before lower-priority deterministic geometry', () => {
	const batch=selectNextBatch(actionableQueue(live));
	assert.equal(batch.mode,'deterministic-repair');
	assert.match(batch.writePath,/wf commit/);
	assert.equal(batch.recipes[0],'resolve-native-drc-finding');
});

test('module alignment queue retains module, exact measured box and deterministic correction',()=>{
	const d={kind:'module-reading-row-misaligned',module:'block-a',row:'row-a',axis:'y',align:'center',actual:20,expected:100,
		bbox:{minX:0,minY:0,maxX:40,maxY:40},suggestedShift:80};
	const batch=selectNextBatch([{priority:5,token:'T-MODULE-SPACING',magnitude:1,deviations:[d]}]);
	assert.deepEqual(batch.targets,[{module:'block-a',row:'row-a',axis:'y',align:'center',actual:20,expected:100,suggestedShift:80,bbox:d.bbox}]);
	const report=formatActionableQueue({tier2:[{token:'T-MODULE-SPACING',conform:false,deviations:[d]}]}).join('\n');
	assert.match(report,/module=block-a row=row-a axis=y align=center actual=20 expected=100 suggestedShift=80/);
	assert.match(report,/bbox=0,0,40,40/);
});

test('footprint root causes produce a catalog-binding recipe and retain the UUID target',()=>{
	const footprintLive={...live,tier1:{token:'T-DRC',conform:true,deviations:[],detail:{error:0}},tier2:[{
		token:'T-PIN-SEMANTICS',conform:false,deviations:[{kind:'connector-footprint-live-source-unverified',designator:'J3',footprintUuid:'fp3'}],detail:{},
	}]};
	const batch=selectNextBatch(actionableQueue(footprintLive));
	assert.deepEqual(batch.recipes,['replace-bound-footprint-from-verified-catalog-device']);
	assert.equal(batch.targets[0].footprintUuid,'fp3');
});

test('missing live netlist produces an evidence reacquisition recipe instead of geometry guesses',()=>{
	const batch=selectNextBatch([{priority:3,token:'T-ADJACENCY',magnitude:1,deviations:[{kind:'missing-authoritative-netlist'}]}]);
	assert.deepEqual(batch.recipes,['reacquire-authoritative-netlist-before-repair']);
});

test('native DRC rows become object-level P0 targets and cannot be skipped by lower-priority repairs',()=>{
	const withNativeDrc={...live,drc:{...live.drc,diagnosticRows:[{
		severity:'warning',scope:'current-page',message:'attribute mismatch',currentRefs:['U2','R2'],currentDesignatorPins:[],
	}]}};
	const queue=actionableQueue(withNativeDrc);
	assert.deepEqual(queue[0].deviations,[{
		kind:'native-drc',severity:'warning',message:'attribute mismatch',refs:['U2','R2'],pins:[],
	}]);
	assert.match(formatActionableQueue(withNativeDrc).join('\n'),/refs=U2\|R2 message=attribute mismatch/);
	const batch=selectNextBatch(queue);
	assert.deepEqual(batch.tokens,['T-DRC']);
	assert.deepEqual(batch.targets[0],{refs:['U2','R2'],pins:[]});
	const context=buildWorkflowContext({document:{uuid:'doc'},sourceAudit:{sourcePass:true},live:withNativeDrc});
	assert.deepEqual(context.evidenceGaps,[]);
});
