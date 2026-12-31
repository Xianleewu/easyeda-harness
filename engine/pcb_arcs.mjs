// Native two-point copper arc, positive sweep counter-clockwise in PCB coordinates.
export function arcGeometry({x,y,X,Y,angle}){
 const d=Math.hypot(X-x,Y-y),theta=angle*Math.PI/180;
 if(![x,y,X,Y,angle,d].every(Number.isFinite)||!d||!angle||Math.abs(angle)>=360)
  throw Error('Invalid two point copper arc');
 const r=d/(2*Math.sin(Math.abs(theta)/2)),k=.5/Math.tan(theta/2);
 const cx=(x+X)/2-(Y-y)*k,cy=(y+Y)/2+(X-x)*k;
 const start=Math.atan2(y-cy,x-cx);
 return {cx,cy,r,start,theta,length:r*Math.abs(theta)};
}
export const trackLength=t=>t.angle==null?Math.hypot(t.X-t.x,t.Y-t.y):arcGeometry(t).length;

// Bound the entire arc by inflated chord capsules, not just the endpoints.
export function arcPieces(t,tolerance=.12){
 const {cx,cy,r,start,theta}=arcGeometry(t);
 const count=Math.ceil(Math.abs(theta)/(2*Math.acos(Math.max(0,1-tolerance/r))));
 if(!Number.isFinite(count)||count>4096)throw Error('Unbounded copper arc');
 const pieces=[];
 let x=t.x,y=t.y;
 for(let i=1;i<=count;i++){
  const a=start+theta*i/count;
  const X=i===count?t.X:cx+r*Math.cos(a),Y=i===count?t.Y:cy+r*Math.sin(a);
  pieces.push({x,y,X,Y,r:t.r+tolerance});x=X;y=Y;
 }
 return pieces;
}

// Measure both tangent continuity and the radius of each conductor. A straight
// line does not require a bend, even inside the specified routing corridor.
export function checkRoundedRoutes(lines,rules){
 const issues=[];
 for(const {nets,layer,minY,maxY,minRadiusMil} of rules){
  if(!Array.isArray(nets)||!nets.length||!Number.isInteger(layer)||
     ![minY,maxY,minRadiusMil].every(Number.isFinite)||minY>=maxY||minRadiusMil<=0)
   throw Error('Invalid rounding constraint');
  for(const net of nets){
   const joints=new Map();
   for(const t of lines.filter(t=>t.net===net&&t.layer===layer)){
    const arc=t.angle==null?null:arcGeometry(t);
    if(arc&&arc.r<minRadiusMil&&Math.min(t.y,t.Y)<maxY&&Math.max(t.y,t.Y)>minY)
     issues.push({kind:'small-bend-radius',net,layer,id:t.id,at:[t.x,t.y],radius:arc.r,minRadiusMil});
    const direction=Math.atan2(t.Y-t.y,t.X-t.x),half=(arc?.theta||0)/2;
    for(const [x,y,heading]of [[t.x,t.y,direction-half],[t.X,t.Y,direction+half+Math.PI]]){
     if(y<minY||y>maxY)continue;
     const key=[x.toFixed(3),y.toFixed(3)].join(',');
     if(!joints.has(key))joints.set(key,[]);
     joints.get(key).push({x,y,heading,id:t.id});
    }
   }
   for(const group of joints.values()){
    const [a,b]=group;
    const turn=b?Math.acos(Math.min(1,-Math.cos(a.heading-b.heading)))*180/Math.PI:null;
    if(group.length!==2||turn>.1)issues.push({kind:'tangent-break',net,layer,turn,at:[a.x,a.y],ids:group.map(g=>g.id)});
   }
  }
 }
 return issues;
}

// Chord capsules bound the true copper, including the outside of each bend.
// Report the closest approach between different pairs only, in editor mil.
export function measurePairClearances(lines,rules){
 const issues=[],measurements=[];
 if(!Array.isArray(rules)||!rules.length)throw Error('Missing pair clearance rules');
 for(const {layer,pairs,minY,maxY,minGapMil} of rules){
  if(!Number.isInteger(layer)||![minY,maxY,minGapMil].every(Number.isFinite)||minY>=maxY||minGapMil<=0||
    !Array.isArray(pairs)||pairs.length<2||pairs.some(p=>!Array.isArray(p)||p.length!==2||p.some(n=>typeof n!=='string'||!n.trim()))||
    new Set(pairs.flat()).size!==2*pairs.length)throw Error('Invalid pair clearance corridor');
  const spans=[],tolerance=.01;
  for(const [index,pair] of pairs.entries())for(const net of pair){
   const before=spans.length;
   for(const t of lines)if(t.layer===layer&&t.net===net){
    if(![t.x,t.y,t.X,t.Y,t.width].every(Number.isFinite)||t.width<=0)throw Error('Invalid trace geometry '+t.id);
    const p={...t,r:t.width/2};
    for(const s of t.angle==null?[p]:arcPieces(p,tolerance)){
     const lo=Math.min(s.y,s.Y),hi=Math.max(s.y,s.Y),pad=s.r-p.r;
     if(hi<minY-pad||lo>maxY+pad)continue;
     const clip=y=>Math.min(maxY+pad,Math.max(minY-pad,y));
     const at=y=>s.x+(s.X-s.x)*(y-s.y)/(s.Y-s.y);
     const y=clip(s.y),Y=clip(s.Y),x=y===s.y?s.x:at(y),X=Y===s.Y?s.X:at(Y);
     spans.push({index,id:t.id,net,x,y,X,Y,r:s.r,left:Math.min(x,X)-s.r,right:Math.max(x,X)+s.r});
    }
   }
   if(before===spans.length)issues.push({kind:'missing-pair-trace',net,layer,minY,maxY});
  }
  spans.sort((a,b)=>a.left-b.left);
  const closest=new Map();
  let limit=Infinity;
  for(let i=0;i<spans.length;i++){
   const a=spans[i];
   for(let j=i+1;j<spans.length;j++){
    const b=spans[j];
    if(b.left-a.right>limit)break;
    if(a.index===b.index||Math.max(Math.min(a.y,a.Y)-Math.max(b.y,b.Y),Math.min(b.y,b.Y)-Math.max(a.y,a.Y))>limit+a.r+b.r)continue;
    const key=[Math.min(a.index,b.index),Math.max(a.index,b.index)].join();
    function record(x,y,d){
     const gapMil=d-a.r-b.r;
     if(gapMil>=(closest.get(key)?.gapMil??Infinity))return;
     closest.set(key,{layer,nets:[a.net,b.net],ids:[a.id,b.id],at:[x,y],gapMil,minGapMil});
     limit=Math.max(minGapMil,Math.min(limit,gapMil));
    }
    function project(s,x,y){
     const dx=s.X-s.x,dy=s.Y-s.y;
     const u=Math.min(1,Math.max(0,((x-s.x)*dx+(y-s.y)*dy)/(dx*dx+dy*dy||1)));
     const X=s.x+u*dx,Y=s.y+u*dy;
     record((x+X)/2,(y+Y)/2,Math.hypot(X-x,Y-y));
    }
    const dx=a.X-a.x,dy=a.Y-a.y,ex=b.X-b.x,ey=b.Y-b.y,D=dx*ey-dy*ex;
    if(D){
     const t=((b.x-a.x)*ey-(b.y-a.y)*ex)/D,u=((b.x-a.x)*dy-(b.y-a.y)*dx)/D;
     if(t>=0&&t<=1&&u>=0&&u<=1){record(a.x+t*dx,a.y+t*dy,0);continue;}
    }
    project(a,b.x,b.y);project(a,b.X,b.Y);project(b,a.x,a.y);project(b,a.X,a.Y);
   }
  }
  const sorted=[...closest.values()].sort((a,b)=>a.gapMil-b.gapMil);
  if(sorted.length)measurements.push({...sorted[0],minY,maxY,toleranceMil:2*tolerance});
  for(const hit of sorted)if(hit.gapMil<minGapMil)issues.push({kind:'inter-pair-clearance',...hit});
 }
 return {issues,measurements};
}
