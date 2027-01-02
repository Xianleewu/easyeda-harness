import {stableSourceContent} from './source_transaction.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { executeCode, callGateway } from './bridge_client.mjs';
import { loadAndVerifyWorkflowReceipt } from './workflow_receipt.mjs';

const refOf = item => String(item?.ref || item?.designator || '').trim();
const padNumber = item => String(item?.number ?? '').trim();
const line = (type,ticket,id,atom) => `${JSON.stringify({type,ticket,id})}||${JSON.stringify(atom)}|`;

// A ready tab can still serve an uninitialized editor template.
export function assertPcbSourceIdentity(snapshot, pcbUuid, projectUuid) {
	const doc=snapshot?.document;
	if(!pcbUuid || !projectUuid || doc?.documentType!==3 || doc.uuid!==pcbUuid ||
		doc.parentProjectUuid!==projectUuid || doc.tabId!==pcbUuid+'@'+projectUuid)
		throw Error('PCB document identity mismatch');
	const [key,value]=String(snapshot?.source||'').split('\n',1)[0].split('||');
	let head,body;
	try { head=JSON.parse(key); body=JSON.parse(value.replace(/\|\s*$/,'')); } catch {}
	if(head?.type!=='DOCHEAD' || body?.docType!=='PCB' || body.uuid!==pcbUuid)
		throw Error('PCB source identity unavailable or stale: expected '+pcbUuid+', got '+(body?.uuid||'<blank>'));
}

export function materializeEmptyPcbSource(source, components) {
	const rows=String(source||'').trimEnd().split('\n');
	let ticket=0;
	for(const row of rows){try{const split=row.indexOf('||');if(split>0)ticket=Math.max(ticket,Number(JSON.parse(row.slice(0,split)).ticket)||0);}catch{}}
	let serial=0;
	const fresh=()=> (++serial).toString(16).padStart(16,'0');
	const nets=new Set();
	for(const row of rows){
		const h=JSON.parse(row.split('||')[0]);
		if(h.type==='COMPONENT')throw Error('Expected empty PCB');
		if(h.type==='NET')nets.add(JSON.parse(h.id)[1]);
	}
	for(const item of components||[])for(const net of Object.values(item.nets||{})){
		if(!net||nets.has(net))continue;
		nets.add(net);
		rows.push(line('NET',++ticket,JSON.stringify(['NET',net]),{netType:null,specialColor:null,retLine:true,differentialName:null,isPositiveNet:false,equalLengthGroupName:null}));
	}
	for(let i=0;i<(components||[]).length;i++){
		const item=components[i],ref=refOf(item),profile=item.footprintOverride;
		if(!ref||!profile?.uuid||!profile?.deviceUuid)throw new Error(`complete catalog footprint/device evidence is required for ${ref||'?'}`);
		const pads=profile.pads,ids=new Set();
		if(!Array.isArray(pads)||!pads.length)throw Error('Footprint pad evidence missing: '+ref);
		for(const pad of pads){
			if(!pad.id||ids.has(pad.id)||!padNumber(pad))throw Error('Invalid footprint pad: '+ref+' '+pad.id);
			ids.add(pad.id);
		}
		for(const pin of new Set([...(item.pins||[]),...Object.keys(item.nets||{})]))
			if(!pads.some(pad=>padNumber(pad)===String(pin)))throw Error('Footprint pad missing: '+ref+' '+pin);
		const id=fresh(),x=profile.x??1000+(i%5)*1000,y=profile.y??-(1000+Math.floor(i/5)*1000),unique=item.uniqueId||fresh();
		if(!Number.isFinite(x)||!Number.isFinite(y))throw Error('Invalid PCB coordinates: '+ref);
		const pinSwapInfo=Object.fromEntries(pads.map(pad=>[id+pad.id,{pinClass:'',differentialPairClass:''}]));
		const deviceName=JSON.stringify({name:item.component?.name||ref,source:'',uuid:profile.deviceUuid});
		rows.push(line('COMPONENT',++ticket,id,{partitionId:'',groupId:0,layerId:1,x,y,angle:0,attrs:{'Unique ID':unique,'Channel ID':item.channelId||'',DeviceName:deviceName},locked:false,zIndex:-1,pinSwap:false,pinSwapInfo,footprintPrimitives:true}));
		let local=10000;
		const attrId=()=>{while(ids.has('e'+local))local++;return id+'e'+local++;};
		rows.push(line('ATTR',++ticket,attrId(),{partitionId:'',groupID:0,parentId:id,layerId:3,x:null,y:null,key:'Footprint',value:profile.uuid,keyVisible:false,valueVisible:false,fontFamily:'default',fontSize:39.3701,strokeWidth:4.9213,bold:0,italic:0,origin:'LEFT_BOTTOM',angle:0,reverse:false,expansion:0,mirror:false,locked:false,zIndex:-1,specialColor:null}));
		rows.push(line('ATTR',++ticket,attrId(),{partitionId:'',groupID:0,parentId:id,layerId:3,x:x-50,y:y+50,key:'Designator',value:ref,keyVisible:false,valueVisible:true,fontFamily:'default',fontSize:39.3701,strokeWidth:4.9213,bold:0,italic:0,origin:'LEFT_BOTTOM',angle:0,reverse:false,expansion:0,mirror:false,locked:false,zIndex:-1,specialColor:null}));
		rows.push(line('ATTR',++ticket,attrId(),{partitionId:'',groupID:0,parentId:id,layerId:3,x:null,y:null,key:'Device',value:profile.deviceUuid,keyVisible:false,valueVisible:false,fontFamily:'default',fontSize:39.3701,strokeWidth:4.9213,bold:0,italic:0,origin:'LEFT_BOTTOM',angle:0,reverse:false,expansion:0,mirror:false,locked:false,zIndex:-1,specialColor:null}));
		for(const pad of pads){
			const pin=padNumber(pad),net=item.nets?.[pin];
			if(net)rows.push(line('PAD_NET',++ticket,JSON.stringify(['PAD_NET',id,pin,pad.id]),{partitionId:'',padNet:String(net),padLen:null,propagationDelay:null,attrsMap:{}}));
		}
	}
	return rows.join('\n')+'\n';
}

export function verifyPcbImport(expected, actual) {
	const deviations = [];
	const expectedByRef = new Map();
	for (const item of expected || []) {
		const ref = refOf(item);
		if (!ref) { deviations.push({ kind: 'schematic-designator-missing' }); continue; }
		if (expectedByRef.has(ref)) deviations.push({ kind: 'schematic-designator-duplicate', ref });
		expectedByRef.set(ref, item);
		if (!item.footprint?.uuid || !item.footprint?.name) deviations.push({ kind: 'schematic-footprint-missing', ref });
	}
	const actualByRef = new Map();
	for (const item of actual || []) {
		const ref = refOf(item);
		if (!ref) { deviations.push({ kind: 'pcb-designator-missing' }); continue; }
		if (actualByRef.has(ref)) deviations.push({ kind: 'pcb-designator-duplicate', ref });
		actualByRef.set(ref, item);
	}
	for (const [ref, schematic] of expectedByRef) {
		const pcb = actualByRef.get(ref);
		if (!pcb) { deviations.push({ kind: 'pcb-component-missing', ref }); continue; }
		if (!pcb.footprint?.uuid || !pcb.footprint?.name) deviations.push({ kind: 'pcb-footprint-missing', ref });
		const actualPads = new Set((pcb.pads || []).map(padNumber).filter(Boolean));
		if (!actualPads.size) deviations.push({ kind: 'pcb-footprint-empty', ref });
		for (const number of schematic.pins || []) if (!actualPads.has(String(number)))
			deviations.push({ kind: 'pcb-pad-missing-for-symbol-pin', ref, pin: String(number) });
		const expectedFootprint=schematic.footprintOverride?.uuid||schematic.footprint?.uuid;
		if(expectedFootprint && pcb.footprint?.uuid && expectedFootprint!==pcb.footprint.uuid)
			deviations.push({kind:'pcb-footprint-mismatch',ref,expected:expectedFootprint,actual:pcb.footprint.uuid});
		for(const pad of pcb.pads||[]){
			const number=padNumber(pad),actual=String(pad.net||''),net=String(schematic.nets?.[number]||'');
			if(actual!==net)deviations.push({kind:'pcb-pad-net-mismatch',ref,pin:number,pad:pad.id,expected:net,actual});
		}
	}
	for (const ref of actualByRef.keys()) if (!expectedByRef.has(ref)) deviations.push({ kind: 'pcb-component-unexpected', ref });
	return { pass: deviations.length === 0, deviations, expected: expectedByRef.size, actual: actualByRef.size };
}

// The active page alone cannot represent a multi-sheet board.
export function completePcbInventory(netlist,page,libraryUuid){
 const entries=new Map();
 for(const [id,item] of Object.entries(netlist.components||{})){
  const p=item.props||{},ref=p.Designator;
  if(String(p['Convert to PCB']).toLowerCase()==='no')continue;
  if(!ref||entries.has(ref))throw Error('Missing or duplicate fitted designator: '+ref);
  const pins=Object.keys(item.pinInfoMap||{});
  if(!pins.length)throw Error('Missing schematic pins: '+ref);
  entries.set(ref,{id,ref,channelId:p['Channel ID']||'',uniqueId:p['Unique ID']||id,name:p.Name||'',
   footprint:{uuid:p.Footprint,name:p.FootprintName,libraryUuid},component:{uuid:p.Device,libraryUuid},
   pins,nets:Object.fromEntries(pins.map(n=>[n,item.pinInfoMap[n]?.net||'']))});
 }
 for(const c of page){
  const expected=entries.get(c.ref);
  if(!expected||c.pins.some(pin=>!expected.pins.includes(pin)))throw Error('Page/netlist mismatch: '+c.ref);
  if(c.footprint?.uuid&&expected.footprint.uuid!==c.footprint.uuid)throw Error('Footprint mismatch: '+c.ref);
  entries.set(c.ref,{...c,channelId:expected.channelId,pins:expected.pins,nets:expected.nets});
 }
 return [...entries.values()];
}

const SCHEMATIC_INVENTORY = `
const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
if(!d||d.documentType!==1)throw Error('active document is not schematic');
const netFile=await eda.sch_ManufactureData.getNetlistFile();
if(!netFile)throw Error('authoritative schematic netlist is unavailable');
const netlist=JSON.parse(await netFile.text());
const components=[];
for(const c of await eda.sch_PrimitiveComponent.getAll()){
  if(c.componentType==='sheet'||c.componentType==='netflag'||c.componentType==='netport')continue;
  if(c.getState_AddIntoPcb?.()===false)continue;
  const ref=c.getState_Designator?.()||c.designator||'';
  const footprint=c.getState_Footprint?.(),component=c.getState_Component?.();
  const pins=(await c.getAllPins().catch(()=>[]))||[];
  components.push({id:c.getState_PrimitiveId?.()||c.primitiveId,ref,name:c.getState_Name?.()||'',uniqueId:c.getState_UniqueId?.()||'',footprint,component,
    pins:pins.map(p=>String(p.getState_PinNumber?.()||p.pinNumber||'')).filter(Boolean)});
}
return {document:d,components:(${completePcbInventory.toString()})(netlist,components,d.parentProjectUuid)};`;

const PCB_INVENTORY = `
const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
if(!d||d.documentType!==3)throw Error('active document is not PCB');
const components=[];
for(const c of await eda.pcb_PrimitiveComponent.getAll()){
  const pads=[];
  for(const p of (await c.getAllPins().catch(()=>[]))||[])pads.push({number:String(p.getState_PadNumber?.()||''),net:p.getState_Net?.()||''});
  components.push({id:c.getState_PrimitiveId?.(),ref:c.getState_Designator?.()||'',footprint:c.getState_Footprint?.(),pads});
}
return {document:d,source:await eda.sys_FileManager.getDocumentSource(),components};`;

export async function activateTabAndPoll(tabId, expectedUuid, expectedType, {
	windowId, timeoutMs = 45000, execute = executeCode,
	wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
	// activateDocument only switches an already-open tab. A cold EasyEDA restart has
	// no PCB tab yet, so fall back to openDocument using the stable document UUID.
	const activation = await execute(`return await eda.dmt_EditorControl.activateDocument(${JSON.stringify(tabId)}).catch(()=>false);`, { windowId, timeoutMs: 5000 });
	if (activation.result !== true) {
		await execute(`return await eda.dmt_EditorControl.openDocument(${JSON.stringify(expectedUuid)});`, { windowId, timeoutMs: 30000 });
	}
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		await wait(1000);
		const doc = (await execute('return await eda.dmt_SelectControl.getCurrentDocumentInfo().catch(()=>null);', { windowId, timeoutMs: 5000 })).result;
		if (doc?.uuid === expectedUuid && doc.documentType === expectedType) return doc;
	}
	throw new Error(`document activation timed out: ${expectedUuid}`);
}

export function nativeImportCommand(doc,schematicUuid,source) {
 if(!doc?.uuid||!doc.parentProjectUuid||!schematicUuid||!source)throw Error('Incomplete native import identity');
 return `const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
 if(d?.uuid!==${JSON.stringify(doc.uuid)}||d.documentType!==3||d.parentProjectUuid!==${JSON.stringify(doc.parentProjectUuid)})throw Error('PCB identity changed');
 const stable=${stableSourceContent.toString()};
 if(stable(await eda.sys_FileManager.getDocumentSource())!==stable(${JSON.stringify(source)}))throw Error('PCB source changed');
 const imported=await eda.pcb_Document.importChanges(${JSON.stringify(schematicUuid)},true);
 if(imported!==true)throw Error('Native PCB import declined');
 if((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.tabId!==d.tabId)throw Error('PCB changed before save');
 if(await eda.pcb_Document.save()!==true)throw Error('Native PCB save failed');
 return true;`;
}

export async function importWithGateway(doc,schematicUuid,windowId,send=callGateway){
 if(!windowId||!doc?.uuid||!doc.parentProjectUuid||!doc.tabId||!schematicUuid||doc.documentType!==3)
    throw Error('Missing gateway PCB identity');
 const reply=await send('eda_pcb',{window:windowId,action:'import_changes',pcbUuid:doc.uuid,
   schematicUuid,force:true,createIfMissing:false},610000,'pcb-transaction');
 if(!reply?.ok||reply.pendingConfirmation||reply.applied!==true)
    throw Error('PCB gateway import unconfirmed: '+(reply?.error?.code||reply?.code||JSON.stringify(reply).slice(0,250)));
 return {method:'eda_pcb',applied:true,warnings:reply.warnings||[]};
}

// Each catalog call runs separately. A pinned editor can still switch tabs.
export function pcbWriteGuard(doc) {
 if(!doc?.uuid||!doc.parentProjectUuid||doc.documentType!==3||!doc.tabId)
  throw Error('Missing PCB write identity');
 return `const active=await eda.dmt_SelectControl.getCurrentDocumentInfo();
 if(active?.uuid!==${JSON.stringify(doc.uuid)}||active.documentType!==3||
    active.parentProjectUuid!==${JSON.stringify(doc.parentProjectUuid)}||
    active.tabId!==${JSON.stringify(doc.tabId)})throw Error('PCB identity changed');`;
}

export async function syncPcbFromSchematic({ netlistDrc=null,gateway=false,native=false, pcbUuid, outDir, windowId = '', repo, receiptPath, contextPath, tokenEvidencePath, footprintMapPath = '' } = {}) {
	if (!pcbUuid) throw new Error('pcb-sync requires --pcb <uuid>');
	mkdirSync(outDir, { recursive: true });
	const schematic = (await executeCode(SCHEMATIC_INVENTORY, { windowId, timeoutMs: 40000 })).result;
	if (!schematic?.document?.uuid || !schematic.components?.length) throw new Error('schematic inventory is incomplete');
	const boards = (await executeCode('return await eda.dmt_Board.getAllBoardsInfo();', { windowId, timeoutMs: 15000 })).result || [];
	const board = boards.find(item => item?.pcb?.uuid === pcbUuid && (item?.schematic?.page || []).some(page => page.uuid === schematic.document.uuid));
	const schematicUuid = board?.schematic?.uuid;
	if (!schematicUuid) throw new Error('PCB is not associated with the active schematic page through a Board');
	const source = (await executeCode('return await eda.sys_FileManager.getDocumentSource();', { windowId, timeoutMs: 30000 })).result;
	loadAndVerifyWorkflowReceipt({ receiptPath, contextPath, tokenEvidencePath, repo, documentUuid: schematic.document.uuid, source });
	const tokenEvidence = JSON.parse(readFileSync(tokenEvidencePath, 'utf8').replace(/^\uFEFF/, ''));
	const footprintProfiles = new Map((tokenEvidence.connectorFootprintProfiles || []).map(profile => [String(profile.ref), profile]));
	const explicitFootprints = footprintMapPath ? JSON.parse(readFileSync(footprintMapPath, 'utf8').replace(/^\uFEFF/, '')) : {};
	for (const item of schematic.components) {
		const profile = explicitFootprints[item.ref] || footprintProfiles.get(item.ref);
		const uuid=profile?.uuid||profile?.footprintUuid;
		if (uuid) item.footprintOverride = { libraryType:'4', libraryUuid:profile.libraryUuid || '', uuid, deviceUuid:profile.deviceUuid||profile.componentUuid||'',pads:profile.pads,x:profile.x,y:profile.y };
	}
	const missing = schematic.components.filter(c => !c.footprint?.uuid || !c.footprint?.name);
	if (missing.length) throw new Error(`schematic components lack footprint association: ${missing.map(refOf).join(',')}`);
	const initialTab = schematic.document.tabId;
	const pcbTab = schematic.document.parentProjectUuid ? `${pcbUuid}@${schematic.document.parentProjectUuid}` : '';
	if (!pcbTab) throw new Error('cannot derive PCB tab identity from the active project');
	await activateTabAndPoll(pcbTab, pcbUuid, 3, { windowId });
	let before, writeStarted=false;
	try {
		before = (await executeCode(PCB_INVENTORY, { windowId, timeoutMs: 40000 })).result;
		assertPcbSourceIdentity(before,pcbUuid,schematic.document.parentProjectUuid);
		const guard=pcbWriteGuard(before.document);
		const stamp = new Date().toISOString().replace(/[:.]/g, '-');
		const prefix = path.join(outDir, `pcb-sync-${stamp}`);
		writeFileSync(`${prefix}-before.txt`, before.source, 'utf8');
		writeFileSync(`${prefix}-schematic.json`, JSON.stringify(schematic, null, 2), 'utf8');
		let result;
		if (native) {
            if(before.document.parentProjectUuid!==schematic.document.parentProjectUuid)throw Error('PCB project changed');
            const delta=verifyPcbImport(schematic.components,before.components);
            result={mode:'native-import',before:delta.deviations.length};
            if(netlistDrc){
                const evidence=JSON.parse(readFileSync(netlistDrc,'utf8'));
                requireNetlistMismatch(before,evidence,readFileSync(evidence.sourceArtifact,'utf8'));
                result.reason='native-netlist-drc';
            }
            if(!delta.pass||netlistDrc){
                if(gateway){
                  const current=(await executeCode(PCB_INVENTORY,{windowId,timeoutMs:20000})).result;
                  if(current.document?.tabId!==before.document.tabId||current.document.parentProjectUuid!==before.document.parentProjectUuid||
                     stableSourceContent(current.source)!==stableSourceContent(before.source))throw Error('PCB changed before gateway import');
                  result.gateway=await importWithGateway(before.document,schematicUuid,windowId);
                  const inspected=(await executeCode(PCB_INVENTORY,{windowId,timeoutMs:20000})).result;
                  assertPcbSourceIdentity(inspected,pcbUuid,schematic.document.parentProjectUuid);
                  const v=verifyPcbImport(schematic.components,inspected.components);
                  if(!v.pass)throw Error('Gateway PCB inventory incomplete: '+JSON.stringify(v.deviations.slice(0,3)));
                  await executeCode(`const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();if(d?.tabId!==${JSON.stringify(before.document.tabId)}||d.parentProjectUuid!==${JSON.stringify(before.document.parentProjectUuid)})throw Error('PCB changed before gateway save');if(await eda.pcb_Document.save()!==true)throw Error('PCB save failed');return true;`,{windowId,timeoutMs:20000,writeContext:'pcb-transaction'});
                }else await executeCode(nativeImportCommand(before.document,schematicUuid,before.source),{windowId,timeoutMs:30000,writeContext:'pcb-transaction'});
                await new Promise(resolve=>setTimeout(resolve,2200));
                const closed=await executeCode(`return await eda.dmt_EditorControl.closeDocument(${JSON.stringify(before.document.tabId)});`,{windowId,timeoutMs:12000});
                if(closed.result!==true)throw Error('PCB close failed after native import');
                await executeCode(`return await eda.dmt_EditorControl.openDocument(${JSON.stringify(pcbUuid)});`,{windowId,timeoutMs:20000});
                await activateTabAndPoll(pcbTab,pcbUuid,3,{windowId});
            }
        } else if (before.components.length) {
			const preVerification=verifyPcbImport(schematic.components,before.components);
			if (preVerification.pass) {
				result={mode:'already-synchronized',preserved:before.components.length};
			} else {
				// Stale components from another schematic revision cannot be repaired by
				// merely changing hidden footprint attributes. Recreate each part from its
				// catalog device so EasyEDA materializes real footprint primitives/pads.
				const specs=schematic.components.map((item,index)=>({
					ref:item.ref,uniqueId:item.uniqueId||'',nets:item.nets||{},index,
					libraryUuid:item.footprintOverride?.libraryUuid,
					deviceUuid:item.footprintOverride?.deviceUuid,
				}));
				if(specs.some(x=>!x.libraryUuid||!x.deviceUuid))throw new Error('catalog device binding is required to rebuild a stale PCB');
				// The bridge has a fixed per-request timeout. Keep every catalog operation
				// bounded and sequential; a long monolithic request can outlive its rollback.
				writeStarted=true;
				await executeCode(`${guard}const old=await eda.pcb_PrimitiveComponent.getAll();if(old.length&&await eda.pcb_PrimitiveComponent.delete(old)!==true)throw Error('stale PCB component removal failed');return old.length;`,{windowId,timeoutMs:20000,writeContext:'pcb-transaction'});
				const rebuilt=[];
				for(const s of specs){
					const x=400+(s.index%5)*450,y=-(300+Math.floor(s.index/5)*350);
					const made=(await executeCode(`${guard}const s=${JSON.stringify(s)};const c=await eda.pcb_PrimitiveComponent.create({libraryUuid:s.libraryUuid,uuid:s.deviceUuid},1,${x},${y},0,false);if(!c)throw Error('catalog PCB component create failed: '+s.ref);const id=c.getState_PrimitiveId?.();const changed=await eda.pcb_PrimitiveComponent.modify(id,{designator:s.ref,uniqueId:s.uniqueId||null});if(!changed)throw Error('PCB component identity update failed: '+s.ref);const edits=[];for(const p of await changed.getAllPins().catch(()=>[])||[]){const n=String(p.getState_PadNumber?.()||'');if(s.nets[n])edits.push(eda.pcb_PrimitivePad.modify(p,{net:s.nets[n]}));}const done=await Promise.all(edits);if(done.some(x=>!x))throw Error('PCB pad net update failed: '+s.ref);const fresh=await eda.pcb_PrimitiveComponent.get(id);return {ref:fresh?.getState_Designator?.()||'',id};`,{windowId,timeoutMs:25000,writeContext:'pcb-transaction'})).result;
					rebuilt.push(made);
				}
				await executeCode(`${guard}if(await eda.pcb_Document.save()!==true)throw Error('PCB save failed');return true;`,{windowId,timeoutMs:20000,writeContext:'pcb-transaction'});
				result={mode:'catalog-device-rebuild',created:rebuilt.length,beforeComponents:before.components.length};
			}
		} else {
			const candidateSource=materializeEmptyPcbSource(before.source,schematic.components);
			writeFileSync(`${prefix}-candidate.txt`,candidateSource,'utf8');
			writeStarted=true;
			await executeCode(`${guard}if(await eda.sys_FileManager.setDocumentSource(${JSON.stringify(candidateSource)})!==true)throw Error('PCB candidate source failed');if(await eda.pcb_Document.save()!==true)throw Error('PCB save failed');return true;`,{windowId,timeoutMs:30000,writeContext:'pcb-transaction'});
			result={mode:'deterministic-empty-pcb-source-materialization',created:schematic.components.length};
		}
		let after,verification;
		await new Promise(resolve=>setTimeout(resolve,3000));
		after=(await executeCode(PCB_INVENTORY,{windowId,timeoutMs:20000})).result;
		assertPcbSourceIdentity(after,pcbUuid,schematic.document.parentProjectUuid);
		verification=verifyPcbImport(schematic.components,after.components);
		writeFileSync(`${prefix}-after.txt`, after.source, 'utf8');
		writeFileSync(`${prefix}-report.json`, JSON.stringify({ board:board.name, schematic: schematic.document, schematicUuid, pcb: after.document, result, verification, components: after.components }, null, 2), 'utf8');
		writeFileSync(path.join(outDir, 'last-pcb-sync.json'), JSON.stringify({ board:board.name, schematic: schematic.document, schematicUuid, pcb: after.document, result, verification, components: after.components, artifacts: { prefix } }, null, 2), 'utf8');
		if (!verification.pass) throw new Error(`PCB import verification failed: ${JSON.stringify(verification.deviations.slice(0, 20))}`);
		console.log(`PCB sync passed: ${verification.actual}/${verification.expected} components; every schematic pin has a real PCB pad`);
		return { verification, after };
	} catch (error) {
		if (!native && writeStarted && before?.source) {
			await executeCode(`${guard}if(await eda.sys_FileManager.setDocumentSource(${JSON.stringify(before.source)})!==true)throw Error('PCB rollback source failed');if(await eda.pcb_Document.save()!==true)throw Error('PCB rollback save failed');return true;`, { windowId, timeoutMs: 60000, writeContext: 'rollback-transaction' });
   const restored=(await executeCode(PCB_INVENTORY,{windowId,timeoutMs:20000})).result;
   assertPcbSourceIdentity(restored,pcbUuid,schematic.document.parentProjectUuid);
   if(stableSourceContent(restored.source)!==stableSourceContent(before.source))
    throw Error('PCB rollback readback differs from the backup',{cause:error});
  }
  throw error;
	} finally {
		if (initialTab) await activateTabAndPoll(initialTab, schematic.document.uuid, 1, { windowId, timeoutMs: 30000 }).catch(()=>{});
	}
}

// Pin membership alone misses native import findings after a property edit.
export function requireNetlistMismatch(before,evidence,source){
 const d=before.document;
 if(!d?.uuid||!d.parentProjectUuid||d.documentType!==3||evidence.document?.uuid!==d.uuid||
    evidence.document.parentProjectUuid!==d.parentProjectUuid||evidence.document.documentType!==3||
    !source||stableSourceContent(source)!==stableSourceContent(before.source)||
    !evidence.drc?.findings?.some(x=>x.errorType==='Netlist Error'&&x.ruleName==='Import Changes'&&
      x.obj1Type==='Schematic Netlist'&&x.obj2Type==='PCB Netlist'))throw Error('Expected a bound native import finding');
}
