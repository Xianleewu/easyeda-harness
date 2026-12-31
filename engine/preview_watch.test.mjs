import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPreviewStatus, renderPreviewDashboard, writeCandidatePreview } from './preview_watch.mjs';
import { readFileSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('preview status exposes baseline-to-candidate deviation and object queue',()=>{
	const status=buildPreviewStatus({
		phase:'blocked',transformPath:'candidate.mjs',startedAt:'2026-01-01T00:00:00.000Z',durationMs:143,exitCode:1,
		baseline:{state:{deviationCount:9}},
		preflight:{pass:false,deviationCount:3,prewriteGate:{problems:['still red']},tier1:{token:'T-DRC',conform:true,deviations:[]},
			tier2:[{token:'T-NOCROSS',conform:false,deviations:[{kind:'same-net-crossing',a:'w1',b:'w2',at:[10,20]}]}]},
	});
	assert.equal(status.baselineDeviationCount,9);
	assert.equal(status.candidateDeviationCount,3);
	assert.equal(status.queueItemCount,1);
	assert.equal(status.queue[0].token,'T-NOCROSS');
	assert.deepEqual(status.queue[0].deviations[0].at,[10,20]);
	assert.equal(status.queue[0].detail,undefined);
});

test('preview dashboard polls deterministic artifacts without screenshots',()=>{
	const html=renderPreviewDashboard();
	assert.match(html,/status\.json/);
	assert.match(html,/candidate\.svg/);
	assert.doesNotMatch(html,/商业门禁全绿/);
	assert.match(html,/修复队列/);
	assert.doesNotMatch(html,/getCurrentRenderedAreaImage|screenshot/i);
});

test('candidate preview publishes measured SVG without a raster dependency or truncating names',()=>{
	const artifactDir=mkdtempSync(path.join(tmpdir(),'candidate-preview-'));
	const model={components:[{id:'part',designator:'P',bbox:{minX:0,minY:0,maxX:10,maxY:10},pins:[],
		attrs:[{key:'Value',value:'a complete readable value',valueVisible:true,bbox:{minX:0,minY:15,maxX:70,maxY:23}}]}],wires:[]};
	const result=writeCandidatePreview({artifactDir,model});
	assert.equal(path.extname(result.imagePath),'.svg');
	assert.match(readFileSync(result.imagePath,'utf8'),/a complete readable value/);
	assert.equal(existsSync(path.join(artifactDir,'candidate-preview.png')),false);
	assert.equal(result.render.census.annotations,1);
});

test('preview watcher follows the authoritative workflow context without watching all generated artifacts',()=>{
	const source=readFileSync(new URL('./preview_watch.mjs',import.meta.url),'utf8');
	assert.match(source,/watchFile\(contextFile/);
	assert.match(source,/unwatchFile\(contextFile\)/);
});
