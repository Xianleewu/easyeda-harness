import {resonatorCompactRoles} from './resonator_compact_geometry.mjs';
import {sourceRegionRoots,translateSourceCells} from './source_layout_ops.mjs';
import {parseSource} from '../assert_source.mjs';
const near=(a,b)=>Math.abs(a-b)<1e-6;

export function planResonatorCompact(records,{model,nets,classify,cellId,cellRegions=[]}={}){
 const cell=cellRegions.find(c=>c.id===cellId);if(!cell)throw Error('Resonator compaction needs a declared cell');
 const role=resonatorCompactRoles(model,{nets,classify}).filter(r=>cell.members.includes(r.part.designator));
 if(role.length!==1)throw Error('Resonator compaction needs one proven nested service corridor');
 const r=role[0],ownerCell=cellRegions.filter(c=>c.members.includes(r.owner.designator));
 if(ownerCell.length!==1||ownerCell[0].module!==cell.module||!cell.compactWith?.includes(ownerCell[0].id)||!ownerCell[0].compactWith?.includes(cell.id))
  throw Error('Resonator compaction needs a declared compact relationship to its owner');
 const members=[...new Set([...cell.members,...ownerCell[0].members])],roots=sourceRegionRoots(records,model,members),edit=new Map();
 for(const [id,atom] of translateSourceCells(records,[{id:cellId,roots:[r.part.id,...r.caseFlags.map(f=>f.id)],dx:0,dy:r.dy},
  {id:ownerCell[0].id,roots:[r.groundFlag.id],dx:0,dy:r.groundDy}]).edit)edit.set(id,atom);
 for(const record of records){const a=record.atom;
  if(record.head.type==='LINE'&&r.graphRoots.includes(a.lineGroup)){
   const atom={...a};if(-a.startY<r.cut)atom.startY-=r.dy;if(-a.endY<r.cut)atom.endY-=r.dy;
   if(atom.startX!==atom.endX&&!near(atom.startY,atom.endY))throw Error('Resonator hinge would create a diagonal');
   if(JSON.stringify(atom)!==JSON.stringify(a))edit.set(record.head.id,atom);
  }
  if(record.head.type==='ATTR'&&r.graphRoots.includes(a.parentId)&&Number.isFinite(a.y)&&-a.y<r.cut)edit.set(record.head.id,{...a,y:a.y-r.dy});
 }
 const terminalLines=records.filter(record=>record.head.type==='LINE'&&record.atom.lineGroup===r.groundRoot&&
  near(record.atom.startX,r.groundFlag.x)&&near(record.atom.endX,r.groundFlag.x)&&
  [record.atom.startY,record.atom.endY].some(y=>near(y,-r.groundFlag.y)));
 if(terminalLines.length!==1)throw Error('Resonator owner ground has no exclusive source stem');
 const line=terminalLines[0],atom={...line.atom};
 if(near(atom.startY,-r.groundFlag.y))atom.startY-=r.groundDy;else atom.endY-=r.groundDy;
 edit.set(line.head.id,atom);
 const validate=source=>{const byId=new Map(parseSource(source).map(r=>[r.head.id,r.atom])),missing=[...edit].filter(([id,a])=>
  Object.entries(a).some(([k,v])=>JSON.stringify(byId.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);return {pass:!missing.length,missing};};
 return {edit,roots,stage:{name:cellId,roots},validate,note:'Compact the complete resonator service corridor with a fixed owner pin-bank hinge'};
}
