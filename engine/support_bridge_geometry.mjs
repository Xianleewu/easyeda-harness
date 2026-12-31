import {tokenById} from './design_tokens.mjs';
import {rootsAt,wireRoot,pointOnWire,shortestWirePath} from './series_feed_roles.mjs';
import {visiblePinSegments,visibleFlagTerminalSegments} from './pin_geometry.mjs';

const near=(a,b)=>Math.abs(a-b)<1e-6,one=a=>a.length===1?a[0]:null;
const lineBox=l=>({minX:Math.min(l[0],l[2]),maxX:Math.max(l[0],l[2]),minY:Math.min(l[1],l[3]),maxY:Math.max(l[1],l[3])});

// Names on both physical bridge limbs need actual rendered width plus the
// existing text gap before their parallel spines. This is a local role, not a
// net-name heuristic; shared and disconnected roots cannot authorize repair.
export function supportNameCorridorFindings(model,{nets,classify}={}){
 if(!nets)return [];
 const findings=[],gap=tokenById('T-LABEL-CROWD').value.minTextGap;
 for(const part of model.components||[]){
  if(!/^C\d/i.test(part.designator||'')||part.pins?.length!==2||!part.pins.every(p=>classify(nets?.[part.designator]?.[p.num]||'')==='sig'))continue;
  if(!near(part.pins[0].y,part.pins[1].y)||!part.pins.some(p=>p.rot===0)||!part.pins.some(p=>p.rot===180))continue;
  const owner=one(model.components.filter(c=>c!==part&&c.pins?.length>=3&&part.pins.every(p=>
   c.pins.filter(q=>nets?.[c.designator]?.[q.num]===nets?.[part.designator]?.[p.num]).length===1)));
  if(!owner)continue;
  for(const pin of part.pins){
   const root=one(rootsAt(model,pin));if(!root)continue;
   const served=owner.pins.find(q=>nets[owner.designator]?.[q.num]===nets[part.designator]?.[pin.num]);
   if(!rootsAt(model,served).includes(root))continue;
   const line=one(model.wires.filter(w=>wireRoot(w.id)===root&&near(w.line[1],pin.y)&&near(w.line[3],pin.y)&&
    (near(w.line[0],pin.x)||near(w.line[2],pin.x))));
   const label=one(model.netflags.filter(f=>f.kind==='sig'&&f.wireId===root&&near(f.x,pin.x)&&near(f.y,pin.y)));
   if(!line||!label?.bbox)continue;
   const spine=near(line.line[0],pin.x)?line.line[2]:line.line[0],width=label.bbox.maxX-label.bbox.minX;
   if(Math.abs(spine-pin.x)+1e-6>=width+gap)continue;
   findings.push({kind:'local-support-name-corridor',designator:part.designator,component:owner.designator,refs:[part.designator,owner.designator],
    wireId:root,sourceAttrId:label.sourceAttrId,net:label.net,at:[pin.x,pin.y],spine,labelBox:label.bbox,
    actual:Math.abs(spine-pin.x),required:width+gap});
  }
 }return findings;
}
function corners(points){
 const out=[];
 for(const p of points){
  while(out.length>1){const a=out.at(-2),b=out.at(-1);
   if(near(a.x,b.x)&&near(b.x,p.x)||near(a.y,b.y)&&near(b.y,p.y))out.pop();else break;
  }out.push(p);
 }return out;
}

// A physically connected bridge over opposite owner pins can still waste a
// whole routing corridor. Measure a downward translation from complete live
// boxes, never from a guessed distance limit or an enumerated candidate pose.
export function supportBridgeCompactRoles(model,{nets,classify}={}){
 const result=[],grid=tokenById('T-GRID').value.grid,gap=tokenById('T-BODY-CLEARANCE').value.minGap;
 for(const part of model.components||[]){
  if(!/^C\d/i.test(part.designator||'')||part.pins?.length!==2||!part.bbox)continue;
  const mapped=nets?.[part.designator]||{};
  if(part.pins.some(p=>classify(mapped[p.num]||'')!=='sig')||mapped[part.pins[0].num]===mapped[part.pins[1].num])continue;
  const owner=one(model.components.filter(c=>c!==part&&c.pins?.length>=3&&c.bbox&&part.pins.every(p=>
   c.pins.filter(q=>nets[c.designator]?.[q.num]===mapped[p.num]).length===1)));
  if(!owner)continue;
  const served=part.pins.map(p=>owner.pins.find(q=>nets[owner.designator]?.[q.num]===mapped[p.num]));
  if(!near(part.pins[0].y,part.pins[1].y)||!near(served[0].y,served[1].y)||part.y<=served[0].y||
   !part.pins.every((p,i)=>[0,180].includes(p.rot)&&p.rot===served[i].rot)||served[0].rot===served[1].rot)continue;
  const branches=part.pins.map((pin,i)=>{
   const root=one(rootsAt(model,pin));if(!root||!rootsAt(model,served[i]).includes(root))return null;
   const path=shortestWirePath(model,root,pin,served[i]);if(!path)return null;
   const bends=corners(path.points),sign=pin.rot===0?1:-1;
   if(bends.length!==4||!near(bends[0].y,bends[1].y)||!near(bends[1].x,bends[2].x)||!near(bends[2].y,bends[3].y)||
    Math.sign(bends[1].x-pin.x)!==sign||Math.sign(bends[2].x-served[i].x)!==sign)return null;
   const spine=bends[1].x,lines=model.wires.filter(w=>wireRoot(w.id)===root),horizontal=one(lines.filter(w=>
    near(w.line[1],pin.y)&&near(w.line[3],pin.y)&&pointOnWire(pin,w.line)&&pointOnWire({x:spine,y:pin.y},w.line)));
   if(!horizontal)return null;
   const movingLabels=model.netflags.filter(f=>!f.id&&f.kind==='sig'&&f.wireId===root&&pointOnWire({x:f.x??f.textX,y:f.y??f.textY},horizontal.line));
   // No other pin, supply glyph, or nonmoving name may be carried with the
   // terminal limb. Shared spine branches are retained at their exact taps.
   const fixed=[...model.components.flatMap(c=>(c.pins||[]).filter(p=>c!==part).map(p=>({x:p.x,y:p.y}))),
    ...(model.netflags||[]).filter(f=>!movingLabels.includes(f)).map(f=>({x:f.x??f.textX,y:f.y??f.textY}))];
   if(fixed.some(p=>pointOnWire(p,horizontal.line)&&!near(p.x,spine)))return null;
   const taps=[served[i].y,...fixed.filter(p=>near(p.x,spine)&&p.y<=pin.y).map(p=>p.y),
    ...lines.filter(w=>w!==horizontal&&near(w.line[1],w.line[3])&&pointOnWire({x:spine,y:w.line[1]},w.line)).map(w=>w.line[1])];
   const sharedY=Math.max(...taps);
   if(sharedY>=pin.y-1e-6||lines.some(w=>near(w.line[0],spine)&&near(w.line[2],spine)&&Math.max(w.line[1],w.line[3])>pin.y+1e-6))return null;
   const pathLines=lines.filter(w=>path.points.some((p,j)=>j+1<path.points.length&&pointOnWire(p,w.line)&&pointOnWire(path.points[j+1],w.line)));
   return {pin,served:served[i],root,path,spine,sharedY,horizontal,movingLabels,pathLines};
  });
  if(branches.some(b=>!b)||branches[0].root===branches[1].root)continue;
  const attrs=(part.attrs||[]).filter(a=>a.valueVisible||a.keyVisible);
  if(attrs.some(a=>!a.bbox)||branches.some(b=>b.movingLabels.some(f=>!f.bbox)))continue;
  const boxes=[part.bbox,...attrs.map(a=>a.bbox),...branches.flatMap(b=>b.movingLabels.map(f=>f.bbox)),...branches.map(b=>lineBox(b.horizontal.line))];
  const envelope={minX:Math.min(...boxes.map(b=>b.minX)),maxX:Math.max(...boxes.map(b=>b.maxX)),
   minY:Math.min(...boxes.map(b=>b.minY)),maxY:Math.max(...boxes.map(b=>b.maxY))};
  const ignoreLines=new Set(branches.flatMap(b=>b.pathLines.map(w=>w.id))),ignoreLabels=new Set(branches.flatMap(b=>b.movingLabels));
  const obstacles=[...model.components.filter(c=>c!==part).flatMap(c=>[c.bbox,...(c.attrs||[]).filter(a=>a.valueVisible||a.keyVisible).map(a=>a.bbox),
    ...visiblePinSegments({components:[c]}).map(p=>lineBox(p.line))]),
   ...model.netflags.filter(f=>!ignoreLabels.has(f)).flatMap(f=>[f.bbox,f.nameBox,...visibleFlagTerminalSegments({netflags:[f]}).map(p=>lineBox(p.line))]),
   ...model.wires.filter(w=>!ignoreLines.has(w.id)).map(w=>lineBox(w.line)),...(model.texts||[]).map(t=>t.bbox)].filter(Boolean)
   .filter(b=>b.maxX>envelope.minX+1e-6&&b.minX<envelope.maxX-1e-6&&b.maxY>=served[0].y-1e-6&&b.minY<envelope.maxY);
  const ceiling=Math.max(owner.bbox.maxY,...obstacles.map(b=>b.maxY)),bottomOffset=envelope.minY-part.y;
  const targetY=Math.ceil((ceiling+gap-bottomOffset-1e-6)/grid)*grid,dy=targetY-part.y;
  if(dy>-grid+1e-6)continue;
  result.push({part,owner,branches,envelope,ceiling,gap,targetY,dy,saving:-2*dy});
 }return result;
}

export function supportBridgeCompactFindings(model,options){
 return supportBridgeCompactRoles(model,options).map(r=>({kind:'local-support-bridge-slack',designator:r.part.designator,component:r.owner.designator,
  refs:[r.part.designator,r.owner.designator],at:[r.part.x,r.part.y],target:[r.part.x,r.targetY],bbox:r.part.bbox,envelope:r.envelope,
  corridor:{ceiling:r.ceiling,gap:r.gap},saving:r.saving,branches:r.branches.map(b=>({pin:String(b.pin.num),servedPin:String(b.served.num),
   wireId:b.root,at:[b.pin.x,b.pin.y],servedAt:[b.served.x,b.served.y],spine:b.spine,retainedTapY:b.sharedY,
   path:b.path.points.map(p=>[p.x,p.y]),pathLength:b.path.length})),
  required:'Shorten both physical bridge limbs and move their real names and complete annotations together; retain shared spine taps'}));
}
