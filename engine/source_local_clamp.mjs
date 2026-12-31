import {checkAdjacency} from './token_conformance.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {sourceRegionRoots,translateSourceCells,stackSourcePartAnnotations} from './source_layout_ops.mjs';
import {clearFlagTranslation} from './flag_typography.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {parseSource} from '../assert_source.mjs';

const root=w=>String(w.id||'').replace(/#\d+$/,''),up=n=>Math.ceil((n-1e-6)/5)*5;
const on=(p,l)=>l[0]===l[2]?Math.abs(p.x-l[0])<1e-6&&p.y>=Math.min(l[1],l[3])-1e-6&&p.y<=Math.max(l[1],l[3])+1e-6:
  l[1]===l[3]&&Math.abs(p.y-l[1])<1e-6&&p.x>=Math.min(l[0],l[2])-1e-6&&p.x<=Math.max(l[0],l[2])+1e-6;

// A bounded horizontal catch branch above a proven device/series-inductor
// junction, returning into the nearest output capacitor's existing return.
// Numbered electrical roles determine the pose; geometry determines the gap.
export function planLocalClamp(records,{model,nets,cellId,cellRegions=[],pinOwners,componentTypes}={}){
  const cell=cellRegions.find(c=>c.id===cellId);
  const defects=checkAdjacency(model,{nets,requireEvidence:true}).deviations.filter(d=>d.kind==='local-clamp-not-direct'&&cell?.members?.includes(d.designator));
  if(defects.length!==1||!cell?.contentBox)throw new Error('Local clamp requires one measured missing branch in an allocated cell');
  const d=defects[0],part=model.components.find(c=>c.designator===d.designator),series=model.components.find(c=>c.designator===d.series),owner=model.components.find(c=>c.designator===d.component);
  if(![series,owner].every(c=>cell.members.includes(c?.designator)))throw new Error('Local clamp cannot cross functional cells');
  const served=owner.pins.filter(p=>(nets[owner.designator]||{})[p.num]===d.net);
  if(served.length!==1||![0,180].includes(served[0].rot))throw new Error('Local clamp requires one horizontal outward served terminal');
  const sign=served[0].rot===0?1:-1,seriesOut=series.pins.find(p=>(nets[series.designator]||{})[p.num]!==d.net),outputNet=nets[series.designator][seriesOut.num];
  const caps=model.components.filter(c=>/^C\d/i.test(String(c.designator||''))&&cell.members.includes(c.designator)&&(c.pins||[]).length===2&&
    c.pins.some(p=>(nets[c.designator]||{})[p.num]===outputNet)&&c.pins.some(p=>(nets[c.designator]||{})[p.num]===nets[part.designator][d.railPin]));
  const ordered=caps.map(c=>({c,dist:Math.hypot(c.x-series.x,c.y-series.y)})).sort((a,b)=>a.dist-b.dist);
  if(!ordered.length||ordered[1]?.dist===ordered[0].dist)throw new Error('Local clamp has no unique nearest output return');
  const cap=ordered[0].c,returnPin=cap.pins.find(p=>(nets[cap.designator]||{})[p.num]===nets[part.designator][d.railPin]);
  const owned=new Set(sourceRegionRoots(records,model,[part.designator]));
  const rootsAt=p=>[...new Set(model.wires.filter(w=>on(p,w.line)).map(root))];
  const keeper=rootsAt(served[0]),returnRoots=rootsAt(returnPin);
  if(keeper.length!==1||returnRoots.length!==1||owned.has(keeper[0])||owned.has(returnRoots[0]))throw new Error('Local clamp roots are ambiguous');
  // Both ends of the return capacitor must belong to the real output cell,
  // not merely carry the same supply name on disconnected stubs.
  const capSupply=cap.pins.find(p=>p!==returnPin),supplyRoots=rootsAt(capSupply);
  if(!model.wires.some(w=>supplyRoots.includes(root(w))&&on(seriesOut,w.line)))throw new Error('Output capacitor is not physically connected to the series output');
  const returnLines=model.wires.filter(w=>root(w)===returnRoots[0]&&w.line[0]===w.line[2]&&Math.abs(w.line[0]-returnPin.x)<1e-6);
  if(returnLines.length!==1)throw new Error('Local clamp requires one bounded vertical return corridor');
  const corridor=returnLines[0].line,low=Math.min(corridor[1],corridor[3])+5,high=Math.max(corridor[1],corridor[3])-5;
  const lg=localGeom(part),x=series.x;
  const poses=[0,90,180,270].map(rotation=>({rotation,g:placeGeom(lg,x,0,rotation,!!part.mirror)})).filter(p=>p.g.pins.every(q=>q.y===0)&&
    Math.sign(p.g.pins.find(q=>String(q.num)===d.pin).x-x)===-sign);
  if(poses.length!==1)throw new Error('Local clamp has no unique numbered-pin pose');
  const pose=poses[0],body=pose.g.bbox;
  const obstacles=[...model.components.filter(c=>c!==part).flatMap(c=>[c.bbox,...(c.attrs||[]).filter(a=>a.valueVisible||a.keyVisible).map(a=>a.bbox)]),
    ...model.netflags.filter(f=>!owned.has(f.id)&&!owned.has(f.wireId)).flatMap(f=>[f.bbox,f.nameBox])].filter(Boolean)
    .map(b=>({minX:b.minX-2,minY:b.minY-2,maxX:b.maxX+2,maxY:b.maxY+2}));
  const start=up(Math.max(low,series.y+20)),shape={...body,minY:body.minY+start,maxY:body.maxY+start};
  const y=start+clearFlagTranslation([shape],obstacles,{dx:0,dy:1,maxDistance:high-start});
  if(y+body.maxY>cell.contentBox.maxY)throw new Error('Local clamp exceeds its allocated upper corridor');
  const placed=placeGeom(lg,x,y,pose.rotation,!!part.mirror),signal=placed.pins.find(p=>String(p.num)===d.pin),rail=placed.pins.find(p=>String(p.num)===d.railPin);
  if(Math.sign(returnPin.x-rail.x)!==sign)throw new Error('Local clamp return corridor points inward');
  const buses=model.wires.filter(w=>root(w)===keeper[0]&&w.line[0]===w.line[2]&&Math.sign(signal.x-w.line[0])===sign);
  const unique=[...new Set(buses.map(w=>w.line[0]))];
  if(unique.length!==1)throw new Error('Local clamp requires one proven outward junction spine');
  const bx=unique[0],busY=Math.max(...buses.flatMap(w=>[w.line[1],w.line[3]]));
  if(busY>y)throw new Error('Local clamp would fold back along its junction spine');
  const edit=translateSourceCells(records,[{id:part.designator,roots:[part.id],dx:x-part.x,dy:y-part.y}],{grid:0}).edit;
  const byId=new Map(records.map(r=>[r.head.id,r]));edit.set(part.id,{...byId.get(part.id).atom,x,y:-y,rotation:pose.rotation});
  const drop=new Set([...owned].filter(id=>id!==part.id)),add=[],occupied=new Set(byId.keys());
  let sequence=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
  const donor=records.find(r=>r.head.type==='LINE'&&r.atom.lineGroup===keeper[0])?.atom;
  const append=(wire,points)=>{for(let i=0;i+1<points.length;i++){
    const [a,b]=[points[i],points[i+1]];if(a[0]===b[0]&&a[1]===b[1])continue;
    if(a[0]!==b[0]&&a[1]!==b[1])throw new Error('Local clamp attempted a diagonal');
    let id;do{id=`dc${(sequence++).toString(16).padStart(14,'0')}`;}while(occupied.has(id));occupied.add(id);
    add.push({head:{type:'LINE',id,ticket:ticket++},atom:{...donor,lineGroup:wire,startX:a[0],startY:-a[1],endX:b[0],endY:-b[1]}});
  }};
  append(keeper[0],[[bx,busY],[bx,y],[signal.x,y]]);append(returnRoots[0],[[rail.x,y],[returnPin.x,y]]);
  const roots=[...owned,keeper[0],returnRoots[0]],plan={edit,drop,add,roots,stage:{name:cellId,roots}};
  const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
  const source=compileSourcePlan(baselineSource,plan,{pinOwners,componentTypes}).source;
  const predicted=enrichNetLabels(predictSourceCandidate(source,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes}).model,source);
  stackSourcePartAnnotations(records,edit,predicted,[part.designator]);
  const validate=source=>{
    const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
    const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
    return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing,verifiedEdits:edit.size+add.length};
  };
  return {...plan,validate,note:'Build a complete local catch branch into the existing switching junction and output return'};
}
