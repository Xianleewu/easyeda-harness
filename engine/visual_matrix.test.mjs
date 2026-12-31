import test from 'node:test';
import assert from 'node:assert/strict';
import { planVisualMatrix, captureVisualMatrix, captureAfterConvergence, visualMatrixProblems } from './visual_matrix.mjs';

const box = (x,y,w,h) => ({minX:x,minY:y,maxX:x+w,maxY:y+h});
const plan = () => planVisualMatrix({sheetBounds:box(0,0,1000,800), fitted:2,
	cellRegions:[{id:'a',contentBox:box(10,20,80,90)},{id:'b',contentBox:box(400,300,100,120)}]});

test('visual matrix covers every measured cell and the entire sheet, leaving the overview last',()=>{
	const targets=plan();
	assert.deepEqual(targets.map(t=>t.id),['cell:a','cell:b','sheet']);
	assert.ok(targets.at(-1).region.left<=0 && targets.at(-1).region.right>=1000);
	assert.ok(targets.at(-1).region.bottom<=0 && targets.at(-1).region.top>=800);
	assert.throws(()=>planVisualMatrix({sheetBounds:box(0,0,100,100),fitted:1}),/measured functional cells/);
});

test('different requested regions returning one frozen frame block final acceptance',async()=>{
	const targets=plan(), captures=[];
	const matrix=await captureVisualMatrix({plan:targets,outDir:'/private',capture:async x=>captures.push(x),read:()=>Buffer.from('frozen')});
	assert.equal(captures.length,3);
	assert.equal(matrix.pass,false);
	assert.ok(matrix.problems.some(p=>p.kind==='stale-region-frame'));
});

test('red source, red tokens or incomplete coverage produce zero canvas calls',async()=>{
	for(const [sourcePass,report] of [[false,{conform:true,coverage:{complete:true}}],
		[true,{conform:false,coverage:{complete:true}}],[true,{conform:true,coverage:{complete:false}}]]){
		let calls=0;
		assert.equal(await captureAfterConvergence({sourcePass,report,capture:async()=>calls++}),null);
		assert.equal(calls,0);
	}
});

test('a partial capture remains red and preserves the exact failed region',async()=>{
	const matrix=await captureVisualMatrix({plan:plan(),outDir:'/private',capture:async x=>{
		if(x.outFile.endsWith('judge_cell_2.png'))throw new Error('zoom failed');
	},read:file=>Buffer.from(file)});
	assert.equal(matrix.pass,false);
	assert.deepEqual(matrix.problems,[{id:'cell:b',kind:'capture-failed',detail:'zoom failed'}]);
});

test('claimed pass cannot hide missing cell, missing shot path, or duplicate frozen frame',async()=>{
	const matrix=await captureVisualMatrix({plan:plan(),outDir:'/private',capture:async()=>{},read:file=>Buffer.from(file)});
	const report={visualMatrix:matrix,regionEvidence:{cellRegions:[{id:'a'},{id:'b'}]},shots:matrix.images.map(i=>i.path)};
	assert.deepEqual(visualMatrixProblems(report),[]);
	assert.ok(visualMatrixProblems({...report,shots:[report.shots.at(-1)]}).length>0);
	assert.ok(visualMatrixProblems({...report,regionEvidence:{cellRegions:[{id:'unknown'}]}}).some(p=>p.includes('unknown')));
	const frozen={...matrix,images:matrix.images.map(i=>({...i,sha256:matrix.images[0].sha256}))};
	assert.ok(visualMatrixProblems({...report,visualMatrix:frozen}).some(p=>p.includes('stale')));
});
