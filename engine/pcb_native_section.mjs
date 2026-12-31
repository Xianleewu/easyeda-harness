// Read-only gate for a selected pair of pad-to-pad sections from a native
// routing job. It never computes a path, snaps coordinates or creates copper.
import {readRecords} from './source_transaction.mjs';
import {reviewPcbCopper} from './pcb_route_review.mjs';
import {isDeepStrictEqual} from 'node:util';

export function reviewNativePairSection({job,source,origin,target,legs,maxSkewMil}) {
 if(job?.state!=='completed'||!job.jobId||!origin?.drc?.verified||!target?.drc?.verified||
    !Array.isArray(origin.drc.findings)||!Array.isArray(target.drc.findings))
  throw Error('Missing completed native job or DRC');
 if(legs?.length!==2||legs[0].net===legs[1].net||!Number.isFinite(maxSkewMil)||maxSkewMil<0)
  throw Error('Invalid section pair');
 const index=new Map(),used=new Set(),records=[];
 for(const r of readRecords(source)){
  if(!r.head.id)continue;
  if(index.has(r.head.id))throw Error('Duplicate native ID '+r.head.id);
  index.set(r.head.id,r);
 }
 const terminals=(board,net)=>board.components.flatMap(c=>c.pads.filter(p=>p.net===net)
  .map(p=>({ref:c.ref,id:c.id,footprint:c.footprint.uuid,p}))).sort((a,b)=>a.p.id.localeCompare(b.p.id));
 const sections=legs.map(({net,ids,pads})=>{
  const pins=terminals(target,net);
  if(!net||!ids?.length||pads?.length<2||!Array.isArray(pads)||new Set(pads).size!==pads.length||
     !isDeepStrictEqual(pins,terminals(origin,net)))throw Error('Pad identity or geometry drift '+net);
  const vertices=new Map(),visited=new Set();
  let length=0;
  for(const id of ids){
   const r=index.get(id),a=r?.atom;
   if(!id||used.has(id)||r?.head.type!=='LINE'||a.netName!==net||a.layerId!==1||a.locked)
    throw Error('Unexpected native track '+id+' on '+net);
   if(origin.drc.findings.some(f=>f.errorType!=='Connection Error'&&f.objs?.includes(id)))
    throw Error('Native DRC implicated '+id);
   used.add(id);records.push(r);
   const pts=[[a.startX,a.startY],[a.endX,a.endY]];
   for(const [i,[x,y]] of pts.entries()){
    const key=x+','+y;
    if(!vertices.has(key))vertices.set(key,{x,y,peers:[]});
    vertices.get(key).peers.push(pts[1-i].join(','));
   }
   length+=Math.hypot(a.startX-a.endX,a.startY-a.endY);
  }
  const todo=[vertices.keys().next().value];
  while(todo.length){
   const k=todo.pop();if(visited.has(k))continue;
   visited.add(k);todo.push(...vertices.get(k).peers);
  }
  if(visited.size!==vertices.size||vertices.size!==ids.length+1)throw Error('Disconnected or cyclic section '+net);
  const hits=[];
  for(const {x,y,peers} of vertices.values()){
   const at=pins.filter(({p})=>p.layer===1&&Math.hypot(p.x-x,p.y-y)<=0.15);
   if(at.length>1||peers.length>2||(!at.length&&peers.length!==2))
    throw Error('Unbound or branched section '+net+' at '+x+','+y);
   if(at.length)hits.push(at[0].p.id);
  }
  if(!isDeepStrictEqual(hits.sort(),[...pads].sort()))throw Error('Wrong terminal set '+net+' '+hits);
  return {net,length,pads:hits,ids};
 });
 const copper=reviewPcbCopper(records.map(({head,atom})=>JSON.stringify(head)+'||'+JSON.stringify(atom)).join('|\n'));
 if(copper.deviations.length)throw Error('Section geometry '+JSON.stringify(copper.deviations));
 const widths=Object.values(copper.nets).flatMap(n=>n.widths);
 const skewMil=Math.abs(sections[0].length-sections[1].length);
 if(new Set(widths).size!==1||skewMil>maxSkewMil||sections[0].pads.length!==sections[1].pads.length)
  throw Error('Unbalanced section '+sections.map(s=>s.net)+' skew '+skewMil);
 return {sections,skewMil,records,requiresBoardDrc:true};
}
