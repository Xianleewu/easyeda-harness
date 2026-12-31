import {arcPieces} from './pcb_arcs.mjs';
import {fillGeometry} from './pcb_solid.mjs';

const same=(a,b)=>Math.abs(a-b)<.001;
const at=(p,s)=>same(p.centerX,s.x)&&same(p.centerY,s.y);
export function mountingKeepout(a,s,layer){
 const path=a.path?.[0];
 return a.layerId===layer&&a.regionType==='PROHIBIT'&&a.prohibitType?.length===1&&a.prohibitType[0]==='COPPER'&&
  a.path.length===1&&path?.length===4&&path[0]==='CIRCLE'&&same(path[1],s.x)&&same(path[2],s.y)&&same(path[3],s.reserve/2);
}
export function mountingRegions(seats){
 return seats.flatMap(s=>[1,2].map(layerId=>({layerId,regionType:'PROHIBIT',prohibitType:['COPPER'],path:[['CIRCLE',s.x,s.y,s.reserve/2]]})));
}
export function isMountingHole(p,s){
 return at(p,s)&&p.layerId===12&&p.plated===false&&!p.netName&&
  p.hole?.holeType==='ROUND'&&same(p.hole.width,s.drill)&&same(p.hole.height,s.drill)&&
  p.defaultPad?.padType==='ELLIPSE'&&same(p.defaultPad.width,s.drill)&&same(p.defaultPad.height,s.drill)&&
  !p.padOffsetX&&!p.padOffsetY&&!p.specialPad?.length;
}
export function checkMountingSeats(snapshot,seats,requireHoles=false){
 if(!Array.isArray(seats)||!seats.length||seats.length>32||new Set(seats.map(s=>s.name)).size!==seats.length||
  seats.some(s=>!s.name||![s.x,s.y,s.drill,s.reserve].every(Number.isFinite)||s.drill<=0||s.reserve<=s.drill))
  throw Error('Invalid mounting dimensions');
 const issues=[],measurements=[];
 const {bbox:b,cornerRadiusMil:corner=0}=snapshot.board;
 for(const s of seats){
  const {x,y,reserve,name}=s;
  let nearest;
  const record=(kind,id,available)=>{
   if(!Number.isFinite(available))throw Error('Missing mounting clearance geometry '+id);
   const hit={name,x,y,kind,id,available,required:reserve/2};
   if(!nearest||available<nearest.available)nearest=hit;
   if(available<reserve/2)issues.push(hit);
  };
  const dx=corner-Math.min(x-b.minX,b.maxX-x),dy=corner-Math.min(y-b.minY,b.maxY-y);
  record('seat-edge','outline',corner-Math.hypot(Math.max(dx,0),Math.max(dy,0))-Math.min(0,Math.max(dx,dy)));
  for(const t of seats)if(s!==t)record('seat-to-seat',t.name,Math.hypot(x-t.x,y-t.y)-t.reserve/2);
  for(const v of snapshot.viaDrills)record('seat-via',v.id,Math.hypot(x-v.x,y-v.y)-v.outer/2);
  for(const f of snapshot.fills||[]){
   const {p,r}=fillGeometry(f,f.id);
   record('seat-fill',f.id,Math.hypot(Math.max(0,p.minX-x,x-p.maxX),Math.max(0,p.minY-y,y-p.maxY))-r);
  }
  const parts=snapshot.components;
  for(const a of [...parts,...parts.flatMap(c=>c.pads),...snapshot.designators.filter(t=>t.visible!==false),...snapshot.markingBoxes]){
   const box=a.bbox;
   record('seat-object',a.ref||a.id,Math.hypot(Math.max(box.minX-x,x-box.maxX,0),Math.max(box.minY-y,y-box.maxY,0)));
  }
  for(const t of snapshot.routeLines){
   const line={...t,r:t.width/2};
   for(const a of t.angle==null?[line]:arcPieces(line,.01)){
    const u=a.X-a.x,v=a.Y-a.y;
    const k=Math.max(0,Math.min(1,((x-a.x)*u+(y-a.y)*v)/(u*u+v*v||1)));
    record('seat-track',t.id,Math.hypot(x-a.x-k*u,y-a.y-k*v)-a.r);
   }
  }
  const found=snapshot.freePads.filter(p=>at(p,s));
  if((requireHoles||found.length)&&(found.length!==1||!isMountingHole(found[0],s)))
   issues.push({kind:'missing-or-invalid-npth',name,x,y,drill:s.drill,ids:found.map(p=>p.id)});
  if(requireHoles)for(const layer of [1,2]){
   const keepouts=snapshot.regions?.filter(a=>mountingKeepout(a,s,layer))??[];
   if(keepouts.length!==1)issues.push({kind:'missing-or-invalid-mount-keepout',name,x,y,layer,ids:keepouts.map(r=>r.id)});
  }
  measurements.push(nearest);
 }
 for(const p of snapshot.freePads)if(!seats.some(s=>at(p,s)))issues.push({kind:'unclassified-free-pad',id:p.id,x:p.centerX,y:p.centerY});
 return {issues,measurements};
}
