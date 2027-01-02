export const solidLayer=id=>[1,2,15,16,17,18].includes(id);
// Axis-aligned rounded rectangle = inner box swept by a disk.
export function fillGeometry(a,id){
 const [type,x,y,w,h,angle,r]=a.path?.[0]||[];
 if(!a.netName||!solidLayer(a.layerId)||a.fillStyle!=='SOLID'||a.isBridgingCopper||a.path.length!==1||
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

// A via-free addition must share a disk of diameter 6 mil with an
// already anchored patch (possibly through other new patches). Erode
// each rounded rectangle by 3 mil before intersecting the two shapes.
export function planeExtensionIssues(prior,regions){
 const reached=prior.map((r,i)=>fillGeometry(fillAtom(r),i));
 const pending=new Set(regions.map((r,i)=>fillGeometry(fillAtom(r),i)));
 const joined=(a,b)=>a.n===b.n&&a.l===b.l&&a.r>=3&&b.r>=3&&
  Math.hypot(Math.max(a.p.minX-b.p.maxX,b.p.minX-a.p.maxX,0),
   Math.max(a.p.minY-b.p.maxY,b.p.minY-a.p.maxY,0))<=a.r+b.r-6;
 for(const anchor of reached)for(const next of pending)if(joined(anchor,next)){
  reached.push(next);
  pending.delete(next);
 }
 return [...pending].map(({id})=>({kind:'unsupported-plane-extension',index:id,...regions[id]}));
}

// Restrict a power pour edge to the force side of a measured terminal.
// Moving the supporting edges inward, or increasing a corner radius
// while retaining the envelope, can only remove copper.
export function recessSolids(rows,snapshot,changes,policy){
 const seen=new Set(),replacements=[];
 if(!Array.isArray(changes)||!changes.length||changes.length>12)throw Error('Invalid relief list');
 for(const {id,region,retain} of changes){
  const old=rows.find(r=>r.head.type==='FILL'&&r.head.id===id)?.atom;
  const live=snapshot.fills?.find(f=>f.id===id);
  const next=fillAtom(region);
  if(!old||!live||seen.has(id)||old.locked||old.groupId||old.width!==next.width||
    JSON.stringify(live.path)!==JSON.stringify(old.path)||
    !policy.solidCopper?.some(r=>r.net===region.net&&r.layer===region.layer&&
     JSON.stringify(fillAtom(r).path)===JSON.stringify(next.path)))throw Error('Unbound copper relief '+id);
  const a=fillGeometry(old),b=fillGeometry(next);
  if(a.n!==b.n||a.l!==b.l||a.r>b.r||JSON.stringify(next.path)===JSON.stringify(old.path)||
     ['X','Y'].some(k=>a.p['min'+k]-a.r>b.p['min'+k]-b.r+1e-7||a.p['max'+k]+a.r<b.p['max'+k]+b.r-1e-7))
    throw Error('Unsafe copper relief '+id);
  // Keep the opposite end of a via bank covered when the exposed
  // corner is rounded. Both pieces have to fit inside the old solid.
  replacements.push({id,region});
  if(retain){
   const patch=fillAtom(retain),c=fillGeometry(patch);
   if(c.n!==a.n||c.l!==a.l||c.r<a.r||
      !policy.solidCopper.some(r=>r.net===c.n&&r.layer===c.l&&JSON.stringify(fillAtom(r).path)===JSON.stringify(patch.path))||
      !['X','Y'].every(k=>c.p['min'+k]-c.r>=a.p['min'+k]-a.r-1e-7&&
       c.p['max'+k]+c.r<=a.p['max'+k]+a.r+1e-7&&
       c.p['max'+k]>=b.p['min'+k]&&b.p['max'+k]>=c.p['min'+k])||
      JSON.stringify(patch.path)===JSON.stringify(next.path)||JSON.stringify(patch.path)===JSON.stringify(old.path))
    throw Error('Unbound retained copper '+id);
   const key='retained-'+id;
   if(rows.some(r=>r.head.id===key))throw Error('Duplicate retained copper '+id);
   const atom={...structuredClone(old),path:patch.path};
   rows.push({head:{type:'FILL',id:key,ticket:1+Math.max(...rows.map(r=>r.head.ticket||0))},atom});
   snapshot.fills.push({id:key,...atom});
   replacements.push({id:key,region:retain,added:true});
  }
  seen.add(id);old.path=next.path;live.path=next.path;
 }
 return replacements;
}

// Signed distance to the rounded boundary. Test the entire annular land.
export function solidCoversDisk(g,x,y,r){
 const dx=Math.max(g.p.minX-x,x-g.p.maxX),dy=Math.max(g.p.minY-y,y-g.p.maxY);
 return Math.hypot(Math.max(0,dx),Math.max(0,dy))+Math.min(0,Math.max(dx,dy))+r<=g.r+1e-8;
}

// A new reference via may anchor a local pair of patches. A pad cannot
// substitute for either full land. The complete island graph is checked
// separately against the original plane terminals and all old barrels.
export function anchoredPlaneIssues(prior,regions,stitches){
 const anchors=[...prior],issues=[];
 for(const [net,x,y,d] of stitches){
  const hits=regions.filter(r=>{
   if(r.net!==net||![1,2].includes(r.layer))return false;
   return solidCoversDisk(fillGeometry(fillAtom(r)),x,y,d/2);
  });
  if(new Set(hits.map(r=>r.layer)).size!==2)
   issues.push({kind:'missing-extension-land',net,x,y,outer:d,layers:hits.map(r=>r.layer)});
  else anchors.push(...hits);
 }
 return [...issues,...planeExtensionIssues(anchors,regions)];
}
