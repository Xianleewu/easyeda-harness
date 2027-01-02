import {readRecords} from './source_transaction.mjs';
import {judgePcbPlacement} from './pcb_placement_qc.mjs';
const overlap=(a,b)=>a.minX<b.maxX+6&&b.minX<a.maxX+6&&a.minY<b.maxY+6&&b.minY<a.maxY+6;
export function validateLegends(snapshot,items){
 const occupied=[...snapshot.components.map(c=>c.bbox),...snapshot.components.flatMap(c=>c.pads.map(p=>p.bbox)),...snapshot.designators.filter(a=>a.visible).map(a=>a.bbox)];
 const b=snapshot.board.bbox;
 for(const v of snapshot.viaDrills){
  const r=v.diameter/2;
  occupied.push({minX:v.x-r,maxX:v.x+r,minY:v.y-r,maxY:v.y+r});
 }
 if(!items?.length||items.length>12||new Set(items.map(a=>a.text)).size!==items.length)throw Error('Invalid legend batch');
 for(const {text,x,y,size,width,bounds} of items){
  if(!/^[ -~]{1,48}$/.test(text)||!text.trim()||![x,y,size,width].every(Number.isFinite)||size<32||width<5||width>size/5)throw Error('Invalid legend '+text);
  const box=bounds??{minX:x-width,minY:y-width,maxX:x+size*text.length+width,maxY:y+size+width};
  if(!(box.minX>=b.minX+20&&box.maxX<=b.maxX-20&&box.minY>=b.minY+20&&box.maxY<=b.maxY-20&&box.maxX>box.minX&&box.maxY>box.minY)||occupied.some(a=>!a||overlap(a,box)))throw Error('Legend clearance '+text);
  occupied.push(box);
 }
}
export function compileLegends(source,snapshot,plan){
 const policy={...plan.policy,stage:'routed'},report=judgePcbPlacement(snapshot,policy);
 const existing=readRecords(source).filter(r=>r.head.type==='STRING');
 if(plan.kind==='moveLegends'){
  if(!report.deterministicPass||!Array.isArray(plan.legends)||plan.legends.length!==existing.length)
   throw Error('Translation requires the complete set of markings on a clean board');
  const changes=[],legends=existing.map(({head,atom:a})=>{
   const item=plan.legends.find(l=>l.id===head.id);
   if(!item||a.text!==item.text||a.layerId!==3||a.locked||a.angle||a.mirror||a.origin!=='LEFT_BOTTOM'||
      ![item.x,item.y].every(Number.isFinite))throw Error('Unsafe marking translation '+head.id);
   if(a.x!==item.x||a.y!==item.y)changes.push({kind:'marking-position',id:head.id,from:[a.x,a.y],to:[item.x,item.y]});
   return {id:head.id,text:a.text,x:item.x,y:item.y,size:a.fontSize,width:a.strokeWidth};
  });
  validateLegends(snapshot,legends);
  const baselineReport=structuredClone(report);
  baselineReport.results.push({id:'PCB-LEGENDS',pass:!changes.length,deviations:changes});
  baselineReport.deterministicPass=!changes.length;baselineReport.deviationCount+=changes.length;
  return {source,snapshot,policy,report,baselineReport,legends};
 }
 if(!report.deterministicPass||existing.length||plan.legends.some(v=>'bounds'in v||'id'in v))throw Error('First legend batch requires a DRC-clean routed board without free text');
 validateLegends(snapshot,plan.legends);
 const baselineReport=structuredClone(report);
 baselineReport.results.push({id:'PCB-LEGENDS',pass:false,deviations:plan.legends});
 baselineReport.deterministicPass=false;baselineReport.deviationCount+=plan.legends.length;
 return {source,snapshot,policy,report,baselineReport,legends:plan.legends};
}
export async function applyLegends({source,snapshot,legends,run,canonical}){
 const read=()=>run('return await eda.sys_FileManager.getDocumentSource();');
 if(canonical(await read())!==canonical(source))throw Error('PCB changed before legends');
 const group=await run('if(!eda.sys_Environment.isOnlineMode())return null;return await eda.pcb_Document.beginCommandGroup("Silkscreen markings");');
 if(!group?.groupId)throw Error('Missing online PCB group');
 const id=JSON.stringify(group.groupId);
 try{
  const move=legends.every(a=>a.id);
  const op=move?'eda.pcb_PrimitiveString.modify(a.id,{x:a.x,y:a.y})':'eda.pcb_PrimitiveString.create(3,a.x,a.y,a.text,"default",a.size,a.width,3,0,false,0,false,false)';
  const boxes=await run('const boxes=[];for(const a of '+JSON.stringify(legends)+'){const t=await '+op+';if(!t)return null;const b=await eda.pcb_Primitive.getPrimitivesBBox([t.getState_PrimitiveId()]);boxes.push({minX:b.minX??b.x,minY:b.minY??b.y,maxX:b.maxX??b.x+b.width,maxY:b.maxY??b.y+b.height});}return boxes;');
  if(!boxes||boxes.length!==legends.length)throw Error('Native legend creation failed');
  validateLegends(snapshot,legends.map((a,i)=>({...a,bounds:boxes[i]})));
  const actual=await read(),rows=readRecords(actual),texts=rows.filter(r=>r.head.type==='STRING');
  const old=rows.filter(r=>r.head.type!=='STRING').map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  const before=readRecords(source);
  if(move)for(const {id,x,y} of legends)Object.assign(before.find(r=>r.head.id===id).atom,{x,y});
  if(canonical(move?actual:old)!==canonical(before.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n'))||texts.length!==legends.length||!legends.every(v=>texts.some(({atom:a})=>a.layerId===3&&a.x===v.x&&a.y===v.y&&a.text===v.text&&a.fontSize===v.size&&a.strokeWidth===v.width&&!a.mirror&&a.origin==='LEFT_BOTTOM')))throw Error('Unexpected PCB change while adding legends');
  if(!await run('return await eda.pcb_Document.commitCommandGroup('+id+');'))throw Error('Legend commit failed');
  return actual;
 }catch(e){
  if(!await run('return await eda.pcb_Document.rollbackCommandGroup('+id+');')||canonical(await read())!==canonical(source))throw Error('Legend rollback differs after '+e.message);
  throw e;
 }
}

import {checkPadLegends,legendGeometry} from './pcb_pad_legend.mjs';
export function compilePadLegends(source,snapshot,plan){
 const policy={...plan.policy,stage:'routed'},records=readRecords(source);
 const before={...snapshot,silkPaths:legendGeometry(records)};
 if(before.silkPaths.length||before.markingBoxes?.length||records.some(r=>r.head.type==='STRING'))throw Error('Existing free silk requires separate review');
 const {strokes}=checkPadLegends(before,policy.padLegends,policy.viaLandGap?.mask?.expansionByPadMil,policy.bareTerminals);
 if(strokes.length>160)throw Error('Split large marking operation');
 const candidate={...before,silkPaths:strokes};
 return {source,snapshot:candidate,policy,report:judgePcbPlacement(candidate,policy),
  baselineReport:judgePcbPlacement(before,policy),padLegends:strokes};
}
export async function applyPadLegends({source,strokes,run,canonical}){
 const read=()=>run('return await eda.sys_FileManager.getDocumentSource();');
 if(canonical(await read())!==canonical(source))throw Error('Changed before pad legend group');
 const group=await run('if(!eda.sys_Environment.isOnlineMode())return null;return await eda.pcb_Document.beginCommandGroup("Terminal markings");');
 if(!group?.groupId)throw Error('Missing pad legend group');
 const id=JSON.stringify(group.groupId);
 try{
  for(let i=0;i<strokes.length;i+=10){
   const part=strokes.slice(i,i+10);
   const count=await run('let count=0;for(const s of '+JSON.stringify(part)+'){const p=eda.pcb_MathPolygon.createPolygon(s.path);if(!p||!await eda.pcb_PrimitivePolyline.create("",s.layerId,p,s.width,false))break;count++;}return count;');
   if(count!==part.length)throw Error('Pad legend creation failed at '+(i+count));
  }
  const actual=await read(),rows=readRecords(actual),paths=legendGeometry(rows);
  const ids=new Set(paths.map(t=>t.id));
  const stripped=rows.filter(r=>!(r.head.type==='POLY'&&ids.has(r.head.id))).map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  const keys=a=>a.map(t=>JSON.stringify([t.layerId,t.width,t.path])).sort();
  const expected=keys(strokes),got=keys(paths);
  if(ids.size!==strokes.length||canonical(stripped)!==canonical(source)||JSON.stringify(expected)!==JSON.stringify(got))
   throw Error('Pad legend readback mismatch '+JSON.stringify([paths.length,expected.find(k=>!got.includes(k)),got.find(k=>!expected.includes(k))]));
  if(!await run('return await eda.pcb_Document.commitCommandGroup('+id+');'))throw Error('Legend group commit failed');
  return actual;
 }catch(e){
  if(!await run('return await eda.pcb_Document.rollbackCommandGroup('+id+');')||canonical(await read())!==canonical(source))throw Error('Pad legend rollback differs after '+e.message);
  throw e;
 }
}
