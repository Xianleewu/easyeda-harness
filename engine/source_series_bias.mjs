import {isDeepStrictEqual} from 'node:util';
import {checkAdjacency,classOfNet} from './token_conformance.mjs';
import {rootsAt,pointOnWire,wireRoot} from './series_feed_roles.mjs';
import {sourceRegionRoots,translateSourceCells,replaceSingleSegmentSourceWire} from './source_layout_ops.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {attachedFlagNamePlacement} from './flag_typography.mjs';
import {HALF_GRID as grid} from './cell_helpers.mjs';
import {readRecords} from './source_transaction.mjs';

function one(items,message) {
 if(items.length!==1)throw Error(message+' ('+items.length+')');
 return items[0];
}
const up=n=>Math.ceil(n/grid)*grid;

// Repair an isolated series input with a shunt return. Three real, identically
// named, disconnected stubs become a single graph with a label on its trunk.
export function planSeriesBiasJunctions(records,{model,nets,cellRegions,cellIds}){
 if(!cellIds?.length||new Set(cellIds).size!==cellIds.length)throw Error('Select distinct bias cells');
 const byId=new Map(records.map(r=>[r.head.id,r]));
 const edit=new Map(),drop=new Set(),add=[],roots=new Set(),findings=[];
 const used=new Set(byId.keys());
 let seq=0,ticket=Math.max(...records.map(r=>Number(r.head.ticket)||0))+1;
 const fresh=()=>{let id;do{id='bc'+(++seq).toString(16).padStart(14,'0');}while(used.has(id));used.add(id);return id;};
 const netAt=(c,p)=>nets[c.designator]?.[p.num];
 const wire=p=>one(rootsAt(model,p),'Ambiguous terminal root');
 const issues=checkAdjacency(model,{nets,requireEvidence:true}).deviations;
 const move=(c,x,y,linked=[])=>{
  const t=translateSourceCells(records,[{id:c.id,roots:[c.id,...linked],dx:x-c.x,dy:y-c.y}]);
  for(const [id,a] of t.edit)edit.set(id,a);
 };
 for(const id of cellIds){
  const cell=one(cellRegions.filter(c=>c.id===id),'Missing bias cell '+id);
  for(const r of sourceRegionRoots(records,model,cell.members)){
   if(roots.has(r))throw Error('Shared bias cell root '+r);
   roots.add(r);
  }
  const d=one(issues.filter(x=>x.kind==='pull-bias-horizontal'&&x.railClass==='ground'&&cell.members.includes(x.designator)),
   'Expected one horizontal pull-down in '+id);
  const ends=model.components.flatMap(c=>c.pins.filter(p=>netAt(c,p)===d.net).map(p=>({c,p})));
  if(ends.length!==3||ends.some(({c,p})=>!cell.members.includes(c.designator)||p.noConnected))
   throw Error('Expected three local numbered terminals for '+d.net);
  const {c:bias,p:bp}=one(ends.filter(({c})=>c.designator===d.designator),'Missing bias');
  const {c:owner,p:op}=one(ends.filter(({c})=>c.pins.length>2),'Missing owner');
  const {c:feed,p:fp}=one(ends.filter(({c})=>c!==bias&&c.pins.length===2&&/^R\d/i.test(c.designator)),'Missing series resistor');
  const ip=feed.pins.find(p=>p!==fp),gp=bias.pins.find(p=>p!==bp);
  const direction=op.rot===180?-1:1;
  if(![0,180].includes(op.rot)||ip.rot!==op.rot||fp.rot!==(ip.rot+180)%360||fp.y!==ip.y||
   !netAt(feed,ip)||classOfNet(netAt(feed,ip))!=='sig'||classOfNet(netAt(bias,gp))!=='ground')
   throw Error('Unverified input direction or return at '+id);
  function exclusive(p,net,signal=true){
   const w=wire(p);
   const l=one(model.wires.filter(t=>wireRoot(t.id)===w),'Expected one straight escape '+w);
   const hit=one(model.components.flatMap(c=>c.pins.filter(q=>pointOnWire(q,l.line))),'Shared escape '+w);
   if(hit!==p||net!==l.net||byId.get(w)?.head.type!=='WIRE')throw Error('Inconsistent terminal '+w);
   const label=one(model.netflags.filter(f=>f.kind==='sig'?f.wireId===w:pointOnWire(f,l.line)),'Ambiguous name '+w);
   if(label.net!==net||signal!==(label.kind==='sig')||!label.bbox)throw Error('Missing measured name '+w);
   return {w,label};
  }
  const trunk=exclusive(op,d.net),feedOut=exclusive(fp,d.net),tap=exclusive(bp,d.net);
  const input=exclusive(ip,netAt(feed,ip)),ground=exclusive(gp,netAt(bias,gp),false);
  const flag=ground.label;
  const label=byId.get(trunk.label.sourceAttrId);
  if(label?.atom.key!=='NET'||!label.atom.valueVisible||label.atom.parentId!==trunk.w||label.atom.value!==d.net)
   throw Error('No real trunk label '+d.net);
  const junction=op.x+direction*up(trunk.label.bbox.maxX-trunk.label.bbox.minX+2*grid);
  const end=junction+direction*4*grid;
  const y=op.y;
  move(feed,feed.x+end-fp.x,feed.y+y-fp.y,[input.w]);
  const rotation=one([0,90,180,270].filter(r=>{
   const pins=placeGeom(localGeom(bias),0,0,r,!!bias.mirror).pins;
   return pins.find(p=>p.num===bp.num).rot===90&&pins.find(p=>p.num===gp.num).rot===270;
  }),'Unverified bias pin rotation');
  const shape=placeGeom(localGeom(bias),0,0,rotation,!!bias.mirror);
  const s=shape.pins.find(p=>p.num===bp.num),g=shape.pins.find(p=>p.num===gp.num);
  const x=junction-s.x,sy=y-3*grid,cy=sy-s.y,gy=cy+g.y;
  if(s.x!==g.x||sy<=gy)throw Error('Invalid vertical return');
  move(bias,x,cy);
  edit.set(bias.id,{...byId.get(bias.id).atom,x,y:-cy,rotation});
  const caption=(c,key)=>one(records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===c.id&&r.atom.valueVisible&&key.includes(r.atom.key)),
   'Unverified caption '+c.id);
  const captions=[caption(bias,['Designator']),caption(bias,['Name','Value','Specification','Comment'])];
  const widths=captions.map(r=>{
   const b=one(bias.attrs.filter(t=>t.key===r.atom.key&&t.valueVisible),'Missing caption box').bbox;
   return b.maxX-b.minX;
  });
  const tx=x+direction*up(Math.max(Math.abs(shape.bbox.minX),Math.abs(shape.bbox.maxX))+grid+Math.max(...widths)/2);
  for(const [i,r] of captions.entries())edit.set(r.head.id,{...r.atom,x:tx,y:-(cy+(i?-1:1)*grid*1.2),align:'CENTER_MIDDLE'});
  const fy=gy-3*grid;
  move(flag,junction,fy);
  edit.set(flag.id,{...byId.get(flag.id).atom,x:junction,y:-fy,rotation:0});
  const b=placeGeom(localGeom({...flag,attrs:[],pins:[]}),junction,fy,0,!!flag.mirror).bbox;
  const cap=caption(flag,['Name','Global Net Name']);
  edit.set(cap.head.id,{...cap.atom,...attachedFlagNamePlacement({...flag,x:junction,y:fy,bbox:b},grid)});
  replaceSingleSegmentSourceWire(records,edit,{rootId:ground.w,line:[junction,gy,junction,fy]});
  replaceSingleSegmentSourceWire(records,edit,{rootId:trunk.w,line:[op.x,y,junction,y]});
  const donor=one(records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===trunk.w),'Missing line donor');
  for(const [ex,ey] of [[end,y],[junction,sy]])add.push({head:{type:'LINE',id:fresh(),ticket:ticket++},
   atom:{...donor.atom,startX:junction,startY:-y,endX:ex,endY:-ey}});
  // Name the junction itself. The measured gap on the owner side covers
  // the entire text, leaving unrelated outer fanout labels on their axes.
  edit.set(label.head.id,{...label.atom,x:junction,y:-y,align:direction<0?'LEFT_BOTTOM':'RIGHT_BOTTOM'});
  drop.add(tap.w);drop.add(feedOut.w);
  findings.push({cell:id,owner:owner.designator,pin:op.num,series:feed.designator,bias:bias.designator,net:d.net,junction:[junction,y]});
 }
 const validate=source=>{
  const a=new Map(readRecords(source).map(r=>[r.head.id,r.atom]));
  const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([k,v])=>!isDeepStrictEqual(a.get(k),v)).map(([k])=>k);
  return {pass:!missing.length&&[...drop].every(k=>!a.has(k)),missing,findings};
 };
 return {edit,drop,add,roots:[...roots],stage:{name:cellIds.join('+'),roots:[...roots]},validate,findings,
  note:'Connect local series and pull-down terminals at measured input junctions'};
}
