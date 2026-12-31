import {checkAdjacency} from './token_conformance.mjs';
import {sourceRegionRoots,translateSourceCells} from './source_layout_ops.mjs';
import {tokenById} from './design_tokens.mjs';
import {parseSource} from '../assert_source.mjs';

// Join the two already verified, facing signal roots. A single real visible
// NET assignment stays at the served terminal, preserving electrical name
// and the required one-horizontal-end label anchor without a presentation tail.
export function planDirectDividerReturn(records,{model,nets,cellId,cellRegions=[]}={}){
 const cell=cellRegions.find(c=>c.id===cellId);
 const defects=checkAdjacency(model,{nets,requireEvidence:true}).deviations.filter(d=>d.kind==='local-divider-label-gap'&&
  [d.component,...d.refs].every(r=>cell?.members.includes(r)));
 if(defects.length!==1)throw Error('Direct divider return needs one proven clear local corridor in a complete functional cell');
 const d=defects[0],wireRoots=d.labels.map(f=>f.wireId),byId=new Map(records.map(r=>[r.head.id,r]));
 const near=(a,b)=>Math.abs(a-b)<1e-6;
 const lineAt=(r,at)=>r.head.type==='LINE'&&((near(r.atom.startX,at[0])&&near(-r.atom.startY,at[1]))||(near(r.atom.endX,at[0])&&near(-r.atom.endY,at[1])));
 const ownerLines=records.filter(r=>wireRoots.includes(r.atom.lineGroup)&&lineAt(r,d.at));
 if(ownerLines.length!==1)throw Error('Direct divider return requires one exclusive horizontal owner escape');
 const into=ownerLines[0].atom.lineGroup,from=wireRoots.find(r=>r!==into);
 if(!from||wireRoots.some(r=>byId.get(r)?.head.type!=='WIRE'))throw Error('Divider source identities are incomplete');
 const expected=new Set([...d.refs,d.component]);
 const sourceRoot=id=>String(id||'').replace(/#\d+$/,'');
 const on=(p,l)=>l[0]===l[2]?p.x===l[0]&&p.y>=Math.min(l[1],l[3])&&p.y<=Math.max(l[1],l[3]):
  l[1]===l[3]&&p.y===l[1]&&p.x>=Math.min(l[0],l[2])&&p.x<=Math.max(l[0],l[2]);
 for(const c of model.components)if(!expected.has(c.designator)&&c.pins.some(p=>model.wires.some(w=>wireRoots.includes(sourceRoot(w.id))&&on(p,w.line))))
  throw Error('Divider return shares physical source with another component');
 const labels=records.filter(r=>r.head.type==='ATTR'&&wireRoots.includes(r.atom.parentId)&&r.atom.key==='NET');
 if(labels.length!==2||labels.some(r=>r.atom.value!==d.net||r.atom.valueVisible!==true))throw Error('Divider return needs exactly two matching real visible names');
 const keep=labels.find(r=>r.atom.parentId===into),drop=new Set([from]),edit=new Map(),add=[];
 const supportParts=d.refs.map(ref=>model.components.find(c=>c.designator===ref));
 if(supportParts.some(c=>!c.bbox)||!supportParts.every(c=>Math.abs(c.x-supportParts[0].x)<1e-6))throw Error('Direct divider needs a complete vertical support bank');
 const th=tokenById('T-ADJACENCY').value.pull;
 const maxDx=Math.min(...supportParts.map(c=>Math.sqrt(th*th-Math.pow(c.y-d.at[1],2))));
 if(!Number.isFinite(maxDx))throw Error('Divider support bank exceeds the available local service distance');
 const low=d.at[0]-maxDx,high=d.at[0]+maxDx,currentX=supportParts[0].x;
 const dx=currentX<low?Math.ceil((low-currentX)/5)*5:currentX>high?Math.floor((high-currentX)/5)*5:0;
 if(dx){
  const supportRoots=sourceRegionRoots(records,model,d.refs);
  for(const [id,atom] of translateSourceCells(records,[{id:'divider-bank',roots:supportRoots,dx,dy:0}],{grid:0}).edit)edit.set(id,atom);
 }
 const ids=new Set(byId.keys());let seq=1,ticket=Math.max(...records.map(r=>Number(r.head.ticket)||0))+1;
 const fresh=atom=>{let id;do{id=`de${(seq++).toString(16).padStart(14,'0')}`;}while(ids.has(id));ids.add(id);return {head:{type:'LINE',id,ticket:ticket++},atom};};
 for(const obstacle of d.blockingReturns){
  const flag=model.netflags.find(f=>f.id===obstacle.id),incident=records.filter(r=>lineAt(r,obstacle.at));
  if(incident.length!==1||incident[0].atom.startY!==incident[0].atom.endY)throw Error('Bound divider return is not one exclusive horizontal source leaf');
  const old=incident[0],a=old.atom,pinX=a.startX===flag.x?a.endX:a.startX,pinY=-a.startY;
  const owner=model.components.find(c=>c.designator===d.component);
  if(!owner.pins.some(p=>p.x===pinX&&p.y===pinY)||pinX<=flag.x+20)throw Error('Bound divider return needs a complete leftward owner escape');
  const sameRoot=model.wires.filter(w=>String(w.id).replace(/#\d+$/,'')===a.lineGroup);
  if(sameRoot.length!==1)throw Error('Cannot shift a shared owner return');
  const dy=Math.ceil((d.line[1]+tokenById('T-LABEL-CROWD').value.minTextGap-flag.bbox.minY)/5)*5;
  if(dy<=0)throw Error('Divider return has inconsistent measured blocker evidence');
  for(const [id,atom] of translateSourceCells(records,[{id:flag.id,roots:[flag.id],dx:0,dy}],{grid:0}).edit)edit.set(id,atom);
  drop.add(old.head.id);const turnX=flag.x+10;
  for(const l of [[pinX,pinY,turnX,pinY],[turnX,pinY,turnX,pinY+dy],[turnX,pinY+dy,flag.x,pinY+dy]])
   add.push(fresh({...a,startX:l[0],startY:-l[1],endX:l[2],endY:-l[3]}));
 }
 for(const r of records){
  if(r.head.type==='LINE'&&r.atom.lineGroup===from)add.push(fresh({...edit.get(r.head.id)||r.atom,lineGroup:into}));
  if(r.atom.parentId===from){
   if(!['NET','Relevance'].includes(r.atom.key))throw Error('Divider return has unrecognized source attributes');
   drop.add(r.head.id);
  }
 }
 const donor=ownerLines[0],[x0,y,x1]=d.line;
 if(x0+dx>=x1)throw Error('Moved divider bank no longer has a facing-name gap');
 add.push(fresh({...donor.atom,lineGroup:into,startX:x0+dx,startY:-y,endX:x1,endY:-y}));
 const a=donor.atom,other=a.startX===d.at[0]?a.endX:a.startX;
 edit.set(keep.head.id,{...keep.atom,x:d.at[0],y:-d.at[1],rotation:0,align:other<d.at[0]?'RIGHT_BOTTOM':'LEFT_BOTTOM'});
 for(const r of records)if(r.head.id===from||r.atom.parentId===from||r.atom.lineGroup===from)edit.delete(r.head.id);
 const roots=[...new Set([...sourceRegionRoots(records,model,cell.members),...wireRoots])];
 const validate=source=>{
  const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
  const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
  return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing,verifiedEdits:edit.size+add.length};
 };
 return {edit,drop,add,roots,stage:{name:cellId,roots},validate,note:'Join a proven local divider return across its clear facing-name corridor'};
}
