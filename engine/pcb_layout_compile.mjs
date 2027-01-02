import {compileSideChange} from './pcb_side_change.mjs';
import {compileSolids,compareSolids} from './pcb_solid_transaction.mjs';
import {compileMounting} from './pcb_mounting_transaction.mjs';
import {compileLegends,compilePadLegends} from './pcb_legends.mjs';
import {compileModel,compileModelSuppression} from './pcb_model.mjs';
import {compileSignalSetup} from './pcb_signal_setup.mjs';
import {compileCopperProfile} from './pcb_copper_profile.mjs';
import {restoreCopper,restoreAppend} from './pcb_restore_copper.mjs';
import {compileReviewRepour} from './pcb_review_repour.mjs';
import {checkSolidCopper} from './pcb_solid.mjs';
import {compileCopper,validateCopper} from './pcb_copper_compile.mjs';
import {createHash} from 'node:crypto';
import {readRecords} from './source_transaction.mjs';
import {viaDrills,boardFromOutlineSource,judgePcbPlacement,padOutlineClearance,PCB_DEFAULTS} from './pcb_placement_qc.mjs';

export const pcbHash=text=>createHash('sha256').update(text).digest('hex');
import {normalize,boxOf,applyPose,projectPcbPoint} from './pcb_pose.mjs';
export {projectPcbPoint};
export const projectPcbBox=(b,f,t)=>boxOf([[b.minX,b.minY],[b.minX,b.maxY],[b.maxX,b.minY],[b.maxX,b.maxY]].map(([x,y])=>projectPcbPoint({x,y},f,t)));
const envelope=boxes=>({minX:Math.min(...boxes.map(b=>b.minX)),minY:Math.min(...boxes.map(b=>b.minY)),maxX:Math.max(...boxes.map(b=>b.maxX)),maxY:Math.max(...boxes.map(b=>b.maxY))});
const serialize=rows=>rows.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
const sourceNumber=n=>Math.round(n*1e4)/1e4;

// Only project the specific native pair if both measured top-side boxes
// clear the active device rule and the general assembly minimum.
function projectDeviceFinding(f,records,components,byRef){
 if(f.errorType!=='Clearance Error'||f.errorObjType!=='Device to Device'||!f.ruleName||
    f.objs?.length!==2||new Set(f.objs).size!==2||!f.objs.every(Boolean))return;
 const pair=components.filter(c=>f.objs.includes(c.id));
 if(pair.length!==2||pair.some(c=>c.layer!==1||!c.bbox)||!pair.some(c=>{
  const old=byRef.get(c.ref);
  return c.x!==old.x||c.y!==old.y||normalize(c.rotation)!==normalize(old.rotation);
 }))return;
 const rules=records.filter(r=>r.head.type==='RULE'&&r.head.id===JSON.stringify(['RULE','OTHER',f.ruleName])&&r.atom.ruleState==='DEFAULT');
 const value=rules[0]?.atom.ruleContext?.deviceClearance;
 if(rules.length!==1||!Number.isFinite(value)||value<0)return;
 const [a,b]=pair.map(c=>c.bbox);
 const clearanceMil=Math.hypot(Math.max(0,a.minX-b.maxX,b.minX-a.maxX),Math.max(0,a.minY-b.maxY,b.minY-a.maxY));
 const requiredMil=Math.max(value,PCB_DEFAULTS.generalClearanceMil);
 if(clearanceMil>requiredMil)return {refs:pair.map(c=>c.ref),objs:f.objs,clearanceMil,requiredMil};
}

// Only the offline twin can re-evaluate a moved pad against its rectangular
// outline. Keep the captured findings intact for baseline and live acceptance.
function projectEdgeFinding(f,records,outline,board,components,byRef){
 if(f.errorType!=='Clearance Error'||f.errorObjType!=='Board Outline to SMD Pad'||
    !outline?.head.id||f.objs?.length!==2||f.objs[0]!==outline.head.id||!f.objs[1]||!f.ruleName)return;
 const hits=components.flatMap(c=>c.pads.filter(p=>p.id===f.objs[1]).map(p=>({c,p})));
 if(hits.length!==1)return;
 const [{c,p}]=hits,prev=byRef.get(c.ref);
 if(p.hole||p.layer!==1||(c.x===prev.x&&c.y===prev.y&&normalize(c.rotation)===normalize(prev.rotation)))return;
 const rules=records.filter(r=>r.head.type==='RULE'&&r.head.id===JSON.stringify(['RULE','SAFE',f.ruleName])&&r.atom.ruleState==='DEFAULT');
 if(rules.length!==1)return;
 const layers=rules[0].atom.ruleContext?.safeSpacing?.filter(r=>r.layerId===p.layer&&r.isOpen===true);
 if(layers?.length!==1||!Array.isArray(layers[0].content))return;
 const values=layers[0].content.flat(),width=outline.atom.width;
 if(!values.length||!values.every(n=>Number.isFinite(n)&&n>=0)||!Number.isFinite(width)||width<0)return;
 const requiredMil=Math.max(PCB_DEFAULTS.boardEdgeMil,...values)+width/2;
 const clearanceMil=padOutlineClearance(board,p.bbox);
 if(!(clearanceMil>requiredMil))return;
 return {ref:c.ref,pad:p.number,objs:f.objs,clearanceMil,requiredMil};
}

// Translate existing measured labels only. Preserve the routed board exactly.
function compileSilk({records,source,snapshot,plan}){
 if(plan.placementMethod!=='commandGroup'||!Array.isArray(plan.moves)||!plan.moves.length)throw Error('Expected grouped label translations');
 const before={...snapshot,viaDrills:viaDrills(records)},candidate=structuredClone(before);
 const seen=new Set(),policy={...plan.policy,stage:'routed'};
 for(const move of plan.moves){
  const {ref,x,y}=move;
  const labels=candidate.designators.filter(a=>a.ref===ref&&a.visible);
  if(labels.length!==1||seen.has(ref)||![x,y].every(Number.isFinite))throw Error('Invalid label translation '+ref);
  seen.add(ref);
  const a=labels[0],rows=records.filter(r=>r.head.type==='ATTR'&&r.head.id===a.id),t=rows[0]?.atom;
  if(rows.length!==1||t.key!=='Designator'||t.parentId!==a.parent||t.value!==ref||!t.valueVisible||t.locked||
    ![a.x,a.y,t.x,t.y].every(Number.isFinite)||Math.hypot(a.x-t.x,a.y-t.y)>.001)throw Error('Stale or locked label '+ref);
  t.x=sourceNumber(x);t.y=sourceNumber(y);
  for(const key of ['min','max']){
   a.bbox[key+'X']+=t.x-a.x;
   a.bbox[key+'Y']+=t.y-a.y;
  }
  a.x=t.x;a.y=t.y;
 }
 const target=serialize(records);
 return {source:target,snapshot:candidate,policy,report:judgePcbPlacement(candidate,policy),baselineReport:judgePcbPlacement(before,policy),
  baselineHash:pcbHash(canonicalPcbSource(source)),candidateHash:pcbHash(canonicalPcbSource(target))};
}

// Orthogonal, measured-body attachment: no guessed footprint dimensions, no
// trial enumeration, no live calls. Circuit roles and cell locations are input.
// A layout reset is a complete, source-bound replacement of the old routing.
// The manifest must enumerate every obsolete object, including derived copper.
export function retireRouting(records,source,manifest) {
 if(manifest.baseHash!==pcbHash(canonicalPcbSource(source))||!manifest.reason?.trim()||
    !Array.isArray(manifest.objects)||!manifest.objects.length)throw Error('Missing or stale routing removal manifest');
 const allowed=new Set(['LINE','VIA','TEARDROP','POUR','POURED','PAD','FILL','STRING']);
 const required=new Set(['LINE','VIA','TEARDROP','POUR','POURED','PAD','FILL']);
 const byId=new Map(records.map(r=>[r.head.id,r])),removed=new Set();
 for(const {id,type} of manifest.objects){
  const r=byId.get(id);
  if(!r||removed.has(id)||r.head.type!==type||!allowed.has(type)||r.atom.locked||r.atom.parentId||
    type==='PAD'&&r.atom.hole||type==='LINE'&&![1,2].includes(r.atom.layerId))
   throw Error('Unsafe routing removal: '+id);
  removed.add(id);
 }
 // The editor drops a net and its rule selector with its last primitive.
 const padNets=new Set(records.filter(r=>r.head.type==='PAD_NET').map(r=>r.atom.padNet));
 const oldNets=new Set(records.filter(r=>removed.has(r.head.id)).map(r=>r.atom.netName).filter(Boolean));
 for(const net of oldNets)if(!padNets.has(net)){
  if(records.some(r=>!removed.has(r.head.id)&&r.atom.netName===net))
   throw Error('Net still in use: '+net);
  for(const key of [['NET',net],['RULE_SELECTOR',['NET',net]]]){
   const id=JSON.stringify(key);
   if(byId.has(id))removed.add(id);
  }
 }
 const keep=records.filter(r=>!removed.has(r.head.id));
 for(const r of keep)if(required.has(r.head.type)||['REGION','ARC'].includes(r.head.type)||
     removed.has(r.atom.parentId))throw Error('Residual geometry after routing removal: '+r.head.id);
 records.splice(0,records.length,...keep);
 return removed;
}

export function compilePcbLayout({source,snapshot,plan}){
 const records=readRecords(source),head=records.filter(r=>r.head.type==='DOCHEAD');
 if(head.length!==1||head[0].atom.docType!=='PCB'||head[0].atom.uuid!==snapshot.document.uuid)throw Error('PCB identity mismatch');
 if(plan.kind==="padLegends")return compilePadLegends(source,snapshot,plan);
 if(['legends','moveLegends'].includes(plan.kind))return compileLegends(source,snapshot,plan);
 if(plan.kind==='restoreSolids'){
  const {target,evidence,attempt,failedPlan:failed,residue}=plan;
  if(failed.kind!=='solidCopper'||!failed.incremental||!(failed.planePadIds?.length||failed.completeRail?.padIds?.length)||failed.remove?.length||
     !evidence.drc?.verified||!snapshot.drc?.verified||evidence.document.uuid!==snapshot.document.uuid||
     evidence.document.parentProjectUuid!==snapshot.document.parentProjectUuid||plan.placementMethod)
   throw Error('Missing frozen reference-plane evidence');
  const replay=compilePcbLayout({source:target,snapshot:evidence,plan:failed});
  if(replay.source!==attempt||!replay.report.deterministicPass)throw Error('Unverified solid candidate');
  const fills=residue.deviations.filter(d=>d.type==='FILL'&&d.actual).map(d=>d.id);
  const vias=failed.stitches.map(([net,x,y])=>residue.deviations.find(d=>d.type==='VIA'&&
   d.actual?.netName===net&&d.actual.centerX===x&&d.actual.centerY===y)?.id);
  compareSolids(target,source,failed,[...fills,...vias],canonicalPcbSource);
  const policy=failed.policy;
  return {source:target,snapshot:evidence,policy,restoreSolids:{fills,vias,...(failed.completeRail?{undoRail:true}:{})},
   baselineReport:judgePcbPlacement(snapshot,policy),report:judgePcbPlacement(evidence,policy)};
 }
 if(plan.kind==='solidCopper'&&plan.planeSourceHash!==undefined&&
    (plan.planeProject!==snapshot.document.parentProjectUuid||plan.planeSourceHash!==pcbHash(canonicalPcbSource(source))))
  throw Error('Plane batch source changed. Regenerate from the current capture.');
 if(plan.kind==='solidCopper')return compileSolids({source,snapshot,records,plan});
 if(plan.kind==='mountingHoles')return compileMounting(source,snapshot,plan);
 if(plan.kind==='model')return compileModel(source,snapshot,plan);
 if(plan.kind==='suppressModels')return compileModelSuppression(source,snapshot,plan);
 if(plan.kind==='sideChange')return compileSideChange(records,snapshot,plan,serialize);
 if(plan.kind==='signalSetup')return compileSignalSetup(source,snapshot,plan);
 if(plan.kind==='copperProfile')return compileCopperProfile(records,snapshot,plan,serialize);
 if(plan.kind==='restoreCopper')return restoreCopper({records,source,snapshot,plan},canonicalPcbSource,pcbHash);
 if(plan.kind==='restoreAppend')return restoreAppend({records,source,snapshot,plan},pcbHash);
 if(plan.kind==='reviewRepour')return compileReviewRepour({source,snapshot,plan},s=>pcbHash(canonicalPcbSource(s)));
 if(plan.kind==='silk')return compileSilk({records,source,snapshot,plan});
 if(plan.kind==='copper'&&plan.entry){
  const {regions,stitches}=plan.entry;
  if(!plan.completeNets?.includes(plan.planes?.[0]?.[0])||!stitches?.length||
     !Array.isArray(regions)||regions.some(r=>!plan.completeNets.includes(r.net)))
   throw Error('Power entry requires complete nets including the reference plane');
  const initial=compileSolids({records,source,snapshot,plan:{kind:'solidCopper',incremental:true,
   remove:[],regions,stitches,policy:plan.policy,pairs:plan.pairs}});
  if(!initial.report.deterministicPass)throw Error('Power entry rejected '+JSON.stringify(initial.report.results.filter(r=>!r.pass)).slice(0,650));
  const next=compileCopper({records:readRecords(initial.source).filter(r=>r.head.type!=='VIA'),source,
   snapshot:initial.snapshot,plan:{...plan,policy:initial.policy,vias:[...stitches,...plan.vias]}});
  next.baselineReport=judgePcbPlacement(snapshot,next.policy);
  return next;
 }
 if(plan.kind==='copper')return compileCopper({records,source,snapshot,plan});
 let removed;
 if(plan.retireRouting){
  if(plan.kind)throw Error('Routing removal requires a complete placement');
  removed=retireRouting(records,source,plan.retireRouting);
 }
 if(plan.preserveSolids){
  if(removed||plan.placementMethod!=='commandGroup'||!snapshot.drc?.verified||
    !snapshot.fills?.length||plan.policy?.solidCopper?.length!==snapshot.fills.length||
    checkSolidCopper(snapshot,plan.policy.solidCopper).length||
    records.some(r=>['LINE','ARC','VIA','POUR','POURED','REGION','PAD'].includes(r.head.type)))
   throw Error('Require an exact unrouted solid copper baseline');
 }else if(records.some(r=>['LINE','VIA','POUR','FILL','REGION'].includes(r.head.type)&&[1,2].includes(r.atom.layerId)))throw Error('Existing copper requires a routing-aware transform');
 const byId=new Map(records.map(r=>[r.head.id,r]));
 const byRef=new Map(snapshot.components.map(c=>[c.ref,c]));
 if(byRef.size!==snapshot.components.length)throw Error('Duplicate PCB designator');
 const placed=new Map(),cells=[],modules=[];
 const grid=plan.gridMil??PCB_DEFAULTS.gridMil;
 if(!Number.isFinite(grid)||grid<=0)throw Error('Invalid placement grid');
 const snap=v=>sourceNumber(Math.round(v/grid)*grid);
 const move=(ref,pose,annotationSide,layer)=>{

  const c=byRef.get(ref),record=c&&byId.get(c.id);
  if(!c||!record||record.head.type!=='COMPONENT'||placed.has(ref))throw Error(`Unknown or repeated placement: ${ref}`);
  const originalAngle=record?.atom.angle;
  const next=applyPose(records,record,c,pose,layer,plan.placementMethod,snap);
  if(plan.preserveFixedLabels&&normalize(originalAngle)===next.rotation&&next.layer===c.layer){
   record.atom.angle=originalAngle;
   next.rotation=c.rotation;
  }
  placed.set(ref,{component:next,annotationSide:annotationSide||'top'});
  return next;
 };
 for(const cell of plan.cells||[]){
  const members=[];
  for(const op of cell.placements||[]){
   let pose;
   if(op.at){if(members.length)throw Error('Only a cell anchor may have absolute coordinates');pose={x:op.at[0],y:op.at[1],rotation:op.rotation??0};}
   else if(op.offset){
    const origin=placed.get(members[0])?.component;
    if(!origin||op.offset.length!==2||!op.offset.every(Number.isFinite))throw Error('Invalid cell offset');
    pose={x:origin.x+op.offset[0],y:origin.y+op.offset[1],rotation:op.rotation??0};
   }else{
    const target=placed.get(op.to)?.component,c=byRef.get(op.ref);
    if(!target||!members.includes(op.to)||!c)throw Error('Attachment requires a preceding same-cell component');
    const rotation=op.rotation??0,b=projectPcbBox(c.bbox,c,{x:0,y:0,rotation});
    const gap=op.gapMil??60;
    const along=['left','right'].includes(op.side)?'x':'y';
    const array=(plan.policy?.passiveArrays||[]).some(g=>g.axis===along&&
     g.members?.includes(op.ref)&&g.members.includes(op.to));
    const minimum=array&&normalize(rotation)===normalize(target.rotation)&&(op.offsetMil??0)===0
     ? PCB_DEFAULTS.passiveArrayClearanceMil : PCB_DEFAULTS.generalClearanceMil;
    if(!Number.isFinite(gap)||gap<minimum)throw Error('Attachment clearance below assembly rule: '+op.to+' / '+op.ref);
    let x=target.x,y=target.y;
    if(op.side==='right')x=Math.ceil((target.bbox.maxX+gap-b.minX)/grid)*grid;
    else if(op.side==='left')x=Math.floor((target.bbox.minX-gap-b.maxX)/grid)*grid;
    else if(op.side==='top')y=Math.ceil((target.bbox.maxY+gap-b.minY)/grid)*grid;
    else if(op.side==='bottom')y=Math.floor((target.bbox.minY-gap-b.maxY)/grid)*grid;
    else throw Error('Attachment side is required');
    const offset=op.offsetMil??0;
    if(['right','left'].includes(op.side))y+=offset;else x+=offset;
    pose={x,y,rotation};
   }
   move(op.ref,pose,op.annotationSide,op.layer);members.push(op.ref);
   if(op.annotationOffset!==undefined){
    const offset=op.annotationOffset;
    if(!Array.isArray(offset)||offset.length!==2||!offset.every(Number.isFinite)||plan.policy?.assemblyOnly?.includes(op.ref))
     throw Error('Invalid designator offset: '+op.ref);
    placed.get(op.ref).annotationOffset=offset;
   }
  }
  if(!members.length)throw Error('Empty functional cell');
  cells.push({id:cell.id,module:cell.module||cell.id,members,box:envelope(members.map(ref=>placed.get(ref).component.bbox))});
 }
 if(placed.size!==byRef.size)throw Error(`Unplaced components: ${[...byRef.keys()].filter(r=>!placed.has(r)).join(',')}`);
 const components=[...placed.values()].map(p=>p.component),designators=[];
 for(const c of components){
  const reveal=removed&&plan.retireRouting.reveal?.includes(c.ref);
  const omit=plan.policy?.assemblyOnly?.includes(c.ref);
  const matches=snapshot.designators.filter(a=>a.parent===c.id&&(a.visible===true||reveal||omit)&&a.value===c.ref);
  if(matches.length!==1||(!omit&&!matches[0].bbox))throw Error(`Measured visible designator required: ${c.ref}`);
  const old=matches[0],record=byId.get(old.id);
  if(!record||record.atom.value!==old.value||Math.abs(record.atom.fontSize-old.fontSize)>0.0001)throw Error(`Designator source/geometry mismatch: ${c.ref}`);
  if(omit){
   if(plan.placementMethod!=='commandGroup'||record.atom.key!=='Designator'||record.atom.locked)
    throw Error('Invalid assembly label '+c.ref);
   const x=c.x,y=c.y;
   record.atom={...record.atom,x,y,angle:0,origin:'LEFT_BOTTOM',valueVisible:false};
   designators.push({...old,x,y,visible:false,layer:c.layer+2,rotation:0,alignMode:3,bbox:null});
   continue;
  }
  const prior=byRef.get(c.ref);
  if(plan.preserveFixedLabels&&plan.policy?.preservedPositions?.[c.ref]&&old.visible&&
     prior.x===c.x&&prior.y===c.y&&prior.rotation===c.rotation&&prior.layer===c.layer){
    if(![old.x,old.y].every(Number.isFinite)||Math.hypot(old.x-record.atom.x,old.y-record.atom.y)>.001)
      throw Error('Stale fixed label '+c.ref);
    designators.push({...old});
    continue;
  }
  if(reveal&&!old.visible){
   // Reserve a full em per ASCII glyph and two strokes for the default
   // vector font. Live acceptance always checks the measured, visible box.
   const a=record.atom;
   if(a.fontFamily!=='default'||a.locked||a.bold||a.italic||a.keyVisible||a.valueVisible||
      a.key!=='Designator'||!/^\w+$/.test(c.ref)||!(a.fontSize>0&&a.strokeWidth>0))
    throw Error('Cannot reserve hidden label: '+c.ref);
   a.valueVisible=true;
   matches[0]={...old,visible:true,rotation:0,bbox:{minX:0,minY:0,maxX:a.fontSize*c.ref.length+2*a.strokeWidth,maxY:a.fontSize}};
  }
  const rotated=normalize(old.rotation)%180!==0;
  const w=reveal&&!old.visible?matches[0].bbox.maxX:rotated?old.bbox.maxY-old.bbox.minY:old.bbox.maxX-old.bbox.minX;
  const h=reveal&&!old.visible?matches[0].bbox.maxY:rotated?old.bbox.maxX-old.bbox.minX:old.bbox.maxY-old.bbox.minY;
  const side=placed.get(c.ref).annotationSide,b=c.bbox,gap=5;
  let x=(b.minX+b.maxX-w)/2,y=b.maxY+gap;
  if(side==='bottom')y=b.minY-gap-h;
  else if(side==='left'){x=b.minX-gap-w;y=(b.minY+b.maxY-h)/2;}
  else if(side==='right'){x=b.maxX+gap;y=(b.minY+b.maxY-h)/2;}
  else if(side!=='top')throw Error('Invalid designator side');
  const offset=placed.get(c.ref).annotationOffset;
  if(offset){x=c.x+offset[0];y=c.y+offset[1];}
  x=sourceNumber(x);y=sourceNumber(y);
  // Re-measured footprint boxes can shift a half-step rounding tie by one
  // source unit. Keep the exact saved anchor when recompiling a fixed pose.
  if(old.rotation===0&&record.atom.origin==='LEFT_BOTTOM'&&
     Math.abs(x-old.x)<=0.00010001&&Math.abs(y-old.y)<=0.00010001){
   x=sourceNumber(old.x);y=sourceNumber(old.y);
  }
  record.atom={...record.atom,x,y,angle:0,origin:'LEFT_BOTTOM'};
  designators.push({...matches[0],x,y,layer:c.layer+2,rotation:0,alignMode:3,bbox:{minX:x,minY:y,maxX:x+w,maxY:y+h}});
 }
 for(const cell of cells){
  const ids=new Set(cell.members.map(r=>placed.get(r).component.id));
  const box=envelope([cell.box,...designators.filter(a=>ids.has(a.parent)&&a.visible).map(a=>a.bbox)]),module=modules.find(m=>m.id===cell.module);
  if(module)module.box=envelope([module.box,box]);else modules.push({id:cell.module,box});
 }
 const content=envelope([...components,...designators.filter(a=>a.visible)].map(c=>c.bbox)),pad=plan.board?.marginMil??40;
 if(pad<PCB_DEFAULTS.boardEdgeMil)throw Error('Insufficient board-edge margin');
 const {minX,minY,maxX,maxY}=plan.board?.bbox??{
  minX:Math.floor((content.minX-pad)/grid)*grid,maxY:Math.ceil((content.maxY+pad)/grid)*grid,
  maxX:Math.ceil((content.maxX+pad)/grid)*grid,minY:Math.floor((content.minY-pad)/grid)*grid};
 if(![minX,minY,maxX,maxY].every(Number.isFinite)||Math.min(maxX-minX,maxY-minY)<=2*PCB_DEFAULTS.cornerRadiusMil)
  throw Error('Invalid mechanical outline');
 let outline=['R',minX,maxY,maxX-minX,maxY-minY,0,sourceNumber(PCB_DEFAULTS.cornerRadiusMil)];
 const outlines=records.filter(r=>r.head.type==='POLY'&&r.atom.layerId===11);
 if(outlines.length>1)throw Error('Multiple PCB outlines require an explicit mechanical repair');
 if(plan.board?.preserveOutline===true){
  const original=outlines[0]?.atom.path,measured=boardFromOutlineSource(original);
  if(!measured?.bbox||!plan.board.bbox||snapshot.outlineCoverage?.complete!==true||
     JSON.stringify(original)!==JSON.stringify(snapshot.board?.source)||
     Object.entries(measured.bbox).some(([k,v])=>v!==plan.board.bbox[k]||v!==snapshot.board.bbox[k]))
    throw Error('Preserving the mechanical outline requires an exact measured datum');
  outline=original;
 }else if(outlines.length===1){
  const line=outlines[0].atom;
  // PrimitivePolyline.modify emits a normal closed polygon on the mechanical layer.
  outlines[0].atom={...line,path:outline,...(plan.placementMethod==='commandGroup'&&line.polyType==='BOARD_OUTLINE'?{polyType:'NORMAL'}:{})};
  if(removed&&plan.placementMethod==='commandGroup')outlines[0].atom.zIndex=-1;
 }
 else{
  const id=pcbHash(snapshot.document.uuid+':board-outline').slice(0,16);
  if(byId.has(id))throw Error('Board outline identity collision');
  records.push({head:{type:'POLY',id,ticket:1+Math.max(0,...records.map(r=>r.head.ticket||0))},
   atom:{partitionId:'',groupId:0,netName:'',layerId:11,width:10,path:outline,locked:false,zIndex:1,...(plan.placementMethod==='commandGroup'?{specialColor:null}:{}),polyType:'BOARD_OUTLINE'}});
 }
 const candidate={...snapshot,components,designators,board:boardFromOutlineSource(outline),outlineCoverage:{sourceCount:1,supportedCount:1,complete:true},visualReview:{status:'required'}};
 if(removed)for(const key of ['routeLines','viaDrills','freePads','markingBoxes','fills','regions'])
  candidate[key]=(candidate[key]||[]).filter(o=>!removed.has(o.id));
 const policy={...plan.policy,stage:'placement',gridMil:grid,modules,cells};
 delete policy.visualReview;
 const projected=[],deviceProofs=[];
 const findings=candidate.drc?.findings;
 const prediction=Array.isArray(findings)?findings.filter(f=>{
  if(removed?.has(f.obj1)&&!f.obj2&&f.errorType==='No Connection'||
     removed&&f.errorType==='Safe Spacing'&&(removed.has(f.obj1)||removed.has(f.obj2))){
   projected.push({retired:[f.obj1,f.obj2].filter(id=>removed.has(id)),finding:f});return false;
  }
  const proof=projectEdgeFinding(f,records,outlines[0],candidate.board,components,byRef);
  if(proof)projected.push(proof);
  const pair=projectDeviceFinding(f,records,components,byRef);
  if(pair)deviceProofs.push(pair);
  return !proof&&!pair;
 }):findings;
 const report=judgePcbPlacement({...candidate,drc:{...candidate.drc,findings:prediction}},policy),baselineReport=judgePcbPlacement(snapshot,policy);
 if(plan.preserveSolids){
  const issues=preservedSolidIssues(snapshot,candidate,source);
  report.results.push({id:'PCB-FIXED-COPPER',pass:!issues.length,deviations:issues});
  report.deviationCount+=issues.length;report.deterministicPass&&=!issues.length;
 }
 report.projectedEdgeClearances=projected;
 report.projectedDeviceClearances=deviceProofs;
 const candidateSource=serialize(records);
 return {source:candidateSource,snapshot:candidate,policy,report,baselineReport,baselineHash:pcbHash(canonicalPcbSource(source)),candidateHash:pcbHash(canonicalPcbSource(candidateSource))};
}

// Every electrical, library, visibility and placement field remains significant.
// Only transient DOCHEAD fields, importer-owned record tickets and record order
// are excluded. Primitive IDs, types and every atom field remain significant.
export function canonicalPcbSource(source){
 const rows=readRecords(source).map(({head,atom})=>{
  head={...head};delete head.ticket;
  // The editor recalculates generated pour vertices on reopen. Limit
  // floating-point normalization to these derived coordinates, never POUR,
  // FILL, traces, layer data or the physical footprint geometry.
  if(head.type==='POURED'&&Array.isArray(atom.pourFill)){
   const vertex=v=>Array.isArray(v)?v.map(vertex):Number.isFinite(v)?+v.toFixed(9):v;
   atom={...atom,pourFill:atom.pourFill.map(p=>Array.isArray(p?.path)?{...p,path:vertex(p.path)}:p)};
  }
  // A standalone solid has no bridge references. The online archive writes
  // [null] for this empty slot, and the editor reopens it as null.
  if(head.type==='FILL'&&atom.fillStyle==='SOLID'&&atom.isBridgingCopper===false&&atom.netName&&
     atom.preNet===''&&Array.isArray(atom.networkList)&&!atom.networkList.length&&
     Array.isArray(atom.refs)&&atom.refs.length===1&&atom.refs[0]===null)atom={...atom,refs:null};
  if(head.type==='COMPONENT'&&Number.isFinite(atom.angle)&&atom.angle%90===0)atom={...atom,angle:normalize(atom.angle)};
  atom={...atom};if(head.type==='DOCHEAD'){delete atom.client;delete atom.updateTime;delete atom.version;}
  return {head,atom};
 });
 const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
 return JSON.stringify(rows.map(sorted).sort((a,b)=>JSON.stringify(a.head).localeCompare(JSON.stringify(b.head))));
}

// A reload round-trips generated pour paths through editor coordinates.
// Never apply this allowance to tracks, pads, drill sizes or authored polygons.
export function equivalentPcbSource(left,right){
 const a=canonicalPcbSource(left),b=canonicalPcbSource(right);
 if(a===b)return true;
 const same=(x,y)=>{
  if(x===y)return true;
  if(typeof x==='number'&&typeof y==='number')return Math.abs(x-y)<=1e-12;
  if(!x||!y||typeof x!=='object'||typeof y!=='object'||Array.isArray(x)!==Array.isArray(y))return false;
  return Object.keys(x).length===Object.keys(y).length&&Object.keys(x).every(k=>Object.hasOwn(y,k)&&same(x[k],y[k]));
 };
 const l=JSON.parse(a),r=JSON.parse(b);
 return l.length===r.length&&l.every((v,i)=>v.head.type==='POURED'?same(v,r[i]):JSON.stringify(v)===JSON.stringify(r[i]));
}

// A placement may keep an existing open island for later stitching, but may
// neither detach a terminal nor introduce a new clearance failure.
export function preservedSolidIssues(before,after,source){
 const check=s=>validateCopper(s,source,{kind:'solidCopper',incremental:true,pairs:[]},null,true);
 const open=new Set(check(before).filter(d=>d.kind==='unbridged-power-region').map(d=>d.id));
 const findings=check(after).filter(d=>d.kind!=='unbridged-power-region'||!open.has(d.id));
 const poses=new Map(after.components.map(c=>[c.ref,c]));
 for(const c of before.components)for(const p of c.pads)for(const f of before.fills){
  if(f.netName!==p.net||![12,f.layerId].includes(p.layer))continue;
  const [,x,y,w,h]=f.path[0],b=p.bbox;
  if(b.maxX<x||b.minX>x+w||b.maxY<y-h||b.minY>y)continue;
  const q=poses.get(c.ref)?.pads.find(t=>t.id===p.id);
  if(!q||q.net!==p.net||q.layer!==p.layer||Object.keys(b).some(k=>Math.abs(q.bbox[k]-b[k])>.001))
   findings.push({kind:'displaced-copper-anchor',ref:c.ref,pad:p.number,fill:f.id,box:b});
 }
 return findings;
}
