import {resonatorServiceRoles} from './resonator_service_side.mjs';
import {classOfNet} from './token_conformance.mjs';
import {wireRoot,rootsAt} from './series_feed_roles.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {sourceRegionRoots,translateSourceCells} from './source_layout_ops.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {buildRegionEvidence} from './region_evidence.mjs';
import {tokenById} from './design_tokens.mjs';
import {GND_MIN_CLEARANCE} from './cell_helpers.mjs';
import {parseSource} from '../assert_source.mjs';
const near=(a,b)=>Math.abs(a-b)<1e-6,one=(a,m)=>{if(a.length!==1)throw Error(m);return a[0];};

// One constructive service-side grammar. The outer signal clears the whole
// resonator envelope; the inner signal stays below it. One shared X corridor
// contains two disjoint vertical intervals, never a wire junction. The next
// owner terminal bounds the outer row. All distances come from real geometry.
export function planResonatorSide(records,{model,nets,cellId,cellRegions=[],moduleRegions=[],pinOwners,componentTypes,force=false}={}){
 const cell=one(cellRegions.filter(c=>c.id===cellId),'Resonator side needs one declared functional cell');
 const r=one(resonatorServiceRoles(model,{nets,classify:classOfNet}).filter(r=>cell.members.includes(r.part.designator)&&(force||r.wrongSide)),
  'Resonator side needs one proven physically connected service pair');
 const core=one(cellRegions.filter(c=>c.members.includes(r.owner.designator)),'Resonator side needs unique owner-cell membership');
 if(core.module!==cell.module||core.id===cell.id)throw Error('Resonator side needs separate cells in the same module');
 if(!cell.compactWith?.includes(core.id)||!core.compactWith?.includes(cell.id))throw Error('Resonator side needs an explicit compact service relationship');
 const grid=tokenById('T-GRID').value.grid,up=n=>Math.ceil((n-1e-6)/grid)*grid,down=n=>Math.floor((n+1e-6)/grid)*grid;
 const leftPath=r.paths.find(e=>e.p===r.left),rightPath=r.paths.find(e=>e.p===r.right);
 if(leftPath.q.y<=rightPath.q.y)throw Error('Resonator side needs the upper served signal on its outward left pin');
 const graphRoots=[...r.paths.map(p=>p.root),...r.caseGraphs.map(e=>e.root)];
 if(new Set(graphRoots).size!==4||r.caseGraphs.some(e=>!e.root||!e.flag?.bbox||e.flag.nameVisible))throw Error('Resonator side lacks exclusive bound case grounds');
 for(const e of r.paths){if(model.components.some(c=>c!==r.part&&c!==r.owner&&c.pins?.some(p=>rootsAt(model,p).includes(e.root))))throw Error('Resonator side refuses a shared external signal root');}
 for(const e of r.caseGraphs){if(model.components.some(c=>c!==r.part&&c.pins?.some(p=>rootsAt(model,p).includes(e.root))))throw Error('Resonator side refuses a shared case return');}
 const labels=r.paths.map(e=>one(model.netflags.filter(f=>f.kind==='sig'&&f.wireId===e.root&&f.bbox),'Resonator side needs complete real signal typography'));
 const width=e=>{const f=labels[r.paths.indexOf(e)];return f.bbox.maxX-f.bbox.minX;};
 const reflected=r.left.y<r.right.y,rotation=reflected?((r.part.rotation||0)+180)%360:r.part.rotation,mirror=reflected?!r.part.mirror:!!r.part.mirror;
 const local=placeGeom(localGeom(r.part),0,0,rotation,mirror),left=local.pins.find(p=>p.num===r.left.num),right=local.pins.find(p=>p.num===r.right.num);
 if(left.rot!==180||right.rot!==0||left.y<=right.y)throw Error('Resonator side reflection did not preserve the numbered signal axes');
 const regions=buildRegionEvidence(model,moduleRegions),module=regions.find(m=>m.id===cell.module);
 if(!module)throw Error('Resonator side requires allocated module geometry');
 const preceding=regions.filter(m=>m.id!==module.id&&m.contentBox.maxX<=module.contentBox.minX).sort((a,b)=>b.contentBox.maxX-a.contentBox.maxX)[0];
 const leftLimit=up(preceding?preceding.contentBox.maxX+tokenById('T-MODULE-SPACING').value.minGap:module.contentBox.minX);
 const outerX=force&&!r.wrongSide?r.left.x-up(width(leftPath)+grid):leftLimit,x=outerX+up(width(leftPath)+grid)-left.x;
 const outerRow=leftPath.q.y+grid;
 const nextOwnerPin=r.owner.pins.filter(p=>p.rot===180&&p.y>leftPath.q.y).sort((a,b)=>a.y-b.y)[0];
 if(nextOwnerPin&&outerRow>nextOwnerPin.y-grid)throw Error('Resonator side lacks a clear row below the next owner terminal');
 const y=down(outerRow-local.bbox.maxY-grid),placed={...r.part,x,y,rotation,mirror,...placeGeom(localGeom(r.part),x,y,rotation,mirror)};
 const lp=placed.pins.find(p=>p.num===r.left.num),rp=placed.pins.find(p=>p.num===r.right.num);
 const partCases=r.caseGraphs.map(e=>({...e,p:placed.pins.find(p=>p.num===e.p.num)}));
 const lc=one(partCases.filter(e=>e.p.rot===180),'Resonator side needs a left-facing case pin'),rc=one(partCases.filter(e=>e.p.rot===0),'Resonator side needs a right-facing case pin');
 const lflag={x:lc.p.x-Math.max(grid*2,lc.p.len||0),y:lc.p.y,rotation:270};
 const rightGlyph=placeGeom(localGeom({...rc.flag,pins:[],attrs:[]}),0,0,90,!!rc.flag.mirror).bbox;
 const innerLabelX=rp.x+up(width(rightPath)+grid);
 const rflag={x:up(Math.max(rc.p.x+GND_MIN_CLEARANCE,innerLabelX+tokenById('T-LABEL-CROWD').value.minTextGap-rightGlyph.minX)),y:rc.p.y,rotation:90};
 const rbox=placeGeom(localGeom({...rc.flag,pins:[],attrs:[]}),rflag.x,rflag.y,90,!!rc.flag.mirror).bbox;
 const column=up(rbox.maxX+grid),dx=Math.max(0,column+Math.max(grid*2,leftPath.q.len||0)-r.serviceX),serviceX=r.serviceX+dx;
 if(rp.y>=rightPath.q.y||rightPath.q.y>=leftPath.q.y||outerRow>=nextOwnerPin?.y||column>=serviceX)
  throw Error('Resonator side signal intervals are not provably disjoint');
 const byId=new Map(records.map(r=>[r.head.id,r])),edit=new Map(),drop=new Set(),add=[],roots=new Set();
 const coreModel={...model,wires:model.wires.filter(w=>!r.paths.some(p=>p.root===wireRoot(w.id)))};
 const coreRoots=sourceRegionRoots(records,coreModel,core.members);
 for(const [id,a]of translateSourceCells(records,[{id:core.id,roots:coreRoots,dx,dy:0}],{grid:0}).edit)edit.set(id,a);
 for(const id of coreRoots)roots.add(id);
 const move=(part,to)=>{
  for(const [id,a]of translateSourceCells(records,[{id:cell.id,roots:[part.id],dx:to.x-part.x,dy:to.y-part.y}],{grid:0}).edit)edit.set(id,a);
  edit.set(part.id,{...byId.get(part.id).atom,x:to.x,y:-to.y,rotation:to.rotation,isMirror:to.mirror??!!part.mirror});roots.add(part.id);
 };
 move(r.part,placed);move(lc.flag,lflag);move(rc.flag,rflag);
 const occupied=new Set(byId.keys());let sequence=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
 const append=(root,points)=>{
  const donor=records.find(r=>r.head.type==='LINE'&&r.atom.lineGroup===root)?.atom;if(!donor)throw Error('Resonator side lacks source wire identity');
  for(let i=0;i+1<points.length;i++){const a=points[i],b=points[i+1];if(near(a[0],b[0])&&near(a[1],b[1]))continue;
   if(!near(a[0],b[0])&&!near(a[1],b[1]))throw Error('Resonator side attempted a diagonal');
   let id;do{id=`e8${(sequence++).toString(16).padStart(14,'0')}`;}while(occupied.has(id));occupied.add(id);
   add.push({head:{type:'LINE',id,ticket:ticket++},atom:{...donor,lineGroup:root,startX:a[0],startY:-a[1],endX:b[0],endY:-b[1]}});
  }
 };
 for(const root of graphRoots){roots.add(root);for(const s of records)if(s.head.type==='LINE'&&s.atom.lineGroup===root)drop.add(s.head.id);}
 append(lc.root,[[lc.p.x,lc.p.y],[lflag.x,lflag.y]]);append(rc.root,[[rc.p.x,rc.p.y],[rflag.x,rflag.y]]);
 append(leftPath.root,[[lp.x,lp.y],[outerX,lp.y],[outerX,outerRow],[column,outerRow],[column,leftPath.q.y],[serviceX,leftPath.q.y]]);
 if(innerLabelX>=column)throw Error('Resonator side name cannot fit its actual signal corridor');
 append(rightPath.root,[[rp.x,rp.y],[innerLabelX,rp.y],[column,rp.y],[column,rightPath.q.y],[serviceX,rightPath.q.y]]);
 for(const e of r.paths){const a=one(records.filter(s=>s.head.type==='ATTR'&&s.atom.parentId===e.root&&s.atom.key==='NET'&&s.atom.valueVisible===true),'Resonator side signal name source is ambiguous');
  const p=e===leftPath?{x:outerX,y:lp.y}:{x:innerLabelX,y:rp.y};edit.set(a.head.id,{...a.atom,x:p.x,y:-p.y,rotation:0,align:e===leftPath?'LEFT_BOTTOM':'RIGHT_BOTTOM'});}
 const before=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 let source=compileSourcePlan(before,{edit,drop,add},{pinOwners,componentTypes}).source;
 let twin=predictSourceCandidate(source,{baselineSource:before,baselineGeometry:model,baselineNets:nets,componentTypes});
 const complete=enrichNetLabels(twin.model,source),measured=buildRegionEvidence(complete,moduleRegions).find(m=>m.id===module.id);
 if(measured.readingRow){const row=measured.readingRow,b=measured.readingBox??measured.contentBox,s=row.axis.toUpperCase(),actual=row.align==='center'?(b['min'+s]+b['max'+s])/2:b[row.align+s];
  const shift=Math.round((row.at-actual)/grid)*grid;
  if(shift){const allRoots=sourceRegionRoots(parseSource(source),complete,module.members),translation=translateSourceCells(parseSource(source),
   [{id:module.id,roots:allRoots,dx:row.axis==='x'?shift:0,dy:row.axis==='y'?shift:0}]);
   for(const [id,a]of translation.edit){if(byId.has(id))edit.set(id,a);else one(add.filter(r=>r.head.id===id),'Resonator side shifted source identity is missing').atom=a;}
   for(const id of allRoots)roots.add(id);
  }
 }
 const validate=source=>{const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom])),missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>
  Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing};};
 return {edit,drop,add,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,
  note:'Reconstruct the complete resonator on its service side with disjoint signal corridors and preserved numbered nets'};
}

export function normalizeResonatorSidePlan(records,plan,options){
 const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const staged=compileSourcePlan(baselineSource,plan,options).source;
 const twin=predictSourceCandidate(staged,{baselineSource,baselineGeometry:options.model,baselineNets:options.nets,componentTypes:options.componentTypes});
 const model=enrichNetLabels(twin.model,staged),cell=options.cellRegions.find(c=>c.id===options.cellId);
 if(!resonatorServiceRoles(model,{nets:twin.nets,classify:classOfNet}).some(r=>r.wrongSide&&cell.members.includes(r.part.designator)))return plan;
 const normal=planResonatorSide(parseSource(staged),{...options,model,nets:twin.nets});
 const finalRecords=parseSource(compileSourcePlan(staged,normal,options).source),before=new Map(records.map(r=>[r.head.id,r])),after=new Map(finalRecords.map(r=>[r.head.id,r]));
 plan.edit.clear();plan.drop??=new Set();plan.drop.clear();plan.add??=[];plan.add.length=0;
 for(const [id,r]of before)if(id){if(!after.has(id))plan.drop.add(id);else if(JSON.stringify(after.get(id).atom)!==JSON.stringify(r.atom))plan.edit.set(id,after.get(id).atom);}
 for(const r of finalRecords)if(r.head.id&&!before.has(r.head.id))plan.add.push(r);
 plan.roots=[...new Set([...(plan.roots||[]),...normal.roots])];plan.stage={...plan.stage,roots:plan.roots};
 plan.validate=source=>{const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom])),missing=[...plan.edit,...plan.add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>
  Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);return {pass:!missing.length&&[...plan.drop].every(id=>!actual.has(id)),missing};};
 return plan;
}
