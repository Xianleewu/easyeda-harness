// Axis-aligned rounded rectangle = inner box swept by a disk.
export function fillGeometry(a,id){
 const [type,x,y,w,h,angle,r]=a.path?.[0]||[];
 if(!a.netName||![1,2].includes(a.layerId)||a.fillStyle!=='SOLID'||a.isBridgingCopper||a.path.length!==1||
   type!=='R'||angle!==0||![x,y,w,h,r].every(Number.isFinite)||r<=0||Math.min(w,h)<2*r)
  throw Error('Unsupported solid copper '+id);
 return {id,n:a.netName,l:a.layerId,fill:true,r,p:{minX:x+r,maxX:x+w-r,minY:y-h+r,maxY:y-r}};
}
export function fillAtom({net,layer,x,y,width,height,radius}){
 if([x,y,width,height,radius].some(n=>!Number.isFinite(n)||n!==+n.toFixed(4)))throw Error("Use editor precision for copper "+net);
 const a={layerId:layer,netName:net,fillStyle:'SOLID',path:[['R',x,y,width,height,0,radius]],width:.2,locked:false};
 fillGeometry(a,net);
 return a;
}
export function checkSolidCopper(snapshot,regions){
 if(!Array.isArray(regions)||!regions.length)throw Error('No solid copper specification');
 const issues=[],pending=new Set(snapshot.fills);
 for(const request of regions){
  const a=fillAtom(request),{p,r}=fillGeometry(a);
  const hit=[...pending].find(f=>f.netName===a.netName&&f.layerId===a.layerId&&f.fillStyle==='SOLID'&&
   !f.isBridgingCopper&&JSON.stringify(f.path)===JSON.stringify(a.path));
  if(!hit)issues.push({kind:'missing-solid-copper',...request});
  else pending.delete(hit);
  const inside=(x,y)=>Math.hypot(Math.max(0,p.minX-x,x-p.maxX),Math.max(0,p.minY-y,y-p.maxY))<=r;
  for(const t of snapshot.routeLines)if(t.net===a.netName&&t.layer===a.layerId&&!t.angle&&inside(t.x,t.y)&&inside(t.X,t.Y))
   issues.push({kind:'redundant-track-in-solid',id:t.id,net:t.net,layer:t.layer,at:[t.x,t.y,t.X,t.Y]});
 }
 return issues;
}
