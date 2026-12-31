import {pinShaftWireFindings} from './pin_geometry.mjs';
import {rootsAt,pointOnWire,wireRoot} from './series_feed_roles.mjs';
import {translateSourceCells,stackSourcePartAnnotations} from './source_layout_ops.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {parseSource} from '../assert_source.mjs';
const near=(a,b)=>Math.abs(a-b)<1e-6,up=n=>Math.ceil((n-1e-6)/5)*5;
const one=(a,message)=>{if(a.length!==1)throw Error(message);return a[0];};

// Move a proven switch-to-ground clamp and both attached branches outside the
// device's pin bank. Keep the shared switch/output return spine stationary.
export function planClampEscape(records,{model,nets,cellId,cellRegions=[],classify,pinOwners,componentTypes}={}){
 const cell=one(cellRegions.filter(c=>c.id===cellId),'Clamp escape needs one declared functional cell');
 const finding=one(pinShaftWireFindings(model).filter(d=>cell.members.includes(d.component)),'Clamp escape needs one measured pin-shaft intersection');
 const owner=one(model.components.filter(c=>c.designator===finding.component),'Clamp owner identity is ambiguous');
 const served=one(owner.pins.filter(p=>String(p.num)===finding.pin),'Clamp served pin is ambiguous'),sn=nets[owner.designator]?.[served.num];
 if(served.rot!==0)throw Error('Clamp escape requires a right-facing switching bank');
 const part=one(model.components.filter(c=>cell.members.includes(c.designator)&&/^D\d/i.test(c.designator||'')&&c.pins.length===2&&
  c.pins.some(p=>nets[c.designator]?.[p.num]===sn)&&c.pins.some(p=>classify(nets[c.designator]?.[p.num])==='ground'&&rootsAt(model,p).includes(finding.wireId))),
  'Crossing root does not prove one local switching clamp');
 const signal=one(part.pins.filter(p=>nets[part.designator]?.[p.num]===sn),'Clamp signal terminal is ambiguous');
 const ground=one(part.pins.filter(p=>classify(nets[part.designator]?.[p.num])==='ground'),'Clamp return terminal is ambiguous');
 const signalRoot=one(rootsAt(model,signal),'Clamp switch root is ambiguous');
 if(!rootsAt(model,served).includes(signalRoot)||signal.rot!==90||ground.rot!==270)throw Error('Clamp is not a proven vertical direct switching support');
 const inductors=model.components.filter(c=>cell.members.includes(c.designator)&&/^L\d/i.test(c.designator||'')&&c.pins.some(p=>nets[c.designator]?.[p.num]===sn&&rootsAt(model,p).includes(signalRoot)));
 one(inductors,'Clamp switch junction needs one physical series inductor');
 const target=up(served.x+10+(part.bbox.maxX-part.bbox.minX)/2),dx=target-part.x;
 if(dx<=0)throw Error('Clamp is already outside this supported pin bank');
 const plan=translateSourceCells(records,[{id:part.id,roots:[part.id],dx,dy:0}]),edit=plan.edit,roots=new Set([part.id,owner.id,signalRoot,finding.wireId]);
 const byId=new Map(records.map(r=>[r.head.id,r]));
 for(const [p,root] of [[signal,signalRoot],[ground,finding.wireId]]){
  const lines=records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===root);
  const limb=one(lines.filter(r=>near(r.atom.startX,p.x)&&near(r.atom.endX,p.x)&&
   (near(-r.atom.startY,p.y)||near(-r.atom.endY,p.y))),'Clamp needs one vertical terminal limb');
  const a=limb.atom,jy=near(-a.startY,p.y)?-a.endY:-a.startY;
  const branch=one(lines.filter(r=>r!==limb&&near(-r.atom.startY,jy)&&near(-r.atom.endY,jy)&&
   (near(r.atom.startX,p.x)||near(r.atom.endX,p.x))),'Clamp needs one horizontal junction tap');
  const b=branch.atom,other=near(b.startX,p.x)?b.endX:b.startX;
  if(root===finding.wireId&&target>=other)throw Error('Clamp return tap has no finite exterior interval');
  edit.set(limb.head.id,{...a,startX:target,endX:target});
  edit.set(branch.head.id,near(b.startX,p.x)?{...b,startX:target}:{...b,endX:target});
 }
 const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const source=compileSourcePlan(baselineSource,{edit},{pinOwners,componentTypes}).source;
 const twin=predictSourceCandidate(source,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes});
 const complete=enrichNetLabels(twin.model,source),moved=complete.components.find(c=>c.id===part.id);
 const affected=complete.components.filter(c=>c.id!==part.id&&cell.members.includes(c.designator)&&c.attrs?.some(a=>a.valueVisible&&a.bbox&&
  a.bbox.minX<moved.bbox.maxX&&a.bbox.maxX>moved.bbox.minX&&a.bbox.minY<moved.bbox.maxY&&a.bbox.maxY>moved.bbox.minY));
 stackSourcePartAnnotations(records,edit,complete,[part.designator,...affected.map(c=>c.designator)],{sideByDesignator:{[part.designator]:'below'}});
 for(const c of affected)roots.add(c.id);
 const validate=s=>{const actual=new Map(parseSource(s).map(r=>[r.head.id,r.atom]));
  const missing=[...edit].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
  return {pass:!missing.length,missing};};
 return {edit,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,note:'Move the complete switching clamp beyond the served pin bank and reserve all pin shafts'};
}
