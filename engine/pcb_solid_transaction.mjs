import {readRecords} from './source_transaction.mjs';
import {judgePcbPlacement} from './pcb_placement_qc.mjs';
import {routeLines} from './pcb_route_limits.mjs';
import {validateCopper,checkNativeFill} from './pcb_copper_compile.mjs';
import {detailedPcbFindings} from './editor_checks.mjs';
import {checkSolidCopper,fillAtom} from './pcb_solid.mjs';
import {createHash} from 'node:crypto';
const encode=rows=>rows.map(({head,atom})=>JSON.stringify(head)+'||'+JSON.stringify(atom)).join('|\n');
const core=rows=>rows.filter(r=>r.head.type!=='POURED');
const attrs=rows=>rows.filter(r=>r.head.type==='FILL'&&[1,2].includes(r.atom.layerId)).map(r=>({id:r.head.id,...r.atom}));
export function compileSolids({source,snapshot,records,plan}){
 const {policy,remove,regions}=plan;
 if(!Array.isArray(remove)||!remove.length||remove.length>512||new Set(remove).size!==remove.length||
   !Array.isArray(regions)||!regions.length||regions.length>64||policy.stage!=='routed'||
   !snapshot.drc.verified||snapshot.drc.findings.length)throw Error('Invalid solid copper batch');
 const nets=new Set(plan.pairs.flatMap(p=>[p.p,p.n]));
 const selected=records.filter(r=>r.head.type==='LINE'&&remove.includes(r.head.id));
 if(selected.length!==remove.length||selected.some(({atom:a})=>a.locked||a.groupId||nets.has(a.netName)||
    !regions.some(r=>r.layer===a.layerId&&r.net===a.netName)))throw Error('Unbound power track removal');
 const rows=core(records).filter(r=>!selected.includes(r)),existing=new Set(rows.map(r=>r.head.id));
 let ticket=Math.max(...records.map(r=>r.head.ticket||0));
 for(const region of regions){
  const atom=fillAtom(region),id=createHash('sha256').update(JSON.stringify(atom)).digest('hex').slice(0,16);
  if(nets.has(atom.netName)||existing.has(id))throw Error('Duplicate or signal copper patch');
  existing.add(id);
  rows.push({head:{type:'FILL',id,ticket:++ticket},atom});
 }
 const target=encode(rows),candidate={...snapshot,routeLines:routeLines(rows),fills:attrs(rows)};
 const next={...policy,solidCopper:[...(policy.solidCopper||[]),...regions]};
 const report=judgePcbPlacement(candidate,next),issues=validateCopper(candidate,target,plan);
 report.results.push({id:'PCB-COPPER',pass:!issues.length,deviations:issues});
 report.deviationCount+=issues.length;report.deterministicPass&&=!issues.length;
 return {policy:next,source:target,snapshot:candidate,baselineReport:judgePcbPlacement(snapshot,next),report,solids:{remove,regions}};
}
export function compareSolids(source,actual,{remove,regions},ids,canonical){
 const original=core(readRecords(source)).filter(r=>r.head.type!=='LINE'||!remove.includes(r.head.id));
 const rows=core(readRecords(actual)),added=rows.filter(r=>ids.includes(r.head.id));
 const other=rows.filter(r=>!added.includes(r));
 if(canonical(encode(original))!==canonical(encode(other)))throw Error('Unexpected changes beyond selected power tracks');
 const diff=checkSolidCopper({fills:attrs(added),routeLines:[]},regions);
 if(ids.length!==regions.length||attrs(added).length!==ids.length||diff.length){
  const first=diff[0],observed=attrs(added).find(t=>t.netName===first?.net&&t.layerId===first?.layer&&Math.abs(t.path?.[0]?.[1]-first.x)<.1&&Math.abs(t.path?.[0]?.[2]-first.y)<.1);
  throw Error('Native solid copper differs from target '+JSON.stringify({expected:regions.length,received:attrs(added).length,first,observed}));
 }
 return encode(rows);
}
export async function applySolids({source,solids,run,canonical}){
 const read=()=>run('return await eda.sys_FileManager.getDocumentSource();');
 if(canonical(await read())!==canonical(source))throw Error('Concurrent copper edit');
 const group=await run('if(!eda.sys_Environment.isOnlineMode())return null;return await eda.pcb_Document.beginCommandGroup("Rounded power copper");');
 if(!group?.groupId)throw Error('No online copper group');
 const key=JSON.stringify(group.groupId);
 let committed=false;
 try{
  const ids=[];
  for(let i=0;i<solids.regions.length;i+=12){
   const items=solids.regions.slice(i,i+12).map(fillAtom);
   const added=await run(`const ids=[];for(const f of ${JSON.stringify(items)}){
     const p=eda.pcb_MathPolygon.createPolygon(f.path[0]);
     const copper=await eda.pcb_PrimitiveFill.create(f.layerId,p,f.netName,0,f.width,false);
     if(!copper||copper.getState_Net()!==f.netName||copper.getState_FillMode()!==0)return null;
     ids.push(copper.getState_PrimitiveId());
    }return ids;`);
   if(!added||added.length!==items.length)throw Error('Native copper fill rejected');
   ids.push(...added);
  }
  if(!await run('return !!await eda.pcb_PrimitiveLine.delete('+JSON.stringify(solids.remove)+');'))throw Error('Power track removal refused');
  const target=compareSolids(source,await read(),solids,ids,canonical);
  if(await run('return await eda.pcb_Document.commitCommandGroup('+key+');')!==true)throw Error('Solid copper group refused');
  committed=true;
  await run('return (await eda.pcb_PrimitivePour.rebuildAllCopperRegions()).length;');
  await new Promise(r=>setTimeout(r,2000));
  const drc=detailedPcbFindings(JSON.parse(await run('return JSON.stringify(await eda.pcb_Drc.checkDetailed({includeGroups:false}));')));
  if(drc.length)throw Error('Copper DRC '+drc.length+' '+JSON.stringify(drc.slice(0,2)).slice(0,760));
  return checkNativeFill(target,await read(),canonical);
 }catch(e){
  const ok=await run(committed?'return await eda.pcb_Document.undoLastCommandGroup();':'return await eda.pcb_Document.rollbackCommandGroup('+key+');');
  if(!ok||canonical(await read())!==canonical(source))throw Error('Solid copper rollback mismatch after '+e.message);
  throw e;
 }
}
