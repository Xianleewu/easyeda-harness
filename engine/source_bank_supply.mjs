import {bankSupplyRoles} from './bank_supply_geometry.mjs';
import {pointOnWire,wireRoot} from './series_feed_roles.mjs';
import {sourceRegionRoots,translateSourceCells} from './source_layout_ops.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {attachedFlagNamePlacement} from './flag_typography.mjs';
import {parseSource} from '../assert_source.mjs';

export function planBankSupply(records,{model,nets,classify,cellId,cellRegions=[]}={}){
 const cell=cellRegions.find(c=>c.id===cellId);if(!cell)throw Error('Bank supply needs a declared functional cell');
 const roles=bankSupplyRoles(model,{nets,classify}).filter(r=>r.bank.members.every(c=>cell.members.includes(c.designator)));
 if(!roles.length)throw Error('Bank supply needs a proven local bypass flag detour');
 const byId=new Map(records.map(r=>[r.head.id,r])),roots=new Set(sourceRegionRoots(records,model,cell.members));
 const edit=new Map(),drop=new Set(),add=[],ids=new Set(byId.keys());let seq=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
 for(const {bank,flag,target,railY} of roles){
  const leaf=records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===bank.powerRoot&&
   [[r.atom.startX,-r.atom.startY],[r.atom.endX,-r.atom.endY]].some(([x,y])=>Math.abs(x-flag.x)<1e-6&&Math.abs(y-flag.y)<1e-6));
  if(leaf.length!==1)throw Error('Bank supply flag has no exclusive terminal leaf');
  let current={x:flag.x,y:flag.y},line=leaf[0];const seen=new Set();
  const rootLines=records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===bank.powerRoot);
  const segment=r=>[r.atom.startX,-r.atom.startY,r.atom.endX,-r.atom.endY];
  while(line){
   if(seen.has(line.head.id))throw Error('Bank supply flag branch is cyclic');seen.add(line.head.id);
   const l=segment(line);
   if(model.components.some(c=>c.pins?.some(p=>pointOnWire(p,l))))throw Error('Bank supply leaf serves a numbered terminal');
   if(model.netflags.some(f=>f!==flag&&pointOnWire(f,l)))throw Error('Bank supply leaf serves another electrical flag');
   drop.add(line.head.id);
   const next=Math.abs(l[0]-current.x)<1e-6&&Math.abs(l[1]-current.y)<1e-6?{x:l[2],y:l[3]}:{x:l[0],y:l[1]};
   const incident=rootLines.filter(r=>pointOnWire(next,segment(r)));
   const degree=incident.reduce((n,r)=>{const s=segment(r),endpoint=(Math.abs(s[0]-next.x)<1e-6&&Math.abs(s[1]-next.y)<1e-6)||
    (Math.abs(s[2]-next.x)<1e-6&&Math.abs(s[3]-next.y)<1e-6);return n+(endpoint?1:2);},0);
   if(degree>=3)break;
   if(degree!==2)throw Error('Bank supply branch does not end at a shared rail junction');
   const onward=incident.filter(r=>r!==line);if(onward.length!==1)throw Error('Bank supply branch has an unsplit junction');
   current=next;line=onward[0];
  }
  const shifted=translateSourceCells(records,[{id:flag.id,roots:[flag.id],dx:target.x-flag.x,dy:target.y-flag.y}],{grid:0});
  for(const [id,a] of shifted.edit)edit.set(id,a);
  const rotation=0,bbox=placeGeom(localGeom({...flag,attrs:[],pins:[]}),target.x,target.y,rotation,!!flag.mirror).bbox;
  if(bbox.minY<=target.y)throw Error('Bank supply glyph has no proven upward pose');
  edit.set(flag.id,{...byId.get(flag.id).atom,x:target.x,y:-target.y,rotation});
  const names=records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===flag.id&&r.atom.valueVisible===true);
  if(names.length!==1||!flag.nameBox)throw Error('Bank supply needs one measured visible supply name');
  edit.set(names[0].head.id,{...names[0].atom,...attachedFlagNamePlacement({...flag,...target,rotation,bbox},5)});
  let id;do{id=`bf${(seq++).toString(16).padStart(14,'0')}`;}while(ids.has(id));ids.add(id);
  add.push({head:{type:'LINE',id,ticket:ticket++},atom:{...leaf[0].atom,startX:target.x,startY:-railY,endX:target.x,endY:-target.y}});
 }
 const validate=source=>{const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
  const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
  return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing};};
 return {edit,drop,add,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,note:'Place complete bypass-bank supply endpoints above their existing rail corridor'};
}
