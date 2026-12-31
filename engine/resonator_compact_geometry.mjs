import {rootsAt,wireRoot,pointOnWire,shortestWirePath} from './series_feed_roles.mjs';
const near=(a,b)=>Math.abs(a-b)<1e-6,one=a=>a.length===1?a[0]:null;

// Compact a proven nested resonator corridor by shortening its owner's
// outward ground stem. This measures one role construction, not trial poses.
export function resonatorCompactRoles(model,{nets,classify,grid=5}={}){
 const result=[];
 for(const part of model.components||[]){
  if(!/^[XY]\d/i.test(part.designator||'')||part.pins?.length!==4||!part.bbox)continue;
  const mapped=nets[part.designator]||{},signals=part.pins.filter(p=>classify(mapped[p.num]||'')==='sig'),
   cases=part.pins.filter(p=>classify(mapped[p.num]||'')==='ground');
  if(signals.length!==2||cases.length!==2)continue;
  const left=one(signals.filter(p=>p.rot===180)),right=one(signals.filter(p=>p.rot===0));
  if(!left||!right||left.y>=right.y)continue;
  const owner=one(model.components.filter(c=>c!==part&&/^(U|IC)\d/i.test(c.designator||'')&&signals.every(p=>
   c.pins?.filter(q=>nets[c.designator]?.[q.num]===mapped[p.num]).length===1)));
  if(!owner)continue;
  const served=signals.map(p=>owner.pins.find(q=>nets[owner.designator]?.[q.num]===mapped[p.num]));
  if(served.some(p=>p.rot!==180)||!near(served[0].x,served[1].x))continue;
  const cut=Math.min(...served.map(p=>p.y)),ground=one(owner.pins.filter(p=>p.rot===180&&classify(nets[owner.designator]?.[p.num]||'')==='ground'&&p.y<cut));
  if(!ground)continue;
  const groundRoot=one(rootsAt(model,ground));if(!groundRoot)continue;
  const groundFlag=one(model.netflags.filter(f=>f.id&&classify(f.net)==='ground'&&f.rotation===0&&f.bbox&&
   model.wires.some(w=>wireRoot(w.id)===groundRoot&&pointOnWire(f,w.line))));
  if(!groundFlag||groundFlag.nameVisible||groundFlag.x>=ground.x||groundFlag.y>=ground.y)continue;
  const groundPath=shortestWirePath(model,groundRoot,ground,groundFlag);
  if(groundPath?.points.length!==3||!near(groundPath.points[1].x,groundFlag.x)||!near(groundPath.points[1].y,ground.y))continue;
  if(model.components.some(c=>c.pins?.some(p=>!(c===owner&&p===ground)&&rootsAt(model,p).includes(groundRoot))))continue;
  const groundDy=ground.y-grid-groundFlag.y;if(groundDy<=0)continue;
  const paths=signals.map((p,i)=>{const root=one(rootsAt(model,p));return root&&rootsAt(model,served[i]).includes(root)?{root,p,q:served[i],path:shortestWirePath(model,root,p,served[i])}:null;});
  if(paths.some(p=>!p?.path))continue;
  const caseRoots=cases.map(p=>one(rootsAt(model,p)));if(caseRoots.some(r=>!r))continue;
  const caseFlags=caseRoots.map(root=>one(model.netflags.filter(f=>f.id&&classify(f.net)==='ground'&&
   model.wires.some(w=>wireRoot(w.id)===root&&pointOnWire(f,w.line)))));
  if(caseFlags.some(f=>!f))continue;
  const graphRoots=[...paths.map(p=>p.root),...caseRoots];if(new Set(graphRoots).size!==4)continue;
  const lines=model.wires.filter(w=>graphRoots.includes(wireRoot(w.id)));
  // The source hinge leaves every served terminal fixed. Only vertical
  // service columns may cross it; floating/name-only leaves are not rebuilt.
  if(lines.some(w=>near(w.line[1],w.line[3])&&(w.line[1]<cut)!==(w.line[3]<cut)))continue;
  if(model.components.some(c=>c!==part&&c!==owner&&c.pins?.some(p=>graphRoots.some(r=>rootsAt(model,p).includes(r)))))continue;
  const movingTop=Math.max(part.bbox.maxY,...lines.flatMap(w=>[w.line[1],w.line[3]].filter(y=>y<cut)),...caseFlags.map(f=>f.bbox.maxY));
  const ceiling=groundFlag.bbox.minY+groundDy-grid,
   dy=Math.floor((ceiling-movingTop+1e-6)/grid)*grid;
  if(dy<=0||movingTop+dy>=cut)continue;
  result.push({part,owner,signals,served,cases,caseFlags,graphRoots,ground,groundRoot,groundFlag,groundDy,groundPath,paths,cut,dy,ceiling,movingTop});
 }
 return result;
}
export function resonatorCompactFindings(model,options){
 return resonatorCompactRoles(model,options).map(r=>({kind:'local-resonator-service-slack',designator:r.part.designator,component:r.owner.designator,
  refs:[r.part.designator,r.owner.designator],at:[r.part.x,r.part.y],target:[r.part.x,r.part.y+r.dy],bbox:r.part.bbox,
  groundFlag:r.groundFlag.id,groundAt:[r.groundFlag.x,r.groundFlag.y],groundTarget:[r.groundFlag.x,r.groundFlag.y+r.groundDy],
  pathLength:r.paths.reduce((s,p)=>s+p.path.length,0),saving:2*r.dy+r.groundDy,
  corridor:{movingTop:r.movingTop,ceiling:r.ceiling,hinge:r.cut},required:'Compact the complete local resonator corridor and its exclusive owner ground stem'}));
}
