// Offline preflight for proposed through holes. Use both native silk films,
// including footprint graphics. All distances and coordinates are in mil.
function distance([x,y],[u,v],[a,b]){
 const dx=a-u,dy=b-v;
 const t=dx||dy?Math.max(0,Math.min(1,((x-u)*dx+(y-v)*dy)/(dx*dx+dy*dy))):0;
 return Math.hypot(x-u-t*dx,y-v-t*dy);
}

function clearance(v,item){
 const {points,kind,width,error}=item;
 let gap=Infinity,inside=false;
 for(let i=1;i<points.length;i++){
  const a=points[i-1],b=points[i];
  gap=Math.min(gap,distance([v.x,v.y],a,b));
  if(kind==='region'&&(a[1]>v.y)!==(b[1]>v.y)&&
     v.x<a[0]+(b[0]-a[0])*(v.y-a[1])/(b[1]-a[1]))inside=!inside;
 }
 return (inside?0:gap)-(v.diameter+width)/2-error;
}

export function reviewDrillSilk(vias,films){
 if(!Array.isArray(vias)||!vias.length)throw Error('Missing drill population');
 const ids=new Set();
 for(const v of vias){
  if(!v?.id||ids.has(v.id)||!v.net||![v.x,v.y,v.diameter].every(Number.isFinite)||v.diameter<=0)
   throw Error('Invalid or duplicate drill '+v?.id);
  ids.add(v.id);
 }
 const nearest=[],findings=[];
 for(const face of ['top','bottom']){
  const film=films?.[face],seen=new Set();
  if(!Array.isArray(film?.items)||!film.items.length||film.items.length!==film.count)
   throw Error('Incomplete silk film '+face);
  for(const item of film.items){
   const {id,points,kind,width,error}=item;
   if(!id||seen.has(id)||!Number.isFinite(error)||error<0||!Number.isFinite(width)||
      !Array.isArray(points)||points.length<2||
      !points.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))||
      !(kind==='stroke'&&width>0||kind==='region'&&width===0&&points.length>=4&&
        points[0].every((v,k)=>v===points.at(-1)[k])))
    throw Error('Invalid silk object '+face+' '+id);
   seen.add(id);
  }
  for(const v of vias){
   let best;
   for(const item of film.items){
    const gap=clearance(v,item);
    if(!Number.isFinite(gap))throw Error('Nonfinite gap '+v.id+' '+item.id);
    if(best&&gap>0&&gap>=best.gap)continue;
    const hit={face,via:v.id,net:v.net,x:v.x,y:v.y,diameter:v.diameter,object:item.id,gap};
    if(!best||gap<best.gap)best=hit;
    if(gap<=0)findings.push(hit);
   }
   nearest.push(best);
  }
 }
 return {nearest,findings};
}
