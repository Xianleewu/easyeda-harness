import { readFileSync } from 'node:fs';
import { visualMatrixProblems } from './visual_matrix.mjs';

function asObject(value, label) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be a JSON object`);
	return value;
}

// Circuit-specific declarations are runtime evidence. They are supplied by the
// caller and never compiled into this public, circuit-agnostic repository.
export function loadDeliveryEvidence(file) {
	if (!file) throw new Error('EASYEDA_TOKEN_EVIDENCE is required for a live source transaction');
	let evidence;
	try { evidence = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
	catch (error) { throw new Error(`Cannot read token evidence: ${error.message}`); }
	asObject(evidence, 'Token evidence');
	for (const key of ['moduleRegions', 'cellRegions']) {
		if (!Array.isArray(evidence[key]) || evidence[key].length === 0)
			throw new Error(`Token evidence needs nonempty ${key}`);
	}
	for (const key of ['sheetBounds', 'titleBlockKeepout']) asObject(evidence[key], `Token evidence ${key}`);
	for (const profile of evidence.connectorFootprintProfiles || []) {
		if (!String(profile?.sourceFile || '').trim()) continue;
		try { profile.sourceText = readFileSync(profile.sourceFile, 'utf8').replace(/^\uFEFF/, ''); }
		catch (error) { throw new Error(`Cannot read connector footprint evidence for ${profile?.ref || '?'}: ${error.message}`); }
	}
	return evidence;
}

function deviationsByToken(report) {
	return new Map([report?.tier1, ...(report?.tier2 || [])]
		.filter(Boolean).map(result => {
			/* Several geometry tokens aggregate identical findings as one
			 * deviation object with an `n` magnitude.  Counting array entries
			 * alone lets crossing 1 -> 2 slip through the repair ratchet. */
			const deviations = Array.isArray(result.deviations) ? result.deviations : [];
			const magnitude = deviations.reduce((sum, d) => sum +
				(Number.isFinite(d?.n) && d.n >= 0 ? d.n : 1), 0);
			return [result.token, deviations.length ? magnitude : (result.conform ? 0 : 1)];
		}));
}

function evidenceProblems(report, { requireCanvas = true } = {}) {
	const problems = [];
	if (report?.coverage?.complete !== true) problems.push('token coverage is incomplete');
	if (report?.drc?.evidence?.verified !== true) problems.push('native DRC evidence is not fresh and verified');
	if (requireCanvas && (!Array.isArray(report?.shots) || report.shots.length === 0)) problems.push('fresh canvas evidence is missing');
	if (requireCanvas && report?.captureMode === 'final-canvas') problems.push(...visualMatrixProblems(report));
	if (!report?.tier1 || !Array.isArray(report?.tier2)) problems.push('token report is incomplete');
	return problems;
}

// Normal commits need an all-green report. A repair may start from an already
// red page, but it cannot create or enlarge any token deviation and must make
// strict measurable progress. This lets the workflow converge without calling
// an intermediate red page commercially accepted.
export function evaluateDeliveryGate(after, { before = null, repair = false, requireVisualReview = false } = {}) {
	// Repair batches are governed entirely by deterministic source/netlist/bbox,
	// token and DRC evidence. Canvas capture is reserved for final acceptance.
	const problems = evidenceProblems(after, { requireCanvas: !repair });
	const visualAccepted=after?.tier3?.length===1 && after.tier3[0]?.token==='T-VISUAL' && after.tier3[0]?.conform===true;
	if(requireVisualReview && !visualAccepted)problems.push('commercial visual review is pending or failed');
	if (problems.length) return { pass: false, accepted: false, problems };
	if (!repair) {
		if (after.conform !== true) problems.push(`commercial token gate has ${after.deviationCount ?? '?'} deviations`);
		return { pass: problems.length === 0, accepted: problems.length === 0 && visualAccepted, problems };
	}
	const beforeProblems = evidenceProblems(before, { requireCanvas: false });
	if (beforeProblems.length) return { pass: false, accepted: false, problems: beforeProblems.map(x => `baseline ${x}`) };
	const oldCounts = deviationsByToken(before), newCounts = deviationsByToken(after);
	for (const [token, oldCount] of oldCounts) {
		const newCount = newCounts.get(token);
		if (newCount == null) problems.push(`${token} disappeared from the post-write report`);
		else if (newCount > oldCount) problems.push(`${token} regressed ${oldCount} -> ${newCount}`);
	}
	for (const key of ['error', 'warn', 'info']) {
		const oldValue = before?.tier1?.detail?.[key], newValue = after?.tier1?.detail?.[key];
		if (!Number.isFinite(oldValue) || !Number.isFinite(newValue)) problems.push(`DRC ${key} count is unavailable`);
		else if (newValue > oldValue) problems.push(`DRC ${key} regressed ${oldValue} -> ${newValue}`);
	}
	const oldTotal = Number(before?.deviationCount), newTotal = Number(after?.deviationCount);
	if (!Number.isFinite(oldTotal) || !Number.isFinite(newTotal)) problems.push('deviation totals are unavailable');
	else if (after.conform !== true && newTotal >= oldTotal) {
		const oldCurrentDrc=before?.drc?.currentPageMagnitude,newCurrentDrc=after?.drc?.currentPageMagnitude;
		if (!Number.isFinite(oldCurrentDrc) || !Number.isFinite(newCurrentDrc) || newCurrentDrc >= oldCurrentDrc)
			problems.push(`repair made no strict progress (${oldTotal} -> ${newTotal})`);
	}
	// A deterministic repair may become green without having captured any
	// canvas. That is persisted progress, not final visual acceptance.
	return { pass: problems.length === 0, accepted: problems.length === 0 && visualAccepted && after.conform === true &&
		evidenceProblems(after,{requireCanvas:true}).length===0,
		problems, beforeDeviationCount: oldTotal, afterDeviationCount: newTotal,
		beforeCurrentPageDrc:before?.drc?.currentPageMagnitude,afterCurrentPageDrc:after?.drc?.currentPageMagnitude };
}

// Source-only audits cannot decide delivery status. Derive the top-level
// workflow status from the same complete live gate that controls its exit code.
export function summarizeWorkflowAudit({ sourceAudit, live, finalAudit = false } = {}) {
	const geometryPass = live?.coverage?.complete === true && Array.isArray(live?.tier2) &&
		live.tier2.every(result => result.conform === true);
	const deterministicPass = sourceAudit?.sourcePass === true && geometryPass && live?.tier1?.conform === true;
	const deliveryGate = finalAudit ? evaluateDeliveryGate(live,{requireVisualReview:true}) : null;
	const pass = finalAudit ? sourceAudit?.sourcePass === true && deliveryGate.pass : deterministicPass;
	return { geometryPass, deterministicPass, deliveryGate, pass,
		deliveryVerified: finalAudit && pass && deliveryGate.accepted === true };
}

// A native EasyEDA DRC invocation returns project-wide totals.  A retained
// backup page can therefore keep those totals red even when every diagnostic
// has been attributed away from the active page.  Commit status must follow
// the same scoped report that the delivery gate actually judged, while still
// preserving the project-wide result as separate evidence.
export function summarizeCommitVerification({
	persistence,
	sourceAudit,
	afterReport,
	deliveryGate,
	repair = false,
	stagePost = null,
} = {}) {
	const counts = {
		error: afterReport?.tier1?.detail?.error,
		warning: afterReport?.tier1?.detail?.warn,
		info: afterReport?.tier1?.detail?.info,
	};
	const currentPageDrc = {
		verified: afterReport?.drc?.evidence?.verified === true,
		pass: afterReport?.tier1?.conform === true,
		counts,
		source: 'attributed-current-page',
	};
	const stagePass = !repair || (Array.isArray(stagePost?.findings) && stagePost.findings.length === 0);
	const pass = persistence?.pass === true && sourceAudit?.sourcePass === true && stagePass &&
		currentPageDrc.verified && deliveryGate?.pass === true;
	return {
		pass,
		sourcePass: sourceAudit?.sourcePass === true,
		deliveryVerified: pass && deliveryGate?.accepted === true,
		currentPageDrc,
		projectDrc: sourceAudit?.drc ?? null,
	};
}
