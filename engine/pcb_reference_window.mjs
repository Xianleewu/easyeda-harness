import {isDeepStrictEqual as equal} from 'node:util';

// A local return plane is an additional same-net pour on the opposite
// internal layer of a four-layer board. Check the envelope separately
// from the CAM check of the generated anti-pads and connected polygon.
export function referenceWindows(records){
 return records.filter(r=>r.head.type==='POUR').map(({head,atom:p})=>({
  id:head.id,layer:p.layerId,net:p.netName,path:p.path,solid:p.pourType?.pourType==='SOLID'&&p.keepIsland===false,
  filled:records.some(r=>r.head.type==='POURED'&&r.head.id===JSON.stringify(['POURED',head.id])&&
   r.atom.pourFill?.some(f=>f.fill===true&&f.path?.some(a=>Array.isArray(a)&&a.length>=3)))
 }));
}

function bounds(path){
 const [kind,x,y,w,h,angle,r]=path??[];
 if(path?.length!==7||kind!=='R'||angle!==0||![x,y,w,h,r].every(v=>Number.isFinite(v)&&v===+v.toFixed(4))||
    r<=0||2*r>Math.min(w,h))throw Error('Invalid reference window');
 return {left:x,right:x+w,bottom:y-h,top:y,r};
}
function inset(b,x,y){
 const u=Math.max(b.left+b.r-x,x-b.right+b.r),v=Math.max(b.bottom+b.r-y,y-b.top+b.r);
 return b.r-Math.hypot(Math.max(0,u),Math.max(0,v))-Math.min(0,Math.max(u,v));
}
export function checkWindowLayer(snapshot,p){
 const b=bounds(p.path),edge=snapshot.board?.bbox;
 if(p.layer!==16||!p.net||!edge||b.left<edge.minX+14||b.right>edge.maxX-14||b.bottom<edge.minY+14||b.top>edge.maxY-14)
  throw Error('Reference window outside usable area');
 for(const f of snapshot.fills.filter(f=>f.layerId===p.layer)){
  const a=bounds(f.path[0]);
  const gap=Math.hypot(Math.max(0,a.left-b.right,b.left-a.right),Math.max(0,a.bottom-b.top,b.bottom-a.top));
  if(gap<6)throw Error('Reference window conflicts with solid '+f.id+' at '+f.path[0].slice(1,3));
 }
 if(snapshot.routeLines.some(l=>l.layer===p.layer))throw Error('Reference window layer carries traces');
 const vias=snapshot.viaDrills.filter(v=>v.net===p.net&&inset(b,v.x,v.y)>=v.outer/2+6);
 if(new Set(vias.map(v=>[v.x,v.y].join(','))).size<2)throw Error('Reference window lacks two existing through returns');
 return b;
}

export function referenceWindowIssues(snapshot,p,prediction=false){
 const issues=[];
 let b;
 try{b=checkWindowLayer(snapshot,p);}
 catch(e){return [{kind:'reference-geometry',detail:e.message}];}
 if(!Array.isArray(p.nets)||!p.nets.length||new Set(p.nets).size!==p.nets.length||
   !Number.isFinite(p.marginMil)||p.marginMil<=0)return [{kind:'reference-scope'}];
 const zone=snapshot.referenceWindows?.find(w=>w.layer===p.layer&&w.net===p.net&&w.solid&&
  (prediction||w.filled)&&equal(w.path,[p.path]));
 for(const net of p.nets){
  const lines=snapshot.routeLines.filter(t=>t.net===net&&t.layer===2);
  if(!lines.length||!net||net===p.net)issues.push({kind:'missing-reference-tracks',net});
  for(const t of lines){
   const gap=Math.min(inset(b,t.x,t.y),inset(b,t.X,t.Y))-t.width/2;
   if(!zone||!Number.isFinite(gap)||gap<p.marginMil)
    issues.push({kind:!zone?'missing-near-reference':'reference-edge',net,id:t.id,layer:t.layer,
     at:[t.x,t.y,t.X,t.Y],gap,required:p.marginMil});
  }
 }
 return issues;
}

// Validate the extra artwork without relaxing the primary full-plane proof.
export function verifySecondWindow(records,snapshot,ref){
 const windows=referenceWindows(records),second=windows.find(w=>w.layer===16);
 if(windows.length!==2||ref?.atom.layerId!==15||!second?.solid||!second.filled||
   second.net!==ref.atom.netName||second.path?.length!==1||
   !records.some(r=>r.head.type==='LAYER'&&r.atom.layerId===16&&r.atom.use&&r.atom.layerType==='SIGNAL'&&!r.atom.locked)||
   records.some(r=>r.head.type==='LAYER'&&r.atom.use&&[17,18].includes(r.atom.layerId)||
    ['ARC','LINE'].includes(r.head.type)&&r.atom.layerId===16))throw Error('Unsupported secondary reference plane');
 checkWindowLayer(snapshot,{...second,path:second.path[0]});
}
