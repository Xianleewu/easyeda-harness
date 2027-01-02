import {referenceWindows} from './pcb_reference_window.mjs';
import {legendGeometry} from "./pcb_pad_legend.mjs";
import {trackDocument,timed,trackCapture,trackRatlines} from './efficiency.mjs';
import {detailedPcbFindings} from './editor_checks.mjs';
import {routeLines} from './pcb_route_limits.mjs';
import {solidLayer} from './pcb_solid.mjs';
import { writeFileSync } from 'node:fs';
import { executeCode } from './bridge_client.mjs';
import { viaDrills, boardFromOutlineSource, flattenPcbDrc } from './pcb_placement_qc.mjs';
import {readRecords} from './source_transaction.mjs';
import {canonicalPcbSource} from './pcb_layout_compile.mjs';
import {ratlineReadCode} from './pcb_ratline_readback.mjs';
import {provePlaneTree} from './pcb_plane_tree.mjs';

// Copies may retain the original PCB UUID. A window hint alone is insufficient.
export function pcbCandidateWindows(windows, windowId, projectUuid) {
	const active=windows.filter(w=>w.connected);
	if(!projectUuid)return active;
	const matches=active.filter(w=>w.windowId===windowId);
	if(!windowId||matches.length!==1)throw Error('Explicit PCB project needs its connected window');
	return matches;
}
export function assertPcbProject(doc, pcbUuid, projectUuid) {
	if(!projectUuid)return;
	if(doc?.documentType!==3||doc.uuid!==pcbUuid||doc.parentProjectUuid!==projectUuid)
		throw Error('Active PCB does not match the explicit project and board');
}

// Explicit targets must already be active. Keep the unbound discovery path
// separate so only that path can open or activate a document.
export async function probePcb({windowId,pcbUuid,projectUuid},run=executeCode){
 const options={windowId,timeoutMs:15000};
 if(!projectUuid){
  const {result}=await run('return await eda.dmt_Board.getAllBoardsInfo();',options);
  return result?.some(b=>b.pcb?.uuid===pcbUuid)?{windowId}:null;
 }
 const {result}=await run(`
 const check=${assertPcbProject.toString()};
 const pcb=${JSON.stringify(pcbUuid)},project=${JSON.stringify(projectUuid)};
 const first=await eda.dmt_SelectControl.getCurrentDocumentInfo();
 check(first,pcb,project);
 const found=(await eda.dmt_Board.getAllBoardsInfo()).some(b=>b.pcb?.uuid===pcb);
 const active=await eda.dmt_SelectControl.getCurrentDocumentInfo();
 check(active,pcb,project);
 if(first.tabId!==active.tabId)throw Error('PCB tab changed during discovery');
 return {found,active};`,options);
 assertPcbProject(result?.active,pcbUuid,projectUuid);
 return result.found===true?{windowId,active:result.active}:null;
}

export function extractBoardOutlineSources(source) {
	const found = [];
	for (const line of String(source || '').split('\n')) {
		const split = line.indexOf('||');
		if (split < 0) continue;
		try {
			const head = JSON.parse(line.slice(0, split));
			const payload = JSON.parse(line.slice(split + 2).replace(/\|$/, ''));
			if (head.type === 'POLY' && payload.layerId === 11 && Array.isArray(payload.path)) found.push(payload.path);
		} catch {}
	}
	return found;
}

export async function ensureActivePcb({ windowId = '', pcbUuid = '', timeoutMs = 30000 } = {}) {
	const read = async () => (await executeCode('return await eda.dmt_SelectControl.getCurrentDocumentInfo().catch(()=>null);', { windowId, timeoutMs })).result;
	let doc = await read();
	if (doc?.documentType === 3 && (!pcbUuid || doc.uuid === pcbUuid)) return doc;
	const inferred = pcbUuid || (doc?.documentType === 15 && String(doc.uuid || '').startsWith('2d-') ? String(doc.uuid).slice(3) : '');
	if (!inferred) throw new Error(`Active document is not a PCB and no PCB UUID was supplied: ${JSON.stringify(doc)}`);
	const tabId = (await executeCode(`return await eda.dmt_EditorControl.openDocument(${JSON.stringify(inferred)});`, { windowId, timeoutMs })).result;
	if (!tabId) throw new Error(`Cannot open PCB ${inferred}`);
	await executeCode(`await eda.dmt_EditorControl.activateDocument(${JSON.stringify(tabId)});return true;`, { windowId, timeoutMs });
	doc = await read();
	if (doc?.documentType !== 3 || doc.uuid !== inferred) throw new Error(`PCB activation failed: ${JSON.stringify(doc)}`);
	return doc;
}

const IDENTITY = `
const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
if(!d||d.documentType!==3)throw Error('active document is not PCB');`;
const GEOMETRY = `
const rb=v=>{if(!v)return null;const minX=v.minX??v.x,minY=v.minY??v.y,maxX=v.maxX??((v.x??0)+(v.width??0)),maxY=v.maxY??((v.y??0)+(v.height??0));return {minX,minY,maxX,maxY};};
const components=[],designators=[];
// Bound simultaneous editor reads across the entire component batch.
// Preserve pin order even when native bbox requests complete out of order.
let activeBoxes=0;
const pending=[];
const bboxFor=async id=>{
 if(activeBoxes===16)await new Promise(resolve=>pending.push(resolve));
 else activeBoxes++;
 try{return rb(await eda.pcb_Primitive.getPrimitivesBBox([id]));}
 finally{const next=pending.shift();if(next)next();else activeBoxes--;}
};
const selected=(await eda.pcb_PrimitiveComponent.getAll()).filter(c=>ids.includes(c.getState_PrimitiveId()));
await Promise.all(selected.map(async c=>{
 const id=c.getState_PrimitiveId(),ref=c.getState_Designator();
 const bbox=await bboxFor(id);
 const pads=await Promise.all((await c.getAllPins()).map(async p=>{
  const pid=p.getState_PrimitiveId();
  const geometry=typeof p.getState_Pad==='function'&&typeof p.getState_SpecialPad==='function'
   ?{shape:p.getState_Pad(),specialPad:p.getState_SpecialPad()??[]}: {};
  return {id:pid,number:p.getState_PadNumber(),net:p.getState_Net(),x:p.getState_X(),y:p.getState_Y(),
   layer:p.getState_Layer(),type:p.getState_PadType(),hole:p.getState_Hole(),...geometry,
   bbox:await bboxFor(pid)};
 }));
 components.push({id,ref,name:c.getState_Name?.(),x:c.getState_X(),y:c.getState_Y(),rotation:c.getState_Rotation(),layer:c.getState_Layer(),bbox,footprint:c.getState_Footprint?.(),model:c.getState_Model3D?.(),modelTransform:c.getState_OtherProperty?.()?.['3D Model Transform'],pads});
 for(const a of await eda.pcb_PrimitiveAttribute.getAll(id)) if(a.getState_Key?.()==='Designator'){
  const aid=a.getState_PrimitiveId(),ab=await bboxFor(aid);
  designators.push({id:aid,parent:id,ref,value:a.getState_Value?.(),visible:a.getState_ValueVisible?.(),x:a.getState_X?.(),y:a.getState_Y?.(),rotation:a.getState_Rotation?.(),layer:a.getState_Layer?.(),fontSize:a.getState_FontSize?.(),lineWidth:a.getState_LineWidth?.(),alignMode:a.getState_AlignMode?.(),bbox:ab});
 }
}));
return {components,designators};`;

export const readComponentGeometryCode=id=>'const ids='+JSON.stringify([id])+';'+GEOMETRY;

function usesSharedPlane(rows){
 const reference=rows.find(r=>r.head.type==='POUR')?.atom.netName;
 return reference&&rows.some(r=>r.head.type==='POURED')&&
  ['VIA','FILL'].every(t=>rows.some(r=>r.head.type===t&&r.atom.netName===reference));
}

export async function readPcbBatches(document,read,batchSize=32,{initialSource,includeNetlist=false}={}){
 if(!Number.isInteger(batchSize)||batchSize<1)throw Error('Invalid PCB read batch size');
 const guard=IDENTITY+`if(d.uuid!==${JSON.stringify(document.uuid)}||d.parentProjectUuid!==${JSON.stringify(document.parentProjectUuid)}||d.tabId!==${JSON.stringify(document.tabId)})throw Error('PCB window changed');`;
 const source=initialSource??await read(guard+'return await eda.sys_FileManager.getDocumentSource();','source');
 const rows=readRecords(source);
 const ids=rows.filter(r=>r.head.type==='COMPONENT').map(r=>r.head.id);
 const textIds=rows.filter(r=>r.head.type==='STRING'&&[3,4].includes(r.atom.layerId)).map(r=>r.head.id);
 const markingBoxes=[];
 for(let i=0;i<textIds.length;i+=batchSize){
  const batch=textIds.slice(i,i+batchSize);
  const boxes=await read(guard+'const ids='+JSON.stringify(batch)+';return await Promise.all(ids.map(async id=>{const b=await eda.pcb_Primitive.getPrimitivesBBox([id]);return {id,bbox:{minX:b.minX??b.x,minY:b.minY??b.y,maxX:b.maxX??b.x+b.width,maxY:b.maxY??b.y+b.height}}}));','markings-'+i);
  if(!Array.isArray(boxes)||boxes.length!==batch.length||boxes.some((b,j)=>b.id!==batch[j]))throw Error('Incomplete marking geometry');
  markingBoxes.push(...boxes);
 }
 const components=[],designators=[];
 for(let i=0;i<ids.length;i+=batchSize){
  const batch=ids.slice(i,i+batchSize);
  // Some MCP transports shorten nested arrays above 200 entries. A
  // serialized batch keeps every pad or fails JSON parsing as a whole.
  const response=await read(guard+'const ids='+JSON.stringify(batch)+';return JSON.stringify(await (async()=>{'+GEOMETRY+'})());','geometry-'+i);
  const data=typeof response==='string'?JSON.parse(response):response;
  if(!Array.isArray(data?.components)||!Array.isArray(data.designators)||JSON.stringify(data.components.map(c=>c.id).sort())!==JSON.stringify([...batch].sort()))
   throw Error('Incomplete PCB batch at '+i+': '+batch.join(','));
  const byId=new Map(data.components.map(c=>[c.id,c]));
  for(const id of batch){
   const part=byId.get(id);
   if(part.pads?.some(p=>p?.__truncatedItems!=null))throw Error('Truncated PCB pads at '+id);
   components.push(part);
  }
  designators.push(...data.designators);
 }
 const shared=usesSharedPlane(rows);
 const needEdges=!!shared||includeNetlist;
 const after=await read(guard+`
const edgesText=${needEdges?'JSON.stringify('+ratlineReadCode(document)+')':'null'};
const drc=await eda.pcb_Drc.checkDetailed({includeGroups:false});
const netlistText=${includeNetlist?"JSON.stringify(await eda.pcb_Net.getNetlist('JLCEDA'))":"null"};
const finalSource=await eda.sys_FileManager.getDocumentSource();
const finalDocument=await eda.dmt_SelectControl.getCurrentDocumentInfo();
if(finalDocument?.documentType!==3||finalDocument.uuid!==d.uuid||finalDocument.parentProjectUuid!==d.parentProjectUuid||finalDocument.tabId!==d.tabId)throw Error('PCB changed during capture');
return {source:finalSource,edgesText,netlistText,drcText:JSON.stringify(drc)};`,'DRC');
 // Some gateways truncate nested arrays at 200 items. Encode in the editor
 // so loss of a single row makes the response invalid, never partially green.
 if(typeof after.drcText==='string')after.drc=detailedPcbFindings(JSON.parse(after.drcText));
 const ratlines=needEdges?JSON.parse(after.edgesText):null;
 if(needEdges&&!Array.isArray(ratlines))throw Error('Missing ratlines');
 const beforeRows=canonicalPcbSource(source),afterRows=canonicalPcbSource(after.source);
 if(beforeRows!==afterRows){
  const old=new Set(JSON.parse(beforeRows).map(r=>JSON.stringify(r)));
  const changed=JSON.parse(afterRows).filter(r=>!old.delete(JSON.stringify(r)));
  const removed=[...old].map(s=>JSON.parse(s));
  const paths=(a,b,key='')=>{
   if(a===b)return [];
   if(!a||!b||typeof a!=='object'||typeof b!=='object')return [key];
   return [...new Set([...Object.keys(a),...Object.keys(b)])].flatMap(k=>paths(a[k],b[k],key?key+'.'+k:k));
  };
  const keys=changed.concat(removed).slice(0,6).map(r=>{
   const prev=removed.find(v=>v.head.type===r.head.type&&v.head.id===r.head.id);
   return [r.head.type,r.head.id,r.atom.x,r.atom.y,prev===r?'removed':!prev?'added':paths(prev,r).slice(0,3)];
  });
  throw Error('PCB source changed during geometry/DRC capture: '+JSON.stringify(keys));
 }
 trackRatlines(ratlines);
 trackCapture('pcb',beforeRows,()=>JSON.stringify({components,designators,markingBoxes}));
 return {document,components,designators,source,drc:after.drc,...(includeNetlist?{netlists:JSON.parse(after.netlistText)}:{}),...(ratlines?{ratlines}:{}),...(textIds.length?{markingBoxes}:{})};
}

export function buildPcbSnapshot(result,{allowUnoutlined=false,now=new Date().toISOString()}={}){
	if(result?.document?.documentType!==3||typeof result.source!=='string')throw Error('Incomplete PCB source/document evidence');
	if(!Array.isArray(result.components)||!Array.isArray(result.designators)||!Array.isArray(result.drc))throw Error('Incomplete PCB geometry or native DRC evidence');
	const records=readRecords(result.source),head=records.filter(r=>r.head.type==='DOCHEAD');
	if(head.length!==1||head[0].atom.docType!=='PCB'||head[0].atom.uuid!==result.document.uuid)throw Error('PCB source/document identity mismatch');
	const validateRows=rows=>{for(const row of rows){
		if(row?.__truncatedItems!=null)throw Error('Truncated native PCB DRC response, total '+row.total);
		if(Array.isArray(row?.list)){validateRows(row.list);}else if(!row?.errorType)throw Error('Unrecognized native PCB DRC record');
	}};
	validateRows(result.drc);
	const sourceIds=records.filter(r=>r.head.type==='COMPONENT').map(r=>r.head.id).sort(),liveIds=result.components.map(c=>c.id).sort();
	if(JSON.stringify(sourceIds)!==JSON.stringify(liveIds))throw Error('Incomplete PCB source/component coverage');
	const outlineSources=extractBoardOutlineSources(result.source),boards=outlineSources.map(boardFromOutlineSource).filter(board=>board&&!board.unsupported);
	if(boards.length!==1&&!allowUnoutlined)throw Error(`Expected exactly one supported PCB outline, found ${boards.length}`);
	const snapshot={referenceWindows:referenceWindows(records),capturedAt:now,document:result.document,board:boards.length===1?boards[0]:null,
		outlineCoverage:{sourceCount:outlineSources.length,supportedCount:boards.length,complete:outlineSources.length===1&&boards.length===1},
		fills:records.filter(r=>r.head.type==='FILL'&&solidLayer(r.atom.layerId)).map(r=>({id:r.head.id,...r.atom})),
		regions:records.filter(r=>r.head.type==='REGION').map(r=>({id:r.head.id,...r.atom})),
        silkPaths:legendGeometry(records),
		markingBoxes:result.markingBoxes||[],freePads:records.filter(r=>r.head.type==='PAD').map(r=>({id:r.head.id,...r.atom})),
		routeLines:routeLines(records),viaDrills:viaDrills(records),components:result.components,designators:result.designators,drc:{findings:flattenPcbDrc(result.drc),verified:true,mode:'strict-detailed',raw:result.drc}};
	if(result.ratlines){
	 snapshot.ratlines=result.ratlines;
	 if(!usesSharedPlane(records))return snapshot;
	 try{snapshot.drc.planeTree=provePlaneTree(snapshot,result.source,result.ratlines);}
	 catch(error){snapshot.drc.planeError=error.message;}
	}
	return snapshot;
}

export async function capturePcbSnapshot({ windowId = '', pcbUuid = '', timeoutMs = 120000, outFile = '',allowUnoutlined=false,projectUuid,active } = {}) {
	const document = projectUuid ? active : await ensureActivePcb({ windowId, pcbUuid, timeoutMs });
	assertPcbProject(document,pcbUuid,projectUuid);
	trackDocument(document);
	const result = await readPcbBatches(document,async (code,stage)=>{
		try{return (await timed(stage==='DRC'?'pcbDrc':'pcbRead',()=>executeCode(code,{windowId,timeoutMs}))).result;}
		catch(error){throw Error('PCB capture '+stage+': '+error.message);}
	});
	let captured;
	try { captured=buildPcbSnapshot(result,{allowUnoutlined}); }
	catch(error) {
		if(outFile)writeFileSync(outFile+'.rejected.json',JSON.stringify(result),{mode:0o600});
		const shape=Array.isArray(result.drc)?'array '+result.drc.length:typeof result.drc;
		throw Error(error.message+' (DRC '+shape+', '+result.components.length+' components, '+result.designators.length+' designators)');
	}
	const snapshot = {
		...captured,
		document,
		components: result.components,
		designators: result.designators,
	};
	if (outFile){
		snapshot.sourceArtifact=outFile.replace(/\.json$/,'')+'.source.txt';
		writeFileSync(snapshot.sourceArtifact,result.source,'utf8');
		writeFileSync(outFile, JSON.stringify(snapshot, null, 2), 'utf8');
	}
	return snapshot;
}
