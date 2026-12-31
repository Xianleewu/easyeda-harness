import { readFileSync } from 'node:fs';
import {
	analyzeFootprintSource,
	editableFootprintDocumentSource,
	parseEasyEdaRecords,
	sanitizePassiveFootprintSource,
} from './passive_footprint_audit.mjs';

function stablePrimitiveSource(source) {
	const records = parseEasyEdaRecords(source).map(record => ({ head: { ...record.head }, atom: { ...record.atom } }));
	for (const record of records) {
		if (record?.head?.type !== 'PAD') continue;
		const atom = record.atom;
		const angle = (Number(atom.padAngle) || 0) % 180;
		const normalized = (angle + 180) % 180;
		if (Math.min(Math.abs(normalized), Math.abs(normalized - 90), Math.abs(normalized - 180)) > 1e-9)
			throw new Error('Passive footprint primitive repair requires axis-aligned pads');
		if (Math.abs(normalized - 90) <= 1e-9) {
			const width = atom.defaultPad?.width;
			atom.defaultPad = { ...atom.defaultPad, width: atom.defaultPad?.height, height: width };
		}
		atom.padAngle = 0;
		atom.relativeAngle = null;
		atom.padOffsetX = 0;
		atom.padOffsetY = 0;
	}
	return records.map(record => `${JSON.stringify(record.head)}||${JSON.stringify(record.atom)}|`).join('\n') + '\n';
}

function padSpecs(source) {
	return parseEasyEdaRecords(source).filter(record => record?.head?.type === 'PAD').map(record => {
		const atom = record.atom;
		if (atom?.hole != null || Number(atom?.layerId) !== 1 || atom?.defaultPad?.padType !== 'RECT')
			throw new Error('Primitive passive repair supports only rectangular top-layer SMD pads');
		return {
			padNumber: String(atom.num ?? atom.pinNumber ?? ''),
			x: Number(atom.centerX), y: Number(atom.centerY), rotation: Number(atom.padAngle) || 0,
			width: Number(atom.defaultPad.width), height: Number(atom.defaultPad.height), round: Number(atom.defaultPad.radius) || 0,
		};
	});
}

function repairCode(target) {
	const uuid = JSON.stringify(target.uuid), libraryUuid = JSON.stringify(target.libraryUuid), specs = JSON.stringify(target.specs);
	return `const footprintUuid=${uuid},libraryUuid=${libraryUuid},specs=${specs};
		let tab='',created=[];
		const close=async()=>{if(tab){await eda.dmt_EditorControl.closeDocument(tab).catch(()=>false);tab='';}await eda.dmt_EditorControl.activateDocument(originalTab).catch(()=>false);};
		try{
			const opened=await eda.lib_Footprint.openInEditor(footprintUuid,libraryUuid);tab=typeof opened==='string'?opened:(opened?.tabId||'');if(!tab)throw Error('footprint editor did not return a tab id');await new Promise(r=>setTimeout(r,900));
			const existing=await eda.pcb_PrimitivePad.getAllPrimitiveId();if((existing||[]).length)throw Error('primitive pad repair requires an empty pad population');
			for(const spec of specs){
				const pad=await eda.pcb_PrimitivePad.create(1,spec.padNumber,spec.x,spec.y,spec.rotation,['RECT',spec.width,spec.height,spec.round],'',null,0,0,0,true,0,undefined,null,null,false);
				if(!pad?.primitiveId)throw Error('pad primitive creation failed');created.push(pad.primitiveId);
			}
			if(created.length!==specs.length)throw Error('pad primitive creation count mismatch');
			if(await eda.pcb_Document.save()!==true)throw Error('footprint primitive save failed');await new Promise(r=>setTimeout(r,700));
			const afterSource=await eda.sys_FileManager.getDocumentSource();await close();
			return{uuid:footprintUuid,libraryUuid,repaired:true,createdIds:created,afterSource};
		}catch(error){if(created.length){await eda.pcb_PrimitivePad.delete(created).catch(()=>false);await eda.pcb_Document.save().catch(()=>false);}await close();throw error;}`;
}

function rollbackCode(result) {
	return `const footprintUuid=${JSON.stringify(result.uuid)},libraryUuid=${JSON.stringify(result.libraryUuid)},ids=${JSON.stringify(result.createdIds)};
		const originalTab=(await eda.dmt_SelectControl.getCurrentDocumentInfo()).tabId;let tab='';
		try{const opened=await eda.lib_Footprint.openInEditor(footprintUuid,libraryUuid);tab=typeof opened==='string'?opened:(opened?.tabId||'');if(!tab)throw Error('rollback footprint editor did not return a tab id');await new Promise(r=>setTimeout(r,900));
			if(await eda.pcb_PrimitivePad.delete(ids)!==true)throw Error('created pad rollback failed');if(await eda.pcb_Document.save()!==true)throw Error('footprint rollback save failed');return{uuid:footprintUuid,restored:true};
		}finally{if(tab)await eda.dmt_EditorControl.closeDocument(tab).catch(()=>false);await eda.dmt_EditorControl.activateDocument(originalTab).catch(()=>false);}`;
}

export function createPassiveFootprintPadRepairPlan({ target, note = 'restore missing passive footprint pads' } = {}) {
	const uuid = String(target?.uuid || ''), libraryUuid = String(target?.libraryUuid || '');
	if (!uuid || !libraryUuid) throw new Error('Passive footprint pad repair requires uuid and libraryUuid');
	const rawSource = target.source ?? readFileSync(target.sourceFile, 'utf8');
	const editable = editableFootprintDocumentSource(rawSource, { uuid });
	const sanitized = sanitizePassiveFootprintSource(editable, { uuid, policy: target.policy || {} });
	const predictedSource = stablePrimitiveSource(sanitized.source);
	const specs = padSpecs(predictedSource);
	if (specs.length !== 2 || specs.some(spec => !spec.padNumber || !Number.isFinite(spec.x) || !Number.isFinite(spec.y) || !Number.isFinite(spec.width) || !Number.isFinite(spec.height)))
		throw new Error('Passive footprint primitive repair needs exactly two complete pads');
	const audit = analyzeFootprintSource(predictedSource, target.policy || {});
	if (!audit.conform) throw new Error(`Passive footprint primitive repair prediction fails: ${JSON.stringify(audit.deviations)}`);
	const prepared = { uuid, libraryUuid, specs, predictedSource, policy: target.policy || {} };
	const validate = result => {
		const persisted = analyzeFootprintSource(result?.afterSource, prepared.policy);
		const errors = [];
		if (!result?.repaired || result?.uuid !== uuid) errors.push(`footprint ${uuid} primitive repair result is missing`);
		if (!persisted.conform) errors.push(`footprint ${uuid} remains nonconform: ${JSON.stringify(persisted.deviations)}`);
		if ((result?.createdIds || []).length !== 2) errors.push(`footprint ${uuid} did not create exactly two pads`);
		return { pass: errors.length === 0, errors, expected: 1, uuid };
	};
	return {
		stage: { name: 'restore-passive-footprint-pads' }, note,
		apiBatches: [{ name: `restore-pads-${uuid}`, code: repairCode(prepared) }],
		validateBatch(_source, value) { return validate(value); },
		validateStaged(_source, result) { return validate(result); },
		transformStaged() { return { drop: new Set(), edit: new Map(), add: [], note }; },
		simulateStaged({ baselineSource, baselineReport }) {
			const footprintEvidence = (baselineReport?.footprintEvidence || []).map(item => String(item?.footprintUuid || '') === uuid
				? { ...item, verified: true, error: '', sourceText: predictedSource } : item);
			return { source: baselineSource, apiResult: { uuid, libraryUuid, repaired: true, createdIds: ['pad-1', 'pad-2'], afterSource: predictedSource },
				baselineReport: { ...baselineReport, footprintEvidence } };
		},
		rollbackApiBatches(batchResults) {
			const result = batchResults.find(item => item?.value?.repaired)?.value;
			return result?.createdIds?.length ? [{ name: `remove-restored-pads-${uuid}`, code: rollbackCode(result) }] : undefined;
		},
	};
}

function silkDeleteCode(target) {
	return `const footprintUuid=${JSON.stringify(target.uuid)},libraryUuid=${JSON.stringify(target.libraryUuid)},groups=${JSON.stringify(target.groups)};
		let tab='';const close=async()=>{if(tab){await eda.dmt_EditorControl.closeDocument(tab).catch(()=>false);tab='';}await eda.dmt_EditorControl.activateDocument(originalTab).catch(()=>false);};
		try{const opened=await eda.lib_Footprint.openInEditor(footprintUuid,libraryUuid);tab=typeof opened==='string'?opened:(opened?.tabId||'');if(!tab)throw Error('footprint editor did not return a tab id');await new Promise(r=>setTimeout(r,900));
			const beforeSource=await eda.sys_FileManager.getDocumentSource();
			const apis={POLY:eda.pcb_PrimitivePolyline,LINE:eda.pcb_PrimitiveLine,FILL:eda.pcb_PrimitiveFill};
			for(const group of groups){const api=apis[group.type];if(!api||await api.delete(group.ids)!==true)throw Error('top-silk primitive delete failed for '+group.type);}
			if(await eda.pcb_Document.save()!==true)throw Error('footprint silk save failed');await new Promise(r=>setTimeout(r,700));
			const afterSource=await eda.sys_FileManager.getDocumentSource();await close();
			return{uuid:footprintUuid,libraryUuid,repaired:true,beforeSource,afterSource,deleted:groups.flatMap(group=>group.ids)};
		}catch(error){await close();throw error;}`;
}

function sourceRollbackCode(result) {
	return `const footprintUuid=${JSON.stringify(result.uuid)},libraryUuid=${JSON.stringify(result.libraryUuid)},source=${JSON.stringify(result.beforeSource)};
		const originalTab=(await eda.dmt_SelectControl.getCurrentDocumentInfo()).tabId;let tab='';
		try{const opened=await eda.lib_Footprint.openInEditor(footprintUuid,libraryUuid);tab=typeof opened==='string'?opened:(opened?.tabId||'');if(!tab)throw Error('rollback footprint editor did not return a tab id');await new Promise(r=>setTimeout(r,900));
			if(await eda.sys_FileManager.setDocumentSource(source)!==true)throw Error('footprint silk rollback source failed');if(await eda.pcb_Document.save()!==true)throw Error('footprint silk rollback save failed');return{uuid:footprintUuid,restored:true};
		}finally{if(tab)await eda.dmt_EditorControl.closeDocument(tab).catch(()=>false);await eda.dmt_EditorControl.activateDocument(originalTab).catch(()=>false);}`;
}

export function createPassiveFootprintSilkRepairPlan({ target, note = 'remove outer passive footprint top silk' } = {}) {
	const uuid = String(target?.uuid || ''), libraryUuid = String(target?.libraryUuid || '');
	if (!uuid || !libraryUuid) throw new Error('Passive footprint silk repair requires uuid and libraryUuid');
	const rawSource = target.source ?? readFileSync(target.sourceFile, 'utf8');
	const editable = editableFootprintDocumentSource(rawSource, { uuid });
	const sanitized = sanitizePassiveFootprintSource(editable, { uuid, policy: target.policy || {} });
	const records = parseEasyEdaRecords(editable);
	const outer = new Set(sanitized.before.deviations.filter(item => item.kind === 'outer-top-silkscreen').map(item => item.index));
	let silkIndex = 0;
	const removed = records.filter(record => {
		const isSilk = record?.atom?.layerId === 3 && ['POLY', 'LINE', 'FILL'].includes(record?.head?.type);
		if (!isSilk) return false;
		return outer.has(silkIndex++);
	});
	if (!removed.length || removed.some(record => !String(record?.head?.id || '')))
		throw new Error('Passive footprint silk repair needs addressable outer top-silk primitives');
	const groups = [...new Set(removed.map(record => record.head.type))].map(type => ({
		type, ids: removed.filter(record => record.head.type === type).map(record => String(record.head.id)),
	}));
	const expectedAudit = analyzeFootprintSource(sanitized.source, target.policy || {});
	if (!expectedAudit.conform) throw new Error(`Passive footprint silk repair prediction fails: ${JSON.stringify(expectedAudit.deviations)}`);
	const prepared = { uuid, libraryUuid, groups, predictedSource: sanitized.source, policy: target.policy || {},
		padCount: expectedAudit.detail.pads, copperBox: expectedAudit.detail.copperBox,
		maxTransientCopperDriftMil: target.maxTransientCopperDriftMil ?? 5 };
	const validate = result => {
		const persisted = analyzeFootprintSource(result?.afterSource, prepared.policy), errors = [];
		if (!result?.repaired || result?.uuid !== uuid) errors.push(`footprint ${uuid} silk repair result is missing`);
		if (!persisted.conform) errors.push(`footprint ${uuid} remains nonconform: ${JSON.stringify(persisted.deviations)}`);
		const spans = box => box ? [box.maxX - box.minX, box.maxY - box.minY] : [];
		const expectedSpans = spans(prepared.copperBox), actualSpans = spans(persisted.detail.copperBox);
		if (persisted.detail.pads !== prepared.padCount || actualSpans.length !== 2 ||
			actualSpans.some((span, index) => Math.abs(span - expectedSpans[index]) > prepared.maxTransientCopperDriftMil))
			errors.push(`footprint ${uuid} pad geometry changed beyond the transient ${prepared.maxTransientCopperDriftMil} mil allowance during silk repair`);
		if ((result?.deleted || []).length !== removed.length) errors.push(`footprint ${uuid} deleted primitive count mismatch`);
		return { pass: errors.length === 0, errors, expected: removed.length, uuid };
	};
	return {
		stage: { name: 'sanitize-passive-footprint-silk' }, note,
		apiBatches: [{ name: `remove-outer-silk-${uuid}`, code: silkDeleteCode(prepared) }],
		validateBatch(_source, value) { return validate(value); },
		validateStaged(_source, result) { return validate(result); },
		transformStaged() { return { drop: new Set(), edit: new Map(), add: [], note }; },
		simulateStaged({ baselineSource, baselineReport }) {
			const footprintEvidence = (baselineReport?.footprintEvidence || []).map(item => String(item?.footprintUuid || '') === uuid
				? { ...item, verified: true, error: '', sourceText: prepared.predictedSource } : item);
			return { source: baselineSource, apiResult: { uuid, libraryUuid, repaired: true, beforeSource: editable,
				afterSource: prepared.predictedSource, deleted: removed.map(record => record.head.id) },
				baselineReport: { ...baselineReport, footprintEvidence } };
		},
		rollbackApiBatches(batchResults) {
			const result = batchResults.find(item => item?.value?.repaired)?.value;
			return result?.beforeSource ? [{ name: `restore-silk-${uuid}`, code: sourceRollbackCode(result) }] : undefined;
		},
	};
}
