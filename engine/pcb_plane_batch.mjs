// Construct local, via-free solid extensions only. No track generation,
// coordinate search, plane replacement or editor calls. Every addition
// overlaps an independently proven patch by a full 6 mil contact disk.
import {isDeepStrictEqual} from 'node:util';
import {readRecords} from './source_transaction.mjs';
import {fillAtom,fillGeometry,checkSolidCopper,solidCoversDisk} from './pcb_solid.mjs';
import {circularLand} from './pcb_copper_compile.mjs';
import {mkdirSync,readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {resolve,basename,dirname,join,sep} from 'node:path';
import {boundCapture} from './design_brief.mjs';
import {canonicalPcbSource,pcbHash,compilePcbLayout} from './pcb_layout_compile.mjs';
import {provePlaneTree} from './pcb_plane_tree.mjs';
import {constraintFields} from './pcb_constraint_fields.mjs';

const clamp=(x,min,max)=>Math.max(min,Math.min(x,max));
const snap=x=>+x.toFixed(4);
const boxGap=(a,b)=>Math.hypot(Math.max(0,a.minX-b.maxX,b.minX-a.maxX),Math.max(0,a.minY-b.maxY,b.minY-a.maxY));
const at=(x,y)=>({minX:x,maxX:x,minY:y,maxY:y});

function segmentGap(b,{x,y,X,Y}){
  const dx=X-x,dy=Y-y;
  let lo=0,hi=1;
  for(const [s,d,min,max] of [[x,dx,b.minX,b.maxX],[y,dy,b.minY,b.maxY]]){
    if(!d){if(s<min||s>max)hi=-1;continue;}
    const a=(min-s)/d,c=(max-s)/d;
    lo=Math.max(lo,Math.min(a,c));
    hi=Math.min(hi,Math.max(a,c));
  }
  if(lo<=hi)return 0;
  let gap=Math.min(boxGap(b,at(x,y)),boxGap(b,at(X,Y)));
  for(const u of [b.minX,b.maxX])for(const v of [b.minY,b.maxY]){
    const t=clamp(((u-x)*dx+(v-y)*dy)/(dx*dx+dy*dy||1),0,1);
    gap=Math.min(gap,Math.hypot(x+t*dx-u,y+t*dy-v));
  }
  return gap;
}

function padMetal(p){
  const disk=circularLand(p);
  return {id:p.id,n:p.net,l:p.layer===12?0:p.layer,r:disk?.r??0,p:disk?at(disk.x,disk.y):p.bbox};
}

function barriers(snapshot,net,pads,reserved){
  const foreign=pads.filter(p=>p.net!==net).map(padMetal);
  for(const f of snapshot.fills)if(f.netName!==net)foreign.push(fillGeometry(f,f.id));
  for(const v of snapshot.viaDrills)if(v.net!==net)foreign.push({id:v.id,n:v.net,r:v.outer/2,p:at(v.x,v.y)});
  for(const line of snapshot.routeLines){
    if(line.angle||line.net===net)throw Error('Unsupported plane batch track '+line.id);
    foreign.push({...line,n:line.net,l:line.layer,r:line.width/2});
  }
  for(const [index,b] of reserved.entries()){
    if(![b.minX,b.maxX,b.minY,b.maxY].every(Number.isFinite)||b.minX>=b.maxX||b.minY>=b.maxY)throw Error('Invalid reserve box');
    foreign.push({id:'reserved-'+index,r:0,p:b});
  }
  for(const o of foreign){
    const coords=o.p?[o.p.minX,o.p.minY,o.p.maxX,o.p.maxY]:[o.x,o.y,o.X,o.Y];
    if(![...coords,o.r].every(Number.isFinite)||o.r<0)throw Error('Invalid obstacle '+o.id);
  }
  return foreign;
}

function extension(pad,anchor,radius){
  // Project onto the core of an existing rounded rectangle. The new
  // copper contains both endpoints and the axis-aligned span between.
  const x=clamp(pad.x,anchor.p.minX,anchor.p.maxX),y=clamp(pad.y,anchor.p.minY,anchor.p.maxY);
  const distance=Math.hypot(x-pad.x,y-pad.y);
  // Stop inside the anchor, leaving a full 6 mil joint. This keeps
  // oblique connections out of adjacent fanout channels.
  const ratio=Math.min(1,(anchor.r+radius-6-.001)/(distance||1));
  const endX=x+(pad.x-x)*ratio,endY=y+(pad.y-y)*ratio;
  const dx=Math.abs(endX-pad.x),dy=Math.abs(endY-pad.y);
  const region={net:pad.net,layer:pad.layer,x:snap(Math.min(endX,pad.x)-radius),
    y:snap(Math.max(endY,pad.y)+radius),width:snap(dx+2*radius),height:snap(dy+2*radius),radius};
  return {region,span:distance+(anchor.span??0),area:region.width*region.height};
}

export function localExtensions(snapshot,policy,{radiusMil=4.5,maxSpanMil=60,gapMil=6,refs=[],reserved=[]}={}){
  if(![radiusMil,maxSpanMil,gapMil].every(Number.isFinite)||radiusMil<3.01||radiusMil!==snap(radiusMil)||
     maxSpanMil<=0||gapMil<6||!Array.isArray(refs)||!Array.isArray(reserved))throw Error('Invalid plane extension limits');
  const tree=snapshot.drc?.planeTree,net=tree?.net;
  if(!net||!tree.planePadIds?.length||!snapshot.drc.verified||!isDeepStrictEqual(policy.planeTerminals,{net,ids:tree.planePadIds})||
     snapshot.freePads?.length||snapshot.fills.length!==policy.solidCopper?.length||checkSolidCopper(snapshot,policy.solidCopper).length)throw Error('Missing bound reference copper');
  const selected=new Set(refs),known=new Set(snapshot.components.map(c=>c.ref));
  for(const ref of selected)if(!known.has(ref))throw Error('Unknown component '+ref);
  const pads=snapshot.components.flatMap(c=>c.pads.map(p=>({...p,ref:c.ref})));
  const prior=new Set(tree.planePadIds);
  const open=new Set(snapshot.drc.findings.filter(f=>f.errorType==='No Connection'&&f.obj1Type==='SMD Pad').map(f=>f.obj1));
  const remaining=pads.filter(p=>p.net===net&&!prior.has(p.id)&&p.layer!==12);
  if(remaining.length!==tree.airwires||remaining.some(p=>!open.has(p.id)||p.type!==0||![1,2].includes(p.layer)))
    throw Error('Unconfirmed plane endpoints');
  const pending=new Map(remaining.map(p=>[p.id,p]));
  if(pending.size!==remaining.length||remaining.some(p=>!p.id||![p.x,p.y].every(Number.isFinite)))
    throw Error('Invalid plane terminals');
  const anchors=snapshot.fills.filter(f=>f.netName===net&&[1,2].includes(f.layerId))
    .map(f=>fillGeometry(f,f.id)).filter(g=>g.r>=3);
  const obstacles=barriers(snapshot,net,pads,reserved);
  const b=snapshot.board.bbox,inset=Math.max(12,snapshot.board.cornerRadiusMil??0);
  const blocked=new Map(),regions=[],contacts=[];
  const allowed=p=>!selected.size||selected.has(p.ref);
  const identify=p=>({ref:p.ref,number:p.number,id:p.id,layer:p.layer,x:p.x,y:p.y});
  if(![b.minX,b.minY,b.maxX,b.maxY,inset].every(Number.isFinite))throw Error('Invalid board boundary');
  const proposals=[];
  function attach(anchor){
    for(const pad of pending.values()){
      if(!allowed(pad)||pad.layer!==anchor.l)continue;
      const part=extension(pad,anchor,radiusMil);
      if(part.span>maxSpanMil)continue;
      proposals.push({...part,pad,anchor});
    }
  }
  anchors.forEach(attach);
  while(proposals.length&&regions.length<64){
    proposals.sort((a,b)=>b.area-a.area||b.span-a.span||b.pad.id.localeCompare(a.pad.id));
    const {region,pad,anchor,span}=proposals.pop();
    if(!pending.has(pad.id))continue;
    const g=fillGeometry(fillAtom(region));
    const reject=(reason,detail={})=>{
      if(!blocked.has(pad.id))blocked.set(pad.id,{reason,...detail});
    };
    if(g.p.minX-g.r<b.minX+inset||g.p.maxX+g.r>b.maxX-inset||
       g.p.minY-g.r<b.minY+inset||g.p.maxY+g.r>b.maxY-inset){reject('edge');continue;}
    if(boxGap(g.p,anchor.p)>g.r+anchor.r-6){reject('neck');continue;}
    const touched=[];
    for(const p of pending.values()){
      if(p.layer!==g.l)continue;
      const m=padMetal(p);
      if(boxGap(g.p,m.p)>g.r+m.r)continue;
      if(!allowed(p)||!solidCoversDisk(g,p.x,p.y,Math.min(3,m.r||3))){
        reject('unselected-or-partial-contact',{peer:identify(p)});touched.length=0;break;
      }
      touched.push(p);
    }
    if(!touched.length)continue;
    const clash=obstacles.find(o=>(!o.l||o.l===g.l)&&
      (o.p?boxGap(g.p,o.p):segmentGap(g.p,o))-g.r-o.r<gapMil);
    if(clash){reject('clearance',{obstacle:clash.id,net:clash.n});continue;}
    regions.push(region);
    for(const p of touched){
      pending.delete(p.id);
      contacts.push({...identify(p),region:regions.length-1,anchor:anchor.id});
    }
    attach({...g,span,id:'region-'+(regions.length-1)});
  }
  const skipped=[...pending.values()].filter(allowed).map(p=>({...identify(p),
    ...(blocked.get(p.id)??{reason:regions.length>=64?'batch-limit':'no-local-anchor'})}));
  return {regions,contacts,skipped};
}

export function compilePlaneBatch({source,snapshot,policy,options={}}){
  const records=readRecords(source);
  const planes=records.filter(r=>r.head.type==='POUR');
  if(planes.length===2&&!policy.referenceWindow)throw Error('A second reference requires the matching referenceWindow policy');
  if(![1,2].includes(planes.length)||!snapshot.drc?.planeTree||!Array.isArray(snapshot.ratlines)||
    !isDeepStrictEqual(snapshot.drc.planeTree,provePlaneTree(snapshot,source,snapshot.ratlines)))
    throw Error('A fresh proven reference plane is required');
  const fields=constraintFields(records,snapshot.board);
  const reserved=fields.map(f=>({minX:f.left,maxX:f.right,minY:f.bottom,maxY:f.top}));
  const proposal=localExtensions(snapshot,policy,{...options,reserved:[...reserved,...(options.reserved??[])]});
  if(!proposal.regions.length)return proposal;
  const {head,atom}=planes.find(r=>r.atom.layerId===15)??planes[0];
  const plan={kind:'solidCopper',planeSourceHash:pcbHash(canonicalPcbSource(source)),planeProject:snapshot.document.parentProjectUuid,
    incremental:true,extendPlane:true,remove:[],regions:proposal.regions,policy,
    pairs:[],planes:[[atom.netName,atom.layerId]],referencePlaneId:head.id,stitches:[],
    planePadIds:proposal.contacts.map(c=>c.id).sort()};
  const {report,baselineReport}=compilePcbLayout({source,snapshot,plan});
  return {...proposal,plan,report,baselineReport};
}

export function planeBatch(dir,args,repo,env=process.env){
  const flags=new Map(),refs=[];
  for(let i=0;i<args.length;i+=2){
    const name=args[i],value=args[i+1];
    if(!['--pcb','--policy','--out','--ref','--reserve'].includes(name)||flags.has(name)||
       !value?.trim()||value.startsWith('--'))throw Error('Invalid plane-batch argument '+name);
    if(name==='--ref')refs.push(value);
    else flags.set(name,value);
  }
  const pcb=flags.get('--pcb'),out=flags.get('--out');
  if(!pcb||!out||!flags.has('--policy'))throw Error('Expected plane-batch --pcb UUID --policy FILE --out NEW_DIR [--ref REF] [--reserve BOXES.json]');
  const {model:snapshot,source}=boundCapture(dir,{pcb},env);
  const read=name=>JSON.parse(readFileSync(flags.get(name),'utf8'));
  const reserved=flags.has('--reserve')?read('--reserve'):[];
  if(!Array.isArray(reserved))throw Error('Expected reserve boxes');
  const result=compilePlaneBatch({source,snapshot,policy:read('--policy'),options:{refs,reserved}});
  const {regions,contacts,skipped,report,baselineReport,plan}=result;
  const ready=!!(plan&&report.deterministicPass&&baselineReport.deviationCount>report.deviationCount);
  const target=join(realpathSync(dirname(resolve(out))),basename(resolve(out)));
  const root=realpathSync(repo);
  if(target===root||target.startsWith(root+sep))throw Error('Choose a new private directory outside the repository');
  mkdirSync(target,{mode:0o700});
  const write=(name,value)=>writeFileSync(join(target,name),JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});
  const summary={scope:'offline-only',document:snapshot.document,capturedAt:snapshot.capturedAt,net:snapshot.drc.planeTree.net,
    ready,contacts:contacts.length,regions:regions.length,skipped:skipped.length,
    before:baselineReport?.deviationCount,after:report?.deviationCount,
    diagnostics:join(target,'diagnostics.json'),plan:ready?join(target,'plan.json'):null,
    next:ready?'Review clearances and return paths. Require fresh check --plan, native refill, DRC and saved readback.':
      'Inspect blocked contacts. No plan issued.'};
  write('diagnostics.json',{summary,refs,reserved,contacts,skipped,issues:report?.results.filter(r=>!r.pass)});
  if(ready)write('plan.json',plan);
  return summary;
}
