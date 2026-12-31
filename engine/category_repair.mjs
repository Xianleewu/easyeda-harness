import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { evaluateDeliveryGate } from './delivery_gate.mjs';
import { stackSourcePartAnnotations, sourceRegionRoots, translateSourceCells } from './source_layout_ops.mjs';
import { parseSource } from '../assert_source.mjs';

const readJson=file=>JSON.parse(readFileSync(file,'utf8'));
const stamp=file=>{try{const s=statSync(file,{bigint:true});return `${s.mtimeNs}:${s.size}`;}catch{return '';}};
const kinds=new Set(['ground-flag-points-upward','power-flag-name-not-outward','power-flag-name-detached']);

export function selectOrientationCell(context) {
	const queue=context.actionQueue||[], row=queue.find(q=>q.token==='T-FLAG-ORIENT');
	if(!row)return null;
	if(queue.some(q=>q.priority<row.priority))throw new Error('resolve higher-priority findings before flag orientation');
	const counts=new Map();
	for(const finding of row.deviations||[]){
		if(!kinds.has(finding.kind))throw new Error(`flag orientation category lacks a primitive for ${finding.kind}`);
		const [x,y]=finding.at||[];
		const cells=(context.regionEvidence?.cellRegions||[]).filter(c=>{
			const b=c.contentBox;return b&&x>=b.minX-1e-6&&x<=b.maxX+1e-6&&y>=b.minY-1e-6&&y<=b.maxY+1e-6;
		});
		if(cells.length!==1)throw new Error(`flag finding has ambiguous measured cell ownership: ${finding.id}`);
		counts.set(cells[0].id,(counts.get(cells[0].id)||0)+1);
	}
	return [...counts].sort((a,b)=>b[1]-a[1])[0]?.[0]||null;
}

export function buildOrientationTransform(repo) {
	return `import {readFileSync} from 'node:fs';
import path from 'node:path';
import {planFlagOrientationCleanup} from ${JSON.stringify(pathToFileURL(path.join(repo,'engine/source_flag_orientation.mjs')).href)};
export default records=>{
 const context=JSON.parse(readFileSync(path.join(process.env.EASYEDA_ARTIFACT_DIR,'workflow-context.json'),'utf8'));
 const model=JSON.parse(readFileSync(context.artifacts.geometry,'utf8'));
 const evidence=JSON.parse(readFileSync(context.artifacts.tokenEvidence,'utf8'));
 return planFlagOrientationCleanup(records,{model,sheetBounds:evidence.sheetBounds,
  cellRegions:context.regionEvidence.cellRegions,moduleRegions:context.regionEvidence.moduleRegions,cellId:process.env.EASYEDA_REPAIR_CELL});
};
`;
}

function annotationCells(context) {
	const queue=context.actionQueue||[],rows=queue.filter(q=>['T-NOOVERLAP','T-NOTHRU-TEXT','T-LABEL-CROWD'].includes(q.token));
	if(!rows.length)return [];
	if(queue.some(q=>q.priority<Math.min(...rows.map(r=>r.priority))))throw new Error('resolve higher-priority findings before annotation overlap');
	const cells=context.regionEvidence?.cellRegions||[],byCell=new Map();
	const add=(refs,targets=refs)=>{
		const owners=refs.map(ref=>cells.filter(c=>c.members?.includes(ref)));
		if(owners.some(a=>a.length!==1)||owners.some(a=>a[0].id!==owners[0][0].id))
			throw new Error('annotation overlap has ambiguous or cross-cell ownership');
		const id=owners[0][0].id;
		if(!byCell.has(id))byCell.set(id,{id,refs:new Set(),count:0});
		for(const ref of targets)byCell.get(id).refs.add(ref);
		byCell.get(id).count++;
	};
	const annotationRef=tag=>/^attr:(.+)\.(?:Designator|Name|Value|Comment)$/.exec(tag||'')?.[1];
	for(const row of rows)for(const deviation of row.deviations||[]){
		if(row.token==='T-LABEL-CROWD'){
			const ref=annotationRef(deviation.text);
			if(deviation.kind!=='label-annotation-gap'||!ref)throw new Error('annotation overlap category supports only label/annotation crowding');
			add([ref]);continue;
		}
		if(row.token==='T-NOTHRU-TEXT'){
			const ref=annotationRef(deviation.text);
			if(deviation.kind!=='pin-through-text'||!ref||!deviation.component)
				throw new Error('annotation overlap category supports only component pin/annotation intersections');
			add([ref,deviation.component],[ref]);continue;
		}
		if(deviation.kind!=='overlap'||!deviation.pairs?.length)throw new Error('annotation overlap category lacks complete object-pair evidence');
		for(const pair of deviation.pairs){
			const pin=[pair.a,pair.b].find(o=>o.kind==='pin-text'),attr=[pair.a,pair.b].find(o=>o.kind==='attribute');
			if(pin&&attr){
				const ref=annotationRef(attr.tag),peer=/^pin:(.+)\.[^.]+\.Pin (?:Number|Name)$/.exec(pin.tag||'')?.[1];
				if(!ref||!peer||!pin.parentId||!attr.parentId)throw Error('Pin/annotation overlap lacks exact text identities');
				add([ref,peer],[ref]);continue;
			}
			if([pair.a,pair.b].some(o=>o?.kind!=='attribute'||!o.parentId))
				throw new Error('annotation overlap category supports only component annotation pairs');
			const refs=[pair.a,pair.b].map(o=>annotationRef(o.tag));
			if(refs.some(r=>!r))throw new Error('annotation overlap category lacks visible annotation identities');
			add(refs);
		}
	}
	return [...byCell.values()].sort((a,b)=>b.count-a.count||a.id.localeCompare(b.id));
}

export function selectAnnotationCell(context) { return annotationCells(context)[0]?.id||null; }

export function planAnnotationOverlapCleanup(records,{model,context,cellId}={}) {
	const cell=annotationCells(context).find(c=>c.id===cellId);
	if(!cell)throw new Error('annotation repair cell has no measured overlap');
	const plan=stackSourcePartAnnotations(records,new Map(),model,[...cell.refs].sort());
	const validate=candidateSource=>{
		const actual=new Map(parseSource(candidateSource).map(r=>[r.head.id,r.atom]));
		const missing=[...plan.edit].filter(([id,atom])=>Object.entries(atom).some(([key,value])=>
			JSON.stringify(actual.get(id)?.[key])!==JSON.stringify(value))).map(([id])=>id);
		return {pass:missing.length===0,missing,verifiedEdits:plan.edit.size};
	};
	return {...plan,drop:new Set(),add:[],stage:{name:cellId,roots:plan.roots},validate,
		note:'Reflow complete same-cell annotation pairs from measured boxes'};
}

export function buildAnnotationTransform(repo) {
	return `import {readFileSync} from 'node:fs';
import path from 'node:path';
import {planAnnotationOverlapCleanup} from ${JSON.stringify(pathToFileURL(path.join(repo,'engine/category_repair.mjs')).href)};
export default records=>{
 const context=JSON.parse(readFileSync(path.join(process.env.EASYEDA_ARTIFACT_DIR,'workflow-context.json'),'utf8'));
 const model=JSON.parse(readFileSync(context.artifacts.geometry,'utf8'));
 return planAnnotationOverlapCleanup(records,{model,context,cellId:process.env.EASYEDA_REPAIR_CELL});
};
`;
}

export function selectModuleAlignment(context) {
	const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-MODULE-SPACING');
	if(!row)return null;
	if(queue.some(q=>q.priority<row.priority))throw new Error('resolve higher-priority findings before module alignment');
	if((row.deviations||[]).some(d=>d.kind!=='module-reading-row-misaligned'))
		throw new Error('module alignment category supports only measured reading-row alignment');
	return row.deviations[0]?.module||null;
}

export function planModuleAlignment(records,{model,context,moduleId}={}) {
	const row=context.actionQueue?.find(q=>q.token==='T-MODULE-SPACING');
	const finding=row?.deviations?.find(d=>d.kind==='module-reading-row-misaligned'&&d.module===moduleId);
	const region=context.regionEvidence?.moduleRegions?.find(r=>(r.name||r.module||r.id)===moduleId);
	if(!finding||!region?.members?.length||!Number.isFinite(finding.suggestedShift))throw new Error('Module alignment lacks measured region evidence');
	const roots=sourceRegionRoots(records,model,region.members);
	const plan=translateSourceCells(records,[{id:moduleId,roots,dx:finding.axis==='x'?finding.suggestedShift:0,dy:finding.axis==='y'?finding.suggestedShift:0}]);
	const validate=candidateSource=>{
		const actual=new Map(parseSource(candidateSource).map(r=>[r.head.id,r.atom]));
		const missing=[...plan.edit].filter(([id,atom])=>Object.entries(atom).some(([key,value])=>
			JSON.stringify(actual.get(id)?.[key])!==JSON.stringify(value))).map(([id])=>id);
		return {pass:missing.length===0,missing,verifiedEdits:plan.edit.size};
	};
	return {...plan,drop:new Set(),add:[],stage:{name:moduleId,roots},validate,note:'Align one complete module to its declared reading row'};
}

export function buildModuleAlignmentTransform(repo) {
	return `import {readFileSync} from 'node:fs';
import path from 'node:path';
import {planModuleAlignment} from ${JSON.stringify(pathToFileURL(path.join(repo,'engine/category_repair.mjs')).href)};
export default records=>{
 const context=JSON.parse(readFileSync(path.join(process.env.EASYEDA_ARTIFACT_DIR,'workflow-context.json'),'utf8'));
 const model=JSON.parse(readFileSync(context.artifacts.geometry,'utf8'));
 return planModuleAlignment(records,{model,context,moduleId:process.env.EASYEDA_REPAIR_CELL});
};
`;
}

export function selectBiasCell(context) {
	const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ADJACENCY');
	if(!row)return null;
	if(queue.some(q=>q.priority<row.priority))throw new Error('resolve higher-priority findings before bias orientation');
	if((row.deviations||[]).some(d=>d.kind!=='pull-bias-wrong-side'))throw new Error('bias orientation supports only measured vertical bias findings');
	const counts=new Map();
	for(const d of row.deviations||[]){
		const owners=(context.regionEvidence?.cellRegions||[]).filter(c=>c.members?.includes(d.designator));
		if(owners.length!==1)throw new Error('bias orientation has ambiguous functional-cell ownership');
		counts.set(owners[0].id,(counts.get(owners[0].id)||0)+1);
	}
	return [...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))[0]?.[0]||null;
}

export function buildBiasTransform(repo) {
	return `import {readFileSync} from 'node:fs';
import path from 'node:path';
import {planBiasOrientationCleanup} from ${JSON.stringify(pathToFileURL(path.join(repo,'engine/source_bias_orientation.mjs')).href)};
import {netsFromEasyEdaNetlist} from ${JSON.stringify(pathToFileURL(path.join(repo,'engine/candidate_preflight.mjs')).href)};
export default records=>{
 const context=JSON.parse(readFileSync(path.join(process.env.EASYEDA_ARTIFACT_DIR,'workflow-context.json'),'utf8'));
 const model=JSON.parse(readFileSync(context.artifacts.geometry,'utf8'));
 const report=JSON.parse(readFileSync(context.artifacts.report,'utf8'));
 const nets=netsFromEasyEdaNetlist(JSON.parse(readFileSync(context.artifacts.netlist,'utf8')));
 const pinOwners=JSON.parse(readFileSync(context.artifacts.pinOwners,'utf8'));
 return planBiasOrientationCleanup(records,{model,nets,pinOwners,componentTypes:report.componentTypes,
  cellRegions:context.regionEvidence.cellRegions,moduleRegions:context.regionEvidence.moduleRegions,cellId:process.env.EASYEDA_REPAIR_CELL});
};
`;
}

export function selectBiasBankCell(context){
	const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ADJACENCY');
	if(!row)return null;
	if(queue.some(q=>q.priority<row.priority))throw new Error('resolve higher-priority findings before vertical bias banks');
	if(row.deviations.some(d=>d.kind!=='pull-bias-horizontal'))throw new Error('bias bank supports only proven horizontal bias branches');
	const d=row.deviations[0];if(!d)return null;
	const owners=(context.regionEvidence?.cellRegions||[]).filter(c=>[d.designator,...(d.served||[]).map(p=>p.designator)].every(r=>c.members?.includes(r)));
	if(owners.length!==1)throw new Error('bias bank has ambiguous or cross-cell ownership');
	return owners[0].id;
}

export function buildBiasBankTransform(repo){
	return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_bias_bank.mjs').replaceAll('planBiasOrientationCleanup','planVerticalBiasBank');
}

export function selectConnectorReturnCell(context){
	const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-CONN-MOUNT');
	if(!row)return null;
	if(queue.some(q=>q.priority<row.priority))throw new Error('resolve higher-priority findings before connector returns');
	if(row.deviations.some(d=>!['connector-mount-ground-not-downward','connector-mount-cross-side-return'].includes(d.kind)))throw new Error('connector return supports only proven local return defects');
	const owners=(context.regionEvidence?.cellRegions||[]).filter(c=>c.members?.includes(row.deviations[0]?.component));
	if(owners.length!==1)throw new Error('connector return has ambiguous functional-cell ownership');
	return owners[0].id;
}

export function buildConnectorReturnTransform(repo){
	return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_connector_return.mjs').replaceAll('planBiasOrientationCleanup','planConnectorReturn')
		.replace("export default records=>{",`import {stageSourceGroundFlags} from ${JSON.stringify(pathToFileURL(path.join(repo,'engine/source_netflag_stage.mjs')).href)};\nexport default records=>{`)
		.replace('const pinOwners=',"const evidence=JSON.parse(readFileSync(context.artifacts.tokenEvidence,'utf8'));\n const pinOwners=")
		.replace('{model,nets,pinOwners,','{model,nets,profiles:evidence.connectorSemanticProfiles,pinOwners,')
		.replace('return planConnectorReturn','const plan=planConnectorReturn')
		.replace('cellId:process.env.EASYEDA_REPAIR_CELL});','cellId:process.env.EASYEDA_REPAIR_CELL});\n return stageSourceGroundFlags(records,plan,{pinOwners,componentTypes:report.componentTypes});');
}

export function selectVerticalDecouplingCell(context){
	const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ADJACENCY');
	if(!row)return null;
	if(queue.some(q=>q.priority<row.priority))throw new Error('resolve higher-priority findings before vertical decoupling');
	if(row.deviations.some(d=>d.kind!=='supply-shunt-horizontal'))throw new Error('vertical decoupling supports only measured horizontal shunts');
	const owners=(context.regionEvidence?.cellRegions||[]).filter(c=>c.members?.includes(row.deviations[0]?.designator));
	if(owners.length!==1)throw new Error('vertical decoupling has ambiguous functional-cell ownership');
	return owners[0].id;
}

export function buildVerticalDecouplingTransform(repo){
	return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_vertical_decoupling.mjs').replaceAll('planBiasOrientationCleanup','planVerticalDecoupling');
}

export function selectInputReturnCell(context){
 const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ADJACENCY');if(!row)return null;
 if(queue.some(q=>q.priority<row.priority))throw Error('Resolve higher-priority findings before input returns');
 if(row.deviations.some(d=>!['supply-input-return-above-feed','switch-return-not-downward'].includes(d.kind)))throw Error('Input return lacks a primitive for this defect');
 const d=row.deviations[0];if(!d)return null;
 const cells=(context.regionEvidence?.cellRegions||[]).filter(c=>c.members?.includes(d.designator));
 if(cells.length!==1)throw Error('Input return has ambiguous functional-cell ownership');return cells[0].id;
}
export function buildInputReturnTransform(repo){
 return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_input_return.mjs').replaceAll('planBiasOrientationCleanup','planInputReturn');
}

export function selectSupportBridgeCell(context){
	const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ADJACENCY');
	if(!row)return null;
	if(queue.some(q=>q.priority<row.priority))throw new Error('resolve higher-priority findings before local support bridges');
	if((row.deviations||[]).some(d=>!['local-support-bridge-not-direct','local-support-bridge-slack'].includes(d.kind)))throw new Error('support bridge category lacks a primitive for this adjacency defect');
	const finding=row.deviations[0];if(!finding)return null;
	const owners=(context.regionEvidence?.cellRegions||[]).filter(c=>c.members?.includes(finding.designator)&&c.members?.includes(finding.component));
	if(owners.length!==1)throw new Error('support bridge has ambiguous or cross-cell ownership');
	return owners[0].id;
}

export function buildSupportBridgeTransform(repo){
	return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_support_bridge.mjs').replaceAll('planBiasOrientationCleanup','planLocalSupportBridge');
}

export function selectDividerCell(context){
	const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ADJACENCY');
	if(!row)return null;
	if(queue.some(q=>q.priority<row.priority))throw new Error('resolve higher-priority findings before divider junctions');
	if(row.deviations.some(d=>d.kind!=='divider-junction-not-direct'))throw new Error('divider category supports only measured broken local junctions');
	const d=row.deviations[0];if(!d)return null;
	const cells=(context.regionEvidence?.cellRegions||[]).filter(c=>[...d.refs,d.component].every(r=>c.members?.includes(r)));
	if(cells.length!==1)throw new Error('divider junction has ambiguous or cross-cell ownership');
	return cells[0].id;
}

export function buildDividerTransform(repo){
	return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_divider_junction.mjs').replaceAll('planBiasOrientationCleanup','planDividerJunction');
}

export function selectDividerReturnCell(context){
 const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ADJACENCY');
 if(!row)return null;
 if(queue.some(q=>q.priority<row.priority))throw Error('Resolve higher-priority findings before divider return');
 if(row.deviations.some(d=>d.kind!=='local-divider-label-gap'))throw Error('Divider return supports only measured facing-name corridors');
 const d=row.deviations[0];if(!d)return null;
 const cells=(context.regionEvidence?.cellRegions||[]).filter(c=>[d.component,...d.refs].every(r=>c.members?.includes(r)));
 if(cells.length!==1)throw Error('Divider return has ambiguous or cross-cell ownership');
 return cells[0].id;
}
export function buildDividerReturnTransform(repo){
 return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_divider_return.mjs').replaceAll('planBiasOrientationCleanup','planDirectDividerReturn');
}

export function selectLocalClampCell(context){
	const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ADJACENCY');
	if(!row)return null;
	if(queue.some(q=>q.priority<row.priority))throw new Error('resolve higher-priority findings before local clamps');
	if(row.deviations.some(d=>d.kind!=='local-clamp-not-direct'))throw new Error('local clamp category supports only measured missing local branches');
	const d=row.deviations[0];if(!d)return null;
	const cells=(context.regionEvidence?.cellRegions||[]).filter(c=>[d.designator,d.series,d.component].every(r=>c.members?.includes(r)));
	if(cells.length!==1)throw new Error('local clamp has ambiguous or cross-cell ownership');
	return cells[0].id;
}

export function buildLocalClampTransform(repo){
	return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_local_clamp.mjs').replaceAll('planBiasOrientationCleanup','planLocalClamp');
}

export function selectLocalNameCell(context){
 const corridors=(context.actionQueue||[]).find(q=>q.token==='T-LABEL-CROWD')?.deviations.filter(d=>d.kind==='local-support-name-corridor')||[];
 if(corridors.length){
  const cells=context.regionEvidence?.cellRegions||[],cell=cells.filter(c=>[corridors[0].designator,corridors[0].component].every(r=>c.members?.includes(r)));
  if(cell.length!==1)throw Error('Local names have ambiguous functional-cell ownership');
  const allowed=new Set(corridors.map(d=>d.wireId)),names=new Set(corridors.map(d=>d.net));
  const parts=new Set(corridors.map(d=>d.designator));
  for(const q of context.actionQueue||[])if(q.priority<=2&&q.deviations.some(d=>
   d.kind==='local-support-name-corridor'?!allowed.has(d.wireId):d.kind==='label-annotation-gap'?!parts.has(d.designator):!['wire-through-text','label-wire-through'].includes(d.kind)||!names.has(d.net)))
   throw Error('Name corridor repair cannot hide unrelated higher-priority findings');
  return cell[0].id;
 }
 const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ADJACENCY');if(!row)return null;
 if(queue.some(q=>q.priority<row.priority))throw Error('Resolve higher-priority findings before local names');
 if(!row.deviations.some(d=>d.kind==='local-support-name-tail')||row.deviations.some(d=>!['local-support-name-tail','local-support-bridge-slack'].includes(d.kind)))throw Error('Local names support only measured presentation tails and their bridge corridor');
 const d=row.deviations[0];if(!d)return null;
 const cells=(context.regionEvidence?.cellRegions||[]).filter(c=>[d.designator,d.component].every(r=>c.members?.includes(r)));
 if(cells.length!==1)throw Error('Local names have ambiguous functional-cell ownership');return cells[0].id;
}

export function buildLocalNameTransform(repo){
 return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_local_names.mjs').replaceAll('planBiasOrientationCleanup','planLocalSignalNames');
}

export function selectResonatorCell(context){
	const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-NOTHRU')||queue.find(q=>q.token==='T-ADJACENCY');
	if(!row)return null;
	if(queue.some(q=>q.priority<row.priority))throw new Error('resolve higher-priority findings before resonator cells');
	if(row.token==='T-NOTHRU'){
		if(row.deviations.some(d=>d.kind!=='wire-through-flag-terminal'||d.refs?.length!==1||!/^[XY]\d/i.test(d.refs[0])))
			throw new Error('resonator terminal repair needs one exclusive resonator return per finding');
		const cells=context.regionEvidence?.cellRegions||[],owners=row.deviations.map(d=>cells.filter(c=>c.members?.includes(d.refs[0])));
		if(owners.some(a=>a.length!==1)||owners.some(a=>a[0].id!==owners[0][0].id))throw new Error('resonator terminal has ambiguous functional-cell ownership');
		return owners[0]?.[0]?.id||null;
	}
	if(row.deviations.some(d=>!['local-resonator-not-direct','local-resonator-label-tail','local-resonator-name-off-terminal','local-resonator-wrong-service-side'].includes(d.kind)))throw new Error('resonator category supports only measured local support findings');
	const d=row.deviations[0];if(!d)return null;
	const cells=context.regionEvidence?.cellRegions||[],parts=cells.filter(c=>c.members?.includes(d.designator)),owners=cells.filter(c=>c.members?.includes(d.component));
	if(parts.length!==1||owners.length!==1||parts[0].module!==owners[0].module)throw new Error('resonator has ambiguous or cross-module ownership');
	return parts[0].id;
}

export function buildResonatorTransform(repo){
	return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_resonator_cell.mjs').replaceAll('planBiasOrientationCleanup','planResonatorCell');
}

export function selectCellFlow(context){
	const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-CELL-SPACING');
	if(!row)return null;
	if(queue.some(q=>q.priority<row.priority))throw new Error('resolve higher-priority findings before cell flow');
	if(row.deviations.some(d=>d.kind!=='cell-flow-reversed'))throw new Error('cell flow supports only measured reversed relations');
	return row.deviations[0]?.cell||null;
}

export function buildCellFlowTransform(repo){
	return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_cell_flow.mjs').replaceAll('planBiasOrientationCleanup','planCellFlow');
}

export function selectSupportPartitionCell(context){
 const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-CELL-SPACING');if(!row)return null;
 if(queue.some(q=>q.priority<row.priority))throw Error('Resolve higher-priority findings before support partition');
 const flows=row.deviations.filter(d=>d.kind==='cell-flow-reversed'&&d.axis==='y'&&d.direction==='decreasing');
 if(flows.length!==1)throw Error('Support partition needs one measured upper-cell relation');
 const d=flows[0],pair=[d.cell,d.peer];
 if(row.deviations.some(q=>q.kind==='cell-flow-reversed'?q!==d:q.kind!=='cell-overlap'||![q.a,q.b].every(id=>pair.includes(id))))
  throw Error('Support partition cannot hide unrelated spacing findings');
 const cells=context.regionEvidence?.cellRegions||[],cell=cells.filter(c=>c.id===d.cell),peer=cells.filter(c=>c.id===d.peer);
 if(cell.length!==1||peer.length!==1||cell[0].module!==peer[0].module)throw Error('Support partition has ambiguous ownership');
 return d.cell;
}

export function buildSupportPartitionTransform(repo){
 return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_support_partition.mjs').replaceAll('planBiasOrientationCleanup','planSupportCellSeparation');
}

export function selectSupplyReturnCell(context){
	const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ADJACENCY');
	if(!row)return null;
	if(queue.some(q=>q.priority<row.priority))throw new Error('resolve higher-priority findings before supply return');
	if(row.deviations.some(d=>d.kind!=='supply-shunt-wrong-side'))throw new Error('supply return supports only inverted supply shunts');
	const cells=(context.regionEvidence?.cellRegions||[]).filter(c=>c.members?.includes(row.deviations[0]?.designator));
	if(cells.length!==1)throw new Error('supply return has ambiguous cell ownership');
	return cells[0].id;
}

export function buildSupplyReturnTransform(repo){
	return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_supply_return.mjs').replaceAll('planBiasOrientationCleanup','planSupplyReturn');
}

export function selectOutputCell(context){
 const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ADJACENCY');if(!row)return null;
 if(queue.some(q=>q.priority<row.priority))throw Error('Resolve higher-priority findings before output cell');
 const supported=new Set(['control-name-presentation-tail','output-name-presentation-tail']);
 if(row.deviations.some(d=>!supported.has(d.kind)))throw Error('Output cell supports only proven local presentation tails');
 const counts=new Map();
 for(const d of row.deviations){
  const cells=(context.regionEvidence?.cellRegions||[]).filter(c=>d.refs?.length&&d.refs.every(r=>c.members?.includes(r)));
  if(cells.length!==1)throw Error('Output cell has ambiguous or incomplete functional ownership');
  counts.set(cells[0].id,(counts.get(cells[0].id)||0)+1);
 }
 return [...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))[0]?.[0]||null;
}

export function buildOutputTransform(repo){
 return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_output_cell.mjs').replaceAll('planBiasOrientationCleanup','planOutputCell');
}

export function selectSeriesFeedCell(context){
 const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ADJACENCY');if(!row)return null;
 if(queue.some(q=>q.priority<row.priority))throw Error('Resolve higher-priority findings before series feed');
 if(row.deviations.some(d=>d.kind!=='series-feed-rail-foldback'))throw Error('Series feed supports only proven static feed foldback');
 const d=row.deviations[0];if(!d)return null;
 const cells=(context.regionEvidence?.cellRegions||[]).filter(c=>d.refs?.length&&d.refs.every(r=>c.members?.includes(r)));
 if(cells.length!==1)throw Error('Series feed has ambiguous or incomplete functional ownership');
 return cells[0].id;
}

export function buildSeriesFeedTransform(repo){
 return buildBiasTransform(repo).replace('source_bias_orientation.mjs','source_series_feed.mjs').replaceAll('planBiasOrientationCleanup','planSeriesFeed');
}

export function selectInlineNameCell(context){
 const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-LABEL-ALIGN');if(!row)return null;
 if(queue.some(q=>q.priority<row.priority))throw Error('Resolve higher-priority findings before inline signal names');
 if(row.deviations.some(d=>d.kind!=='local-signal-name-leaf'))throw Error('Inline names support only measured name-only leaves');
 const d=row.deviations[0],cells=context.regionEvidence?.cellRegions||[];if(!d)return null;
 const owners=[...new Set(d.refs.map(ref=>{const matches=cells.filter(c=>c.members?.includes(ref));if(matches.length!==1)throw Error('Inline name has ambiguous cell ownership');return matches[0];}))];
 if(owners.length===1)return owners[0].id;
 if(owners.length!==2||owners[0].module!==owners[1].module||!owners.every(c=>c.relatedTo?.includes(owners.find(p=>p!==c).id)))
  throw Error('Inline name crosses unrelated functional cells');
 const ordered=owners.sort((a,b)=>a.members.length-b.members.length||a.id.localeCompare(b.id));
 if(ordered[0].members.length===ordered[1].members.length)throw Error('Inline name has ambiguous support-cell ownership');
 return ordered[0].id;
}
export function selectClampEscapeCell(context){
 const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-NOTHRU');if(!row)return null;
 if(queue.some(q=>q.priority<row.priority))throw Error('Resolve higher-priority findings before clamp escapes');
 if(row.deviations.some(d=>d.kind!=='wire-through-pin-shaft'))throw Error('Clamp escape supports only measured pin-shaft crossings');
 const d=row.deviations[0],cells=(context.regionEvidence?.cellRegions||[]).filter(c=>c.members?.includes(d?.component));
 if(cells.length!==1)throw Error('Clamp crossing has ambiguous functional-cell ownership');return cells[0].id;
}
function buildInlineTypedTransform(repo,file,fn){
 return buildBiasTransform(repo).replace('source_bias_orientation.mjs',file).replaceAll('planBiasOrientationCleanup',fn)
  .replace('export default',`import {classOfNet} from ${JSON.stringify(pathToFileURL(path.join(repo,'engine/token_conformance.mjs')).href)};\nexport default`)
  .replace('{model,nets,pinOwners,','{model,nets,classify:classOfNet,pinOwners,');
}
export const buildInlineNameTransform=repo=>buildInlineTypedTransform(repo,'source_signal_names.mjs','planInlineSignalNames');
export const buildClampEscapeTransform=repo=>buildInlineTypedTransform(repo,'source_clamp_escape.mjs','planClampEscape');
export const buildParallelAnnotationTransform=repo=>buildInlineTypedTransform(repo,'source_parallel_annotations.mjs','planParallelAnnotations');
export const buildBankSupplyTransform=repo=>buildInlineTypedTransform(repo,'source_bank_supply.mjs','planBankSupply');
export const buildResonatorCompactTransform=repo=>buildInlineTypedTransform(repo,'source_resonator_compact.mjs','planResonatorCompact');
export function selectResonatorCompactCell(context){
 const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ADJACENCY');if(!row)return null;
 if(queue.some(q=>q.priority<row.priority))throw Error('Resolve higher-priority findings before resonator compaction');
 if(row.deviations.some(d=>d.kind!=='local-resonator-service-slack'))throw Error('Resonator compaction supports only measured service slack');
 const d=row.deviations[0],cells=(context.regionEvidence?.cellRegions||[]).filter(c=>c.members?.includes(d.designator));
 if(cells.length!==1)throw Error('Resonator compaction has ambiguous functional ownership');return cells[0].id;
}
export function selectBankSupplyCell(context){
 const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ADJACENCY');if(!row)return null;
 if(queue.some(q=>q.priority<row.priority))throw Error('Resolve higher-priority findings before bypass bank supply');
 if(row.deviations.some(d=>d.kind!=='bypass-supply-flag-detour'))throw Error('Bank supply supports only proven bypass flag detours');
 const d=row.deviations[0],cells=(context.regionEvidence?.cellRegions||[]).filter(c=>d?.refs?.length&&d.refs.every(r=>c.members?.includes(r)));
 if(cells.length!==1)throw Error('Bypass bank supply has ambiguous functional ownership');return cells[0].id;
}
export function selectParallelAnnotationCell(context){
 const queue=context.actionQueue||[],row=queue.find(q=>q.token==='T-ANNOT-SIDE');if(!row)return null;
 if(queue.some(q=>q.priority<row.priority))throw Error('Resolve higher-priority findings before parallel annotations');
 if(row.deviations.some(d=>d.kind!=='parallel-annotation-inconsistent'))throw Error('Parallel annotations support only proven repeated shunt banks');
 const d=row.deviations[0],cells=(context.regionEvidence?.cellRegions||[]).filter(c=>d?.refs?.length&&d.refs.every(r=>c.members?.includes(r)));
 if(cells.length!==1)throw Error('Parallel annotation bank has ambiguous or cross-cell ownership');return cells[0].id;
}
const repairCategories={
 'resonator-compact':{select:selectResonatorCompactCell,build:buildResonatorCompactTransform},
 'bank-supply':{select:selectBankSupplyCell,build:buildBankSupplyTransform},
 'parallel-annotations':{select:selectParallelAnnotationCell,build:buildParallelAnnotationTransform},
 'inline-names':{select:selectInlineNameCell,build:buildInlineNameTransform},
 'clamp-escape':{select:selectClampEscapeCell,build:buildClampEscapeTransform},
	'flag-orientation':{select:selectOrientationCell,build:buildOrientationTransform},
	'annotation-overlap':{select:selectAnnotationCell,build:buildAnnotationTransform},
	'module-alignment':{select:selectModuleAlignment,build:buildModuleAlignmentTransform},
	'bias-orientation':{select:selectBiasCell,build:buildBiasTransform},
	'bias-bank':{select:selectBiasBankCell,build:buildBiasBankTransform},
	'connector-return':{select:selectConnectorReturnCell,build:buildConnectorReturnTransform,writeCommand:'api'},
	'vertical-decoupling':{select:selectVerticalDecouplingCell,build:buildVerticalDecouplingTransform},
	'support-bridge':{select:selectSupportBridgeCell,build:buildSupportBridgeTransform},
	'input-return':{select:selectInputReturnCell,build:buildInputReturnTransform},
	'divider-junction':{select:selectDividerCell,build:buildDividerTransform},
	'divider-return':{select:selectDividerReturnCell,build:buildDividerReturnTransform},
	'local-clamp':{select:selectLocalClampCell,build:buildLocalClampTransform},
	'resonator-cell':{select:selectResonatorCell,build:buildResonatorTransform},
	'local-names':{select:selectLocalNameCell,build:buildLocalNameTransform},
 'output-cell':{select:selectOutputCell,build:buildOutputTransform},
 'series-feed':{select:selectSeriesFeedCell,build:buildSeriesFeedTransform},
	'cell-flow':{select:selectCellFlow,build:buildCellFlowTransform},
	'support-partition':{select:selectSupportPartitionCell,build:buildSupportPartitionTransform},
	'supply-return':{select:selectSupplyReturnCell,build:buildSupplyReturnTransform},
};
const automaticKinds=new Map([
 ['T-ADJACENCY:bypass-supply-flag-detour','bank-supply'],
 ['T-ADJACENCY:local-resonator-service-slack','resonator-compact'],
 ['T-ANNOT-SIDE:parallel-annotation-inconsistent','parallel-annotations'],
 ['T-NOTHRU:wire-through-pin-shaft','clamp-escape'],
 ['T-LABEL-ALIGN:local-signal-name-leaf','inline-names'],
	['T-NOTHRU:wire-through-flag-terminal','resonator-cell'],
	['T-NOOVERLAP:overlap','annotation-overlap'],
	['T-NOTHRU-TEXT:pin-through-text','annotation-overlap'],
	['T-LABEL-CROWD:label-annotation-gap','annotation-overlap'],
	...([...kinds].map(kind=>['T-FLAG-ORIENT:'+kind,'flag-orientation'])),
	['T-ADJACENCY:pull-bias-wrong-side','bias-orientation'],
	['T-ADJACENCY:pull-bias-horizontal','bias-bank'],
	['T-CONN-MOUNT:connector-mount-ground-not-downward','connector-return'],
	['T-CONN-MOUNT:connector-mount-cross-side-return','connector-return'],
	['T-ADJACENCY:supply-shunt-horizontal','vertical-decoupling'],
	['T-ADJACENCY:local-support-bridge-not-direct','support-bridge'],
	['T-ADJACENCY:local-support-bridge-slack','support-bridge'],
	['T-ADJACENCY:supply-input-return-above-feed','input-return'],
	['T-ADJACENCY:switch-return-not-downward','input-return'],
	['T-ADJACENCY:divider-junction-not-direct','divider-junction'],
	['T-ADJACENCY:local-divider-label-gap','divider-return'],
	['T-ADJACENCY:local-clamp-not-direct','local-clamp'],
	['T-ADJACENCY:local-resonator-not-direct','resonator-cell'],
	['T-ADJACENCY:local-resonator-label-tail','resonator-cell'],
	['T-ADJACENCY:local-resonator-name-off-terminal','resonator-cell'],
	['T-ADJACENCY:local-resonator-wrong-service-side','resonator-cell'],
	['T-ADJACENCY:local-support-name-tail','local-names'],
 ['T-ADJACENCY:control-name-presentation-tail','output-cell'],
 ['T-ADJACENCY:output-name-presentation-tail','output-cell'],
 ['T-ADJACENCY:series-feed-rail-foldback','series-feed'],
	['T-ADJACENCY:supply-shunt-wrong-side','supply-return'],
	['T-MODULE-SPACING:module-reading-row-misaligned','module-alignment'],
	['T-CELL-SPACING:cell-flow-reversed','cell-flow'],
]);
// Establish physical support roots before assembling their shared return.
const adjacencyOrder=['support-bridge','input-return','local-clamp','divider-junction','divider-return','resonator-cell','bias-bank','bias-orientation','vertical-decoupling','supply-return','local-names','output-cell','series-feed'];

// Dispatch only measured defects to existing typed primitives. Unknown
// findings at the active priority block automation; they are never skipped.
// Mixed known adjacency kinds can be repaired one whole cell at a time while
// every compiler/commit still reads the complete unfiltered workflow context.
export function selectAutomaticRepair(context){
	const queue=[...(context.actionQueue||[])].sort((a,b)=>a.priority-b.priority),row=queue[0];
	if(!row){if(context.state?.deviationCount>0)throw new Error('automatic repair lacks an actionable deviation queue');return null;}
	if(!row.deviations?.length)throw new Error('automatic repair lacks object-level deviations');
 if(queue.some(q=>q.token==='T-LABEL-CROWD'&&q.deviations.some(d=>d.kind==='local-support-name-corridor')))
  return {category:'local-names',cell:selectLocalNameCell(context)};
	if(row.token==='T-CELL-SPACING'&&row.deviations.some(d=>d.kind==='cell-overlap'))
		return {category:'support-partition',cell:selectSupportPartitionCell({...context,actionQueue:queue})};
	const categoryOf=d=>d.kind==='local-support-bridge-slack'&&row.deviations.some(n=>n.kind==='local-support-name-tail'&&n.designator===d.designator&&n.component===d.component)
		?'local-names':automaticKinds.get(row.token+':'+d.kind);
	for(const d of row.deviations)if(!categoryOf(d))throw new Error(`automatic repair lacks a primitive for ${row.token}:${d.kind}`);
	const category=row.token==='T-ADJACENCY'?[...new Set(row.deviations.map(categoryOf))].sort((a,b)=>adjacencyOrder.indexOf(a)-adjacencyOrder.indexOf(b))[0]:categoryOf(row.deviations[0]);
	const selected={...context,actionQueue:queue.map(q=>q===row?{...q,deviations:q.deviations.filter(d=>categoryOf(d)===category)}:q)};
	const cell=repairCategories[category].select(selected);
	if(!cell)throw new Error('automatic repair could not resolve a functional-cell target');
	return {category,cell};
}

// One continuous command, one functional cell per persisted transaction.
// Compile failure stops before commit; a failed commit is never retried here.
export function runCategoryRepair({repo,artifactDir,category,env=process.env,run=spawnSync,
	clock=()=>performance.now(),budgetMs=300000}) {
	const repair=repairCategories[category];
	if(!repair&&category!=='auto')throw new Error(`supported repair categories: auto, ${Object.keys(repairCategories).join(', ')}`);
	const started=clock(),stages=[],batches=[];
	const contextPath=path.join(artifactDir,'workflow-context.json'),auditPath=path.join(artifactDir,'workflow-audit.json');
	const performancePath=path.join(artifactDir,'fix-performance.json');
	const attemptId=`${Date.now()}-${process.pid}`,attemptPath=path.join(artifactDir,`fix-attempt-${attemptId}.json`);
	if(stamp(performancePath)){
		const prior=readJson(performancePath);
		writeFileSync(path.join(artifactDir,`fix-history-${String(prior.capturedAt||'unknown').replace(/[^0-9A-Za-z]/g,'-')}.json`),JSON.stringify(prior,null,2));
	}
	const transformPath=path.join(artifactDir,'category-repair-transform.mjs');
	const baseEnv={...env,EASYEDA_ARTIFACT_DIR:artifactDir};
	let boundEnv=baseEnv,identity=null,baseline=null,context=null;
	const record=(pass,error=null)=>{
		const durationMs=Math.max(0,Math.round(clock()-started));
		const measurement={schema:'easyeda-harness-category-performance/v1',category,pass,error,
			capturedAt:new Date().toISOString(),attemptId,attemptPath,identity,baseline,final:context?.state||null,batches,stages,
			durationMs,budgetMs,withinBudget:durationMs<=budgetMs,
			efficiencyVerified:pass&&batches.length>0&&durationMs<=budgetMs,
			scope:'fresh baseline through parameterized functional-cell repairs and final audit; excludes LLM/visual-inspection time'};
		writeFileSync(performancePath,JSON.stringify(measurement,null,2));
		writeFileSync(attemptPath,JSON.stringify(measurement,null,2));return measurement;
	};
	const invoke=(name,file,args,options={})=>{
		const start=clock();let result;
		try{result=run(process.execPath,[path.join(repo,file),...args],{cwd:artifactDir,env:{...boundEnv,...options.env},stdio:'inherit'});}
		finally{stages.push({name,durationMs:Math.max(0,Math.round(clock()-start)),exitCode:result?.status??null});}
		if(result?.error||(!options.allowRed&&result?.status!==0))throw new Error(`${name} failed: ${result?.error?.message||result?.status}`);
	};
	const check=()=>{
		const previous=stamp(contextPath);
		invoke('lint','wf.mjs',['lint'],{allowRed:true});
		if(!stamp(contextPath)||stamp(contextPath)===previous)throw new Error('repair baseline context is stale');
		context=readJson(contextPath);
		const report=readJson(context.artifacts.report);
		if(!context.document?.uuid||!report.windowId||report.document?.uuid!==context.document.uuid)
			throw new Error('repair baseline identity is incomplete');
		if(identity&&(context.document.uuid!==identity.documentUuid||report.windowId!==identity.windowId))
			throw new Error('repair document/window changed');
		identity={documentUuid:context.document.uuid,windowId:report.windowId};
		boundEnv={...baseEnv,EASYEDA_DOCUMENT_UUID:identity.documentUuid,EASYEDA_WINDOW_ID:identity.windowId};
		return context;
	};
	try{
		check();baseline=context.state;
		writeFileSync(path.join(artifactDir,'fix-baseline-context.json'),JSON.stringify(context,null,2));
		writeFileSync(path.join(artifactDir,`fix-baseline-${attemptId}.json`),JSON.stringify(context,null,2));
		for(;;){
			const choice=category==='auto'?selectAutomaticRepair(context):{category,cell:repair.select(context)};
			if(!choice?.cell)break;
			const {cell}=choice;
			writeFileSync(transformPath,repairCategories[choice.category].build(repo));
			const before=context.state.deviationCount;
			invoke(`compile:${cell}`,'compile.mjs',[transformPath],{env:{EASYEDA_REPAIR_CELL:cell,EASYEDA_REPAIR_STAGE:'1'}});
			check();
			if(context.state.deviationCount!==before)throw new Error('repair baseline changed after compilation');
			const writeCommand=repairCategories[choice.category].writeCommand||'commit';
			const verificationPath=path.join(artifactDir,writeCommand==='api'?'last-api-transaction.json':'last-commit-verification.json'),oldVerification=stamp(verificationPath);
			invoke(`${writeCommand}:${cell}`,'wf.mjs',[writeCommand,transformPath],{env:{EASYEDA_REPAIR_CELL:cell,EASYEDA_REPAIR_STAGE:'1'}});
			if(!stamp(verificationPath)||stamp(verificationPath)===oldVerification)throw new Error('persisted repair verification is stale');
			const verification=readJson(verificationPath);
			if(writeCommand==='api')verification.deliveryGate=verification.gate;
			if(verification.document?.uuid!==identity.documentUuid||verification.persistence?.pass!==true||verification.deliveryGate?.pass!==true)
				throw new Error('repair lacks persisted readback and ratchet evidence');
			const after=verification.afterGate?.deviationCount;
			if(!Number.isFinite(after)||after>=before)throw new Error('repair did not strictly reduce persisted deviation');
			if(verification.windowId){identity.windowId=verification.windowId;boundEnv.EASYEDA_WINDOW_ID=verification.windowId;}
			const evidencePath=path.join(artifactDir,`fix-batch-${attemptId}-${batches.length+1}.json`);
			writeFileSync(evidencePath,JSON.stringify(verification,null,2));
			batches.push({category:choice.category,cell,before,after,evidencePath});record(false);
			check();
		}
		if((context.state.deterministicConform??context.state.commercialConform)!==true)throw new Error('other categories remain; final audit is deferred');
		const oldAudit=stamp(auditPath);
		invoke('audit','wf.mjs',['audit']);
		if(!stamp(auditPath)||stamp(auditPath)===oldAudit)throw new Error('repair final audit artifact is stale');
		const audit=readJson(auditPath);
		if(audit.document?.uuid!==identity.documentUuid||audit.windowId!==identity.windowId||audit.pass!==true||audit.sourcePass!==true||!evaluateDeliveryGate(audit.live).pass)
			throw new Error('repair final audit did not prove commercial delivery');
		return {measurement:record(true),performancePath};
	}catch(error){record(false,error.message);throw error;}
}
