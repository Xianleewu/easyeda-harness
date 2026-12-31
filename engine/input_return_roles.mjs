import {rootsAt,wireRoot,pointOnWire,shortestWirePath} from './series_feed_roles.mjs';
const one=a=>a.length===1?a[0]:null;

// Numbered net roles, rather than particular device models, determine the
// conventional supply-above-return input grammar. Mechanical pad numbering is
// preserved when the schematic symbol is reflected vertically.
export function inferGroundedInputs(model,{nets,classify}={}){
 const rows=[];
 for(const part of model.components||[]){
  if(part.pins?.length!==2||!part.bbox)continue;
  const mapped=nets?.[part.designator]||{},ground=one(part.pins.filter(p=>classify(mapped[p.num]||'')==='ground'));
  if(!ground)continue;
  const feed=part.pins.find(p=>p!==ground),feedKind=classify(mapped[feed.num]||'');
  const name=[part.name,...(part.attrs||[]).filter(a=>['Type','Description'].includes(a.key)).map(a=>a.value)].join(' ');
  const type=/^(J|P|CN|CON)\d/i.test(part.designator||'')&&feedKind==='power'?'supply-input':
   (/^(SW|S|KEY)\d/i.test(part.designator||'')||/(switch|tact|button|按键|开关)/i.test(name))&&feedKind==='sig'?'return-switch':null;
  if(!type)continue;
  const root=one(rootsAt(model,ground)),flag=root&&one(model.netflags.filter(f=>f.id&&classify(f.net)==='ground'&&
   model.wires.some(w=>wireRoot(w.id)===root&&pointOnWire(f,w.line))));
  rows.push({type,part,ground,feed,root,flag,path:root&&flag?shortestWirePath(model,root,ground,flag):null});
 }return rows;
}

export function inputReturnFindings(model,options){
 return inferGroundedInputs(model,options).flatMap(r=>{
  const reversed=r.type==='supply-input'&&r.ground.y>r.feed.y+1e-6;
  const sideways=r.type==='return-switch'&&r.flag&&((Number(r.flag.rotation)||0)!==0||r.flag.y>=r.ground.y-1e-6);
  if(!reversed&&!sideways)return [];
  return [{kind:reversed?'supply-input-return-above-feed':'switch-return-not-downward',designator:r.part.designator,
   component:r.part.designator,refs:[r.part.designator],pin:String(r.ground.num),feedPin:String(r.feed.num),
   at:[r.ground.x,r.ground.y],feedAt:[r.feed.x,r.feed.y],bbox:r.part.bbox,wireId:r.root,flag:r.flag?.id,
   flagAt:r.flag?[r.flag.x,r.flag.y]:null,path:r.path?.points.map(p=>[p.x,p.y])||[],
   required:reversed?'Keep numbered pin identities; rebuild the complete supply input above its local downward return':
    'Give the grounded switch a local downward return with an outward pin escape and complete annotation clearance'}];
 });
}
