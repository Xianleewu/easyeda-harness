// Geometric screening only. Use native refill contours, never the design
// outline as evidence of a continuous plane. Distances in mil.
import {readRecords} from './source_transaction.mjs';
import {arcPieces} from './pcb_arcs.mjs';
import {closestProjection,routeLines} from './pcb_route_limits.mjs';
import {viaDrills} from './pcb_placement_qc.mjs';

const tolerance=.01;
const point=(x,y)=>({x,y});
function contour(path){
  // POURED coordinates must be multiplied by ten for mil. REFILL scale is checked against
  // the source rectangle below before testing any track.
  if(!Array.isArray(path)||path.some(v=>!Number.isFinite(v)&&!['L','ARC'].includes(v)))throw Error('Invalid refill coordinates');
  let [x,y]=path;
  x*=10;y*=10;
  const edges=[];
  for(let i=2;i<path.length;){
    const op=path[i++],angle=op==='ARC'?path[i++]:0;
    const X=path[i++]*10,Y=path[i++]*10;
    if(!['L','ARC'].includes(op)||![x,y,X,Y].every(Number.isFinite)||x===X&&y===Y)
      throw Error('Unsupported refill segment');
    const edge={x,y,X,Y,r:0};
    if(op==='ARC')edges.push(...arcPieces({...edge,angle},tolerance));
    else edges.push(edge);
    x=X;y=Y;
  }
  if(edges.length<3||Math.hypot(x-edges[0].x,y-edges[0].y)>1e-6)
    throw Error('Open refill contour');
  const bounds={minX:Infinity,minY:Infinity,maxX:-Infinity,maxY:-Infinity};
  for(const e of edges){
    bounds.minX=Math.min(bounds.minX,e.x);bounds.maxX=Math.max(bounds.maxX,e.x);
    bounds.minY=Math.min(bounds.minY,e.y);bounds.maxY=Math.max(bounds.maxY,e.y);
  }
  return {edges,bounds};
}

function inside({edges},p){
  let result=false;
  for(const {x,y,X,Y} of edges)
    if((y>p.y)!==(Y>p.y)&&p.x<x+(X-x)*(p.y-y)/(Y-y))result=!result;
  return result;
}

function intersects({edges,bounds:b},piece){
  const r=piece.r+tolerance;
  if(Math.max(piece.x,piece.X)+r<b.minX||Math.min(piece.x,piece.X)-r>b.maxX||
     Math.max(piece.y,piece.Y)+r<b.minY||Math.min(piece.y,piece.Y)-r>b.maxY)return false;
  return edges.some(e=>closestProjection(e,piece).distance<=piece.r+e.r);
}

function refill(records,{head,atom},vias){
  const [type,x,y,w,h,angle]=atom.path?.[0]??[];
  const id=JSON.stringify(['POURED',head.id]);
  const rows=records.filter(r=>r.head.type==='POURED'&&r.head.id===id);
  const fills=rows[0]?.atom.pourFill?.filter(f=>f.fill===true);
  if(type!=='R'||angle!==0||!(w>0&&h>0)||atom.path.length!==1||![x,y,w,h].every(Number.isFinite)||
     atom.pourType?.pourType!=='SOLID'||atom.keepIsland!==false||rows.length!==1||
     fills?.length!==1||fills[0].strokeWidth!==0||!fills[0].path?.length)
    throw Error('Unsupported reference refill '+head.id);
  // Omit positive thermal spokes. A flagged gap may need CAM review.
  const [outer,...holes]=fills[0].path.map(contour);
  const b=outer.bounds;
  if(b.minX<x-.1||b.maxX>x+w+.1||b.minY<y-h-.1||b.maxY>y+.1||
     b.maxX-b.minX<w*.9||b.maxY-b.minY<h*.9)throw Error('Refill units or bounds mismatch');
  for(const hole of holes)hole.vias=vias.filter(v=>inside(hole,v)).map(v=>({id:v.id,net:v.net,x:v.x,y:v.y}));
  return {outer,holes,fineness:atom.pourType.fineness};
}

export function returnPaths(source,snapshot,adjacent,nets=new Set()){
  const records=readRecords(source),net=snapshot.drc?.planeTree?.net;
  const layers=records.filter(r=>r.head.type==='LAYER'&&r.atom.layerType==='SIGNAL'&&r.atom.use).map(r=>r.atom.layerId);
  const refs=String(adjacent).split(',').map(Number);
  const planes=records.filter(r=>r.head.type==='POUR'&&r.atom.netName===net&&refs.includes(r.atom.layerId));
  if(!/^\d+,\d+$/.test(adjacent)||!snapshot.drc?.verified||!net||refs.length!==2||refs.some(l=>!layers.includes(l))||
     (refs[0]===refs[1]&&layers.length!==1)||!planes.length||new Set(planes.map(r=>r.atom.layerId)).size!==planes.length)
    throw Error('Require one measured reference per poured layer and adjacent inner layer IDs for top,bottom');
  const vias=viaDrills(records),lines=routeLines(records).filter(t=>!nets.size||nets.has(t.net));
  const missing=[...nets].filter(n=>n===net||!lines.some(t=>t.net===n&&[1,2].includes(t.layer)));
  const pours=new Map(planes.map(row=>[row.atom.layerId,refill(records,row,vias)]));
  const summaries=[],findings=[];
  for(const layer of [1,2]){
    const referenceLayer=refs[layer-1],plane=pours.get(referenceLayer),hasPour=!!plane;
    const tracks=lines.filter(t=>t.layer===layer&&t.net!==net);
    const counts={layer,referenceLayer,hasPour,tracks:tracks.length,inside:0,viaOpening:0,foreignOpening:0,unknownOpening:0,noReferencePour:0};
    summaries.push(counts);
    for(const t of tracks){
      if(![t.x,t.y,t.X,t.Y,t.width].every(Number.isFinite)||t.width<=0||t.x===t.X&&t.y===t.Y)
        throw Error('Invalid projected track '+t.id);
      const piece={...t,r:t.width/2};
      const pieces=t.angle==null?[piece]:arcPieces(piece,tolerance);
      let kind='noReferencePour',hits=[],edgeBand=false;
      if(hasPour){
        const edge=!inside(plane.outer,t)||pieces.some(p=>intersects(plane.outer,p));
        hits=plane.holes.filter(h=>inside(h,t)||pieces.some(p=>intersects(h,p)));
        if(!edge&&!hits.length){counts.inside++;continue;}
        // The native refill contour may omit the edge stroke present
        // in CAM. Keep these findings, with a separate review flag.
        edgeBand=!edge&&plane.fineness>0&&hits.every(h=>!inside(h,t)&&pieces.every(p=>
          !intersects(h,{...p,r:Math.max(0,p.r-plane.fineness/2)})));
        kind=edge||hits.some(h=>!h.vias.length)?'unknownOpening':
          hits.some(h=>h.vias.some(v=>v.net!==t.net))?'foreignOpening':'viaOpening';
      }
      counts[kind]++;
      findings.push({kind,edgeBand,layer,referenceLayer,net:t.net,track:t.id,from:point(t.x,t.y),to:point(t.X,t.Y),
        width:t.width,openings:hits.map(h=>({box:h.bounds,vias:h.vias}))});
    }
  }
  const reference=vias.filter(v=>v.net===net);
  const transitions=vias.filter(v=>v.net!==net&&[1,2].every(layer=>lines.some(t=>t.layer===layer&&t.net===v.net&&
    Math.min(Math.hypot(t.x-v.x,t.y-v.y),Math.hypot(t.X-v.x,t.Y-v.y))<.01))).map(v=>{
    const nearest=reference.map(r=>({id:r.id,distanceMil:Math.hypot(r.x-v.x,r.y-v.y)})).sort((a,b)=>a.distanceMil-b.distanceMil)[0];
    return {net:v.net,id:v.id,x:v.x,y:v.y,nearest:nearest??null};
  });
  return {net,missing,summaries,findings,transitions,scope:'Native refill projection only. Edge band needs CAM review. Verify stack, CAM, return continuity and timing separately.'};
}
