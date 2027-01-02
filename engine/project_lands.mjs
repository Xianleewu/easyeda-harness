// Project-local land pattern maintenance. No personal or system library writes.
import {readRecords,stableSourceContent} from './source_transaction.mjs';
import {executeCode} from './bridge_client.mjs';
import {loadAndVerifyWorkflowReceipt} from './workflow_receipt.mjs';
import {writeFileSync,readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import path from 'node:path';
import {trimSilkSource,verifySilkTrial,silkOperations} from './pcb_silk_clearance.mjs';
export function landKey(type,id,a,silk=false){
 // The footprint editor rounds five-place paste coordinates on import.
 // Resolve decimal ties toward +infinity, including negative positions.
 if(silk&&type==='FILL'&&a.layerId===7&&Array.isArray(a.path)&&a.path.every(l=>Array.isArray(l)&&l[2]==='L'))
  a={...a,path:a.path.map(l=>l.map(v=>Number.isFinite(v)&&Number(v.toFixed(5))===v?
    Math.round(Math.round(v*1e5)/10)/1e4:v))};
 if(silk&&type==='POLY'&&a.layerId===48&&Array.isArray(a.path)&&a.path[2]==='L'&&
    a.path.length>=9&&a.path.length%2===1&&a.path.every((v,i)=>i===2||Number.isFinite(v))&&
    a.path[0]===a.path.at(-2)&&a.path[1]===a.path.at(-1)){
  const reverse=a.path.slice(0,3);
  for(let i=a.path.length-4;i>=3;i-=2)reverse.push(a.path[i],a.path[i+1]);
  reverse.push(...a.path.slice(0,2));
  if(JSON.stringify(reverse)<JSON.stringify(a.path))a={...a,path:reverse};
 }
 if(type==='PAD'&&a.defaultPad?.padType==='RECT'&&a.defaultPad.radius===undefined)
  a={...a,defaultPad:{...a.defaultPad,radius:0}};
 const common=[type,type==='PAD'?a.num:id,a.layerId];
 if(type==='PAD')return [...common,a.num,a.centerX,a.centerY,a.padAngle,a.hole?.holeType==='ROUND'&&a.layerId===1&&a.hole.width===0&&a.hole.height===0?null:a.hole?.holeType==='ROUND'?[a.hole.holeType,a.hole.width,a.hole.height]:a.hole,a.defaultPad,a.specialPad,a.padType,a.plated,a.topPasteExpansion,a.topSolderExpansion];
 const path=type==='FILL'&&Array.isArray(a.path)&&a.path[2]==='L'&&Number.isFinite(a.path[0])?[a.path]:a.path;
 if(type==='FILL'&&Array.isArray(path)&&path.every(l=>l[2]==='L'&&l.slice(3).every(Number.isFinite))){
  const normalize=l=>{
   const pts=[l.slice(0,2)];
   for(let i=3;i<l.length;i+=2)pts.push(l.slice(i,i+2));
   if(pts.length>1&&JSON.stringify(pts[0])===JSON.stringify(pts.at(-1)))pts.pop();
   return pts.map((p,i)=>[p,pts[(i+1)%pts.length]].sort()).sort();
  };
  return [...common,a.netName,a.width,a.fillStyle,path.map(normalize)];
 }
 return [...common,a.netName,a.width,a.fillStyle,a.path,a.startX,a.startY,a.endX,a.endY];
}
export const geometry=(s,silk=false)=>JSON.stringify(readRecords(s.split('\n').filter(l=>!l.endsWith('|||')).join('\n')).filter(r=>['PAD','LINE','POLY','FILL','VIA','REGION','STRING','ARC'].includes(r.head.type)).map(r=>landKey(r.head.type,r.head.id,r.atom,silk)).sort((a,b)=>a[1].localeCompare(b[1])),(_,v)=>typeof v==='number'?+v.toFixed(4):v);
// With no hole the editor drops sub-grid drill offsets and emits default metadata.
export function projectedSurfacePad(input){
 const p={...input};
 if(!p.hole&&p.layerId===1){
  if(p.defaultPad?.padType==='RECT'&&p.defaultPad.radius===undefined)p.defaultPad={...p.defaultPad,radius:0};
  for(const k of ['padOffsetX','padOffsetY'])if(Math.abs(p[k])<=0.001)p[k]=0;
  if(p.relativeAngle===null)p.relativeAngle=0;
  if(p.propagationDelay===0)delete p.propagationDelay;
  if(isDeepStrictEqual(p.attrsMap,{}))delete p.attrsMap;
  if(isDeepStrictEqual(p.unusedInnerLayers,[]))delete p.unusedInnerLayers;
  for(const k of ['topPasteExpansion','bottomPasteExpansion'])if(Number.isFinite(p[k]))p[k]=+p[k].toFixed(9);
 }
 return p;
}
export function verifyPasteTrial(members,name,proof){
 if(!members.length||!Array.isArray(proof)||proof.length!==members.length*2)throw Error('Incomplete paste trial');
 for(const {props:p,pinInfoMap:pins} of members){
  const ref=p.Designator;
  if(p.FootprintName!==name||p['Convert to PCB']!=='yes'||p['Add into BOM']!=='yes'||
    (p.DNP&&p.DNP!=='no')||Object.keys(pins).length!==2)throw Error('Unverified assembly '+ref);
  for(const pad of ['1','2']){
   const entries=proof.filter(r=>r.ref===ref&&r.pad===pad),r=entries[0];
   if(entries.length!==1||r.before!==0||r.after!==1||![1,2].includes(r.side)||
      !r.net||pins[pad]?.net!==r.net||!Array.isArray(r.rect)||r.rect.length!==4||
      !r.rect.every(Number.isFinite)||r.rect[0]>=r.rect[2]||r.rect[1]>=r.rect[3])
    throw Error('Missing native paste proof for '+ref+'.'+pad);
  }
 }
}
export function projectLandSource(source,{uuid,name,lands,restorePaste}){
 const rows=readRecords(source),doc=rows.find(r=>r.head.type==='DOCHEAD')?.atom;
 const pads=rows.filter(r=>r.head.type==='PAD');
 if(!uuid||!name||doc?.uuid!==uuid||doc.docType!=='FOOTPRINT'||!rows.some(r=>r.head.type==='META'&&r.atom.title===name)||
    !pads.length||pads.length>2||new Set(pads.map(p=>p.atom.num)).size!==pads.length||
    pads.some(({atom:p})=>!p.num||p.locked||p.netName||p.specialPad?.length||p.padType!=='NORMAL')||
    rows.some(r=>['VIA','REGION'].includes(r.head.type)))throw Error('Unsupported land pattern '+name);
 if(restorePaste){
  if(lands||pads.length!==2||rows.some(r=>[7,8].includes(r.atom.layerId)&&r.head.type!=='LAYER'))
   throw Error('Custom paste or incompatible operation '+name);
  for(const {head,atom:a} of pads){
   if(!head.id||!['1','2'].includes(a.num)||a.layerId!==1||a.hole||a.defaultPad?.padType!=='RECT'||
      ![a.defaultPad.width,a.defaultPad.height].every(n=>Number.isFinite(n)&&n>0)||
      ![a.topPasteExpansion,a.bottomPasteExpansion].every(n=>Number.isFinite(n)&&n< -3900))
    throw Error('Expected suppressed rectangular SMD land '+name+' '+head.id);
  }
  return rows.map(({head,atom,raw})=>head.type!=='PAD'?raw:JSON.stringify(head)+'||'+
   JSON.stringify({...atom,topPasteExpansion:0,bottomPasteExpansion:0})+'|').join('\n')+'\n';
 }
 const drop=rows.filter(({head:h,atom:a})=>a.layerId===3&&['POLY','LINE','FILL'].includes(h.type));
 if(!drop.length||drop.some(r=>r.atom.locked))throw Error('No removable silk on '+name);
 if(lands){
  if(lands.length!==pads.length||rows.some(r=>['FILL','POLY','LINE'].includes(r.head.type)&&[1,2,5,6,7,8,12].includes(r.atom.layerId)))throw Error('Extra copper or mask on '+name);
  for(const {atom:p} of pads){
   const spec=lands.find(l=>l.num===p.num);
   if(!spec||p.layerId!==12||!p.hole||p.padAngle%180||![spec.width,spec.height,spec.radius].every(Number.isFinite)||
    Math.min(spec.width,spec.height)<30||Math.max(spec.width,spec.height)>250||spec.radius<0||spec.radius>40)
    throw Error('Unverified solder land '+p.num);
   Object.assign(p,{layerId:1,hole:null,padOffsetX:0,padOffsetY:0,relativeAngle:null,
    defaultPad:{padType:'RECT',width:spec.width,height:spec.height,radius:spec.radius},
    topSolderExpansion:2,topPasteExpansion:-3937.008,bottomPasteExpansion:0,bottomSolderExpansion:0});
  }
  if(pads.length===2){
   const [a,b]=pads.map(r=>r.atom);
   if(Math.abs(a.centerX-b.centerX)-(a.defaultPad.width+b.defaultPad.width)/2<12)
    throw Error('Insufficient wire separation');
  }
 }else if(pads.length!==2||pads.some(p=>p.atom.layerId!==1))throw Error('Expected two SMD pads');
 return rows.filter(r=>!drop.includes(r)).map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)+'|').join('\n')+'\n';
}
export async function applyProjectLands(plan,{outDir,documentUuid,windowId,repo,receiptPath,contextPath}){
 const ctx=JSON.parse(readFileSync(contextPath)),doc=ctx.document;
 if(!windowId||!plan.project||doc.documentType!==1||doc.uuid!==documentUuid||doc.parentProjectUuid!==plan.project||
  !plan.items?.length||plan.items.length!==1||new Set(plan.items.map(x=>x.uuid)).size!==plan.items.length)throw Error('Project footprint context mismatch');
 const guard=`const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
 if(!eda.sys_Environment.isOnlineMode()||d?.parentProjectUuid!==${JSON.stringify(plan.project)}||d.uuid!==${JSON.stringify(documentUuid)}||d.documentType!==1)throw Error('Project changed');`;
 const run=async(code,write=false)=>(await executeCode(guard+code,{windowId,timeoutMs:24000,...(write?{writeContext:'api-transaction'}:{})})).result;
 const page=()=>run('return await eda.sys_FileManager.getDocumentSource();');
 const source=await page();
 loadAndVerifyWorkflowReceipt({receiptPath,contextPath,repo,documentUuid,source,tokenEvidencePath:process.env.EASYEDA_TOKEN_EVIDENCE});
 const netlist=JSON.parse(readFileSync(ctx.artifacts.netlist));
 const rows=plan.items.map(x=>{
  const members=Object.values(netlist.components).filter(c=>c.props.Footprint===x.uuid);
  if(!members.length||!isDeepStrictEqual(members.map(c=>c.props.Designator).sort(),x.members.slice().sort())||
     members.some(c=>x.trimSilk?c.props.FootprintName!==x.name||c.props['Convert to PCB']!=='yes':
      x.lands?(c.props['Add into BOM']!=='no'||c.props['Supplier Part']):!/^([RC]|DCR)/.test(c.props.Designator)))
    throw Error('Footprint user mismatch '+x.name);
  if(x.trimSilk){
   const snapshot=JSON.parse(readFileSync(x.snapshotFile));
   verifySilkTrial(x,plan.project,snapshot,JSON.parse(readFileSync(x.trialFile)));
   return {...x,after:trimSilkSource(x.source,x,snapshot)};
  }
  if(x.restorePaste)verifyPasteTrial(members,x.name,x.restorePaste);
  return {...x,after:projectLandSource(x.source,x)};
 });
 const prefix=path.join(outDir,'project-land-'+Date.now());
 const save=(s,r)=>writeFileSync(prefix+'-'+s+'.json',JSON.stringify(r),{mode:0o600,flag:'wx'});
 save('preflight',rows);
 const get=uuid=>run(`return await eda.lib_Footprint.getDocumentSource(${JSON.stringify(uuid)},'project');`);
 const write=async(x,before,after)=>{
  const ids=readRecords(before).filter(r=>r.head.type==='POLY'&&r.atom.layerId===3).map(r=>r.head.id);
  const silk=x.trimSilk?silkOperations(before,after):null;
  const code=`const id=${JSON.stringify(x.uuid)},read=()=>eda.lib_Footprint.getDocumentSource(id,'project');
 if(await read()!==${JSON.stringify(before)})throw Error('Land changed');
 const opened=await eda.lib_Footprint.openInEditor(id,'project'),tab=typeof opened==='string'?opened:opened?.tabId;
 if(!tab)throw Error('No local footprint editor');
 const get=()=>eda.sys_FileManager.getDocumentSource();
 const records=s=>s.trim().split('\\n').map(line=>{const i=line.indexOf('||');return [JSON.parse(line.slice(0,i)),JSON.parse(line.slice(i+2).replace(/\\|$/,''))]});
 const paste=${!!x.restorePaste};
 const core=s=>JSON.stringify(records(s).filter(([h,a])=>['PAD','LINE','POLY','FILL','VIA','REGION','STRING','ARC'].includes(h.type)).map(([h,a])=>[...(${landKey.toString()})(h.type,h.id,a,!!silk),...((paste||silk)&&h.type==="PAD"?[h.id,a.bottomPasteExpansion,a.bottomSolderExpansion,a.locked]:[])]).sort((a,b)=>a[1].localeCompare(b[1])),(_,v)=>typeof v==='number'?+v.toFixed(4):v);
 const silk=${JSON.stringify(silk)},created=[];
 const applySilk=async ops=>{
  const api=eda.pcb_PrimitivePolyline;
  if(ops.remove.length&&!await api.delete(ops.remove))return false;
  for(const item of ops.replace){
   const polygon=eda.pcb_MathPolygon.createPolygon(item.path);
   if(!polygon||!await api.modify(item.id,{polygon}))return false;
  }
  for(const item of ops.add){
   const shape=eda.pcb_MathPolygon.createPolygon(item.path);
   const fresh=shape&&await api.create('',3,shape,item.width,false);
   const id=fresh?.getState_PrimitiveId();
   if(!id)return false;
   created.push([item.id,id]);
  }
  return true;
 };
 let status,detail;
 try{
  await new Promise(r=>setTimeout(r,1200));
  const initial=await get(),doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if(doc?.tabId!==tab||doc.documentType!==4||tab!==id+'@'+d.parentProjectUuid||!['PCB','FOOTPRINT'].includes(records(initial)[0][1].docType)||records(initial)[0][1].uuid!==id||core(initial)!==core(${JSON.stringify(before)}))return JSON.stringify({status:'identity or geometry changed',source:initial,doc});
  const target=${JSON.stringify(after)};
  const updatePaste=async source=>{
   for(const [h,a] of records(source))if(h.type==='PAD'){
    const solderMaskAndPasteMaskExpansion={
     topSolderMask:a.topSolderExpansion,bottomSolderMask:a.bottomSolderExpansion,
     topPasteMask:a.topPasteExpansion,bottomPasteMask:a.bottomPasteExpansion};
    const pad=await eda.pcb_PrimitivePad.get(h.id);
    if(!pad||pad.getState_PrimitiveId()!==h.id)return false;
    const edit=pad.toAsync();
    // Pad getters round to tenths of a mil. Replay full-precision source geometry.
    edit.setState_X(a.centerX);edit.setState_Y(a.centerY);
    edit.setState_Pad(["RECT",a.defaultPad.width,a.defaultPad.height,a.defaultPad.radius]);
    edit.setState_SolderMaskAndPasteMaskExpansion(solderMaskAndPasteMaskExpansion);
    await edit.done();
   }
   return true;
  };
  if(silk){
   status=await applySilk(silk);
  }else if(paste){
   status=await updatePaste(target);
  }else if(${!!x.lands||!ids.length}){
   const oldPads=records(initial).filter(([h])=>h.type==='PAD').map(([h])=>h.id);
   if(!${ids.length})throw Error('Cannot reconstruct unknown prior land');
   status=await eda.pcb_PrimitivePolyline.delete(${JSON.stringify(ids)})&&await eda.pcb_PrimitivePad.delete(oldPads);
   if(status)for(const [h,a]of records(target))if(h.type==='PAD'){
    const p=a.defaultPad;
    if(!await eda.pcb_PrimitivePad.create(1,a.num,a.centerX,a.centerY,0,['RECT',p.width,p.height,p.radius],'',null,0,0,0,true,0,undefined,{topPasteMask:a.topPasteExpansion,topSolderMask:a.topSolderExpansion},null,false))status=false;
   }
  }else status=await eda.pcb_PrimitivePolyline.delete(${JSON.stringify(ids)});
  const candidate=await get();
  const realized=created.length?records(target).map(([h,a])=>{
   const newId=created.find(([old])=>old===h.id)?.[1];
   return JSON.stringify(newId?{...h,id:newId}:h)+'||'+JSON.stringify(a)+'|';
  }).join('\\n'):target;
  if(!status||core(candidate)!==core(realized)){
   if(core(candidate)!==core(initial)){
    if(silk){
     const orig=new Map(records(initial).filter(([h])=>h.type==='POLY').map(([h,a])=>[h.id,a.path]));
     await applySilk({remove:created.map(pair=>pair[1]),add:[],replace:silk.replace.map(({id})=>({id,path:orig.get(id)}))});
    }else if(paste)await updatePaste(initial);
    else await eda.sys_FileManager.setDocumentSource(initial);
    const restored=await get();
    if(core(restored)!==core(initial))return JSON.stringify({status:'Editor restoration mismatch',source:initial,detail:candidate,restored});
   }
   return JSON.stringify({status:'editor projection '+status,source:initial,detail:candidate});
  }
  if(await eda.pcb_Document.save()!==true)throw Error('Land save rejected');
  await new Promise(r=>setTimeout(r,800));detail=await get();
 }finally{
  await eda.dmt_EditorControl.closeDocument(tab);await eda.dmt_EditorControl.activateDocument(d.tabId);
 }
 return JSON.stringify({status,source:await read(),detail,created});`;
  return run(code,true).then(JSON.parse);
 };
 const pads=s=>readRecords(s).filter(r=>r.head.type==='PAD').map(r=>[r.head.id,projectedSurfacePad(r.atom)]).sort(([a],[b])=>a.localeCompare(b));
 const same=(a,b)=>geometry(a,!!rows[0].trimSilk)===geometry(b,!!rows[0].trimSilk)&&(!(rows[0].restorePaste||rows[0].trimSilk)||isDeepStrictEqual(pads(a),pads(b)));
 const submitted=[];
 try{
  for(const x of rows){
   const raw=await get(x.uuid);
   if(!same(raw,x.source))throw Error('Stale footprint '+x.name);
   const proposed=x.trimSilk?trimSilkSource(raw,x,JSON.parse(readFileSync(x.snapshotFile))):projectLandSource(raw,x);
   if(!same(proposed,x.after))throw Error('Stale candidate '+x.name);
   if(x.trimSilk){x.source=raw;x.after=proposed;}
   const result=await write(x,raw,x.after);save(x.uuid,result);
   if((x.restorePaste||x.trimSilk)&&result.status!==true){
    if(!same(await get(x.uuid),raw))throw Error('Library restoration mismatch '+x.uuid);
    throw Error('Land editor failed '+result.status+'; saved library unchanged');
   }
   if(result.status!==true)throw Error('Land editor failed '+result.status);
   if(x.trimSilk){
    const ids=new Map(result.created);
    if(!isDeepStrictEqual([...ids.keys()],silkOperations(raw,x.after).add.map(r=>r.id)))
     throw Error('Split stroke identity mismatch');
    x.after=readRecords(x.after).map(({head,atom,raw})=>ids.has(head.id)?
     JSON.stringify({...head,id:ids.get(head.id)})+'||'+JSON.stringify(atom)+'|':raw).join('\n')+'\n';
   }
   if(!same(result.source,raw))submitted.push(x);
   if(!same(result.source,x.after))throw Error('Unexpected project land readback '+x.name+' '+result.status);
  }
  if(stableSourceContent(await page())!==stableSourceContent(source))throw Error('Page changed during library transaction');
  for(const x of rows)if(!same(await get(x.uuid),x.after))throw Error('Unstable footprint '+x.name);
 }catch(error){
  for(const x of submitted.reverse()){
   const raw=await get(x.uuid);
   if(!same(raw,x.after))throw Error('Unrecognized footprint residue '+x.uuid+' '+error.message);
   if(!same((await write(x,raw,x.source)).source,x.source))throw Error('Land restoration failed '+x.uuid);
  }
  throw error;
 }finally{writeFileSync(receiptPath,JSON.stringify({invalidated:'project footprint operation'}));}
 const proof=rows.map(x=>({uuid:x.uuid,name:x.name,instances:x.members.length,sourceVerified:true}));
 save('proof',proof);console.log(JSON.stringify(proof));return proof;
}
