import {readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {stableSourceContent} from './source_transaction.mjs';
import {readCloudPcb} from './pcb_cloud_check.mjs';

// Persist the user's current editor state only. No import, repair or release.
export function checkpointCode(ctx,snapshot,source,env){
  const d=ctx.document;
  if(!d?.uuid||!d.parentProjectUuid||!d.tabId||d.documentType!==3||
     !ctx.windowId||ctx.windowId!==env.EASYEDA_WINDOW_ID||d.uuid!==env.EASYEDA_DOCUMENT_UUID||
     d.parentProjectUuid!==env.EASYEDA_PROJECT_UUID||snapshot.document?.uuid!==d.uuid||
     snapshot.document.parentProjectUuid!==d.parentProjectUuid||snapshot.document.tabId!==d.tabId||
     !snapshot.drc?.verified||!source.startsWith('{"type":"DOCHEAD"')||
     JSON.parse(source.split('\n')[0].split('||')[1].replace(/\|$/,'')).uuid!==d.uuid)
    throw Error('Missing bound PCB check');
  return `const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if(!eda.sys_Environment.isOnlineMode()||doc?.documentType!==3||doc.uuid!==${JSON.stringify(d.uuid)}||
       doc.tabId!==${JSON.stringify(d.tabId)}||doc.parentProjectUuid!==${JSON.stringify(d.parentProjectUuid)})
      throw Error('PCB identity changed');
    if((${stableSourceContent.toString()})(await eda.sys_FileManager.getDocumentSource())!==${JSON.stringify(stableSourceContent(source))})
      throw Error('PCB changed since capture');
    return await eda.pcb_Document.save();`;
}

export async function saveCheckpoint(outDir,env,run){
  const file=name=>path.join(outDir,name);
  const json=name=>JSON.parse(readFileSync(file(name),'utf8'));
  const ctx=json('pcb-context.json'),d=ctx.document;
  const source=readFileSync(file('pcb-snapshot.source.txt'),'utf8');
  const code=checkpointCode(ctx,json('pcb-snapshot.json'),source,env);
  const backup=await run(`return await (${readCloudPcb.toString()})(eda,${JSON.stringify(d.parentProjectUuid)},${JSON.stringify(d.uuid)});`);
  if(!backup.result)throw Error('Missing cloud PCB backup');
  writeFileSync(file('pre-save.cloud.txt'),backup.result,{flag:'wx',mode:0o600});
  const {result}=await run(code,{writeContext:'pcb-transaction',timeoutMs:25000});
  if(result!==true)throw Error('Save unconfirmed. Inspect cloud without repeating save');
  return {document:d,saveAcknowledged:true,cloudVerified:false,deliveryVerified:false};
}

export async function reopenCheckpoint(outDir,env){
  const {reloadSavedSource}=await import('./reload_binding.mjs');
  const file=name=>path.join(outDir,name);
  const ctx=JSON.parse(readFileSync(file('pcb-context.json'),'utf8'));
  const expectedSource=readFileSync(file('pcb-snapshot.source.txt'),'utf8');
  checkpointCode(ctx,JSON.parse(readFileSync(file('pcb-snapshot.json'),'utf8')),expectedSource,env);
  const backup=readFileSync(file('pre-save.cloud.txt'),'utf8');
  if(!backup.startsWith('{"type":"DOCHEAD"')||JSON.parse(backup.split('\n')[0].split('||')[1]).uuid!==ctx.document.uuid)
    throw Error('Missing matching checkpoint backup');
  const binding=await reloadSavedSource({windowId:ctx.windowId,document:ctx.document,expectedSource});
  writeFileSync(file('checkpoint-reopened.txt'),binding.sourceContent,{flag:'wx',mode:0o600});
  return {document:binding.document,windowId:binding.windowId,readback:binding.persistence};
}

// For session navigation only. A reopened, unchanged editor can omit archive
// defaults and children of a superseded footprint on a surviving component.
// A mapped pad, a live layer, or any nondefault selector is never exempt.
export function checkpointResidue(diff,snapshot,live,cloud){
  const rows=s=>s.split('\n').filter(Boolean).map(l=>{
    const [h,a]=l.split('||');
    return [JSON.parse(h),JSON.parse(a.replace(/\|$/,''))];
  });
  const materials=rows(live),archived=rows(cloud);
  return diff.every(({id,type,expected,actual})=>{
    if(!actual)return false;
    if(type==='LAYER'){
      const [kind,n]=JSON.parse(id);
      return !expected&&kind==='LAYER'&&actual.layerType==='CUSTOM'&&actual.use===false&&actual.show===false&&
        !archived.some(([h,a])=>h.type!=='LAYER'&&a.layerId===n);
    }
    if(type==='RULE_SELECTOR'){
      return id===JSON.stringify(['RULE_SELECTOR',['NET','']])&&
        JSON.stringify(expected)===JSON.stringify({ruleOrder:4,ruleKeyValue:{NET_LENGTH_TOLERANCE:['default',null]},copperValue:{},innerPlaneValue:{},parent:null})&&
        JSON.stringify(actual)===JSON.stringify({ruleOrder:4,ruleKeyValue:{},copperValue:{COPPER:'default'},innerPlaneValue:{PLANE:'default'}});
    }
    if(type!=='PAD_NET'||expected||actual.partitionId!==''||actual.padLen!==null||
       actual.propagationDelay!==null||JSON.stringify(actual.attrsMap)!=='{}')return false;
    const [key,parent,n,stale]=JSON.parse(id);
    const parts=snapshot.components.filter(c=>c.id===parent);
    if(key!=='PAD_NET'||!parent||!stale||parts.length!==1)return false;
    const pads=parts[0].pads.filter(p=>String(p.number)===n);
    if(pads.length!==1||!pads[0].id.startsWith(parent)||pads[0].id===parent+stale)return false;
    const current=JSON.stringify([key,parent,n,pads[0].id.slice(parent.length)]);
    return [materials,archived].every(records=>{
      const matches=records.filter(([h])=>h.type==='PAD_NET'&&h.id===current);
      return matches.length===1&&matches[0][1].padNet===pads[0].net;
    });
  });
}

export async function verifyCheckpointNavigation(dir,source,doc,live,cloud,diff){
  const {equivalentPcbSource}=await import('./pcb_layout_compile.mjs');
  const read=name=>readFileSync(path.join(dir,name),'utf8');
  const snapshot=JSON.parse(read('pcb-snapshot.json'));
  if(snapshot.document.uuid!==doc.uuid||snapshot.document.parentProjectUuid!==doc.parentProjectUuid||
     !equivalentPcbSource(source,read('pcb-snapshot.source.txt'))||
     !equivalentPcbSource(source,read('checkpoint-reopened.txt'))||
     !checkpointResidue(diff,snapshot,live,cloud))
    throw Error('Unconfirmed checkpoint or unexpected cloud data');
  return {pass:true,verifiedReopen:true,archiveOnly:diff.length};
}
