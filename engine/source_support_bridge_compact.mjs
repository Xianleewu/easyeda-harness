import {supportBridgeCompactRoles} from './support_bridge_geometry.mjs';
import {translateSourceCells} from './source_layout_ops.mjs';
import {parseSource} from '../assert_source.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
const near=(a,b)=>Math.abs(a-b)<1e-6;

export function planSupportBridgeCompact(records,{model,nets,classify,cellId,cellRegions=[]}={}){
 const cell=cellRegions.find(c=>c.id===cellId);
 if(!cell)throw Error('Support bridge compaction needs a declared functional cell');
 const roles=supportBridgeCompactRoles(model,{nets,classify}).filter(r=>cell.members.includes(r.part.designator));
 if(!roles.length)throw Error('Support bridge compaction needs a proven reducible physical corridor');
 const edit=new Map(),drop=new Set(),add=[],roots=new Set(),byId=new Map(records.map(r=>[r.head.id,r]));
 const occupied=new Set(byId.keys());let sequence=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
 const nextId=()=>{let id;do{id=`cb${(sequence++).toString(16).padStart(14,'0')}`;}while(occupied.has(id));occupied.add(id);return id;};
 const claimed=new Set();
 for(const r of roles){
  if(!cell.members.includes(r.owner.designator))throw Error('Support bridge compaction cannot cross functional cells');
  if(r.branches.some(b=>claimed.has(b.root)))throw Error('Support bridge compaction refuses interacting bridge banks');
  for(const [id,a] of translateSourceCells(records,[{id:cellId,roots:[r.part.id],dx:0,dy:r.dy}]).edit)edit.set(id,a);
  roots.add(r.part.id);roots.add(r.owner.id);
  for(const b of r.branches){
   roots.add(b.root);claimed.add(b.root);
   const lines=records.filter(s=>s.head.type==='LINE'&&s.atom.lineGroup===b.root),keepY=Math.max(r.targetY,b.sharedY);
   const h=lines.filter(s=>near(-s.atom.startY,b.pin.y)&&near(-s.atom.endY,b.pin.y)&&
    [s.atom.startX,s.atom.endX].some(x=>near(x,b.pin.x))&&[s.atom.startX,s.atom.endX].some(x=>near(x,b.spine)));
   if(h.length!==1)throw Error('Support bridge has no unique source terminal limb');
   edit.set(h[0].head.id,{...h[0].atom,startY:-r.targetY,endY:-r.targetY});
   for(const s of lines){const a=s.atom;
    if(!near(a.startX,b.spine)||!near(a.endX,b.spine))continue;
    const low=Math.min(-a.startY,-a.endY),high=Math.max(-a.startY,-a.endY);
    if(high<=keepY+1e-6)continue;
    if(high>b.pin.y+1e-6)throw Error('Support bridge source spine exceeds its proven leaf');
    if(low>=keepY-1e-6)drop.add(s.head.id);
    else{const atom={...a};if(-a.startY>-a.endY)atom.startY=-keepY;else atom.endY=-keepY;edit.set(s.head.id,atom);}
   }
   const movingLabels=records.filter(s=>s.head.type==='ATTR'&&s.atom.parentId===b.root&&s.atom.valueVisible===true&&
    s.atom.key==='NET'&&near(-s.atom.y,b.pin.y)&&s.atom.x>=Math.min(b.pin.x,b.spine)-1e-6&&s.atom.x<=Math.max(b.pin.x,b.spine)+1e-6);
   if(movingLabels.length!==b.movingLabels.length)throw Error('Support bridge name coverage differs between source and geometry');
   for(const s of movingLabels)edit.set(s.head.id,{...s.atom,y:s.atom.y-r.dy});
   // A new branch must terminate on a real spine vertex, including when it
   // moves below an existing shared tap. Split once, retaining both old ends.
   const retained=lines.filter(s=>!drop.has(s.head.id)),tap=retained.filter(s=>{const a=edit.get(s.head.id)||s.atom;
    return near(a.startX,b.spine)&&near(a.endX,b.spine)&&r.targetY>=Math.min(-a.startY,-a.endY)-1e-6&&r.targetY<=Math.max(-a.startY,-a.endY)+1e-6;});
   if(!tap.length)throw Error('Support bridge new tap is outside its retained physical spine');
   const interior=tap.filter(s=>{const a=edit.get(s.head.id)||s.atom;return !near(-a.startY,r.targetY)&&!near(-a.endY,r.targetY);});
   if(interior.length>1)throw Error('Support bridge spine has overlapping source segments');
   for(const s of interior){const a=edit.get(s.head.id)||s.atom;
    edit.set(s.head.id,{...a,endY:-r.targetY});
    add.push({head:{type:'LINE',id:nextId(),ticket:ticket++},atom:{...a,startY:-r.targetY}});
   }
  }
 }
 const validate=source=>{const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom])),missing=[...edit,...add.map(s=>[s.head.id,s.atom])]
  .filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
  return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing};};
 return {edit,drop,add,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,
  note:'Compact the complete two-signal support bridge with fixed owner pins and retained shared-spine taps'};
}

// The constructors that create a bridge use the same measured normalization
// as repair. Compose the complete resulting source delta, preserving any
// earlier additions and removals in the enclosing functional-cell plan.
export function normalizeSupportBridgePlan(records,plan,options){
 const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const stagedSource=compileSourcePlan(baselineSource,plan,options).source;
 const twin=predictSourceCandidate(stagedSource,{baselineSource,baselineGeometry:options.model,baselineNets:options.nets,componentTypes:options.componentTypes});
 const model=enrichNetLabels(twin.model,stagedSource),cell=options.cellRegions?.find(c=>c.id===options.cellId);
 if(!supportBridgeCompactRoles(model,{nets:twin.nets,classify:options.classify}).some(r=>cell?.members.includes(r.part.designator)))return plan;
 const normal=planSupportBridgeCompact(parseSource(stagedSource),{...options,model,nets:twin.nets});
 const finalRecords=parseSource(compileSourcePlan(stagedSource,normal,options).source),before=new Map(records.map(r=>[r.head.id,r])),after=new Map(finalRecords.map(r=>[r.head.id,r]));
 plan.edit.clear();plan.drop??=new Set();plan.drop.clear();plan.add??=[];plan.add.length=0;
 for(const [id,r] of before)if(id){if(!after.has(id))plan.drop.add(id);else if(JSON.stringify(after.get(id).atom)!==JSON.stringify(r.atom))plan.edit.set(id,after.get(id).atom);}
 for(const r of finalRecords)if(r.head.id&&!before.has(r.head.id))plan.add.push(r);
 plan.roots=[...new Set([...(plan.roots||[]),...normal.roots])];
 if(plan.stage)plan.stage={...plan.stage,roots:plan.roots};
 return plan;
}
