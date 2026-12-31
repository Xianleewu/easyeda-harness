import { readFileSync } from 'node:fs';
import {
	analyzeFootprintSource,
	editableFootprintDocumentSource,
	parseEasyEdaRecords,
	sanitizePassiveFootprintSource,
} from './passive_footprint_audit.mjs';

const GEOMETRY_TYPES = new Set(['PAD', 'VIA', 'LINE', 'POLY', 'FILL', 'ARC', 'CIRCLE', 'RECT', 'REGION', 'STRING']);

function padSignature(source) {
	return parseEasyEdaRecords(source)
		.filter(record => record?.head?.type === 'PAD')
		.map(record => record.atom)
		.map(atom => {
			const angle = (Number(atom.padAngle) || 0) % 180;
			const quarterTurn = Math.abs(angle) > 45 && Math.abs(angle) < 135;
			return {
				pinNumber: String(atom.pinNumber ?? atom.num ?? atom.number ?? atom.name ?? ''),
				centerX: Number(atom.centerX), centerY: Number(atom.centerY),
				layerId: Number(atom.layerId), hole: atom.hole ?? null,
				padType: atom.defaultPad?.padType ?? atom.padType ?? null,
				width: Number(quarterTurn ? atom.defaultPad?.height : atom.defaultPad?.width),
				height: Number(quarterTurn ? atom.defaultPad?.width : atom.defaultPad?.height),
			};
		})
		.sort((a, b) => a.pinNumber.localeCompare(b.pinNumber));
}

function preparePadGeometryForUpdate(source) {
	const records = parseEasyEdaRecords(source).map(record => ({ head: { ...record.head }, atom: { ...record.atom } }));
	for (const record of records) {
		if (record?.head?.type !== 'PAD') continue;
		const atom = record.atom;
		const angle = (Number(atom.padAngle) || 0) % 180;
		const normalized = (angle + 180) % 180;
		if (Math.min(Math.abs(normalized), Math.abs(normalized - 90), Math.abs(normalized - 180)) > 1e-9)
			throw new Error('Passive footprint update requires axis-aligned pads');
		if (Math.abs(Number(atom.padOffsetX) || 0) > 0.5 || Math.abs(Number(atom.padOffsetY) || 0) > 0.5)
			throw new Error('Passive footprint has a material pad offset that cannot be normalized safely');
	}
	const serialize = rows => rows.map(record => `${JSON.stringify(record.head)}||${JSON.stringify(record.atom)}|`).join('\n') + '\n';
	const transportSource = serialize(records);
	const predicted = records.map(record => ({ head: { ...record.head }, atom: { ...record.atom,
		...(record?.head?.type === 'PAD' ? { padAngle: 0, relativeAngle: null, padOffsetX: 0, padOffsetY: 0 } : {}) } }));
	return { transportSource, predictedSource: serialize(predicted) };
}

function assertSafeImporterNormalization(beforeSource, predictedSource, { maxAxisSwapMil = 5 } = {}) {
	const before = padSignature(beforeSource), predicted = padSignature(predictedSource);
	if (before.length !== predicted.length) throw new Error('Passive footprint importer prediction changed pad count');
	for (let index = 0; index < before.length; index++) {
		const a = before[index], b = predicted[index];
		for (const key of ['pinNumber', 'centerX', 'centerY', 'layerId', 'hole', 'padType'])
			if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) throw new Error(`Passive footprint importer prediction changed pad ${a.pinNumber || index} ${key}`);
		const aDims = [a.width, a.height].sort((x, y) => x - y), bDims = [b.width, b.height].sort((x, y) => x - y);
		if (JSON.stringify(aDims) !== JSON.stringify(bDims)) throw new Error(`Passive footprint importer prediction changed pad ${a.pinNumber || index} dimensions`);
		if ((a.width !== b.width || a.height !== b.height) && Math.abs(a.width - a.height) > maxAxisSwapMil)
			throw new Error(`Passive footprint pad ${a.pinNumber || index} axis normalization exceeds ${maxAxisSwapMil} mil`);
	}
}

function validatePersistedFootprint(source, target) {
	const audit = analyzeFootprintSource(source, target.policy);
	const errors = [];
	if (!audit.conform) errors.push(`footprint ${target.uuid} remains nonconform: ${JSON.stringify(audit.deviations)}`);
	if (JSON.stringify(padSignature(source)) !== JSON.stringify(target.padSignature))
		errors.push(`footprint ${target.uuid} pad geometry changed`);
	return { pass: errors.length === 0, errors, audit };
}

function drawingTransplantFunction() {
	return `function transplant(templateSource,donorSource,uuid){
		const parse=source=>String(source||'').split('\\n').flatMap(raw=>{const sep=raw.indexOf('||');if(sep<0)return[];try{return[{head:JSON.parse(raw.slice(0,sep)),atom:JSON.parse(raw.slice(sep+2).replace(/\\|$/,''))}];}catch{return[];}});
		const geometry=new Set(${JSON.stringify([...GEOMETRY_TYPES])});
		const template=parse(templateSource),donor=parse(donorSource);
		if(!template.length||template[0]?.head?.type!=='DOCHEAD')throw Error('target footprint editor source has no document header');
		const donorGeometry=donor.filter(record=>geometry.has(record?.head?.type));
		if(!donorGeometry.length)throw Error('sanitized footprint donor has no geometry');
		const kept=template.filter(record=>!geometry.has(record?.head?.type)&&!['ELE_PLACEHOLDER','NET'].includes(record?.head?.type)).map(record=>({head:{...record.head},atom:{...record.atom}}));
		kept[0].atom.docType='PCB';kept[0].atom.uuid=uuid;
		let ticket=Math.max(0,...kept.map(record=>Number(record?.head?.ticket)||0));
		const copied=donorGeometry.map(record=>({head:{...record.head,ticket:++ticket},atom:{...record.atom}}));
		return[...kept,...copied].map(record=>JSON.stringify(record.head)+'||'+JSON.stringify(record.atom)+'|').join('\\n')+'\\n';
	}`;
}

function updateBatchCode(target) {
	const uuid = JSON.stringify(target.uuid);
	const libraryUuid = JSON.stringify(target.libraryUuid);
	const donor = JSON.stringify(target.sanitizedSource);
	return `${drawingTransplantFunction()}
		const footprintUuid=${uuid},libraryUuid=${libraryUuid},donorSource=${donor};
		let activeTab='';
		const close=async()=>{if(activeTab){await eda.dmt_EditorControl.closeDocument(activeTab).catch(()=>false);activeTab='';}await eda.dmt_EditorControl.activateDocument(originalTab).catch(()=>false);};
		const open=async()=>{const opened=await eda.lib_Footprint.openInEditor(footprintUuid,libraryUuid);activeTab=typeof opened==='string'?opened:(opened?.tabId||'');if(!activeTab)throw Error('footprint editor did not return a tab id');await new Promise(r=>setTimeout(r,900));};
		let beforeSource,updateResult;
		try{
			await open();beforeSource=await eda.sys_FileManager.getDocumentSource();if(!beforeSource)throw Error('footprint library source is unavailable');
			const line=beforeSource.split('\\n')[0];
			if(JSON.parse(line.slice(line.indexOf('||')+2).replace(/\\|$/,'')).uuid!==footprintUuid)throw Error('footprint editor identity changed');
			const candidate=transplant(beforeSource,donorSource,footprintUuid);
			${target.editorSave ? `if(await eda.sys_FileManager.setDocumentSource(candidate)!==true)throw Error('footprint editor rejected candidate');
			updateResult=await eda.pcb_Document.save();` : 'updateResult=await eda.lib_Footprint.updateDocumentSource(footprintUuid,libraryUuid,candidate);'}
		}finally{await close();}
		return{phase:'update',uuid:footprintUuid,libraryUuid,beforeSource,submitted:true,editorSave:${!!target.editorSave},updateResult};`;
}

function verifyBatchCode(target) {
	const uuid = JSON.stringify(target.uuid);
	const libraryUuid = JSON.stringify(target.libraryUuid);
	return `const footprintUuid=${uuid},libraryUuid=${libraryUuid};
		let activeTab='';const close=async()=>{if(activeTab){await eda.dmt_EditorControl.closeDocument(activeTab).catch(()=>false);activeTab='';}await eda.dmt_EditorControl.activateDocument(originalTab).catch(()=>false);};
		let afterSource='';
		if(typeof eda.lib_Footprint.getDocumentSource==='function'){await new Promise(r=>setTimeout(r,800));afterSource=await eda.lib_Footprint.getDocumentSource(footprintUuid,libraryUuid)||'';}
		else{const opened=await eda.lib_Footprint.openInEditor(footprintUuid,libraryUuid);activeTab=typeof opened==='string'?opened:(opened?.tabId||'');if(!activeTab)throw Error('verification footprint editor did not return a tab id');await new Promise(r=>setTimeout(r,1200));afterSource=await eda.sys_FileManager.getDocumentSource();await close();}
		if(!afterSource)throw Error('verification footprint source is unavailable');
		return{phase:'verify',uuid:footprintUuid,libraryUuid,afterSource};`;
}

function rollbackBatchCode(result) {
	const uuid = JSON.stringify(result.uuid);
	const libraryUuid = JSON.stringify(result.libraryUuid);
	const source = JSON.stringify(result.beforeSource);
	return `${drawingTransplantFunction()}
		const footprintUuid=${uuid},libraryUuid=${libraryUuid},source=${source};
		const originalTab=(await eda.dmt_SelectControl.getCurrentDocumentInfo()).tabId;let activeTab='';
		const close=async()=>{if(activeTab){await eda.dmt_EditorControl.closeDocument(activeTab).catch(()=>false);activeTab='';}await eda.dmt_EditorControl.activateDocument(originalTab).catch(()=>false);};
		const open=async()=>{const opened=await eda.lib_Footprint.openInEditor(footprintUuid,libraryUuid);activeTab=typeof opened==='string'?opened:(opened?.tabId||'');if(!activeTab)throw Error('rollback footprint editor did not return a tab id');await new Promise(r=>setTimeout(r,900));};
		try{
			await open();const liveTemplate=await eda.sys_FileManager.getDocumentSource();if(!liveTemplate)throw Error('rollback footprint source is unavailable');
			const line=liveTemplate.split('\\n')[0];
			if(JSON.parse(line.slice(line.indexOf('||')+2).replace(/\\|$/,'')).uuid!==footprintUuid)throw Error('footprint rollback identity changed');
			const candidate=transplant(liveTemplate,source,footprintUuid);
			${result.editorSave ? `if(await eda.sys_FileManager.setDocumentSource(candidate)!==true)throw Error('footprint rollback source rejected');
			const updateResult=await eda.pcb_Document.save();` : 'const updateResult=await eda.lib_Footprint.updateDocumentSource(footprintUuid,libraryUuid,candidate);'}
			if(updateResult!==true)throw Error('footprint rollback save rejected');
			return{uuid:footprintUuid,restored:true,updateResult};
		}finally{await close();}`;
}

function normalizeResults(apiResult) {
	if (!Array.isArray(apiResult)) return [apiResult];
	return apiResult.map(item => item?.value ?? item);
}

export function createPassiveFootprintSanitizePlan({ targets = [], note = 'sanitize passive footprint geometry' } = {}) {
	if (!Array.isArray(targets) || !targets.length) throw new Error('Passive footprint API plan requires targets');
	const prepared = targets.map((input, index) => {
		const uuid = String(input?.uuid || '');
		const libraryUuid = String(input?.libraryUuid || '');
		if (!uuid || !libraryUuid) throw new Error(`Passive footprint target ${index + 1} needs uuid and libraryUuid`);
		const rawSource = input.source ?? readFileSync(input.sourceFile, 'utf8');
		const editableSource = editableFootprintDocumentSource(rawSource, { uuid });
		const sanitized = sanitizePassiveFootprintSource(editableSource, { uuid, policy: input.policy || {} });
		const preparedSource = preparePadGeometryForUpdate(sanitized.source);
		assertSafeImporterNormalization(editableSource, preparedSource.predictedSource,
			{ maxAxisSwapMil: input.maxImporterAxisSwapMil ?? 5 });
		const stableAudit = analyzeFootprintSource(preparedSource.predictedSource, input.policy || {});
		if (!stableAudit.conform) throw new Error(`Stable footprint ${uuid} fails audit: ${JSON.stringify(stableAudit.deviations)}`);
		return {
			uuid, libraryUuid, policy: input.policy || {}, editorSave:input.editorSave===true,
			sanitizedSource: preparedSource.transportSource, predictedSource: preparedSource.predictedSource,
			padSignature: padSignature(preparedSource.predictedSource),
			removedTopSilk: sanitized.removedTopSilk, before: sanitized.before, after: sanitized.after,
		};
	});
	const byUuid = new Map(prepared.map(target => [target.uuid, target]));
	const simulatedResults = prepared.map(target => ({
		uuid: target.uuid, libraryUuid: target.libraryUuid, updated: true,
		beforeSource: '', afterSource: target.predictedSource,
	}));
	const validate = apiResult => {
		const results = normalizeResults(apiResult);
		const errors = [];
		for (const target of prepared) {
			const result = results.find(item => String(item?.uuid || '') === target.uuid);
			if (!result?.updated || !result?.afterSource) { errors.push(`footprint ${target.uuid} has no persisted readback`); continue; }
			errors.push(...validatePersistedFootprint(result.afterSource, target).errors);
		}
		for (const result of results) if (result?.uuid && !byUuid.has(String(result.uuid))) errors.push(`unexpected footprint result ${result.uuid}`);
		return { pass: errors.length === 0, errors, expected: prepared.length,
			targets: prepared.map(target => ({ uuid: target.uuid, removedTopSilk: target.removedTopSilk })) };
	};
	return {
		stage: { name: 'sanitize-passive-footprints' },
		note,
		apiBatches: prepared.flatMap(target => [
			{ name: `update-${target.uuid}`, code: updateBatchCode(target), phase: 'update', target },
			{ name: `verify-${target.uuid}`, code: verifyBatchCode(target), phase: 'verify', target },
		]),
		validateBatch(_source, value, index) {
			const descriptor = prepared.flatMap(target => [{ phase: 'update', target }, { phase: 'verify', target }])[index];
			const { target, phase } = descriptor;
			const errors = value?.uuid === target.uuid && value?.phase === phase
				? phase === 'update' ? (value?.submitted && value.updateResult===true ? [] : [`footprint ${target.uuid} update was not confirmed`])
					: validatePersistedFootprint(value?.afterSource, target).errors
				: [`footprint batch ${index + 1} returned the wrong phase or UUID`];
			return { pass: errors.length === 0, errors, uuid: target.uuid };
		},
		combineApiResults(batchResults) {
			return prepared.map(target => {
				const update = batchResults.find(item => item.value?.uuid === target.uuid && item.value?.phase === 'update')?.value;
				const verify = batchResults.find(item => item.value?.uuid === target.uuid && item.value?.phase === 'verify')?.value;
				return { ...update, ...verify, updated: update?.submitted === true };
			});
		},
		validateStaged(_source, apiResult) { return validate(apiResult); },
		transformStaged() { return { drop: new Set(), edit: new Map(), add: [], note }; },
		simulateStaged({ baselineSource, baselineReport }) {
			const footprintEvidence = (baselineReport?.footprintEvidence || []).map(item => {
				const target = byUuid.get(String(item?.footprintUuid || ''));
				return target ? { ...item, verified: true, error: '', sourceText: target.predictedSource } : item;
			});
			return { source: baselineSource, apiResult: simulatedResults,
				baselineReport: { ...baselineReport, footprintEvidence } };
		},
		rollbackApiBatches(batchResults) {
			const seen = new Set();
			const batches = [...batchResults].reverse().map(item => item?.value)
				.filter(result => result?.phase === 'update' && result?.submitted && result?.beforeSource && !seen.has(result.uuid) && seen.add(result.uuid))
				.map(result => ({ name: `restore-${result.uuid}`, code: rollbackBatchCode(result) }));
			return batches.length ? batches : undefined;
		},
	};
}
