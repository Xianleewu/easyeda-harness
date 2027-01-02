import {bindRail,railIssues} from './pcb_solid_rail.mjs';
import {readRecords} from './source_transaction.mjs';
import {judgePcbPlacement,viaDrills} from './pcb_placement_qc.mjs';
import {routeLines} from './pcb_route_limits.mjs';
import {validateCopper,checkNativeFill,verifyAppendPlane} from './pcb_copper_compile.mjs';
import {detailedPcbFindings} from './editor_checks.mjs';
import {checkSolidCopper,fillAtom,solidLayer} from './pcb_solid.mjs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {captureRatlines} from './pcb_ratline_readback.mjs';
import {provePlaneTree} from './pcb_plane_tree.mjs';
import {constraintFields} from './pcb_constraint_fields.mjs';
const encode=rows=>rows.map(({head,atom})=>JSON.stringify(head)+'||'+JSON.stringify(atom)).join('|\n');
const core=rows=>rows.filter(r=>r.head.type!=='POURED');
const attrs=rows=>rows.filter(r=>r.head.type==='FILL'&&solidLayer(r.atom.layerId)).map(r=>({id:r.head.id,...r.atom}));
export function checkOpenReduction(before,after,fillIds=[],planePadIds){
 const pad=f=>f.errorType==='No Connection'&&f.ruleName==='Common'&&f.obj1&&!f.obj2&&['SMD Pad','TH Pad'].includes(f.obj1Type);
 const remaining=new Set(before.map(f=>f.obj1));
 const fill=f=>f.errorType==='No Connection'&&f.ruleName==='Common'&&f.obj1Type==='Fill Region'&&!f.obj2&&fillIds.includes(f.obj1);
 if(before.some(f=>!pad(f)&&!fill(f))||remaining.size!==before.length||after.length>=before.length||
    after.some(f=>!pad(f)||!remaining.delete(f.obj1)))throw Error('Power batch requires strictly fewer open pads and no new DRC findings '+JSON.stringify([before.length,after.length,after.filter(f=>!pad(f)).slice(0,2)]).slice(0,800));
 if(planePadIds&&(remaining.size!==planePadIds.length||planePadIds.some(id=>!remaining.delete(id))))
  throw Error('Reference plane terminal change differs from the requested pads');
}
export function checkPlaneTargets(records,snapshot,plan,source){
 const {planePadIds:ids,stitches,regions,planes}=plan;
 if(ids===undefined)return;
 verifyAppendPlane(records,snapshot,plan);
 const [net,layer]=planes[0];
 const previous=plan.policy?.planeTerminals;
 let prior;
 if(previous){
  if(previous.net!==net||!previous.ids?.length||!snapshot.ratlines?.length||!source)
   throw Error('Missing prior plane evidence for '+net);
  prior=provePlaneTree(snapshot,source,snapshot.ratlines);
  if(!isDeepStrictEqual(prior,snapshot.drc.planeTree)||!isDeepStrictEqual(previous.ids,prior.planePadIds))
   throw Error('Prior plane endpoints disagree with the captured source for '+net);
 }
 const pads=snapshot.components.flatMap(c=>c.pads);
 const pending=new Set(snapshot.drc.findings.map(f=>f.obj1));
 const fields=constraintFields(records,snapshot.board);
 const extension=plan.extendPlane===true&&prior&&stitches?.length===0;
 if(!net||!plan.incremental||!plan.referencePlaneId||plan.planeCorner||![15,16].includes(layer)||
    plan.thermalPads||plan.policy.pendingFillIds?.length||!Array.isArray(plan.remove)||plan.remove.length||
    !Array.isArray(regions)||!regions.length||!snapshot.drc.verified||
    JSON.stringify(viaDrills(records))!==JSON.stringify(snapshot.viaDrills)||
    records.some(r=>(prior?['LINE']:['LINE','VIA','FILL']).includes(r.head.type)&&r.atom.netName===net)||
    !Array.isArray(stitches)||(!stitches.length&&!extension)||!Array.isArray(ids)||!ids.length||
    new Set(ids).size!==ids.length||ids.some(id=>!id||!pending.has(id)||prior?.planePadIds.includes(id)||
     pads.filter(p=>p.id===id&&p.net===net&&p.type===0&&[1,2].includes(p.layer)).length!==1)||
    stitches.some(s=>!Array.isArray(s)||s[0]!==net)||regions.some(r=>r?.net!==net||![1,2].includes(r.layer))||
    records.some(r=>['ARC','PAD'].includes(r.head.type)||r.head.type==='REGION'&&
     !(prior&&r.atom.regionType==='CONSTRAINT'&&fields.some(f=>f.id===r.head.id))))
   throw Error('Unbound reference plane pads or stitches');
 return prior;
}
function openTerminals(findings,tree,compareThrough=false){
 if(!tree)return findings;
 const attached=new Set([...tree.copperEnds,...tree.planePadIds]);
 const through=new Set(compareThrough?tree.throughPadIds:[]);
 return findings.filter(f=>!attached.has(f.obj1)&&!(through.has(f.obj1)&&f.obj1Type==='TH Pad'&&
  f.errorType==='No Connection'&&f.ruleName==='Common'&&!f.obj2&&(!f.net||f.net===tree.net)));
}
export function checkSolidProgress(solids,drc){
 const {open,pending,planePadIds,prior}=solids;
 if(solids.completeRail){
  const tree=drc.planeTree;
  if(!tree||!prior||tree.net!==prior.net||tree.airwires!==prior.airwires||
     !isDeepStrictEqual(tree.planePadIds,prior.planePadIds)||
     !isDeepStrictEqual(tree.throughPadIds,prior.throughPadIds)||drc.findings.length>=open.length)
   throw Error('Rail changed reference contacts or failed to reduce markers '+JSON.stringify({
    cause:drc.planeError,before:open.length,after:drc.findings.length,airwires:tree?.airwires,
    added:drc.findings.filter(f=>!open.some(v=>v.obj1===f.obj1)).map(f=>[f.obj1,f.obj1Type,f.position])}));
  return checkOpenReduction(openTerminals(open,prior,true),openTerminals(drc.findings,tree,true),[],solids.completeRail.padIds);
 }
 if(!planePadIds)return checkOpenReduction(open,drc.findings,pending);
 const tree=drc.planeTree;
 if(tree&&drc.findings.length>=open.length){
  const old=new Set(open.map(f=>f.obj1));
  const added=drc.findings.filter(f=>!old.has(f.obj1)).map(f=>({id:f.obj1,type:f.obj1Type,position:f.position}));
  throw Error('Plane native markers did not decrease '+JSON.stringify({net:tree.net,before:open.length,
   after:drc.findings.length,airwires:tree.airwires,targets:planePadIds,added}));
 }
 if(!tree||tree.net!==solids.regions[0].net||
   (prior&&(tree.airwires!==prior.airwires-planePadIds.length||
    !isDeepStrictEqual(prior.throughPadIds,tree.throughPadIds)))||
   !isDeepStrictEqual(tree.planePadIds,[...(prior?.planePadIds??[]),...planePadIds].sort()))
  throw Error('Missing exact plane connectivity evidence: '+(drc.planeError||'airwire or contact mismatch'));
 // Retain all native reports. Compare only the unattached terminals after
 // verifying every physical island and every airwire endpoint separately.
 checkOpenReduction(openTerminals(open,prior,!!prior),openTerminals(drc.findings,tree,!!prior),pending,planePadIds);
}
export function compileSolids({source,snapshot,records,plan}){
 const {policy,remove,regions,completeRail}=plan;
 const initial=plan.incremental===true,stitches=plan.stitches??[],pending=policy.pendingFillIds??[];
 const prior=attrs(records);
 const rail=completeRail&&bindRail(records,snapshot,plan,source,prior);
 const priorTree=rail?.tree??checkPlaneTargets(records,snapshot,plan,source);
 const extension=plan.extendPlane===true;
 if(extension&&(!priorTree||!initial))throw Error('Unverified reference extension');
 if(!Array.isArray(stitches)||stitches.length>128||(stitches.length||extension)&&(!initial||!prior.length||
    prior.length!==policy.solidCopper?.length||checkSolidCopper({fills:prior,routeLines:[]},policy.solidCopper).length||
    (!rail&&!plan.planePadIds&&records.some(r=>r.head.type==='VIA'))||stitches.some(s=>!Array.isArray(s)||s.length!==5||
    !s.slice(1).every(v=>Number.isFinite(v)&&v===+v.toFixed(4))||!regions.some(r=>r.net===s[0]))))
   throw Error('Unbound copper stitches');
 if(!Array.isArray(remove)||remove.length>512||new Set(remove).size!==remove.length||
   !Array.isArray(regions)||!regions.length||regions.length>64||!snapshot.drc.verified||
   (initial?(remove.length||policy.stage!=='placement'||(!extension&&!stitches.length&&records.some(r=>r.head.type==='FILL'))||
   !judgePcbPlacement(snapshot,policy).deterministicPass):(!remove.length||policy.stage!=='routed'||snapshot.drc.findings.length)))throw Error('Invalid solid copper batch');
 if(initial)checkOpenReduction(openTerminals(snapshot.drc.findings,priorTree),[],pending);
 const nets=new Set(plan.pairs.flatMap(p=>[p.p,p.n]));
 const selected=records.filter(r=>r.head.type==='LINE'&&remove.includes(r.head.id));
 if(selected.length!==remove.length||selected.some(({atom:a})=>a.locked||a.groupId||nets.has(a.netName)||
    !regions.some(r=>r.layer===a.layerId&&r.net===a.netName)))throw Error('Unbound power track removal');
 const rows=core(records).filter(r=>!selected.includes(r)&&!(rail&&r.head.type==='FILL'&&completeRail.reliefs?.some(f=>f.id===r.head.id))),existing=new Set(rows.map(r=>r.head.id));
 let ticket=Math.max(...records.map(r=>r.head.ticket||0));
 for(const region of regions){
  if(region.layer>2&&!rail&&(initial||!selected.some(r=>r.atom.layerId===region.layer&&r.atom.netName===region.net)))
   throw Error('Inner copper must replace a routed net on that layer');
  const atom=fillAtom(region),id=createHash('sha256').update(JSON.stringify(atom)).digest('hex').slice(0,16);
  if(nets.has(atom.netName)||existing.has(id))throw Error('Duplicate or signal copper patch');
  existing.add(id);
  rows.push({head:{type:'FILL',id,ticket:++ticket},atom});
 }
 for(const [netName,centerX,centerY,viaDiameter,holeDiameter] of stitches){
  const atom={partitionId:'',groupId:0,netName,ruleName:'',centerX,centerY,holeDiameter,viaDiameter,viaType:'NORMAL',
   topSolderExpansion:null,bottomSolderExpansion:null,locked:false,unusedInnerLayers:[]};
  const id=createHash('sha256').update(JSON.stringify(atom)).digest('hex').slice(0,16);
  if(nets.has(netName)||existing.has(id))throw Error('Duplicate or signal stitch');
  existing.add(id);
  rows.push({head:{type:'VIA',id,ticket:++ticket},atom});
 }
 const target=encode(rows),candidate={...snapshot,routeLines:routeLines(rows),fills:attrs(rows),viaDrills:viaDrills(rows)};
 const next={...policy,solidCopper:[...(rail?.keep??policy.solidCopper??[]),...regions]};
 const report=judgePcbPlacement(candidate,next),diagnostics=[];
 // Only a via-free outer extension leaves both measured inner planes
 // untouched. Use the verified baseline contours for that offline check
 // alone. Never insert a generated cache in the target or skip refill.
 const preserve=extension&&priorTree&&!stitches.length&&!remove.length&&regions.every(r=>[1,2].includes(r.layer))&&
   records.filter(r=>r.head.type==='POUR').length===2;
 if(preserve){
  const p=policy.referenceWindow;
  const window=records.find(r=>r.head.type==='POUR'&&r.atom.layerId===16)?.atom;
  if(!p||p.layer!==16||!window||p.net!==window.netName||!isDeepStrictEqual([p.path],window.path))
   throw Error('Missing bound secondary reference window');
 }
 const checked=preserve?encode([...rows,...records.filter(r=>r.head.type==='POURED')]):target;
 const issues=rail?railIssues(candidate,target,plan,next):validateCopper(candidate,checked,plan,null,initial,diagnostics);
 if(rail)report.requiresNativeRefillAndDrc=true;
 if(diagnostics.length)report.partialPowerIslands=diagnostics;
 report.results.push({id:'PCB-COPPER',pass:!issues.length,deviations:issues});
 report.deviationCount+=issues.length;report.deterministicPass&&=!issues.length;
 const baselineReport=judgePcbPlacement(snapshot,next);
 if(plan.planePadIds){
  // Only native repour can supply an airwire tree. Require it on every
  // subsequent capture, never project one into the offline snapshot.
  next.planeTerminals={net:regions[0].net,ids:[...(priorTree?.planePadIds??[]),...plan.planePadIds].sort()};
  report.requiresNativeRefillAndDrc=true;
 }
 return {policy:next,source:target,snapshot:candidate,baselineReport,report,solids:{remove,regions,stitches,pending,...(rail?{completeRail}:{}),prior:priorTree,planePadIds:plan.planePadIds,...(initial?{open:snapshot.drc.findings}:{})}};
}
export function compareSolids(source,actual,{remove,regions,stitches=[],completeRail},ids,canonical){
 const original=core(readRecords(source)).filter(r=>
  !(completeRail&&r.head.type==='FILL'&&completeRail.reliefs?.some(f=>f.id===r.head.id))&&
  (r.head.type!=='LINE'||!remove.includes(r.head.id)));
 const rows=core(readRecords(actual)),added=rows.filter(r=>ids.includes(r.head.id));
 const other=rows.filter(r=>!added.includes(r));
 if(canonical(encode(original))!==canonical(encode(other)))throw Error('Unexpected changes beyond selected power tracks');
 const diff=checkSolidCopper({fills:attrs(added),routeLines:[]},regions);
 const vias=added.filter(r=>r.head.type==='VIA');
 for(const [i,s] of stitches.entries()){
  const v=vias.find(r=>r.head.id===ids[regions.length+i])?.atom;
  if(!v||v.netName!==s[0]||v.viaType!=='NORMAL'||v.locked||v.groupId||
     [v.centerX,v.centerY,v.viaDiameter,v.holeDiameter].some((x,j)=>x!==s[j+1]))
    throw Error('Native stitch mismatch '+JSON.stringify({s,v}));
 }
 if(vias.length!==stitches.length||ids.length!==regions.length+stitches.length||attrs(added).length!==regions.length||diff.length){
  const first=diff[0],observed=attrs(added).find(t=>t.netName===first?.net&&t.layerId===first?.layer&&Math.abs(t.path?.[0]?.[1]-first.x)<.1&&Math.abs(t.path?.[0]?.[2]-first.y)<.1);
  throw Error('Native solid copper differs from target '+JSON.stringify({expected:regions.length,received:attrs(added).length,first,observed}));
 }
 return encode(rows);
}
export async function createSolidRegions(run,regions){
  const ids=[];
  for(let i=0;i<regions.length;i+=12){
   const items=regions.slice(i,i+12).map(fillAtom);
   const added=await run(`const ids=[];for(const f of ${JSON.stringify(items)}){
     const p=eda.pcb_MathPolygon.createPolygon(f.path[0]);
     const copper=await eda.pcb_PrimitiveFill.create(f.layerId,p,f.netName,0,f.width,false);
     if(!copper||copper.getState_Net()!==f.netName||copper.getState_FillMode()!==0)return null;
     ids.push(copper.getState_PrimitiveId());
    }return ids;`);
   if(!added||added.length!==items.length)throw Error('Native copper fill rejected');
   ids.push(...added);
  }
  return ids;
}
export async function applySolids({source,solids,run,canonical,snapshot}){
 const read=()=>run('return await eda.sys_FileManager.getDocumentSource();');
 if(canonical(await read())!==canonical(source))throw Error('Concurrent copper edit');
 const group=await run('if(!eda.sys_Environment.isOnlineMode())return null;return await eda.pcb_Document.beginCommandGroup("Rounded power copper");');
 if(!group?.groupId)throw Error('No online copper group');
 const key=JSON.stringify(group.groupId);
 let committed=false,staged;
 try{
  // On a populated board the editor may miss an entire vertical connection
  // when all attached fills were created before the barrel.
  const barrelsFirst=solids.completeRail||solids.prior&&solids.stitches?.length;
  const ids=barrelsFirst?[]:await createSolidRegions(run,solids.regions);
  for(let i=0;i<(solids.stitches?.length||0);i+=24){
   const items=solids.stitches.slice(i,i+24);
   const added=await run(`const ids=[];for(const [net,x,y,d,h] of ${JSON.stringify(items)}){
    const via=await eda.pcb_PrimitiveVia.create(net,x,y,h,d);
    if(!via)return null;ids.push(via.getState_PrimitiveId());
   }return ids;`);
   if(!added||added.length!==items.length)throw Error('Native copper stitch rejected');
   ids.push(...added);
  }
  if(barrelsFirst)ids.unshift(...await createSolidRegions(run,solids.regions));
  if(solids.remove.length&&!await run('return !!await eda.pcb_PrimitiveLine.delete('+JSON.stringify(solids.remove)+');'))throw Error('Power track removal refused');
  const retire=solids.completeRail?.reliefs?.map(f=>f.id);
  if(retire?.length&&!await run('return !!await eda.pcb_PrimitiveFill.delete('+JSON.stringify(retire)+');'))
   throw Error('Reference relief refused');
  staged=await read();
  const target=compareSolids(source,staged,solids,ids,canonical);
  if(await run('return await eda.pcb_Document.commitCommandGroup('+key+');')!==true)throw Error('Solid copper group refused');
  committed=true;
  await run('return (await eda.pcb_PrimitivePour.rebuildAllCopperRegions()).length;');
  if(barrelsFirst)await run('return await eda.pcb_Document.startCalculatingRatline();');
  await new Promise(r=>setTimeout(r,2000));
  const drc=detailedPcbFindings(JSON.parse(await run('return JSON.stringify(await eda.pcb_Drc.checkDetailed({includeGroups:false}));')));
  if(solids.planePadIds||solids.completeRail){
   const edges=await captureRatlines(snapshot.document,run);
   const current=checkNativeFill(target,await read(),canonical),records=readRecords(current);
   const updated={...snapshot,viaDrills:viaDrills(records),fills:attrs(records),drc:{findings:drc}};
   updated.drc.planeTree=provePlaneTree(updated,current,edges);
   checkSolidProgress(solids,updated.drc);
   return current;
  }
  if(solids.open)checkSolidProgress(solids,{findings:drc});
  else if(drc.length)throw Error('Copper DRC '+drc.length+' '+JSON.stringify(drc.slice(0,2)).slice(0,760));
  return checkNativeFill(target,await read(),canonical);
 }catch(e){
  const ok=await run(committed?'return await eda.pcb_Document.undoLastCommandGroup();':'return await eda.pcb_Document.rollbackCommandGroup('+key+');');
  let restored=await read();
  // A refill can be a separate command. Undo the second group only if
  // the *entire* recorded pre-refill state survived the first undo.
  if(ok&&committed&&solids.completeRail&&needsRailUndo(source,staged,restored,canonical)){
   if(!await run('return await eda.pcb_Document.undoLastCommandGroup();'))throw Error('Rail undo refused after '+e.message);
   restored=await read();
  }
  if(!ok||canonical(restored)!==canonical(source))throw Error('Solid copper rollback mismatch after '+e.message);
  throw e;
 }
}

export function needsRailUndo(before,staged,observed,canonical){
 return !!staged&&canonical(before)!==canonical(staged)&&canonical(observed)===canonical(staged);
}
