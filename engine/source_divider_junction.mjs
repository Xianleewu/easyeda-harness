import {checkAdjacency} from './token_conformance.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {sourceRegionRoots,translateSourceCells} from './source_layout_ops.mjs';
import {attachedFlagNamePlacement,attachedFlagNameBox,clearFlagTranslation} from './flag_typography.mjs';
import {visiblePinSegments} from './pin_geometry.mjs';
import {wire} from './cell_helpers.mjs';
import {parseSource} from '../assert_source.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {planDirectDividerReturn} from './source_divider_return.mjs';

const root=w=>String(w.id||'').replace(/#\d+$/,'');
const on=(p,l)=>l[0]===l[2]?Math.abs(p.x-l[0])<1e-6&&p.y>=Math.min(l[1],l[3])-1e-6&&p.y<=Math.max(l[1],l[3])+1e-6:
  l[1]===l[3]&&Math.abs(p.y-l[1])<1e-6&&p.x>=Math.min(l[0],l[2])-1e-6&&p.x<=Math.max(l[0],l[2])+1e-6;
const down=n=>Math.floor(n/5)*5,up=n=>Math.ceil(n/5)*5;

// Repair the complete two-resistor voltage-divider subcell. A labelled return
// to the owner remains legal; the local junction itself must be real geometry.
export function planDividerJunction(records,{model,nets,cellId,cellRegions=[],pinOwners,componentTypes}={}){
  const cell=cellRegions.find(c=>c.id===cellId);
  const defects=checkAdjacency(model,{nets,requireEvidence:true}).deviations.filter(d=>d.kind==='divider-junction-not-direct'&&d.refs.every(r=>cell?.members?.includes(r)));
  if(defects.length!==1||!cell?.contentBox)throw new Error('Divider repair requires one measured local divider in its allocated cell');
  const defect=defects[0],parts=defect.pins.map(p=>({...p,c:model.components.find(c=>c.designator===p.designator)}));
  const upper=parts.find(p=>p.railClass==='power'),lower=parts.find(p=>p.railClass==='ground');
  if(!upper||!lower||parts.some(p=>!p.c?.bbox))throw new Error('Divider has incomplete rail-role geometry');
  const owned=new Set(sourceRegionRoots(records,model,defect.refs)),byId=new Map(records.map(r=>[r.head.id,r]));
  const rootsAt=p=>[...new Set(model.wires.filter(w=>on(p,w.line)).map(root))];
  for(const part of parts){
    const pin=part.c.pins.find(p=>String(p.num)===part.pin),railPin=part.c.pins.find(p=>String(p.num)===part.railPin);
    const jr=rootsAt(pin),rr=rootsAt(railPin);
    if(jr.length!==1||rr.length!==1||jr[0]===rr[0])throw new Error('Divider has ambiguous local source roots');
    part.junctionRoot=jr[0];part.railRoot=rr[0];
    const flags=model.netflags.filter(f=>f.kind!=='sig'&&owned.has(f.id)&&model.wires.some(w=>root(w)===part.railRoot&&on(f,w.line)));
    if(flags.length!==1)throw new Error('Divider requires one bound flag on each exclusive rail');
    part.flag=flags[0];
  }
  const preferredX=Math.round((upper.c.x+lower.c.x)/10)*5,tapY=defect.at[1];
  const shape=[],poses=[];
  for(const part of [upper,lower]){
    const lg=localGeom(part.c),sign=part===upper?1:-1;
    const orientations=[0,90,180,270].map(rotation=>({rotation,g:placeGeom(lg,0,0,rotation,!!part.c.mirror)}))
      .filter(p=>p.g.pins.every(q=>q.x===0)&&p.g.pins.find(q=>String(q.num)===part.railPin).y*sign>0);
    if(orientations.length!==1)throw new Error('Divider has no unique numbered-pin vertical pose');
    const orientation=orientations[0],half=Math.max(...orientation.g.pins.map(p=>Math.abs(p.y))),y=tapY+sign*up(half+10);
    const placed=placeGeom(lg,preferredX,y,orientation.rotation,!!part.c.mirror);
    const pair=part.c.attrs.filter(a=>a.valueVisible===true&&a.bbox);
    if(pair.length!==2||!pair.some(a=>a.key==='Designator'))throw new Error('Divider needs one complete readable annotation pair');
    const width=Math.max(...pair.map(a=>a.bbox.maxX-a.bbox.minX)),ax=down(placed.bbox.minX-2-width),ay=down(placed.bbox.minY);
    pair.sort((a,b)=>(a.key==='Designator'?-1:b.key==='Designator'?1:0));
    const stride=up(pair[0].bbox.maxY-pair[0].bbox.minY+2);
    const annotations=pair.map((a,i)=>({a,x:ax,y:ay+i*stride,
      bbox:{minX:ax,maxX:ax+a.bbox.maxX-a.bbox.minX,minY:ay+i*stride,maxY:ay+i*stride+a.bbox.maxY-a.bbox.minY}}));
    const rail=placed.pins.find(p=>String(p.num)===part.railPin),fy=rail.y+sign*20;
    const fg=placeGeom(localGeom({...part.flag,attrs:[],pins:[]}),preferredX,fy,0,false);
    const flag={...part.flag,x:preferredX,y:fy,rotation:0,bbox:fg.bbox};
    const nameBox=part.flag.nameVisible!==false&&part.flag.nameBox?attachedFlagNameBox(flag):null;
    shape.push(placed.bbox,...annotations.map(a=>a.bbox),flag.bbox,...(nameBox?[nameBox]:[]));
    poses.push({...part,placed,centerY:y,rotation:orientation.rotation,annotations,flag});
  }
  const obstacles=[...model.components.filter(c=>!defect.refs.includes(c.designator)).flatMap(c=>[c.bbox,...(c.attrs||[]).filter(a=>a.valueVisible||a.keyVisible).map(a=>a.bbox)]),
    ...model.netflags.filter(f=>!owned.has(f.id)&&!owned.has(f.wireId)).flatMap(f=>[f.bbox,f.nameBox])].filter(Boolean);
  for(const w of [...model.wires.filter(w=>!owned.has(root(w))),...visiblePinSegments({components:model.components.filter(c=>!defect.refs.includes(c.designator))})]){
    const l=w.line;for(let i=0;i+3<l.length;i+=2)obstacles.push({minX:Math.min(l[i],l[i+2]),maxX:Math.max(l[i],l[i+2]),minY:Math.min(l[i+1],l[i+3]),maxY:Math.max(l[i+1],l[i+3])});
  }
  const distance=clearFlagTranslation(shape,obstacles,{dx:-1,dy:0,maxDistance:Math.min(...shape.map(b=>b.minX))-cell.contentBox.minX});
  const x=preferredX-distance,edit=new Map(),drop=new Set(),add=[],junctionRoot=upper.junctionRoot;
  const occupied=new Set(byId.keys());let sequence=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
  const fresh=(type,atom)=>{let id;do{id=`df${(sequence++).toString(16).padStart(14,'0')}`;}while(occupied.has(id));occupied.add(id);return {head:{type,id,ticket:ticket++},atom};};
  const donor=records.find(r=>r.head.type==='LINE'&&r.atom.lineGroup===junctionRoot)?.atom;
  if(!donor)throw new Error('Divider has no line style donor');
  const append=(r,points)=>{const l=wire('',points).line;for(let i=0;i+3<l.length;i+=2){if(l[i]===l[i+2]&&l[i+1]===l[i+3])continue;
    add.push(fresh('LINE',{...donor,lineGroup:r,startX:l[i],startY:-l[i+1],endX:l[i+2],endY:-l[i+3]}));}};
  for(const p of poses){
    const originalFlag=model.netflags.find(f=>f.id===p.flag.id);
    const translated=translateSourceCells(records,[{id:p.c.designator,roots:[p.c.id],dx:x-p.c.x,dy:p.centerY-p.c.y},
      {id:p.flag.id,roots:[p.flag.id],dx:x-originalFlag.x,dy:p.flag.y-originalFlag.y}],{grid:0});
    // Hidden bindings may move with their parent; visible annotation positions
    // are rebuilt from measured text boxes rather than rotated glyph intent.
    for(const [id,a] of translated.edit)edit.set(id,a);
    edit.set(p.c.id,{...byId.get(p.c.id).atom,x,y:-p.centerY,rotation:p.rotation});
    edit.set(p.flag.id,{...byId.get(p.flag.id).atom,x,y:-p.flag.y,rotation:0});
    for(const a of p.annotations){const r=records.find(r=>r.head.type==='ATTR'&&r.atom.parentId===p.c.id&&r.atom.key===a.a.key);
      edit.set(r.head.id,{...r.atom,x:a.x-distance-(a.a.bbox.minX-a.a.x),y:-(a.y-(a.a.bbox.minY-a.a.y)),rotation:0});}
    if(p.flag.nameVisible!==false&&p.flag.nameBox){const r=records.find(r=>r.head.type==='ATTR'&&r.atom.parentId===p.flag.id&&r.atom.key==='Global Net Name');
      edit.set(r.head.id,{...r.atom,...attachedFlagNamePlacement({...p.flag,x,bbox:{...p.flag.bbox,minX:p.flag.bbox.minX-distance,maxX:p.flag.bbox.maxX-distance}})});}
    for(const r of records)if((r.head.type==='LINE'&&[p.junctionRoot,p.railRoot].includes(r.atom.lineGroup))||r.head.type==='ATTR'&&r.atom.parentId===p.junctionRoot&&r.atom.key==='NET')drop.add(r.head.id);
    if(p.junctionRoot!==junctionRoot)drop.add(p.junctionRoot);
    const jp=p.placed.pins.find(q=>String(q.num)===p.pin),rp=p.placed.pins.find(q=>String(q.num)===p.railPin);
    append(junctionRoot,[[x,jp.y],[x,tapY]]);append(p.railRoot,[[x,rp.y],[x,p.flag.y]]);
  }
  const label=records.find(r=>r.head.type==='ATTR'&&r.atom.parentId===junctionRoot&&r.atom.key==='NET'&&r.atom.valueVisible===true);
  if(!label)throw new Error('Divider requires a real existing return label');
  const labelX=x+40;
  append(junctionRoot,[[x,tapY],[labelX,tapY]]);
  add.push(fresh('ATTR',{...label.atom,x:labelX,y:-tapY,align:'RIGHT_BOTTOM',rotation:0}));
  const roots=[...owned];
  const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
  const candidate=compileSourcePlan(baselineSource,{edit,drop,add},{pinOwners,componentTypes}).source;
  const twin=predictSourceCandidate(candidate,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes});
  const connected=enrichNetLabels(twin.model,candidate);
  if(checkAdjacency(connected,{nets:twin.nets}).deviations.some(d=>d.kind==='local-divider-label-gap'&&d.refs.every(r=>cell.members.includes(r)))){
    const normalizedPlan=planDirectDividerReturn(parseSource(candidate),{model:connected,nets:twin.nets,cellId,cellRegions});
    const normalized=compileSourcePlan(candidate,normalizedPlan,{pinOwners,componentTypes}).source;
    const final=new Map(parseSource(normalized).map(r=>[r.head.id,r]));
    edit.clear();drop.clear();add.length=0;
    for(const [id,r] of byId){if(!final.has(id))drop.add(id);else if(JSON.stringify(r.atom)!==JSON.stringify(final.get(id).atom))edit.set(id,final.get(id).atom);}
    for(const [id,r] of final)if(!byId.has(id))add.push(r);
    roots.push(...normalizedPlan.roots.filter(r=>!roots.includes(r)));
  }
  const validate=source=>{
    const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
    const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
    return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing,verifiedEdits:edit.size+add.length};
  };
  return {edit,drop,add,roots,stage:{name:cellId,roots},validate,note:'Build a complete physical divider junction with outward supply and return'};
}
