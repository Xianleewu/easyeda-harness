import {readRecords} from './source_transaction.mjs';
import {judgePcbPlacement} from './pcb_placement_qc.mjs';
import {isMountingHole,mountingKeepout,mountingRegions} from './pcb_mounting.mjs';
import {detailedPcbFindings} from './editor_checks.mjs';
import {checkNativeFill} from './pcb_copper_compile.mjs';
const encode=rows=>rows.map(({head,atom})=>JSON.stringify(head)+'||'+JSON.stringify(atom)).join('|\n');
const core=rows=>rows.filter(r=>r.head.type!=='POURED');
export function compileMounting(source,snapshot,plan){
 const policy=plan.policy,seats=policy.mountingSeats;
 if(policy.stage!=='routed'||policy.requireMountingHoles!==true||snapshot.freePads.length||
    !seats?.length||seats.length>12||seats.some(s=>typeof s.name!=='string'||!/^[A-Za-z0-9_-]{1,20}$/.test(s.name)))
  throw Error('Require a first set of named mounting holes on a routed board');
 const baselineReport=judgePcbPlacement(snapshot,policy);
 const freePads=seats.map(({x,y,drill,name})=>({id:name,centerX:x,centerY:y,layerId:12,plated:false,netName:'',
  hole:{holeType:'ROUND',width:drill,height:drill},defaultPad:{padType:'ELLIPSE',width:drill,height:drill}}));
 const candidate={...snapshot,freePads,regions:[...(snapshot.regions??[]),...mountingRegions(seats)]};
 return {policy,source,snapshot:candidate,baselineReport,report:judgePcbPlacement(candidate,policy),mounts:seats};
}
export function verifyMountingGroup(source,current,seats,created,canonical){
 const original=core(readRecords(source)),rows=core(readRecords(current));
 if(created?.length!==seats.length)throw Error('Missing mounting primitives');
 const ids=new Set();
 for(const [i,s] of seats.entries()){
  const result=created[i],pad=rows.find(r=>r.head.id===result.pad);
  if(pad?.head.type!=='PAD'||!isMountingHole(pad.atom,s))
   throw Error('Native NPTH mismatch '+s.name+' '+JSON.stringify(pad)?.slice(0,720));
  ids.add(result.pad);
  for(const layer of [1,2]){
   const r=result.regions.find(p=>p.layer===layer);
   const path=Array.isArray(r?.shape?.[0])?r.shape[0]:r?.shape;
   if(!r||!rows.some(t=>t.head.id===r.id&&t.head.type==='REGION'&&mountingKeepout(t.atom,s,layer))||
      r.rules?.length!==1||r.rules[0]!==7||path?.length!==4||path[0]!=='CIRCLE'||
      ![s.x,s.y,s.reserve/2].every((v,k)=>Math.abs(path[k+1]-v)<.001))
    throw Error('Invalid mounting keepout '+JSON.stringify([r,rows.find(t=>t.head.id===r?.id)])?.slice(0,840));
   ids.add(r.id);
  }
 }
 if(ids.size!==seats.length*3||canonical(encode(rows.filter(r=>!ids.has(r.head.id))))!==canonical(encode(original)))
  throw Error('Unexpected non-fill changes in mounting group');
 return encode(rows);
}
export async function applyMountingGroup({source,seats,run,canonical}){
 const read=()=>run('return await eda.sys_FileManager.getDocumentSource();');
 if(canonical(await read())!==canonical(source))throw Error('Changed before mounting');
 const group=await run('if(!eda.sys_Environment.isOnlineMode())return null;return await eda.pcb_Document.beginCommandGroup("Mounting holes");');
 if(!group?.groupId)throw Error('No online mounting group');
 const key=JSON.stringify(group.groupId);
 let committed=false;
 try{
  const created=[];
  for(const s of seats){
   const result=await run(`const {x,y,drill,name,reserve}=${JSON.stringify(s)};
   const pad=await eda.pcb_PrimitivePad.create(12,"",x,y,0,["ELLIPSE",drill,drill],"",["ROUND",drill],0,0,0,false,0);
   if(!pad)return null;
   const regions=[];
   for(const l of [1,2]){
    const shape=eda.pcb_MathPolygon.createPolygon(["CIRCLE",x,y,reserve/2]);
    const a=await eda.pcb_PrimitiveRegion.create(l,shape,[7],name+"_"+l,1,false);
    if(!a)return null;
    regions.push({id:a.getState_PrimitiveId(),layer:a.getState_Layer(),rules:a.getState_RuleType(),shape:a.getState_ComplexPolygon().getSource()});
   }
   return {pad:pad.getState_PrimitiveId(),regions};`);
   if(!result)throw Error('Native mounting primitives rejected at '+s.name);
   created.push(result);
  }
  const target=verifyMountingGroup(source,await read(),seats,created,canonical);
  if(await run('return await eda.pcb_Document.commitCommandGroup('+key+');')!==true)throw Error('Mounting group refused');
  committed=true;
  await run('return (await eda.pcb_PrimitivePour.rebuildAllCopperRegions()).length;');
  await new Promise(r=>setTimeout(r,1900));
  const drc=detailedPcbFindings(JSON.parse(await run('return JSON.stringify(await eda.pcb_Drc.checkDetailed({includeGroups:false}));')));
  if(drc.length)throw Error('Mounting DRC '+drc.length+' '+JSON.stringify(drc.slice(0,2)).slice(0,760));
  return checkNativeFill(target,await read(),canonical);
 }catch(e){
  const ok=await run(committed?'return await eda.pcb_Document.undoLastCommandGroup();':'return await eda.pcb_Document.rollbackCommandGroup('+key+');');
  if(!ok||canonical(await read())!==canonical(source))throw Error('Mounting rollback mismatch after '+e.message);
  throw e;
 }
}
