const near=(a,b)=>Math.abs(a-b)<1e-6;
export const wireRoot=id=>String(id||'').replace(/#\d+$/,'');
export const pointOnWire=(p,l)=>near(l[0],l[2])?near(p.x,l[0])&&p.y>=Math.min(l[1],l[3])-1e-6&&p.y<=Math.max(l[1],l[3])+1e-6:
 near(l[1],l[3])&&near(p.y,l[1])&&p.x>=Math.min(l[0],l[2])-1e-6&&p.x<=Math.max(l[0],l[2])+1e-6;
export const rootsAt=(model,p)=>[...new Set((model.wires||[]).filter(w=>pointOnWire(p,w.line)).map(w=>wireRoot(w.id)))];

// Measure the actual shortest wire path, splitting at all source vertices and
// numbered terminals. This is evidence recovery, not candidate routing.
export function shortestWirePath(model,root,from,to){
 const lines=(model.wires||[]).filter(w=>wireRoot(w.id)===root).map(w=>w.line);
 const key=p=>[p.x,p.y].map(v=>Math.round(v*1e6)/1e6).join(','),points=new Map();
 for(const p of [from,to,...lines.flatMap(l=>[{x:l[0],y:l[1]},{x:l[2],y:l[3]}])])points.set(key(p),p);
 const edges=new Map([...points.keys()].map(k=>[k,[]]));
 for(const l of lines){const axis=near(l[0],l[2])?'y':'x',ps=[...points.values()].filter(p=>pointOnWire(p,l)).sort((a,b)=>a[axis]-b[axis]);
  for(let i=0;i+1<ps.length;i++){const a=key(ps[i]),b=key(ps[i+1]),n=Math.abs(ps[i][axis]-ps[i+1][axis]);edges.get(a).push([b,n]);edges.get(b).push([a,n]);}
 }
 const start=key(from),end=key(to),dist=new Map([[start,0]]),previous=new Map(),done=new Set();
 while(true){const next=[...dist].filter(([k])=>!done.has(k)).sort((a,b)=>a[1]-b[1]||a[0].localeCompare(b[0]))[0];if(!next)break;
  const [k,d]=next;if(k===end){const path=[];for(let p=k;p;p=previous.get(p))path.unshift(points.get(p));return {points:path,length:d};}
  done.add(k);for(const [peer,n] of edges.get(k)||[])if(!done.has(peer)&&d+n<(dist.get(peer)??Infinity)){dist.set(peer,d+n);previous.set(peer,k);}
 }return null;
}

export function inferSeriesFeedCells(model,{nets,classify}){
 const cells=[],one=a=>a.length===1?a[0]:null;
 for(const resistor of model.components||[]){
  if(!/^R\d/i.test(resistor.designator||'')||resistor.pins?.length!==2||!resistor.bbox)continue;
  const mapped=nets[resistor.designator]||{},signal=one(resistor.pins.filter(p=>classify(mapped[p.num]||'')==='sig')),
   power=one(resistor.pins.filter(p=>classify(mapped[p.num]||'')==='power'));
  if(!signal||!power)continue;const sn=mapped[signal.num],pn=mapped[power.num];
  const endpoints=(model.components||[]).filter(c=>c!==resistor&&c.pins?.some(p=>nets[c.designator]?.[p.num]===sn));
  if(endpoints.length!==1||!(/^(U|IC)\d/i.test(endpoints[0].designator||'')))continue;
  const owner=endpoints[0],served=one(owner.pins.filter(p=>nets[owner.designator]?.[p.num]===sn)),supply=one(owner.pins.filter(p=>nets[owner.designator]?.[p.num]===pn));
  if(!served||!supply||!owner.bbox)continue;
  const signalRoot=one(rootsAt(model,signal)),powerRoot=one(rootsAt(model,power));
  if(!signalRoot||!powerRoot||!rootsAt(model,served).includes(signalRoot)||!rootsAt(model,supply).includes(powerRoot))continue;
  const caps=(model.components||[]).filter(c=>/^C\d/i.test(c.designator||'')&&c.pins?.length===2&&c.bbox&&
   c.pins.some(p=>nets[c.designator]?.[p.num]===pn&&rootsAt(model,p).includes(powerRoot))&&
   c.pins.some(p=>classify(nets[c.designator]?.[p.num]||'')==='ground'));
  if(!caps.length)continue;
  const path=shortestWirePath(model,powerRoot,power,supply);if(!path)continue;
  cells.push({resistor,signal,power,owner,served,supply,caps,signalRoot,powerRoot,path,refs:[owner,resistor,...caps].map(c=>c.designator)});
 }return cells;
}

export function seriesFeedFindings(cells){
 return cells.flatMap(c=>{const ys=c.path.points.map(p=>p.y),lo=Math.min(c.power.y,c.supply.y),hi=Math.max(c.power.y,c.supply.y),
  below=lo-Math.min(...ys),above=Math.max(...ys)-hi;
  if(Math.max(below,above)<1e-6)return [];
  return [{kind:'series-feed-rail-foldback',designator:c.resistor.designator,component:c.owner.designator,refs:c.refs,
   wireId:c.powerRoot,at:[c.power.x,c.power.y],servedAt:[c.supply.x,c.supply.y],bbox:c.resistor.bbox,
   path:c.path.points.map(p=>[p.x,p.y]),pathLength:c.path.length,terminalRange:[lo,hi],overshoot:Math.max(below,above),
   required:'construct the complete static series feed and input bypass bank without vertical rail foldback'}];
 });
}
