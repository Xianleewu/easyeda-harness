import {rootsAt,wireRoot,pointOnWire,shortestWirePath} from './series_feed_roles.mjs';
const near=(a,b)=>Math.abs(a-b)<1e-6,one=a=>a.length===1?a[0]:null;

export function resonatorServiceRoles(model,{nets={},classify}={}){
 const roles=[];
 for(const part of model.components||[]){
  if(!/^[XY]\d/i.test(part.designator||'')||part.pins?.length!==4||!part.bbox)continue;
  const mapped=nets[part.designator]||{},signals=part.pins.filter(p=>classify(mapped[p.num]||'')==='sig'),cases=part.pins.filter(p=>classify(mapped[p.num]||'')==='ground');
  if(signals.length!==2||cases.length!==2||mapped[signals[0].num]===mapped[signals[1].num])continue;
  const left=one(signals.filter(p=>p.rot===180)),right=one(signals.filter(p=>p.rot===0));if(!left||!right)continue;
  const owner=one(model.components.filter(c=>c!==part&&/^(U|IC)\d/i.test(c.designator||'')&&signals.every(p=>
   c.pins?.filter(q=>nets[c.designator]?.[q.num]===mapped[p.num]).length===1)));
  if(!owner)continue;
  const served=signals.map(p=>owner.pins.find(q=>nets[owner.designator]?.[q.num]===mapped[p.num]));
  if(served.some(p=>p.rot!==180)||!near(served[0].x,served[1].x))continue;
  const paths=signals.map((p,i)=>{const root=one(rootsAt(model,p));return root&&rootsAt(model,served[i]).includes(root)?
   {p,q:served[i],root,path:shortestWirePath(model,root,p,served[i])}:null;});
  if(paths.some(p=>!p?.path)||paths[0].root===paths[1].root)continue;
  const caseGraphs=cases.map(p=>{const root=one(rootsAt(model,p));return {p,root,flag:root&&one(model.netflags.filter(f=>f.id&&classify(f.net)==='ground'&&
   model.wires.some(w=>wireRoot(w.id)===root&&pointOnWire(f,w.line))))};});
  roles.push({part,owner,left,right,signals,served,paths,caseGraphs,serviceX:served[0].x,
   wrongSide:part.bbox.maxX>served[0].x+1e-6});
 }return roles;
}
export function resonatorServiceSideFindings(model,options){
 return resonatorServiceRoles(model,options).filter(r=>r.wrongSide).map(r=>({kind:'local-resonator-wrong-service-side',
  designator:r.part.designator,component:r.owner.designator,refs:[r.part.designator,r.owner.designator],at:[r.part.x,r.part.y],bbox:r.part.bbox,
  serviceSide:'left',serviceAxis:r.serviceX,actualBodyEdge:r.part.bbox.maxX,
  pins:r.paths.map(e=>({pin:String(e.p.num),servedPin:String(e.q.num),at:[e.p.x,e.p.y],servedAt:[e.q.x,e.q.y],wireId:e.root,
   path:e.path.points.map(p=>[p.x,p.y]),pathLength:e.path.length})),
  required:'Place the complete local resonator outside its owner service pin column; reconstruct both signal and case-return corridors'}));
}
