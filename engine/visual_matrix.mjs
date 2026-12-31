import {timed} from './efficiency.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { regionFromParts } from './bridge_windows.mjs';

const validBox = box => box && ['minX','minY','maxX','maxY'].every(k => Number.isFinite(box[k]))
	&& box.maxX > box.minX && box.maxY > box.minY;

// Capture all measured cells, not agent-selected crops. Full-sheet evidence
// includes the declared border/title block rather than just component bodies.
export function planVisualMatrix({ sheetBounds, cellRegions = [], fitted = 0 }) {
	if (!validBox(sheetBounds)) throw new Error('visual matrix needs verified sheet bounds');
	if (fitted > 0 && !cellRegions.length) throw new Error('visual matrix needs measured functional cells');
	const cells = cellRegions.map((cell, index) => {
		if (!cell?.id || !validBox(cell.contentBox)) throw new Error(`visual matrix cell ${index} has no measured content box`);
		return { id: `cell:${cell.id}`, file: `judge_cell_${index + 1}.png`,
			region: regionFromParts([{bbox:cell.contentBox}], {pad:25}) };
	});
	if (new Set(cells.map(c=>c.id)).size !== cells.length) throw new Error('visual matrix has duplicate cell identities');
	// Full sheet last also leaves the user's editor at the overview.
	return [...cells, {id:'sheet', file:'judge_region.png', region:regionFromParts([{bbox:sheetBounds}], {pad:20})}];
}

export async function captureVisualMatrix({ plan, outDir, capture, read = readFileSync }) {
	const images = [], problems = [];
	for (const target of plan) {
		const outFile = path.join(outDir, target.file);
		try {
			await timed('canvas',()=>capture({region:target.region,outFile}));
			const bytes = read(outFile);
			if (!bytes.length) throw new Error('empty canvas image');
			images.push({id:target.id, path:outFile, region:target.region,
				sha256:createHash('sha256').update(bytes).digest('hex'), capturedAt:new Date().toISOString()});
		} catch (error) { problems.push({id:target.id, kind:'capture-failed', detail:error.message}); }
	}
	for (let i=0; i<images.length; i++) for (let j=i+1; j<images.length; j++) {
		if (images[i].sha256 === images[j].sha256 && JSON.stringify(images[i].region) !== JSON.stringify(images[j].region))
			problems.push({kind:'stale-region-frame', a:images[i].id, b:images[j].id, sha256:images[i].sha256});
	}
	return {schema:'easyeda-harness-visual-matrix/v1', expected:plan.map(x=>x.id), images,
		pass:images.length===plan.length && problems.length===0, problems};
}

export async function captureAfterConvergence({ report, sourcePass, sheetBounds, cellRegions, fitted, ...options }) {
	if (sourcePass !== true || report?.conform !== true || report?.coverage?.complete !== true) return null;
	try {
		return await captureVisualMatrix({...options,plan:planVisualMatrix({sheetBounds,cellRegions,fitted})});
	} catch (error) {
		return {pass:false,images:[],problems:[{kind:'matrix-plan-failed',detail:error.message}]};
	}
}

export function visualMatrixProblems(report) {
	const matrix = report?.visualMatrix;
	if (!matrix || matrix.pass !== true) return ['fresh full-sheet/cell visual matrix is missing or failed'];
	const expected = ['sheet', ...(report.regionEvidence?.cellRegions || []).map(c=>`cell:${c.id}`)];
	const problems = [];
	for (const id of expected) {
		const images = matrix.images?.filter(image=>image.id===id) || [];
		if (images.length!==1 || !/^[a-f0-9]{64}$/.test(images[0]?.sha256 || '') || !report.shots?.includes(images[0]?.path))
			problems.push(`visual matrix evidence missing or invalid for ${id}`);
	}
	for (let i=0; i<(matrix.images?.length || 0); i++) for (let j=i+1; j<matrix.images.length; j++) {
		const a=matrix.images[i], b=matrix.images[j];
		if (a.sha256===b.sha256 && JSON.stringify(a.region)!==JSON.stringify(b.region))
			problems.push(`stale visual matrix frame: ${a.id}, ${b.id}`);
	}
	return problems;
}
