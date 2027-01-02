import {referenceWindowIssues} from './pcb_reference_window.mjs';
import {checkPadLegends} from "./pcb_pad_legend.mjs";
import {checkSensePairs,checkWidthClasses,checkReferenceCrossings,checkLengthGroups,checkRouteLimits,checkSignalKeepouts,outerTrackClearance,measureLocalRoutes} from './pcb_route_limits.mjs';
const MIL_PER_MM = 1 / 0.0254;

export const PCB_DEFAULTS = Object.freeze({
	gridMil: 10,
	generalClearanceMil: MIL_PER_MM,
	passiveArrayClearanceMil: 0.5 * MIL_PER_MM,
	boardEdgeMil: 0.3 * MIL_PER_MM,
	cornerRadiusMil: MIL_PER_MM,
	maxOuterMarginMil: 80,
	alignmentToleranceMil: 1,
	regionToleranceMil: 0.1,
});

const finite = value => typeof value==='number'&&Number.isFinite(value);
const boxValid = box => box && ['minX', 'minY', 'maxX', 'maxY'].every(key => finite(box[key]))
	&& box.minX <= box.maxX && box.minY <= box.maxY;
// Farthest point of a pad box from the rounded rectangle's inset core.
export function padOutlineClearance(board,pad){
 const b=board.bbox,r=board.cornerRadiusMil;
 const dx=Math.min(pad.minX-b.minX,b.maxX-pad.maxX);
 const dy=Math.min(pad.minY-b.minY,b.maxY-pad.maxY);
 if(!finite(r)||r<=0||dx>=r||dy>=r)return Math.min(dx,dy);
 return r-Math.hypot(r-dx,r-dy);
}
const pairKey = (a, b) => [String(a), String(b)].sort().join('|');
const center = box => ({ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 });
const contains = (outer, inner, pad = 0) => inner.minX >= outer.minX + pad && inner.maxX <= outer.maxX - pad
	&& inner.minY >= outer.minY + pad && inner.maxY <= outer.maxY - pad;
const overlap = (a, b, clearance = 0) => !(a.maxX + clearance <= b.minX || b.maxX + clearance <= a.minX
	|| a.maxY + clearance <= b.minY || b.maxY + clearance <= a.minY);

export function rectangleUnionArea(boxes) {
	const valid = (boxes || []).filter(boxValid);
	const xs = [...new Set(valid.flatMap(box => [box.minX, box.maxX]))].sort((a, b) => a - b);
	let area = 0;
	for (let i = 1; i < xs.length; i++) {
		const x0 = xs[i - 1], x1 = xs[i];
		if (x1 <= x0) continue;
		const spans = valid.filter(box => box.minX < x1 && box.maxX > x0)
			.map(box => [box.minY, box.maxY]).sort((a, b) => a[0] - b[0]);
		if (!spans.length) continue;
		let [start, end] = spans[0], height = 0;
		for (const [nextStart, nextEnd] of spans.slice(1)) {
			if (nextStart <= end) end = Math.max(end, nextEnd);
			else { height += end - start; [start, end] = [nextStart, nextEnd]; }
		}
		height += end - start;
		area += (x1 - x0) * height;
	}
	return area;
}

export function boxGap(a, b) {
	const dx = Math.max(a.minX - b.maxX, b.minX - a.maxX, 0);
	const dy = Math.max(a.minY - b.maxY, b.minY - a.maxY, 0);
	return Math.hypot(dx, dy);
}

export function boardFromOutlineSource(source) {
	if (!Array.isArray(source) || source[0] !== 'R' || source.length < 7) return null;
	const [, x, y, width, height, rotation, round] = source.map((value, index) => index ? Number(value) : value);
	if (![x, y, width, height, rotation, round].every(finite) || width <= 0 || height <= 0) return null;
	if (Math.abs(rotation % 360) > 1e-6) return { source, rotation, unsupported: 'rotated-rectangle' };
	return {
		source,
		rotation,
		cornerRadiusMil: round,
		widthMil: width,
		heightMil: height,
		bbox: { minX: x, minY: y - height, maxX: x + width, maxY: y },
	};
}

export function flattenPcbDrc(raw, out = []) {
	for (const row of raw || []) {
		if (Array.isArray(row?.list) && row.list.length) flattenPcbDrc(row.list, out);
		else if (row?.errorType) out.push(row);
	}
	return out;
}

function add(results, id, deviations, detail = {}) {
	results.push({ id, pass: deviations.length === 0, deviations, detail });
}

function policyIndex(policy) {
	const cells = policy.cells || [];
	const modules = policy.modules || [];
	const cellById = new Map(cells.map(cell => [cell.id, cell]));
	const moduleById = new Map(modules.map(module => [module.id, module]));
	const cellOfRef = new Map();
	for (const cell of cells) for (const ref of cell.members || []) {
		if (cellOfRef.has(ref)) throw new Error(`component assigned to multiple cells: ${ref}`);
		cellOfRef.set(ref, cell.id);
	}
	const passivePairs = new Set();
	for (const group of policy.passiveArrays || []) {
		const members = group.members || [];
		for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++)
			passivePairs.add(pairKey(members[i], members[j]));
	}
	return { cells, modules, cellById, moduleById, cellOfRef, passivePairs };
}

function checkCoverage(snapshot, policy, index, results) {
	const components = snapshot.components || [];
	const refs = components.map(component => component.ref || component.designator).filter(Boolean);
	const refSet = new Set(refs);
	const deviations = [];
	if (!components.length) deviations.push({ kind: 'missing-components' });
	if (refSet.size !== refs.length) deviations.push({ kind: 'duplicate-designator' });
	for (const component of components) {
		const ref = component.ref || component.designator;
		if (!ref || !boxValid(component.bbox) || !finite(component.x) || !finite(component.y)||!finite(component.rotation))
			deviations.push({ kind: 'incomplete-component-geometry', ref: ref || '?' });
		if(!Array.isArray(component.pads)||!component.pads.length)deviations.push({kind:'missing-real-pads',ref});
		else for(const pad of component.pads)if(!String(pad.number??'').trim()||!boxValid(pad.bbox)||!finite(pad.x)||!finite(pad.y))deviations.push({kind:'incomplete-pad-geometry',ref,pad:pad.number,bbox:pad.bbox});
	}
	if (components.length > 1 && (!index.modules.length || !index.cells.length))
		deviations.push({ kind: 'missing-module-or-cell-policy' });
	for (const ref of refs) if (!index.cellOfRef.has(ref)) deviations.push({ kind: 'unassigned-component', ref });
	for (const [ref, cell] of index.cellOfRef) if (!refSet.has(ref)) deviations.push({ kind: 'unknown-policy-member', ref, cell });
	for (const group of policy.passiveArrays || []) for (const ref of group.members || [])
		if (!refSet.has(ref)) deviations.push({ kind: 'unknown-passive-array-member', group: group.id, ref });
	add(results, 'PCB-COVERAGE', deviations, { components: components.length, assigned: index.cellOfRef.size });
}

function checkBoard(snapshot, policy, results) {
	const board = snapshot.board || {};
	const deviations = [];
	if(snapshot.outlineCoverage&&snapshot.outlineCoverage.complete!==true)deviations.push({kind:'incomplete-outline-coverage',...snapshot.outlineCoverage});
	if (!boxValid(board.bbox)) deviations.push({ kind: 'missing-board-bbox' });
	else {
		const { minX, minY, maxX, maxY } = board.bbox;
		const width = (maxX - minX) / MIL_PER_MM, height = (maxY - minY) / MIL_PER_MM;
		const { maxAreaMm2, minAspect, maxSideMm } = policy.boardLimits ?? {};
		// A fixed enclosure constrains each axis independently. Allow only
		// rounding at the editor's 0.0001 mil source precision on both edges.
		for (const [axis, actualMm] of [['width', width], ['height', height]]) {
			const key = axis + 'Mm';
			if (!Object.hasOwn(policy.boardLimits ?? {}, key)) continue;
			const expectedMm = policy.boardLimits[key];
			if (!finite(expectedMm) || expectedMm <= 0 || Math.abs(actualMm - expectedMm) > 0.0001 / MIL_PER_MM + 1e-9)
				deviations.push({kind: 'board-dimension', axis, expectedMm, actualMm, bbox: board.bbox});
		}
		const area = width * height, aspect = Math.max(width, height) / Math.min(width, height);
		if(maxSideMm!==undefined&&(!finite(maxSideMm)||maxSideMm<=0||Math.max(width,height)>maxSideMm+1e-6))
			deviations.push({kind:'board-size',width,height,maxSideMm});
		if (maxAreaMm2 !== undefined && (!finite(maxAreaMm2) || area > maxAreaMm2 + 0.001))
			deviations.push({ kind: 'board-area', width, height, area, maxAreaMm2 });
		if (minAspect !== undefined && (!finite(minAspect) || minAspect < 1 || !finite(aspect) || aspect + 1e-6 < minAspect))
			deviations.push({ kind: 'board-aspect', width, height, aspect, minAspect });
		for (const { ref, edge, maxGapMil } of policy.edgeProximity ?? []) {
			const box = snapshot.components?.find(c => (c.ref || c.designator) === ref)?.bbox;
			const gap = boxValid(box) ? new Map([
				['left', box.minX - minX], ['right', maxX - box.maxX],
				['top', maxY - box.maxY], ['bottom', box.minY - minY],
			]).get(edge) : undefined;
			if (!finite(gap) || !finite(maxGapMil) || gap < 0 || gap > maxGapMil + 0.001)
				deviations.push({ kind: 'edge-proximity', ref, edge, gap, maxGapMil, bbox: box });
		}
	}
	if (!finite(board.cornerRadiusMil)) deviations.push({ kind: 'missing-corner-radius' });
	else if (Math.abs(board.cornerRadiusMil - (policy.cornerRadiusMil ?? PCB_DEFAULTS.cornerRadiusMil)) > 1)
		deviations.push({ kind: 'corner-radius', actual: board.cornerRadiusMil, expected: policy.cornerRadiusMil ?? PCB_DEFAULTS.cornerRadiusMil });
	if (finite(board.rotation) && Math.abs(board.rotation % 360) > 1e-6) deviations.push({ kind: 'rotated-board', rotation: board.rotation });
	const edgeExceptions = new Set(policy.edgeMountExceptions || []);
	const boxes = [];
	for (const component of snapshot.components || []) {
		const ref = component.ref || component.designator;
		if (!boxValid(board.bbox) || !boxValid(component.bbox)) continue;
		boxes.push(component.bbox);
		if (!edgeExceptions.has(ref) && !contains(board.bbox, component.bbox, 0)) deviations.push({ kind: 'component-outside-board', ref });
		for(const p of component.pads||[]){
			if(!boxValid(p.bbox))deviations.push({kind:'pad-bbox-missing',ref,pad:p.number});
			else {
                const clearanceMil=padOutlineClearance(board,p.bbox);
                const requiredMil=policy.boardEdgeMil??PCB_DEFAULTS.boardEdgeMil;
                if(clearanceMil+1e-6<requiredMil)deviations.push({kind:'pad-edge-clearance',ref,pad:p.number,bbox:p.bbox,clearanceMil,requiredMil});
            }
		}
	}
	if (boxValid(board.bbox) && boxes.length) {
		const envelope = {
			minX: Math.min(...boxes.map(box => box.minX)), minY: Math.min(...boxes.map(box => box.minY)),
			maxX: Math.max(...boxes.map(box => box.maxX)), maxY: Math.max(...boxes.map(box => box.maxY)),
		};
		const margins = {
			left: envelope.minX - board.bbox.minX, right: board.bbox.maxX - envelope.maxX,
			top: board.bbox.maxY - envelope.maxY, bottom: envelope.minY - board.bbox.minY,
		};
		const maxMargin = policy.maxOuterMarginMil ?? PCB_DEFAULTS.maxOuterMarginMil;
		for (const [side, value] of Object.entries(margins)) if (value > maxMargin)
			deviations.push({ kind: 'excess-outer-margin', side, value: +value.toFixed(2), maxMargin });
		return add(results, 'PCB-BOARD', deviations, { bbox: board.bbox, margins });
	}
	add(results, 'PCB-BOARD', deviations, { bbox: board.bbox || null });
}

function checkDensity(snapshot, policy, results) {
	const board = snapshot.board?.bbox;
	const deviations = [];
	const target = Number(policy.density?.minComponentUtilization);
	const mechanicalReason = String(policy.density?.mechanicalConstraintReason || '').trim();
	if (!Number.isFinite(target) && !mechanicalReason) deviations.push({ kind: 'missing-density-declaration' });
	if (Number.isFinite(target) && (target <= 0 || target > 1)) deviations.push({ kind: 'invalid-density-target', target });
	let componentArea = null, boardArea = null, utilization = null;
	if (boxValid(board)) {
		boardArea = (board.maxX - board.minX) * (board.maxY - board.minY);
		componentArea = rectangleUnionArea((snapshot.components || []).map(component => component.bbox));
		utilization = boardArea > 0 ? componentArea / boardArea : null;
		if (Number.isFinite(target) && utilization + 1e-9 < target)
			deviations.push({ kind: 'component-utilization', actual: +utilization.toFixed(4), minimum: target });
	}
	add(results, 'PCB-DENSITY', deviations, {
		componentArea: componentArea == null ? null : +componentArea.toFixed(2),
		boardArea: boardArea == null ? null : +boardArea.toFixed(2),
		utilization: utilization == null ? null : +utilization.toFixed(4),
		target: Number.isFinite(target) ? target : null,
		mechanicalConstraintReason: mechanicalReason || null,
	});
}

function checkPlacement(snapshot, policy, index, results) {
	const components = (snapshot.components || []).filter(component => boxValid(component.bbox));
	const byRef = new Map(components.map(component => [component.ref || component.designator, component]));
	const deviations = [];
	const bottomExceptions = new Set(policy.bottomSideExceptions || []);
	const grid = policy.gridMil ?? PCB_DEFAULTS.gridMil;
	const tolerance = policy.gridToleranceMil ?? 1e-6;
	for (const component of components) {
		const ref = component.ref || component.designator;
		if (component.layer !== 1 && !bottomExceptions.has(ref)) deviations.push({ kind: 'unexpected-bottom-component', ref, layer: component.layer });
		if (![0, 90, 180, 270].some(rotation => Math.abs((((component.rotation - rotation) % 360) + 360) % 360) <= tolerance))
			deviations.push({ kind: 'non-orthogonal-rotation', ref, rotation: component.rotation });
		for (const [axis, value] of [['x', component.x], ['y', component.y]])
			if (Math.abs(value - Math.round(value / grid) * grid) > tolerance) deviations.push({ kind: 'off-grid-origin', ref, axis, value, grid });
	}
	for (let i = 0; i < components.length; i++) for (let j = i + 1; j < components.length; j++) {
		const a = components[i], b = components[j];
		if (a.layer !== b.layer) {
			// Only multilayer pads pierce the opposite face. The editor also
			// supplies inactive drill defaults on some single-layer lands.
			for (const [owner, other] of [[a,b],[b,a]]) for (const pad of owner.pads || []) {
				if (pad.layer !== 12 || !boxValid(pad.bbox) || !boxValid(other.bbox)) continue;
				const minimum = policy.generalClearanceMil ?? PCB_DEFAULTS.generalClearanceMil;
				const gap = boxGap(pad.bbox, other.bbox);
				if (gap + 1e-6 < minimum) deviations.push({ kind:'opposite-pad-clearance',
					ref:owner.ref || owner.designator, pad:pad.number, bbox:pad.bbox,
					other:other.ref || other.designator, gap:+gap.toFixed(3), minimum });
			}
			continue;
		}
		const aRef = a.ref || a.designator, bRef = b.ref || b.designator;
		const passive = index.passivePairs.has(pairKey(aRef, bRef));
		const minimum = passive ? (policy.passiveArrayClearanceMil ?? PCB_DEFAULTS.passiveArrayClearanceMil)
			: (policy.generalClearanceMil ?? PCB_DEFAULTS.generalClearanceMil);
		const gap = boxGap(a.bbox, b.bbox);
		if (gap + 1e-6 < minimum) deviations.push({ kind: 'component-clearance', a: aRef, b: bRef, gap: +gap.toFixed(3), minimum, exception: passive ? 'passive-array' : null });
	}
	for (const group of policy.passiveArrays || []) {
		const members = (group.members || []).map(ref => byRef.get(ref)).filter(Boolean);
		if (members.length !== (group.members || []).length) continue;
		if (members.length<2 || new Set(members).size!==members.length || !['x','y'].includes(group.axis)) {
			deviations.push({kind:'invalid-passive-array',group:group.id}); continue;
		}
		const rotations = new Set(members.map(component => ((component.rotation % 360) + 360) % 360));
		const cells = new Set((group.members || []).map(ref => index.cellOfRef.get(ref)));
		if (rotations.size !== 1) deviations.push({ kind: 'passive-array-rotation', group: group.id });
		if (cells.size !== 1 || cells.has(undefined)) deviations.push({ kind: 'passive-array-cell', group: group.id });
		if (group.axis === 'x' || group.axis === 'y') {
			const orthogonal = group.axis === 'x' ? 'y' : 'x';
			const values = members.map(component => component[orthogonal]);
			const spread = Math.max(...values) - Math.min(...values);
			if (spread > (group.toleranceMil ?? PCB_DEFAULTS.alignmentToleranceMil)) deviations.push({ kind: 'passive-array-axis', group: group.id, spread });
			if (group.maxGapMil !== undefined) {
				const maximum=group.maxGapMil;
				if (!finite(maximum)||maximum<PCB_DEFAULTS.passiveArrayClearanceMil) {
					deviations.push({kind:'invalid-passive-array-maximum',group:group.id,maximum}); continue;
				}
				members.sort((a,b)=>a[group.axis]-b[group.axis]);
				for (let i=1;i<members.length;i++) {
					const a=members[i-1], b=members[i], gap=boxGap(a.bbox,b.bbox);
					if (gap>maximum+1e-6) deviations.push({kind:'passive-array-too-loose',group:group.id,
						a:a.ref||a.designator,b:b.ref||b.designator,gap,maximum});
				}
			}
		}
	}
	add(results, 'PCB-PLACEMENT', deviations, { components: components.length, gridMil: grid, passiveArrays: (policy.passiveArrays || []).length });
}

function checkRegions(snapshot, policy, index, results) {
	const byRef = new Map((snapshot.components || []).map(component => [component.ref || component.designator, component]));
	const deviations = [];
	const tolerance = policy.regionToleranceMil ?? PCB_DEFAULTS.regionToleranceMil;
	for (const module of index.modules) if (!boxValid(module.box)) deviations.push({ kind: 'missing-module-box', module: module.id });
	for (const cell of index.cells) {
		if (!index.moduleById.has(cell.module)) deviations.push({ kind: 'unknown-cell-module', cell: cell.id, module: cell.module });
		if (!boxValid(cell.box)) deviations.push({ kind: 'missing-cell-box', cell: cell.id });
		const module = index.moduleById.get(cell.module);
		if (boxValid(cell.box) && boxValid(module?.box) && !contains(module.box, cell.box, -tolerance)) deviations.push({ kind: 'cell-outside-module', cell: cell.id, module: cell.module });
		for (const ref of cell.members || []) {
			const component = byRef.get(ref);
			if (component && boxValid(cell.box) && boxValid(component.bbox) && !contains(cell.box, component.bbox, -tolerance))
				deviations.push({ kind: 'component-outside-cell', ref, cell: cell.id });
		}
	}
	for (let i = 0; i < index.modules.length; i++) for (let j = i + 1; j < index.modules.length; j++) {
		const a = index.modules[i], b = index.modules[j];
		const faces=m=>new Set(index.cells.filter(c=>c.module===m.id).flatMap(c=>c.members.map(r=>byRef.get(r)?.layer)));
		const al=faces(a),bl=faces(b);
		if(al.size===1&&bl.size===1&&((al.has(1)&&bl.has(2))||(al.has(2)&&bl.has(1))))continue;
		if (boxValid(a.box) && boxValid(b.box) && overlap(a.box, b.box, 0)) deviations.push({ kind: 'module-box-overlap', a: a.id, b: b.id });
	}
	add(results, 'PCB-REGIONS', deviations, { modules: index.modules.length, cells: index.cells.length });
}

function checkAlignment(snapshot, policy, results) {
	const byRef = new Map((snapshot.components || []).map(component => [component.ref || component.designator, component]));
	const deviations = [];
	for (const group of policy.alignGroups || []) {
		const refs = group.members || [];
		const members = refs.map(ref => byRef.get(ref)).filter(Boolean);
		if (members.length !== refs.length) { deviations.push({ kind: 'alignment-member-missing', group: group.id, missing: refs.filter(ref => !byRef.has(ref)) }); continue; }
		if (refs.length < 2 || new Set(refs).size !== refs.length || !['x','y'].includes(group.axis)) {
			deviations.push({kind:'invalid-alignment-group',group:group.id,refs}); continue;
		}
		const axis = group.axis === 'x' ? 'x' : 'y';
		const points = members.map((c,i) => {
			const p = group.field === 'center' ? center(c.bbox) : c;
			return {ref:refs[i],x:p.x,y:p.y};
		});
		const tolerance = group.toleranceMil ?? PCB_DEFAULTS.alignmentToleranceMil;
		if (!Number.isFinite(tolerance) || tolerance < 0 || points.some(p=>![p.x,p.y].every(Number.isFinite))) {
			deviations.push({kind:'invalid-alignment-measurement',group:group.id,points}); continue;
		}
		const values = points.map(p=>p[axis]);
		const spread = Math.max(...values) - Math.min(...values);
		if (spread > tolerance) deviations.push({ kind: 'alignment-spread', group: group.id, axis, spread, tolerance, points });
		if (group.pitchMil !== undefined) {
			const along=axis==='x'?'y':'x';
			if (!Number.isFinite(group.pitchMil)||group.pitchMil<=0) {
				deviations.push({kind:'invalid-alignment-pitch',group:group.id}); continue;
			}
			for (let i=1;i<points.length;i++) {
				const a=points[i-1], b=points[i], actual=b[along]-a[along];
				if (Math.abs(actual-group.pitchMil)>tolerance)
					deviations.push({kind:'alignment-pitch',group:group.id,axis:along,a:a.ref,b:b.ref,expected:group.pitchMil,actual,tolerance});
			}
		}
	}
	for (const group of policy.repeatedGroups || []) {
		const instances = group.instances || [];
		if (instances.length < 2) { deviations.push({ kind: 'repeated-group-instances', group: group.id }); continue; }
		const roles = Object.keys(instances[0] || {});
		const base = instances[0];
		const tolerance = group.toleranceMil ?? PCB_DEFAULTS.alignmentToleranceMil;
		const anchorRole = group.anchorRole || roles[0];
		for (let i = 1; i < instances.length; i++) {
			const a0 = byRef.get(base[anchorRole]), ai = byRef.get(instances[i][anchorRole]);
			if (!a0 || !ai) { deviations.push({ kind: 'repeated-anchor-missing', group: group.id, instance: i }); continue; }
			for (const role of roles) {
				const c0 = byRef.get(base[role]), ci = byRef.get(instances[i][role]);
				if (!c0 || !ci) { deviations.push({ kind: 'repeated-role-missing', group: group.id, instance: i, role }); continue; }
				const dx0 = c0.x - a0.x, dy0 = c0.y - a0.y, dxi = ci.x - ai.x, dyi = ci.y - ai.y;
				if (Math.abs(dx0 - dxi) > tolerance || Math.abs(dy0 - dyi) > tolerance || Math.abs((((c0.rotation - ci.rotation) % 360) + 360) % 360) > tolerance)
					deviations.push({ kind: 'repeated-geometry', group: group.id, instance: i, role, expected: [dx0, dy0, c0.rotation], actual: [dxi, dyi, ci.rotation] });
			}
		}
	}
	add(results, 'PCB-ALIGNMENT', deviations, { alignGroups: (policy.alignGroups || []).length, repeatedGroups: (policy.repeatedGroups || []).length });
}

function checkConnectors(snapshot, policy, results) {
	const byRef = new Map((snapshot.components || []).map(component => [component.ref || component.designator, component]));
	const board = snapshot.board?.bbox;
	const deviations = [];
	if(!Array.isArray(policy.expectedConnectors))deviations.push({kind:'missing-connector-classification'});
	else for(const ref of policy.expectedConnectors)if((policy.connectors||[]).filter(c=>c.ref===ref).length!==1)deviations.push({kind:'connector-evidence-coverage',ref});
	const outward = { left: [-1, 0], right: [1, 0], top: [0, 1], bottom: [0, -1] };
	for (const connector of policy.connectors || []) {
		const component = byRef.get(connector.ref);
		if (!component) { deviations.push({ kind: 'connector-missing', ref: connector.ref }); continue; }
		const evidence=connector.directionEvidence;
		if(!evidence?.basis||evidence.footprintUuid!==component.footprint?.uuid||
			Math.abs((((component.rotation-(evidence.rotation??NaN))%360)+360)%360)>1e-6||!finite(evidence?.rotation))
			deviations.push({kind:'connector-direction-evidence',ref:connector.ref,actualRotation:component.rotation,actualFootprint:component.footprint?.uuid,evidence:evidence||null});
		const expected = outward[connector.edge];
		const vector = connector.matingVector;
		// Through-board normals are distinct from edge-facing openings.
		if (connector.edge === 'surface') {
			const z = component.layer === 1 ? 1 : component.layer === 2 ? -1 : 0;
			if (!z || evidence?.mount !== 'vertical' || !Array.isArray(vector) ||
				vector.length !== 3 || vector[0] !== 0 || vector[1] !== 0 || vector[2] !== z)
				deviations.push({kind:'connector-facing',ref:connector.ref,edge:connector.edge,matingVector:vector,layer:component.layer});
			continue;
		}
		if (!expected || !Array.isArray(vector) || vector.length!==2 || !vector.every(finite) || expected[0] * vector[0] + expected[1] * vector[1] < 0.99)
			deviations.push({ kind: 'connector-facing', ref: connector.ref, edge: connector.edge, matingVector: vector || null });
		if (boxValid(board) && boxValid(component.bbox)) {
			const distance = connector.edge === 'left' ? component.bbox.minX - board.minX
				: connector.edge === 'right' ? board.maxX - component.bbox.maxX
					: connector.edge === 'top' ? board.maxY - component.bbox.maxY : component.bbox.minY - board.minY;
			if (distance > (connector.maxBodyEdgeGapMil ?? 80)) deviations.push({ kind: 'connector-too-far-from-edge', ref: connector.ref, distance });
			if ('minProjectionMil' in connector && expected) {
				const [nx,ny]=expected;
				const edgeX=nx<0?board.minX:board.maxX,edgeY=ny<0?board.minY:board.maxY;
				const projection=nx*(component.x-edgeX)+ny*(component.y-edgeY)+evidence?.faceOffsetMil;
				if(!finite(evidence?.faceOffsetMil)||!finite(connector.minProjectionMil)||!finite(projection)||projection<connector.minProjectionMil)
					deviations.push({kind:'connector-face-projection',ref:connector.ref,projection,required:connector.minProjectionMil,at:[component.x,component.y]});
			}
		}
	}
	add(results, 'PCB-CONNECTORS', deviations, { connectors: (policy.connectors || []).length });
}

// Screen for solder wicking from nearby SMT lands on either face.
// Explicit heat-spreader holes must stay completely inside the declared pad.
export function viaLandGaps(snapshot,{minimumMil,thermal=[],mask}) {
 if(!Number.isFinite(minimumMil)||minimumMil<=0||!Array.isArray(snapshot.viaDrills))
  throw Error('Invalid drill-to-land review');
 if(mask!==undefined){
  if(!Number.isFinite(mask?.minimumMil)||mask.minimumMil<=0||!mask.expansionByPadMil)
   throw Error('Invalid drill-to-mask review');
  for(const c of snapshot.components)for(const p of c.pads){
   if(![1,2].includes(p.layer))continue;
   if(!p.id||!Object.hasOwn(mask.expansionByPadMil,p.id)||!Number.isFinite(mask.expansionByPadMil[p.id]))
    throw Error('Missing solder mask expansion for '+c.ref+'.'+p.number+' ('+p.id+')');
  }
 }
 const issues=[],approved=new Set(thermal);
 for(const v of snapshot.viaDrills){
  if(!v.id||![v.x,v.y,v.diameter].every(Number.isFinite)||v.diameter<=0)throw Error('Unmeasured drill '+v.id);
  for(const c of snapshot.components)for(const p of c.pads){
   if(![1,2].includes(p.layer))continue;
   const b=p.bbox,r=v.diameter/2,key=c.ref+'.'+p.number;
   if(!boxValid(b))throw Error('Unmeasured pad '+key);
   if(approved.has(key)&&v.x-r>=b.minX&&v.x+r<=b.maxX&&v.y-r>=b.minY&&v.y+r<=b.maxY)continue;
   const gapMil=Math.hypot(Math.max(0,b.minX-v.x,v.x-b.maxX),Math.max(0,b.minY-v.y,v.y-b.maxY))-r;
   // Use a conservative envelope for round or irregular openings. A negative
   // expansion cannot relax the independent drill-to-copper limit.
   const expansion=mask?Math.max(0,mask.expansionByPadMil[p.id]):0;
   const maskGapMil=Math.hypot(
    Math.max(0,b.minX-expansion-v.x,v.x-b.maxX-expansion),
    Math.max(0,b.minY-expansion-v.y,v.y-b.maxY-expansion))-r;
   const copperFail=gapMil+1e-6<minimumMil;
   if(copperFail||(mask&&maskGapMil+1e-6<mask.minimumMil))
    issues.push({kind:copperFail?'via-drill-near-smd':'via-drill-near-mask',id:v.id,at:[v.x,v.y],diameter:v.diameter,
     ref:c.ref,pad:p.number,layer:p.layer,bbox:b,gapMil,minimumMil,
     ...(mask?{padId:p.id,expansionMil:expansion,maskGapMil,minimumMaskGapMil:mask.minimumMil}:{})});
  }
 }
 return issues;
}

export function viaDrills(records) {
 return records.filter(r=>r.head.type==='VIA').map(({head,atom})=>{
  const {centerX:x,centerY:y,holeDiameter:diameter}=atom;
  if(!head.id||![x,y,diameter].every(Number.isFinite)||diameter<=0)throw Error('Incomplete drill geometry '+head.id);
  return {id:head.id,x,y,diameter,...(atom.netName!=null?{net:atom.netName}:{}),...(atom.viaDiameter!=null?{outer:atom.viaDiameter}:{})};
 });
}

function checkDesignators(snapshot, results, policy) {
	const components = snapshot.components || [];
	const byParent = new Map(components.map(component => [component.id, component]));
	const designators = (snapshot.designators || []).filter(item => item.visible !== false);
	const silkFace = label => label.layer === 3 ? 1 : label.layer === 4 ? 2 : 0;
	const board = snapshot.board?.bbox;
	const deviations = [];
	const omitted = new Set(policy.assemblyOnly || []);
	if(omitted.size !== (policy.assemblyOnly || []).length)
		deviations.push({kind:'duplicate-assembly-reference'});
	for(const ref of omitted){
		const parents=components.filter(c=>c.ref===ref);
		const labels=(snapshot.designators||[]).filter(a=>a.ref===ref);
		if(parents.length!==1||labels.length!==1||labels[0].parent!==parents[0].id||labels[0].visible!==false||
			labels[0].value!==ref||labels[0].layer!==parents[0].layer+2)
			deviations.push({kind:'assembly-label-mismatch',ref});
	}
	if (designators.length + omitted.size !== components.length) deviations.push({ kind: 'designator-coverage', expected: components.length-omitted.size, actual: designators.length });
	for (let i = 0; i < designators.length; i++) {
		const a = designators[i];
		if (!boxValid(a.bbox)) { deviations.push({ kind: 'designator-bbox-missing', ref: a.ref }); continue; }
		if (boxValid(board) && !contains(board, a.bbox)) deviations.push({ kind: 'designator-outside-board', ref: a.ref });
		const rotation = ((Number(a.rotation || 0) % 360) + 360) % 360;
		if (rotation !== 0 && rotation !== 180) deviations.push({ kind: 'designator-not-horizontal', ref: a.ref, rotation });
		for (let j = i + 1; j < designators.length; j++) if (
			(!silkFace(a) || !silkFace(designators[j]) || silkFace(a) === silkFace(designators[j])) &&
			boxValid(designators[j].bbox) && overlap(a.bbox, designators[j].bbox))
			deviations.push({ kind: 'designator-overlap', a: a.ref, b: designators[j].ref });
		for (const component of components) {
			if (silkFace(a) && [1,2].includes(component.layer) && component.layer !== silkFace(a)) {
				for (const pad of component.pads || []) if (pad.layer === 12 && boxValid(pad.bbox) && overlap(a.bbox, pad.bbox))
					deviations.push({kind:'designator-on-opposite-pad',ref:a.ref,component:component.ref,pad:pad.number,bbox:pad.bbox});
				continue;
			}
			if (boxValid(component.bbox) && overlap(a.bbox, component.bbox))
				deviations.push({ kind: 'designator-on-component', ref: a.ref, component: component.ref || component.designator });
		}
		for(const hole of snapshot.viaDrills||[]){
			const b=a.bbox;
			const gapMil=Math.hypot(Math.max(0,b.minX-hole.x,hole.x-b.maxX),Math.max(0,b.minY-hole.y,hole.y-b.maxY))-hole.diameter/2;
			if(gapMil<0)deviations.push({kind:'designator-over-via-drill',ref:a.ref,bbox:b,hole,gapMil});
		}
		if (!byParent.has(a.parent)) deviations.push({ kind: 'designator-parent-missing', ref: a.ref });
	}
	add(results, 'PCB-DESIGNATORS', deviations, { components: components.length, designators: designators.length });
}

export function openPadIndex(snapshot) {
	// Some releases emit one unrouted finding per pad instead of a pair.
	// Keep floating copper, free pads and unknown objects blocking in placement.
	const pads=new Map(),nets=new Map();
	for(const c of snapshot.components||[])for(const p of c.pads||[]){
		if(!p.id)continue;
		pads.set(p.id,pads.has(p.id)?null:p.net);
	}
	for(const [id,net] of pads){
		if(typeof net!=='string'||!net.trim())continue;
		if(!nets.has(net))nets.set(net,new Set());
		nets.get(net).add(id);
	}
	function openNet(f){
		const net=pads.get(f.obj1);
		if(f.errorType==='No Connection'&&f.ruleName==='Common'&&!f.obj2&&
			['TH Pad','SMD Pad'].includes(f.obj1Type)&&nets.get(net)?.size>1&&
			(!f.net||f.net===net))return net;
	}
	return {nets,openNet};
}

function checkDrc(snapshot, policy, results) {
	const findings = Array.isArray(snapshot.drc?.findings) ? snapshot.drc.findings : null;
	const deviations = [],unrouted=[];
	const {nets,openNet}=openPadIndex(snapshot);
	const tree=snapshot.drc?.planeTree,assigned=policy.planeTerminals;
	const certified=policy.stage==='placement'&&assigned?.net&&tree?.net===assigned.net&&
	 JSON.stringify(tree.planePadIds)===JSON.stringify(assigned.ids)&&policy.solidCopper?.length&&
	 checkSolidCopper(snapshot,policy.solidCopper).length===0;
	if(assigned&&policy.stage==='placement'&&(!snapshot.ratlines?.length||!certified))
	 deviations.push({kind:'unverified-plane-tree',net:assigned.net,reason:snapshot.drc.planeError});
	if(snapshot.drc?.verified!==true)deviations.push({kind:'unverified-native-drc'});
	if (!findings) deviations.push({ kind: 'missing-native-drc' });
	else for (const finding of findings) {
		if(certified&&finding.errorType==='No Connection'&&finding.ruleName==='Common'&&!finding.obj2&&
		   tree.copperEnds.includes(finding.obj1)&&['Via','Fill Region'].includes(finding.obj1Type)){
			unrouted.push({planeEndpoint:finding.obj1,net:tree.net});
			continue;
		}
		if (policy.stage === 'placement' && finding.errorType === 'Connection Error') continue;
		if(policy.stage==='placement'&&openNet(finding)){
			unrouted.push({pad:finding.obj1,net:openNet(finding)});
			continue;
		}
		if(policy.stage==='placement'&&finding.errorType==='No Connection'&&finding.ruleName==='Common'&&
			!finding.obj2&&finding.obj1Type==='Fill Region'&&policy.pendingFillIds?.includes(finding.obj1)){
			const region=snapshot.fills?.find(f=>f.id===finding.obj1);
			if(region&&nets.get(region.netName)?.size>1&&policy.solidCopper?.some(r=>r.net===region.netName&&
				r.layer===region.layerId&&JSON.stringify(region.path)===JSON.stringify([['R',r.x,r.y,r.width,r.height,0,r.radius]]))){
				unrouted.push({fill:finding.obj1,net:region.netName});
				continue;
			}
		}
		deviations.push({ kind: 'native-drc', errorType: finding.errorType, errorObjType: finding.errorObjType, obj1: finding.obj1, obj2: finding.obj2 });
	}
	add(results, 'PCB-NATIVE-DRC', deviations, { stage: policy.stage || 'routed', findings: findings?.length ?? null,
		...(unrouted.length?{unrouted}: {}) });
}

// Named positions from the original assembly. These checks are additive and
// never waive grid, clearance or native DRC findings on an inherited layout.
function checkPreservedPlacement(snapshot, expected, results) {
	const byRef = new Map((snapshot.components || []).map(c => [c.ref || c.designator, c]));
	const deviations = [];
	const poses = expected && typeof expected === 'object' && !Array.isArray(expected) ? Object.entries(expected) : [];
	if (!poses.length) deviations.push({ kind: 'empty-placement-baseline' });
	for (const [ref, pose] of poses) {
		const c = byRef.get(ref);
		const keys = ['x', 'y', 'rotation', 'layer'];
		if (!ref.trim() || !keys.every(k => finite(pose?.[k]))) {
			deviations.push({ kind: 'incomplete-placement-baseline', ref });
			continue;
		}
		if (!c) {
			deviations.push({ kind: 'preserved-component-missing', ref, expected: pose });
			continue;
		}
		const changed = keys.filter(k => {
			if (!finite(c[k])) return true;
			const d = Math.abs(c[k] - pose[k]) % 360;
			return k === 'rotation' ? Math.min(d, 360 - d) > 1e-6 : Math.abs(c[k] - pose[k]) > 1e-6;
		});
		if (changed.length) deviations.push({ kind: 'preserved-component-moved', ref, changed,
			expected: pose, actual: Object.fromEntries(keys.map(k => [k, c[k]])) });
	}
	add(results, 'PCB-PRESERVED-PLACEMENT', deviations, { checked: poses.length });
}

// Assembly access is independent of the electrical spacing between pads.
// Check projected component envelopes on both faces when a keepout spans the PCB.
export function assemblyAccess(components,rules){
 if(!Array.isArray(rules)||!rules.length)throw Error('Missing assembly access constraints');
 const issues=[];
 for(const {ref,clearanceMil,oppositeMil} of rules){
  const owners=components.filter(c=>c.ref===ref),a=owners[0];
  if(owners.length!==1||!a.bbox||!Number.isFinite(clearanceMil)||clearanceMil<=0||
    (oppositeMil!=null&&(!Number.isFinite(oppositeMil)||oppositeMil<=0))){
   issues.push({kind:'invalid-assembly-access',ref});continue;
  }
  for(const b of components){
   if(a===b)continue;
   const minimum=a.layer===b.layer?clearanceMil:oppositeMil;
   if(minimum==null)continue;
   const x=a.bbox,y=b.bbox;
   const gap=y?Math.hypot(Math.max(0,x.minX-y.maxX,y.minX-x.maxX),Math.max(0,x.minY-y.maxY,y.minY-x.maxY)):NaN;
   if(!Number.isFinite(gap)||gap<minimum)issues.push({kind:'assembly-access',ref,other:b.ref,layer:b.layer,
    minimum,gap,boxes:[x,y]});
  }
 }
 return issues;
}
export function judgePcbPlacement(snapshot, policy = {}, {predictReferenceBoundary=false}={}) {
	const results = [];
	let index;
	try { index = policyIndex(policy); }
	catch (error) {
		add(results, 'PCB-POLICY', [{ kind: 'invalid-policy', message: error.message }]);
		return { pass: false, deterministicPass: false, results, deviationCount: 1 };
	}
	checkCoverage(snapshot, policy, index, results);
	if ('preservedPositions' in policy) checkPreservedPlacement(snapshot, policy.preservedPositions, results);
	checkBoard(snapshot, policy, results);
	if(policy.assemblyAccess)add(results,'PCB-ASSEMBLY-ACCESS',assemblyAccess(snapshot.components,policy.assemblyAccess));
	if(policy.completedNets){
	 const missing=policy.completedNets.filter(net=>!snapshot.routeLines?.some(t=>t.net===net));
	 add(results,'PCB-NET-TRACES',missing.map(net=>({kind:'missing-net-traces',net})),{nets:policy.completedNets.length});
	}
	if(policy.solidCopper){
	 const issues=checkSolidCopper(snapshot,policy.solidCopper);
	 add(results,'PCB-SOLID-COPPER',issues,{regions:policy.solidCopper.length});
	}
	if(policy.mountingSeats!==undefined){
	 const {issues,measurements}=checkMountingSeats(snapshot,policy.mountingSeats,policy.requireMountingHoles);
	 add(results,'PCB-MOUNTING',issues,{measurements});
	}
	checkDensity(snapshot, policy, results);
	checkPlacement(snapshot, policy, index, results);
	checkRegions(snapshot, policy, index, results);
	checkAlignment(snapshot, policy, results);
	checkConnectors(snapshot, policy, results);
	if (policy.noModels !== undefined) {
		const issues=[];
		if (!Array.isArray(policy.noModels) || !policy.noModels.length || new Set(policy.noModels).size !== policy.noModels.length)
			issues.push({kind:'invalid-model-exclusions'});
		else for (const ref of policy.noModels) {
			const c=snapshot.components.find(o=>o.ref===ref);
			if (!c || c.model?.uuid) issues.push({kind:'unexpected-model',ref,actual:c?.model?.uuid,bbox:c?.bbox});
		}
		add(results,'PCB-NO-MODELS',issues);
	}
	if(policy.models){
		const missing=[];
		for(const [ref,uuid] of Object.entries(policy.models)){
			const c=snapshot.components.find(c=>c.ref===ref);
			if(!uuid||![uuid,uuid+'|'+c?.model?.libraryUuid].includes(c?.model?.uuid))missing.push({kind:'model-binding',ref,expected:uuid,actual:c?.model?.uuid??null});
			else if(policy.modelTransforms?.[ref]&&policy.modelTransforms[ref]!==c.modelTransform)missing.push({kind:'model-transform',ref,expected:policy.modelTransforms[ref],actual:c.modelTransform});
		}
		add(results,'PCB-MODELS',missing,{required:Object.keys(policy.models).length});
	}
	checkDesignators(snapshot, results, policy);
 if(policy.roundedRoutes?.length)add(results,'PCB-ROUNDED-ROUTES',checkRoundedRoutes(snapshot.routeLines||[],policy.roundedRoutes),{groups:policy.roundedRoutes.length});
 if(policy.pairClearances!==undefined){
  const {issues,measurements}=measurePairClearances(snapshot.routeLines||[],policy.pairClearances);
  add(results,'PCB-PAIR-CLEARANCE',issues,{measurements});
 }
	if(policy.lengthGroups?.length)add(results,'PCB-LENGTH-GROUPS',checkLengthGroups(snapshot.routeLines||[],policy.lengthGroups),{groups:policy.lengthGroups.length});
	if(policy.sensePairs!==undefined)add(results,'PCB-SENSE-PAIRS',checkSensePairs(snapshot,policy.sensePairs),{pairs:policy.sensePairs.length});
	if(policy.routeLimits?.length)add(results,'PCB-ROUTE-LIMITS',checkRouteLimits(snapshot.routeLines||[],policy.routeLimits),{routes:policy.routeLimits.length});
 if(policy.padLegends!==undefined)add(results,"PCB-PAD-LEGENDS",checkPadLegends(snapshot,policy.padLegends,policy.viaLandGap?.mask?.expansionByPadMil,policy.bareTerminals).issues,{markings:policy.padLegends.length});
 if(policy.localRoutes!==undefined){
  const {issues,measurements}=measureLocalRoutes(snapshot,policy.localRoutes);
  add(results,'PCB-LOCAL-ROUTES',issues,{measurements});
 }
 if(policy.outerTrackGapMil!==undefined)add(results,'PCB-OUTER-GAP',outerTrackClearance(snapshot.routeLines,policy.outerTrackGapMil));
 if(policy.viaLandGap!==undefined)add(results,'PCB-VIA-LAND',viaLandGaps(snapshot,policy.viaLandGap));
	if(policy.signalKeepouts?.length)add(results,'PCB-SIGNAL-KEEPOUT',checkSignalKeepouts(snapshot,policy.signalKeepouts),{bodies:policy.signalKeepouts.length});
	if(policy.referenceWindow)add(results,'PCB-REFERENCE-WINDOW',referenceWindowIssues(snapshot,policy.referenceWindow,predictReferenceBoundary));
 if(policy.referenceCrossings!==undefined)add(results,"PCB-REFERENCE-CROSSINGS",checkReferenceCrossings(snapshot.routeLines||[],policy.referenceCrossings),{});
	if(policy.widthClasses!==undefined)add(results,"PCB-WIDTH-CLASSES",checkWidthClasses(snapshot.routeLines||[],policy.widthClasses),{});
	checkDrc(snapshot, policy, results);
	const byRef=new Map((snapshot.components||[]).map(c=>[c.ref||c.designator,c]));
	for(const result of results)for(const d of result.deviations){
		const refs=[...new Set([d.ref,d.a,d.b,d.component].filter(ref=>byRef.has(ref)))];
		if(refs.length)d.objects=refs.map(ref=>{const c=byRef.get(ref);return {ref,id:c.id,at:[c.x,c.y],bbox:c.bbox};});
	}
	const deviationCount = results.reduce((sum, result) => sum + result.deviations.length, 0);
	return {
		// A declarative policy cannot attest that a human/agent inspected fresh
		// images. Acceptance belongs to the source-bound wf review transaction.
		pass: false,
		deterministicPass: deviationCount === 0,
		visualReview: { status: 'required' },
		deviationCount,
		results,
	};
}
import {checkRoundedRoutes,measurePairClearances} from './pcb_arcs.mjs';
import {checkMountingSeats} from './pcb_mounting.mjs';
import {checkSolidCopper} from './pcb_solid.mjs';
