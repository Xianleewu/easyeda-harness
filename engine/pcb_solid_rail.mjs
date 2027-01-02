import {isDeepStrictEqual as equal} from 'node:util';
import {planeCoversCenter,validateCopper,verifyAppendPlane} from './pcb_copper_compile.mjs';
import {constraintFields} from './pcb_constraint_fields.mjs';
import {provePlaneTree} from './pcb_plane_tree.mjs';
import {viaDrills} from './pcb_placement_qc.mjs';
import {fillAtom,fillGeometry,planeExtensionIssues,solidCoversDisk} from './pcb_solid.mjs';

export function checkRailGeometry(net,regions,stitches,pads){
 const fills=regions.map((r,i)=>fillGeometry(fillAtom(r),i));
 if(!fills.length||fills.some(g=>g.n!==net||g.r<3))throw Error('Invalid rail patches '+net);
 for(const p of pads)if(!planeCoversCenter(p,regions))
  throw Error('Rail misses terminal '+JSON.stringify({net,id:p.id,x:p.x,y:p.y}));
 const links=stitches.map(([n,x,y,d,h],i)=>{
  const hits=fills.filter(g=>solidCoversDisk(g,x,y,d/2));
  if(n!==net||!(d>h&&h>0)||new Set(hits.map(g=>g.l)).size<2)
   throw Error('Rail via lacks two full lands '+JSON.stringify({net,x,y,d,h}));
  for(const [,X,Y,D] of stitches.slice(0,i))if(Math.hypot(X-x,Y-y)<(D+d)/2+6)
   throw Error('Rail via spacing '+JSON.stringify({net,x,y,X,Y}));
  return hits;
 });
 // Never use a device land, an incidental tangency or a remote pour as a bridge.
 const reached=new Set([fills[0]]);
 for(const g of reached){
  for(const hits of links)if(hits.includes(g))for(const other of hits)reached.add(other);
  for(const other of fills)if(!reached.has(other)&&g.l===other.l&&
    !planeExtensionIssues([regions[g.id]],[regions[other.id]]).length)reached.add(other);
 }
 const isolated=fills.find(g=>!reached.has(g));
 if(isolated)throw Error('Isolated rail patch '+JSON.stringify(regions[isolated.id]));
}

export function retainedCopper(policy,old,replacements){
 const original=policy.solidCopper;
 if(!old){
  if(replacements.length)throw Error('Reference copper change without a bound fill');
  return original;
 }
 const g=fillGeometry(old,old.id);
 const keep=original.filter(r=>r.net!==g.n||r.layer!==g.l||!equal(fillAtom(r).path,old.path));
 if(original.length-keep.length!==1||old.locked||old.groupId||old.partitionId||![1,2].includes(g.l)||
    !replacements.length||planeExtensionIssues(replacements.slice(0,1),replacements.slice(1)).length)
  throw Error('Unbound or split reference copper '+old.id);
 for(const r of replacements){
  const f=fillGeometry(fillAtom(r));
  if(f.n!==g.n||f.l!==g.l||f.r<3||![f.p.minX,f.p.maxX].every(x=>
    [f.p.minY,f.p.maxY].every(y=>solidCoversDisk(g,x,y,f.r))))
   throw Error('Reference relief exceeds '+old.id+' '+JSON.stringify(r));
 }
 return keep;
}

export function bindRail(records,snapshot,plan,source,prior){
 const {net,padIds,reliefs=[]}=plan.completeRail;
 verifyAppendPlane(records,snapshot,plan);
 const [[ref,layer]]=plan.planes,fields=constraintFields(records,snapshot.board);
 const pads=snapshot.components.flatMap(c=>c.pads).filter(p=>p.net===net);
 const opens=new Set(snapshot.drc.findings.map(f=>f.obj1));
 if(!net||net===ref||plan.planeCorner||plan.extendPlane||plan.planePadIds!==undefined||plan.thermalPads||
    plan.policy.pendingFillIds?.length||!plan.stitches?.length||!Array.isArray(padIds)||pads.length<2||
    !equal([...padIds].sort(),pads.map(p=>p.id).sort())||new Set(padIds).size!==pads.length||
    pads.some(p=>!p.id||!opens.has(p.id)||p.type!==0||![1,2].includes(p.layer))||
    !equal(viaDrills(records),snapshot.viaDrills)||!snapshot.ratlines?.length||
    records.some(({head:h,atom:a})=>['ARC','PAD'].includes(h.type)||
     h.type==='REGION'&&!fields.some(f=>f.id===h.id)||
     ['VIA','LINE','FILL','POUR'].includes(h.type)&&a.netName===net)||
    plan.regions.some(r=>![net,ref].includes(r.net)||![1,2,15,16].includes(r.layer)||r.layer===layer))
  throw Error('Unbound complete rail '+net);
 const tree=provePlaneTree(snapshot,source,snapshot.ratlines);
 if(!equal(tree,snapshot.drc.planeTree)||!equal(plan.policy.planeTerminals,{net:ref,ids:tree.planePadIds}))
  throw Error('Unverified prior reference contacts');
 const keep=bindReliefs(prior,plan.policy,ref,plan.regions,reliefs);
 checkRailGeometry(net,plan.regions.filter(r=>r.net===net),plan.stitches,pads);
 return {tree,keep};
}

// Run the complete-net and physical reference island checks independently.
export function railIssues(snapshot,source,plan,policy){
 const [[ref]]=plan.planes;
 const issues=validateCopper(snapshot,source,{kind:'copper',planes:plan.planes,pairs:plan.pairs,
  completeNets:[plan.completeRail.net]});
 if(issues.length)return issues;
 return validateCopper(snapshot,source,{kind:'solidCopper',planes:plan.planes,pairs:plan.pairs,
  planePadIds:policy.planeTerminals.ids,regions:policy.solidCopper.filter(r=>r.net===ref),
  stitches:snapshot.viaDrills.filter(v=>v.net===ref).map(v=>[ref,v.x,v.y,v.outer,v.diameter])},null,true);
}

export function bindReliefs(prior,policy,ref,regions,reliefs){
 if(!Array.isArray(reliefs)||reliefs.length>8)throw Error('Invalid reference relief set');
 const remaining=new Set(regions.flatMap((r,i)=>r.net===ref?[i]:[]));
 let solidCopper=policy.solidCopper;
 for(const {id,indices} of reliefs){
  const old=prior.find(f=>f.id===id);
  if(!id||old?.netName!==ref||!Array.isArray(indices)||!indices.length||indices.some(i=>!remaining.delete(i)))
   throw Error('Unknown or duplicate reference relief '+id);
  solidCopper=retainedCopper({solidCopper},old,indices.map(i=>regions[i]));
 }
 if(remaining.size)throw Error('Unbound reference replacement '+[...remaining]);
 return solidCopper;
}
