// Compact, deterministic handoff for agents and humans. The full geometry and
// raw reports remain separate artifacts; this file turns their findings into a
// prioritized queue without inventing circuit-specific repair advice.

const severityOrder = new Map([
	['T-DRC', 0],
	['T-NOCROSS', 1], ['T-NOTHRU', 1], ['T-NOTHRU-TEXT', 1],
	['T-NOOVERLAP', 2], ['T-TEXT-OVERLAP', 2], ['T-LABEL-CROWD', 2], ['T-PAGE', 2],
	['T-CONN-MOUNT', 3], ['T-ADJACENCY', 3], ['T-FLAG-ORIENT', 3],
	['T-PIN-SEMANTICS', 3], ['T-FUNCTIONAL', 0],
	['T-HIGHSPEED', 3],
	['T-PASSIVE', 3],
	['T-LABEL-ALIGN', 4], ['T-FLAG-ALIGN', 4], ['T-ANNOT-SIDE', 4],
	['T-ORPHAN', 3], ['T-CELL-SPACING', 5], ['T-MODULE-SPACING', 5], ['T-BODY-CLEARANCE', 5], ['T-DENSITY', 5],
]);

const deterministicRecipe = new Map([
	['T-DRC', 'resolve-native-drc-finding'],
	['T-NOCROSS', 'reroute-different-net-contact'],
	['T-NOTHRU', 'reroute-around-visible-objects'],
	['T-NOTHRU-TEXT', 'normalize-visible-net-annotations'],
	['T-NOOVERLAP', 'resolve-bounding-box-overlap'],
	['T-TEXT-OVERLAP', 'reflow-visible-annotations'],
	['T-LABEL-CROWD', 'reflow-signal-label-columns'],
	['T-PAGE', 'move-content-inside-sheet-keepouts'],
	['T-CONN-MOUNT', 'ground-mechanical-connector-pins'],
	['T-PIN-SEMANTICS', 'reconcile-connector-pin-profile'],
	['T-FUNCTIONAL', 'complete-source-cited-functional-cell'],
	['T-HIGHSPEED', 'reconcile-differential-pair-contract'],
	['T-PASSIVE', 'audit-passive-electrical-and-bound-footprint'],
	['T-ADJACENCY', 'place-support-by-connectivity'],
	['T-FLAG-ORIENT', 'orient-endpoint-away-from-stub'],
	['T-LABEL-ALIGN', 'snap-label-anchor-to-wire-end'],
	['T-FLAG-ALIGN', 'align-same-side-endpoint-axis'],
	['T-ANNOT-SIDE', 'place-part-annotations-on-one-side'],
	['T-ORPHAN', 'assign-every-part-to-module-and-cell'],
	['T-CELL-SPACING', 'repack-functional-cells'],
	['T-MODULE-SPACING', 'repack-modules'],
	['T-BODY-CLEARANCE', 'expand-local-body-clearance'],
	['T-DENSITY', 'compact-within-clearance'],
]);

const deviationRecipe = new Map([
  ['pin-number-through-body-edge','align-pin-number-clear-of-symbol-edge'],
  ['no-connect-through-pin-caption','clear-no-connect-pin-captions'],
	['connector-mount-cross-side-return','separate-local-ground-endpoints-by-connector-side'],
	['wire-through-pin-shaft','reserve-numbered-pin-shaft-and-reconstruct-outward-support-cell'],
	['local-signal-name-leaf','name-existing-signal-corridor-and-remove-presentation-leaf'],
 ['parallel-annotation-inconsistent','construct-complete-parallel-annotation-bank'],
 ['bypass-supply-flag-detour','supply-repeated-bypass-from-its-upper-branch'],
	['wire-through-flag-terminal','reserve-complete-flag-terminal-and-glyph-corridor'],
	['local-resonator-name-off-terminal','name-each-resonator-graph-on-its-own-terminal-row'],
	['supply-shunt-wrong-side','construct-supply-above-return-cell'],
	['pull-bias-horizontal','construct-vertical-bias-bank'],
	['indicator-not-direct','connect-indicator-series-branch'],
	['pi-termination-not-direct','connect-pi-termination'],
	['connector-mount-ground-not-downward','construct-downward-mount-return-spine'],
	['supply-shunt-horizontal','construct-vertical-decoupling-bank'],
	['cell-flow-reversed','restore-declared-functional-cell-flow'],
	['cell-flow-invalid','repair-functional-cell-flow-contract'],
	['local-resonator-not-direct','construct-complete-local-resonator-cell'],
	['local-resonator-too-far','place-complete-local-resonator-cell'],
	['local-resonator-service-slack','compact-complete-resonator-and-owner-ground-corridor'],
	['local-resonator-label-tail','rebuild-common-resonator-name-row'],
	['local-support-name-tail','name-local-support-at-serviced-terminals'],
	['local-clamp-not-direct','construct-complete-local-catch-branch'],
	['local-clamp-too-far','place-complete-local-catch-branch'],
	['divider-junction-not-direct','construct-complete-local-divider-junction'],
	['local-divider-label-gap','join-local-divider-return-and-clear-bound-ground-glyph'],
 ['control-name-presentation-tail','reconstruct-output-cell-name-lanes-and-returns'],
 ['output-name-presentation-tail','reconstruct-output-cell-name-lanes-and-returns'],
 ['series-feed-rail-foldback','construct-static-series-feed-and-bypass-bank'],
	['power-flag-name-detached','attach-supply-name-to-measured-glyph'],
	['local-support-bridge-not-direct','direct-wire-complete-local-support-bridge'],
	['local-support-bridge-too-far','place-complete-local-support-bridge'],
	['label-annotation-gap','reflow-visible-annotations'],
	['pull-bias-wrong-side','reverse-complete-local-bias-branch'],
	['native-drc','resolve-native-drc-finding'],
	['missing-authoritative-netlist','reacquire-authoritative-netlist-before-repair'],
	['connector-footprint-live-source-unverified','replace-bound-footprint-from-verified-catalog-device'],
	['connector-footprint-binding-mismatch','restore-declared-footprint-binding'],
	['connector-topology-profile-missing','add-source-cited-connector-topology-review'],
	['connector-topology-review-open','complete-connector-topology-review'],
	['connector-topology-unexpected-short','separate-protocol-pins'],
	['connector-topology-same-net-mismatch','join-required-protocol-pins'],
	['connector-topology-via-mismatch','route-protocol-pins-through-declared-component'],
	['connector-topology-via-bypassed','remove-bypass-around-declared-component'],
	['connector-footprint-source-uuid-mismatch','replace-mismatched-footprint-source'],
	['connector-footprint-pads-missing','replace-empty-footprint'],
	['functional-component-missing','instantiate-declared-functional-component'],
	['functional-pin-expected-connected','connect-declared-functional-pin'],
	['functional-pin-expected-nc','restore-declared-functional-nc'],
	['functional-topology-same-net-mismatch','join-required-functional-endpoints'],
	['functional-topology-unexpected-short','separate-functional-endpoints'],
	['passive-electrical-profile-missing','complete-per-reference-electrical-review'],
	['passive-electrical-basis-incomplete','complete-per-reference-electrical-review'],
	['passive-electrical-not-approved','resolve-passive-electrical-review'],
	['passive-footprint-nonconform','sanitize-or-rebind-passive-footprint'],
	['passive-footprint-live-source-unverified','resolve-bound-passive-footprint-source'],
	['passive-footprint-library-mismatch','restore-declared-passive-footprint-library'],
]);

function targetOf(d) {
	const target = {};
	for (const key of ['id', 'component', 'designator', 'ref', 'pin', 'net', 'side', 'a', 'b', 'cell', 'peer', 'direction', 'footprintUuid', 'expect', 'got', 'module', 'row', 'axis', 'align', 'actual', 'expected', 'suggestedShift', 'text'])
		if (d?.[key] !== undefined && d[key] !== '') target[key] = d[key];
	for (const key of ['segment', 'terminalSegment', 'pinSegment', 'wireId', 'at', 'junction', 'path', 'terminals', 'railAt', 'textBox', 'bbox', 'peerBox', 'examples', 'pairs', 'refs', 'pins', 'railClass', 'signalPin', 'railPin', 'served', 'servedPins', 'servedAt', 'series', 'members', 'powerRoot', 'powerY', 'returnY', 'sharedSides', 'rowOffsetSpread', 'host', 'target', 'pathLength', 'turns']) if (d?.[key] !== undefined) target[key] = d[key];
	return target;
}

function deviationVector(queue) {
	return Object.fromEntries(queue.map(q => [q.token, q.magnitude]));
}

export function selectNextBatch(queue) {
	const executable = queue.filter(q => deterministicRecipe.has(q.token));
	if (!executable.length) return null;
	const priority = Math.min(...executable.map(q => q.priority));
	const selected = executable.filter(q => q.priority === priority);
	return {
		mode: 'deterministic-repair',
		priority,
		tokens: selected.map(q => q.token),
		recipes: [...new Set(selected.flatMap(q => q.deviations.length
			? q.deviations.map(d=>q.token==='T-NOTHRU-TEXT'&&/^pin:.*\.Pin Number$/.test(d.text)
        ? 'fit-visible-pin-numbers-to-row-pitch' : deviationRecipe.get(d.kind)||deterministicRecipe.get(q.token))
			: [deterministicRecipe.get(q.token)]))],
		targets: selected.flatMap(q => q.deviations.map(targetOf)).filter(x => Object.keys(x).length),
		writePath: 'wf commit for source edits; wf api only when the official API must instantiate a primitive',
		preconditions: ['complete token coverage', 'fresh native DRC', 'current document identity', 'persisted source snapshot'],
		acceptance: 'Persisted readback must remove this batch or strictly reduce the full deviation vector without a new higher-priority deviation.',
	};
}

export function deviationMagnitude(result) {
	return (result?.deviations || []).reduce((sum, d) => sum +
		(Number.isFinite(d?.n) && d.n >= 0 ? d.n : 1), 0);
}

function compactDeviation(d) {
	const out = { ...d };
	if (Array.isArray(out.examples)) out.examples = out.examples.slice(0, 8);
	return out;
}

export function actionableQueue(live) {
	const rows = [live?.tier1, ...(live?.tier2 || [])].filter(r => r && r.conform !== true);
	const drcRows=(live?.drc?.diagnosticRows||[])
		.filter(row=>row.scope!=='other-page')
		.map(row=>({
			kind:'native-drc', severity:row.severity, message:row.message,
			refs:row.currentRefs||row.designators||[],
			pins:row.currentDesignatorPins||row.designatorPins||[],
		}));
	return rows.map((r, index) => ({
		priority: severityOrder.get(r.token) ?? 6,
		token: r.token,
		magnitude: r.token==='T-DRC'&&drcRows.length?Math.max(deviationMagnitude(r),drcRows.length):deviationMagnitude(r),
		deviations: (r.token==='T-DRC'&&drcRows.length?drcRows:(r.deviations || [])).map(compactDeviation),
		detail: r.detail || {},
		order: index,
	})).sort((a, b) => a.priority - b.priority || a.order - b.order)
		.map(({ order, ...row }) => row);
}

function oneLine(d) {
	const fields = [];
	for (const key of ['kind', 'id', 'a', 'b', 'cell', 'peer', 'direction', 'designator', 'ref', 'footprintUuid', 'pin', 'net', 'side', 'gap', 'minGap', 'dist', 'module', 'row', 'axis', 'align', 'actual', 'expected', 'suggestedShift', 'railClass', 'signalPin', 'railPin'])
		if (d?.[key] !== undefined && d[key] !== '') fields.push(`${key}=${d[key]}`);
	for (const key of ['designatorSides','valueSides']) if(Array.isArray(d?.[key])) fields.push(`${key}=${d[key].join('|')}`);
	for (const key of ['refs','pins']) if(Array.isArray(d?.[key])&&d[key].length)
		fields.push(`${key}=${d[key].map(v=>v&&typeof v==='object'?JSON.stringify(v):String(v)).join('|')}`);
	if (d?.message) fields.push(`message=${d.message}`);
	if (Array.isArray(d?.segment)) fields.push(`segment=${d.segment.join(',')}`);
	if (Array.isArray(d?.at)) fields.push(`at=${d.at.join(',')}`);
	if (Array.isArray(d?.servedAt)) fields.push(`servedAt=${d.servedAt.join(',')}`);
	if (d?.series) fields.push(`series=${d.series}`);
	if(d?.bbox)fields.push(`bbox=${[d.bbox.minX,d.bbox.minY,d.bbox.maxX,d.bbox.maxY].join(',')}`);
	if (Array.isArray(d?.examples) && d.examples.length) fields.push(`examples=${d.examples.join(' ; ')}`);
	return fields.join(' ');
}

export function formatActionableQueue(live, { perToken = 8 } = {}) {
	const queue = actionableQueue(live);
	if (!queue.length) return ['修复队列: 0'];
	const lines = [`修复队列: ${queue.length} 类 / ${queue.reduce((n, q) => n + q.magnitude, 0)} 项`];
	for (const q of queue) {
		lines.push(` P${q.priority} ${q.token}: ${q.magnitude}`);
		for (const d of q.deviations.slice(0, perToken)) lines.push(`   ${oneLine(d) || JSON.stringify(d)}`);
	}
	return lines;
}

export function buildWorkflowContext({ document, sourceAudit, live, artifacts = {} }) {
	const queue = actionableQueue(live);
	const nextBatch = selectNextBatch(queue);
	const drcRows = live?.drc?.diagnosticRows || [];
	const currentDrcRows = drcRows.filter(row => row.scope === 'current-page' || row.scope === 'mixed-pages');
	const drcNeedsObjects = queue.some(q => q.token === 'T-DRC' &&
		q.deviations.every(d => !d.id && !d.pin && !d.designator && !d.at && !d.segment && !d.refs?.length && !d.pins?.length)) && !drcRows.length;
	return {
		schema: 'easyeda-harness-context/v2',
		schemaVersion: 2,
		capturedAt: live?.capturedAt || new Date().toISOString(),
		document,
		state: {
			sourcePass: sourceAudit?.sourcePass === true,
			drc: live?.drc ? { error: live.drc.error, warning: live.drc.warn, info: live.drc.info,
				verified: live.drc.evidence?.verified === true } : null,
			tokenCoverage: live?.coverage || null,
			deviationCount: live?.deviationCount ?? null,
			deterministicConform: live?.conform === true,
			commercialConform: live?.conform === true && live?.tier3?.length === 1 &&
				live.tier3[0].token === 'T-VISUAL' && live.tier3[0].conform === true,
			visualReview: live?.tier3?.find(r=>r.token==='T-VISUAL')?.conform === true ? 'pass' :
				live?.tier3?.find(r=>r.token==='T-VISUAL')?.conform === false ? 'failed' : 'required',
		},
		drcFindings: {
			rawRows: drcRows,
			currentPageRows: currentDrcRows,
			otherPageRows: drcRows.filter(row => row.scope === 'other-page'),
			unknownRows: drcRows.filter(row => row.scope === 'unknown'),
		},
		actionQueue: queue,
		visualFindings: live?.tier3?.find(r=>r.token==='T-VISUAL')?.deviations || [],
		deviationVector: deviationVector(queue),
		nextBatch,
		decisionQueue: currentDrcRows.map(row => ({
			kind: 'native-drc', severity: row.severity, message: row.message,
			targets: row.currentDesignatorPins?.length ? row.currentDesignatorPins : row.currentRefs,
		})),
		evidenceGaps: drcNeedsObjects ? [{ kind:'drc-object-attribution', action:'collect native DRC rows before attempting a DRC repair' }] : [],
		regionEvidence: live?.regionEvidence || null,
		artifacts,
			deterministicResponsibilities: [
			'source identity and persistence', 'authoritative netlist connectivity',
			'orthogonal wires and different-net contact', 'wire/object and visible-text intersections',
			'component, annotation and flag bounding-box overlap', 'label anchors, columns and endpoint attachment',
			'module/cell/body spacing and title-block keepout', 'connector mounting-pin grounding',
			'connector pin semantics, live bound-footprint source and profile coverage', 'differential-pair endpoints and constraints', 'passive adjacency and annotation completeness', 'fresh native DRC and token coverage',
		],
		decisionBoundary: 'Use AI judgment only for circuit intent, part selection and choosing among candidates that satisfy deterministic constraints.',
		repairContract: {
			order: 'Resolve lower priority numbers first; batch all findings in one functional cell.',
			candidateRule: 'Prevalidate against complete geometry and authoritative connectivity before a live write.',
			acceptanceRule: 'A repair batch is accepted only when persisted readback strictly reduces the deviation vector and introduces no new higher-priority finding.',
		},
		turnContract: {
			start: 'Read this context file before proposing or executing a change.',
			progress: 'Only a persisted batch with a better deviation vector counts as progress.',
			visual: 'Use coordinate and connectivity gates during convergence; capture one fresh canvas only after deterministic gates pass.',
		},
	};
}
