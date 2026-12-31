import {localGeom,placeGeom} from './local_geom.mjs';
import {sourceRegionRoots,translateSourceCells} from './source_layout_ops.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {buildRegionEvidence} from './region_evidence.mjs';
import {parseSource} from '../assert_source.mjs';
import {attachedFlagNamePlacement} from './flag_typography.mjs';
import {classOfNet} from './token_conformance.mjs';
import {tokenById} from './design_tokens.mjs';
import {normalizeResonatorSidePlan,planResonatorSide} from './source_resonator_side.mjs';
import {resonatorServiceRoles} from './resonator_service_side.mjs';

const up=n=>Math.ceil((n-1e-6)/5)*5,down=n=>Math.floor((n+1e-6)/5)*5;
const root=w=>String(w.id||'').replace(/#\d+$/,'');
const on=(p,l)=>l[0]===l[2]?Math.abs(p.x-l[0])<1e-6&&p.y>=Math.min(l[1],l[3])-1e-6&&p.y<=Math.max(l[1],l[3])+1e-6:
 l[1]===l[3]&&Math.abs(p.y-l[1])<1e-6&&p.x>=Math.min(l[0],l[2])-1e-6&&p.x<=Math.max(l[0],l[2])+1e-6;
const one=(items,message)=>{if(items.length!==1)throw Error(message);return items[0];};

// Complementary left-bank signals use nested corridors; each name stays on
// its own signal terminal row. Reserve case-return glyphs AND terminal shafts.
// Rebuild the complete signal/case graphs, never move just a label onto a wire.
export function planResonatorNameRow(records,{model,nets,designator,cellId,cellRegions=[],moduleRegions=[],pinOwners,componentTypes}={}){
 const part=one(model.components.filter(c=>c.designator===designator),'Resonator name cell needs one part');
 const cell=one(cellRegions.filter(c=>c.members?.includes(designator)&&(!cellId||c.id===cellId)),'Resonator name cell has ambiguous membership');
 const sideRole=resonatorServiceRoles(model,{nets,classify:classOfNet}).find(r=>r.part===part);
 if(sideRole&&sideRole.left.y>sideRole.right.y)
  return planResonatorSide(records,{model,nets,cellId:cell.id,cellRegions,moduleRegions,pinOwners,componentTypes,force:true});
 const mapped=nets[designator]||{},signals=part.pins.filter(p=>mapped[p.num]&&classOfNet(mapped[p.num])==='sig');
 if(signals.length!==2)throw Error('Resonator name cell requires two numbered signal ends');
 const left=one(signals.filter(p=>p.rot===180),'Resonator left signal is not proven'),right=one(signals.filter(p=>p.rot===0),'Resonator right signal is not proven');
 if(left.y>=right.y)throw Error('Resonator name cell requires the complementary diagonal pose');
 const owner=one(model.components.filter(c=>c!==part&&/^(U|IC)\d/i.test(c.designator||'')&&signals.every(p=>c.pins.some(q=>nets[c.designator]?.[q.num]===mapped[p.num]))),'Resonator name cell needs one physical owner');
 const served=signals.map(p=>({p,q:one(owner.pins.filter(q=>nets[owner.designator]?.[q.num]===mapped[p.num]),'Resonator served pin is ambiguous')}));
 const lhs=served.find(e=>e.p===left),rhs=served.find(e=>e.p===right);
 if(lhs.q.rot!==180||rhs.q.rot!==180||lhs.q.x!==rhs.q.x||lhs.q.y<=rhs.q.y)throw Error('Resonator name cell requires an ordered left-side owner bank');
 const groundPins=part.pins.filter(p=>!signals.includes(p));
 const leftCase=one(groundPins.filter(p=>p.rot===180),'Resonator left case return is not proven'),rightCase=one(groundPins.filter(p=>p.rot===0),'Resonator right case return is not proven');
 const byId=new Map(records.map(r=>[r.head.id,r])),edit=new Map(),drop=new Set(),add=[],roots=new Set([part.id,owner.id]);
 const occupied=new Set(byId.keys());let sequence=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
 const rootsAt=p=>[...new Set(model.wires.filter(w=>on(p,w.line)).map(root))];
 const graph=p=>one(rootsAt(p),'Resonator wire root is ambiguous');
 const flags=groundPins.map(p=>{const wire=graph(p);return {p,wire,f:one(model.netflags.filter(f=>f.kind!=='sig'&&model.wires.some(w=>root(w)===wire&&on(f,w.line))),'Resonator case requires one bound flag')};});
 const leftFlag=flags.find(e=>e.p===leftCase),rightFlag=flags.find(e=>e.p===rightCase);
 const poseFlag=(e,x,rotation)=>{
  const y=e.p.y,bbox=placeGeom(localGeom({...e.f,attrs:[],pins:[]}),x,y,rotation,!!e.f.mirror).bbox;
  for(const [id,atom] of translateSourceCells(records,[{id:e.f.id,roots:[e.f.id],dx:x-e.f.x,dy:y-e.f.y}],{grid:0}).edit)edit.set(id,atom);
  edit.set(e.f.id,{...byId.get(e.f.id).atom,x,y:-y,rotation});
  for(const r of records)if(r.head.type==='ATTR'&&r.atom.parentId===e.f.id&&r.atom.key==='Global Net Name'&&r.atom.valueVisible===true)
   edit.set(r.head.id,{...r.atom,...attachedFlagNamePlacement({...e.f,x,y,rotation,bbox},5)});
  roots.add(e.f.id);return {x,y,bbox};
 };
 const lflag=poseFlag(leftFlag,leftCase.x-10,270),rflag=poseFlag(rightFlag,rightCase.x+15,90);
 if(lflag.bbox.maxX>=lflag.x||rflag.bbox.minX<=rflag.x)throw Error('Resonator case-return glyph does not point outward');
 const signalNames=[left,right].map(p=>one(model.netflags.filter(f=>f.kind==='sig'&&f.wireId===graph(p)),'Resonator name lacks geometry'));
 const widths=signalNames.map(f=>f.bbox.maxX-f.bbox.minX);
 const outerX=Math.min(down(lflag.bbox.minX-5),down(left.x-widths[0]-5)),innerX=lflag.x+5,row=left.y,upperRow=up(part.bbox.maxY+4);
 if(outerX>=lflag.bbox.minX-1||innerX>=Math.min(lhs.q.x,rhs.q.x)||upperRow>=rhs.q.y)throw Error('Resonator name corridors have no proven clearance');
 const branchX=Math.max(up(rflag.bbox.maxX+5),up(right.x+widths[1]+5));
 const rebuild=(wire,allowed)=>{
  if(model.components.some(c=>!allowed.includes(c.designator)&&c.pins.some(p=>model.wires.some(w=>root(w)===wire&&on(p,w.line)))))throw Error('Resonator name graph serves another part');
  for(const r of records)if(r.head.type==='LINE'&&r.atom.lineGroup===wire)drop.add(r.head.id);
  roots.add(wire);
 };
 const append=(wire,points)=>{
  const donor=records.find(r=>r.head.type==='LINE'&&r.atom.lineGroup===wire)?.atom;
  if(!donor)throw Error('Resonator name graph lacks source lines');
  for(let i=0;i+1<points.length;i++){const a=points[i],b=points[i+1];if(a[0]===b[0]&&a[1]===b[1])continue;
   if(a[0]!==b[0]&&a[1]!==b[1])throw Error('Resonator name graph attempted a diagonal');
   let id;do{id=`cd${(sequence++).toString(16).padStart(14,'0')}`;}while(occupied.has(id));occupied.add(id);
   add.push({head:{type:'LINE',id,ticket:ticket++},atom:{...donor,lineGroup:wire,startX:a[0],startY:-a[1],endX:b[0],endY:-b[1]}});
  }
 };
 for(const e of flags){rebuild(e.wire,[designator]);append(e.wire,[[e.p.x,e.p.y],[e===leftFlag?lflag.x:rflag.x,e.p.y]]);}
 for(const [index,e] of [lhs,rhs].entries()){
  const wire=graph(e.p);if(graph(e.q)!==wire)throw Error('Resonator signals are not already one connected source graph');
  const label=one(records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===wire&&r.atom.key==='NET'&&r.atom.valueVisible===true),'Resonator name assignment is ambiguous');
  const rendered=one(model.netflags.filter(f=>f.kind==='sig'&&f.wireId===wire),'Resonator name lacks complete rendered geometry');
  const width=rendered.bbox.maxX-rendered.bbox.minX;
  const x=index===0?outerX:branchX;
  if((index===0?left.x-outerX:branchX-right.x)<width+5)throw Error('Resonator name does not fit the existing signal segment');
  rebuild(wire,[designator,owner.designator]);
  if(index===0){append(wire,[[e.q.x,e.q.y],[outerX,e.q.y],[outerX,row],[e.p.x,row]]);}
  else {append(wire,[[e.q.x,e.q.y],[innerX,e.q.y],[innerX,upperRow],[branchX,upperRow],[branchX,e.p.y],[e.p.x,e.p.y]]);
  }
  edit.set(label.head.id,{...label.atom,x,y:-(index===0?row:e.p.y),rotation:0,align:index===0?'LEFT_BOTTOM':'RIGHT_BOTTOM'});
 }
 const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n'),plan={edit,drop,add};
 const source=compileSourcePlan(baselineSource,plan,{pinOwners,componentTypes}).source;
 const twin=predictSourceCandidate(source,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes});
 const complete=enrichNetLabels(twin.model,source),regions=buildRegionEvidence(complete,moduleRegions),module=regions.find(m=>m.id===cell.module);
 if(module){
  const previous=regions.filter(m=>m.id!==module.id&&m.contentBox.maxX<=module.contentBox.minX).sort((a,b)=>b.contentBox.maxX-a.contentBox.maxX)[0];
  let dx=previous?Math.max(0,up(tokenById('T-MODULE-SPACING').value.minGap-(module.contentBox.minX-previous.contentBox.maxX))):0,dy=0;
  if(module.readingRow){const r=module.readingRow,b=module.readingBox??module.contentBox,s=r.axis.toUpperCase(),actual=r.align==='center'?(b['min'+s]+b['max'+s])/2:b[r.align+s];
   const shift=Math.round((r.at-actual)/5)*5;if(r.axis==='y')dy=shift;else if(r.axis==='x'){if(dx&&shift<dx)throw Error('Resonator reading axis conflicts with module clearance');dx=shift;}}
  if(dx||dy){const current=parseSource(source),moduleRoots=sourceRegionRoots(current,complete,module.members);
   for(const [id,atom] of translateSourceCells(current,[{id:module.id,roots:moduleRoots,dx,dy}]).edit){
    if(byId.has(id))edit.set(id,atom);else one(add.filter(r=>r.head.id===id),'Resonator shifted line lost source identity').atom=atom;
   }
   for(const id of moduleRoots)roots.add(id);
  }
 }
 const validate=source=>{const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
  const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
  return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing,verifiedEdits:edit.size+add.length};};
 return normalizeResonatorSidePlan(records,{...plan,roots:[...roots],stage:{name:cell.id,roots:[...roots]},validate,note:'Rebuild the resonator signal-name row and outward case returns as one functional cell'},
  {model,nets,cellId:cell.id,cellRegions,moduleRegions,pinOwners,componentTypes});
}
