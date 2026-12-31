import {inferGroundedInputs,inputReturnFindings} from './input_return_roles.mjs';
import {classOfNet} from './token_conformance.mjs';
import {rootsAt,wireRoot,pointOnWire} from './series_feed_roles.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {translateSourceCells} from './source_layout_ops.mjs';
import {attachedFlagNamePlacement} from './flag_typography.mjs';
import {GND_MIN_CLEARANCE} from './cell_helpers.mjs';
import {tokenById} from './design_tokens.mjs';
import {parseSource} from '../assert_source.mjs';

const near=(a,b)=>Math.abs(a-b)<1e-6;
const one=(a,message)=>{if(a.length!==1)throw Error(message);return a[0];};

export function planInputReturn(records,{model,nets,cellId,cellRegions=[]}={}){
 const cell=cellRegions.find(c=>c.id===cellId);if(!cell)throw Error('Input return needs a declared functional cell');
 const options={nets,classify:classOfNet},findings=inputReturnFindings(model,options).filter(d=>cell.members.includes(d.designator));
 if(!findings.length)throw Error('Input return needs a measured supply or switch return defect');
 const roles=inferGroundedInputs(model,options).filter(r=>findings.some(d=>d.designator===r.part.designator));
 const byId=new Map(records.map(r=>[r.head.id,r])),edit=new Map(),drop=new Set(),add=[],roots=new Set(),occupied=new Set(byId.keys());
 const grid=tokenById('T-GRID').value.grid,up=n=>Math.ceil((n-1e-6)/grid)*grid,down=n=>Math.floor((n+1e-6)/grid)*grid;
 let sequence=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
 const nextId=()=>{let id;do{id=`e7${(sequence++).toString(16).padStart(14,'0')}`;}while(occupied.has(id));occupied.add(id);return id;};
 const at=p=>one(rootsAt(model,p),'Input return has ambiguous physical roots');
 const flagsFor=root=>model.netflags.filter(f=>f.id&&model.wires.some(w=>wireRoot(w.id)===root&&pointOnWire(f,w.line)));
 const own=(root,allowed)=>{
  if(!byId.has(root)||model.components.some(c=>c.pins?.some(p=>rootsAt(model,p).includes(root)&&!allowed.some(([part,pin])=>part===c&&pin===p))))
   throw Error('Input return refuses a shared external root or terminal');
  roots.add(root);
  for(const r of records)if(r.head.type==='LINE'&&r.atom.lineGroup===root)drop.add(r.head.id);
 };
 const append=(root,points)=>{
  const donor=records.find(r=>r.head.type==='LINE'&&r.atom.lineGroup===root)?.atom;if(!donor)throw Error('Input return lacks a source line donor');
  for(let i=0;i+1<points.length;i++){const a=points[i],b=points[i+1];if(near(a[0],b[0])&&near(a[1],b[1]))continue;
   if(!near(a[0],b[0])&&!near(a[1],b[1]))throw Error('Input return attempted a diagonal');
   add.push({head:{type:'LINE',id:nextId(),ticket:ticket++},atom:{...donor,lineGroup:root,startX:a[0],startY:-a[1],endX:b[0],endY:-b[1]}});
  }
 };
 const move=(part,x,y,rotation=part.rotation||0,mirror=!!part.mirror)=>{
  if(!byId.has(part.id))throw Error('Input return lacks bound component identity');
  for(const [id,a] of translateSourceCells(records,[{id:cellId,roots:[part.id],dx:x-part.x,dy:y-part.y}],{grid:0}).edit)edit.set(id,a);
  edit.set(part.id,{...byId.get(part.id).atom,x,y:-y,rotation,isMirror:mirror});roots.add(part.id);
  return {...part,x,y,rotation,mirror,...placeGeom(localGeom(part),x,y,rotation,mirror)};
 };
 const placeFlag=(flag,x,y,rotation)=>{
  const placed=move({...flag,pins:[],attrs:[]},x,y,rotation);
  if(flag.nameVisible){
   const names=records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===flag.id&&(r.atom.valueVisible===true||r.atom.keyVisible===true));
   if(names.length!==1)throw Error('Input return requires exactly one visible bound supply name');
   const a=names[0];edit.set(a.head.id,{...a.atom,...attachedFlagNamePlacement({...placed,nameBox:flag.nameBox},grid)});
  }
  return placed;
 };
 for(const r of roles){
  if(!r.root||!r.flag?.bbox||!r.path)throw Error('Input return lacks its unique bound ground endpoint');
  own(r.root,[[r.part,r.ground]]);
  if(flagsFor(r.root).length!==1)throw Error('Input return has multiple ground endpoints');
  if(records.some(s=>s.head.type==='ATTR'&&s.atom.parentId===r.root&&s.atom.valueVisible===true))throw Error('Input return cannot remove a named return branch');
  roots.add(r.part.id);
  let ground=r.ground;
  if(r.type==='supply-input'){
   if(r.part.pins.some(p=>p.rot!==0)||!near(r.ground.x,r.feed.x))throw Error('Supply input pattern needs one right-facing pin column');
   const feedRoot=at(r.feed),series=one(model.components.filter(c=>c!==r.part&&/^D\d/i.test(c.designator||'')&&c.pins?.length===2&&
    c.pins.some(p=>nets[c.designator]?.[p.num]===nets[r.part.designator]?.[r.feed.num]&&rootsAt(model,p).includes(feedRoot))),
    'Supply input needs one physically bound series protection branch');
   if(!cell.members.includes(series.designator))throw Error('Supply input cannot cross functional cells');
   const input=one(series.pins.filter(p=>nets[series.designator]?.[p.num]===nets[r.part.designator]?.[r.feed.num]),'Supply protection input is ambiguous');
   const output=series.pins.find(p=>p!==input),outputRoot=at(output);
   if(input.rot!==180||output.rot!==0||!near(input.y,output.y)||input.x<=r.feed.x)throw Error('Supply input needs an outward left-to-right protection branch');
   const supply=one(flagsFor(feedRoot),'Supply input needs one bound input-rail flag'),outFlag=one(flagsFor(outputRoot),'Supply input needs one bound output-rail flag');
   if(classOfNet(supply.net)!=='power'||classOfNet(outFlag.net)!=='power'||outFlag.x<=output.x||!near(outFlag.y,output.y))
    throw Error('Supply input flags do not prove a horizontal supply chain');
   if([feedRoot,outputRoot,r.root].some((root,i,a)=>a.indexOf(root)!==i))throw Error('Supply input electrical roots are not distinct');
   own(feedRoot,[[r.part,r.feed],[series,input]]);own(outputRoot,[[series,output]]);
   if(records.some(s=>s.head.type==='ATTR'&&[feedRoot,outputRoot].includes(s.atom.parentId)&&s.atom.valueVisible===true))
    throw Error('Supply input cannot reconstruct additional visible rail labels');
   const rotation=((r.part.rotation||0)+180)%360,mirror=!r.part.mirror,placed=move(r.part,r.part.x,r.part.y,rotation,mirror);
   const feed=placed.pins.find(p=>String(p.num)===String(r.feed.num));ground=placed.pins.find(p=>String(p.num)===String(r.ground.num));
   if(feed.rot!==0||ground.rot!==0||feed.y<=ground.y)throw Error('Supply input reflection does not preserve the required numbered pin axis');
   const protection=move(series,series.x,series.y+feed.y-input.y),ip=protection.pins.find(p=>String(p.num)===String(input.num)),op=protection.pins.find(p=>String(p.num)===String(output.num));
   const tapX=up((feed.x+ip.x)/2);if(tapX<=feed.x||tapX>=ip.x)throw Error('Supply input lacks an interior supply-flag escape');
   const glyph=placeGeom(localGeom({...supply,pins:[],attrs:[]}),tapX,0,0,!!supply.mirror).bbox;
   if(!glyph||glyph.minY<=0)throw Error('Supply input needs an upward bound power glyph');
   const supplyY=up(Math.max(placed.bbox.maxY,protection.bbox.maxY)+GND_MIN_CLEARANCE-glyph.minY);
   append(feedRoot,[[feed.x,feed.y],[tapX,feed.y],[ip.x,ip.y]]);
   append(feedRoot,[[tapX,feed.y],[tapX,supplyY]]);placeFlag(supply,tapX,supplyY,0);
   const outY=feed.y;append(outputRoot,[[op.x,op.y],[outFlag.x,outY]]);placeFlag(outFlag,outFlag.x,outY,outFlag.rotation);
  }else if(ground.rot!==0||r.feed.rot!==180||!near(ground.y,r.feed.y))throw Error('Switch return needs opposite horizontal signal and ground terminals');
  // A single exclusive return ends below its service terminal. Its outward
  // horizontal escape lies outside the body; annotation boxes bound the
  // right-side column so the glyph cannot encroach on either visible field.
  const visible=(r.part.attrs||[]).filter(a=>a.valueVisible||a.keyVisible);
  if(visible.some(a=>!a.bbox))throw Error('Input return has incomplete annotation geometry');
  const local=placeGeom(localGeom({...r.flag,pins:[],attrs:[]}),0,0,0,!!r.flag.mirror).bbox;
  if(!local||local.maxY>=0)throw Error('Input return donor does not provide a downward ground glyph');
  const minTextGap=tokenById('T-LABEL-CROWD').value.minTextGap;
  const x=up(Math.max(ground.x+GND_MIN_CLEARANCE,...visible.filter(a=>a.bbox.minY<ground.y).map(a=>a.bbox.maxX+minTextGap-local.minX)));
  const y=down(ground.y-GND_MIN_CLEARANCE);
  append(r.root,[[ground.x,ground.y],[x,ground.y],[x,y]]);placeFlag(r.flag,x,y,0);
 }
 const validate=source=>{const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom])),missing=[...edit,...add.map(r=>[r.head.id,r.atom])]
  .filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
  return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing};};
 return {edit,drop,add,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,
  note:'Construct the complete numbered supply or switch input with a local downward return'};
}
