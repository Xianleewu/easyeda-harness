// Local feasibility screen only. No paths are generated. Examine a complete
// ring of eight foreign circular lands on a measured orthogonal grid.
import {circularLand} from './pcb_copper_compile.mjs';
const sectors=[[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1]];
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);

export function reviewEscapeRings(snapshot,{minWidth,padGap,viaGap,minViaDiameter,minDrill}){
 if(![minWidth,padGap,viaGap,minViaDiameter,minDrill].every(v=>Number.isFinite(v)&&v>0)||
    minViaDiameter<=minDrill)throw Error('Missing trace, via or clearance data');
 const results=[];
 for(const c of snapshot.components){
  const lands=c.pads.map(p=>({p,disk:circularLand(p)})).filter(a=>a.disk);
  for(const {p,disk} of lands){
   if(!p.net)continue;
   const others=lands.filter(a=>a.p!==p&&a.p.layer===p.layer).sort((a,b)=>distance(a.disk,disk)-distance(b.disk,disk)).slice(0,8);
   if(others.length!==8||others.some(a=>a.p.net===p.net))continue;
   const pitch=others.slice(0,4).reduce((s,a)=>s+distance(a.disk,disk)/4,0);
   const ring=sectors.map(([x,y])=>{
    const nominal={x:disk.x+x*pitch,y:disk.y+y*pitch};
    return others.find(a=>distance(a.disk,nominal)<Math.min(.025,pitch*.01));
   });
   if(ring.some(a=>!a)||new Set(ring).size!==8)continue;
   const opening=Math.max(...ring.map((a,i)=>{
    const b=ring[(i+1)%8];
    return distance(a.disk,b.disk)-a.disk.r-b.disk.r;
   }));
   if(opening>=minWidth+2*padGap-1e-6)continue;
   // A circular drill must clear the centre land's measured SMD box.
   // Thus max(|x|,|y|) exceeds r + drillRadius/sqrt(2). In the inner
   // half-pitch square the farthest bound to a cardinal neighbour occurs
   // at a diagonal endpoint. Elsewhere the nearest side or corner is
   // within half the diagonal. Include measured errors in both bounds.
   const err=Math.max(...ring.map(({disk:b},i)=>distance(b,{
    x:disk.x+sectors[i][0]*pitch,y:disk.y+sectors[i][1]*pitch})));
   const inner=Math.min(pitch/2,disk.r+minDrill/2/Math.SQRT2);
   const upper=Math.max(Math.hypot(pitch-inner,inner),Math.SQRT2*(pitch/2+err))+err;
   const minCenter=Math.min(...ring.map(a=>a.disk.r))+viaGap+minViaDiameter/2;
   results.push({ref:c.ref,number:p.number,pad:p.id,net:p.net,layer:p.layer,center:[disk.x,disk.y],
    pitch,opening,required:minWidth+2*padGap,ring:ring.map(a=>a.p.number),
    viaDistanceUpperBound:upper,viaDistanceRequired:minCenter,
    viaExcluded:upper<minCenter-1e-6});
  }
 }
 return results;
}
