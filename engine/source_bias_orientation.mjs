import { checkAdjacency } from './token_conformance.mjs';
import { translateSourceCells, sourceRegionRoots } from './source_layout_ops.mjs';
import { localGeom, placeGeom } from './local_geom.mjs';
import { compileSourcePlan } from './source_transaction.mjs';
import { predictSourceCandidate } from './source_candidate_twin.mjs';
import { buildRegionEvidence } from './region_evidence.mjs';
import { parseSource } from '../assert_source.mjs';

const eps=1e-6;
const on=(x,y,l)=>Math.abs(l[0]-l[2])<eps?Math.abs(x-l[0])<eps&&y>=Math.min(l[1],l[3])-eps&&y<=Math.max(l[1],l[3])+eps:
  Math.abs(l[1]-l[3])<eps&&Math.abs(y-l[1])<eps&&x>=Math.min(l[0],l[2])-eps&&x<=Math.max(l[0],l[2])+eps;
const rootOf=w=>String(w.id||'').replace(/#\d+$/,'');

// Reverse complete vertical bias branches around the served signal row.
// External component terminals and contacts must be on that fixed row. This
// preserves topology by construction; off-axis/shared corridors fail closed.
export function planBiasOrientationCleanup(records,{model,nets,cellId,cellRegions=[],moduleRegions=[],componentTypes={},pinOwners={}}={}) {
  const cell=cellRegions.find(c=>c.id===cellId);
  if(!cell?.members?.length||!model||!nets)throw new Error('Bias orientation requires complete cell geometry and authoritative nets');
  const findings=checkAdjacency(model,{nets,requireEvidence:true}).deviations.filter(d=>d.kind==='pull-bias-wrong-side'&&cell.members.includes(d.designator));
  if(!findings.length)throw new Error('Bias cell has no measured orientation defect');
  const byId=new Map(records.map(r=>[r.head.id,r])),edit=new Map(),roots=new Set(),wireAxes=new Map(),flagAxes=new Map();
  const moved=new Set(findings.map(f=>f.designator));
  const segments=(model.wires||[]).flatMap(w=>{
    const out=[];for(let i=0;i+3<(w.line||[]).length;i+=2)out.push({root:rootOf(w),line:w.line.slice(i,i+4)});return out;
  });
  for(const finding of findings){
    const c=model.components.find(c=>c.designator===finding.designator),axis=finding.axis;
    const record=byId.get(c?.id);
    if(!Number.isFinite(axis)||record?.head.type!=='COMPONENT'||c.pins?.length!==2||
      c.pins.some(p=>Math.abs(p.x-c.x)>eps))throw new Error(`Bias reflection lacks a single fixed signal row: ${finding.designator}`);
    const y=2*axis-c.y,rotation=((c.rotation||0)+180)%360;
    const placed=placeGeom(localGeom(c),c.x,y,rotation,!!c.mirror);
    if(placed.pins.some(p=>{const old=c.pins.find(q=>q.num===p.num);return Math.abs(p.x-old.x)>eps||Math.abs(p.y-(2*axis-old.y))>eps;}))
      throw new Error(`Bias symbol cannot preserve terminals under reversal: ${finding.designator}`);
    const movedPart=translateSourceCells(records,[{id:finding.designator,roots:[c.id],dx:0,dy:y-c.y}]);
    for(const [id,atom] of movedPart.edit)edit.set(id,atom);
    edit.set(c.id,{...record.atom,y:-y+0,rotation});roots.add(c.id);
    const attached=new Set(segments.filter(s=>c.pins.some(p=>on(p.x,p.y,s.line))).map(s=>s.root));
    if(attached.size!==2)throw new Error(`Bias terminals need two distinct physical wire roots: ${finding.designator}`);
    for(const root of attached){
      if(wireAxes.has(root)&&Math.abs(wireAxes.get(root)-axis)>eps)throw new Error('Bias branches have incompatible signal rows');
      wireAxes.set(root,axis);roots.add(root);
    }
  }
  for(const [root,axis] of wireAxes){
    const lines=segments.filter(s=>s.root===root).map(s=>s.line);
    for(const c of model.components||[])if(!moved.has(c.designator))for(const p of c.pins||[])
      if(lines.some(l=>on(p.x,p.y,l))&&Math.abs(p.y-axis)>eps)throw new Error(`Bias branch has an off-axis external terminal: ${c.designator}.${p.num}`);
    for(const other of segments)if(!wireAxes.has(other.root))for(const l of lines){
      // Both perpendicular crossings and endpoint/interior T contacts matter.
      const points=[[l[0],l[1]],[l[2],l[3]],[other.line[0],other.line[1]],[other.line[2],other.line[3]]];
      if(l[0]===l[2]&&other.line[1]===other.line[3])points.push([l[0],other.line[1]]);
      if(l[1]===l[3]&&other.line[0]===other.line[2])points.push([other.line[0],l[1]]);
      if(points.some(([x,y])=>on(x,y,l)&&on(x,y,other.line)&&Math.abs(y-axis)>eps))throw new Error('Bias branch touches an off-axis external wire');
    }
    for(const f of model.netflags||[])if(f.kind!=='sig'&&lines.some(l=>on(f.x,f.y,l))){
      if(![90,270].includes(f.rotation)||!byId.has(f.id))throw new Error('Bias reflection requires a proven side-entry rail flag');
      if(flagAxes.has(f.id)&&Math.abs(flagAxes.get(f.id)-axis)>eps)throw new Error('Bias flag has incompatible signal rows');
      flagAxes.set(f.id,axis);roots.add(f.id);
    }
    for(const r of records){
      if(r.head.type==='LINE'&&r.atom.lineGroup===root)
        edit.set(r.head.id,{...r.atom,startY:-2*axis-r.atom.startY,endY:-2*axis-r.atom.endY});
      if(r.head.type==='ATTR'&&r.atom.parentId===root&&Number.isFinite(r.atom.y)){
        if(r.atom.valueVisible===true&&Number(r.atom.rotation||0)!==0)throw new Error('Bias reflection requires horizontal wire labels');
        edit.set(r.head.id,{...r.atom,y:-2*axis-r.atom.y});
      }
    }
  }
  for(const [id,axis] of flagAxes){
    const f=model.netflags.find(f=>f.id===id);
    const plan=translateSourceCells(records,[{id,roots:[id],dx:0,dy:2*(axis-f.y)}]);
    for(const [key,atom] of plan.edit)edit.set(key,atom);
  }
  // Keep a reflected named branch only as long as its measured text requires.
  // The outer text edge remains the free endpoint, and no served terminal may
  // be shortened away with it. This avoids carrying a long label branch across
  // the annotations of the adjacent series element.
  for(const r of records)if(r.head.type==='ATTR'&&r.atom.key==='NET'&&r.atom.valueVisible===true&&wireAxes.has(r.atom.parentId)){
    const label=(model.netflags||[]).find(f=>f.kind==='sig'&&f.wireId===r.atom.parentId&&Math.abs(f.x-r.atom.x)<eps&&Math.abs(f.y+r.atom.y)<eps);
    const ends=records.filter(l=>l.head.type==='LINE'&&l.atom.lineGroup===r.atom.parentId&&
      (Math.abs(l.atom.startX-r.atom.x)<eps&&Math.abs(l.atom.startY-r.atom.y)<eps||Math.abs(l.atom.endX-r.atom.x)<eps&&Math.abs(l.atom.endY-r.atom.y)<eps));
    if(!label?.bbox||ends.length!==1)throw new Error('Bias named branch lacks complete free-end geometry');
    const line=ends[0],start=Math.abs(line.atom.startX-r.atom.x)<eps&&Math.abs(line.atom.startY-r.atom.y)<eps;
    if(line.atom.startY!==line.atom.endY)throw new Error('Bias named branch must be horizontal');
    const otherX=start?line.atom.endX:line.atom.startX;
    const length=Math.ceil((label.bbox.maxX-label.bbox.minX)/5)*5;
    if(Math.abs(otherX-r.atom.x)<=length)continue;
    const x=otherX+Math.sign(r.atom.x-otherX)*length;
    if((model.components||[]).some(c=>(c.pins||[]).some(p=>on(p.x,p.y,[r.atom.x,-r.atom.y,x,-r.atom.y]))))
      throw new Error('Bias label shortening would remove a served terminal');
    edit.set(line.head.id,{...(edit.get(line.head.id)||line.atom),[start?'startX':'endX']:x});
    edit.set(r.head.id,{...(edit.get(r.head.id)||r.atom),x});
  }
  // A local branch reversal changes the occupied module envelope. Preserve its
  // previously declared reading row using one measured rigid translation, not
  // another guessed coordinate or a second live repair.
  const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
  const plan={edit,drop:new Set(),add:[]};
  const compiled=compileSourcePlan(baselineSource,plan,{pinOwners,componentTypes});
  const predicted=predictSourceCandidate(compiled.source,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes}).model;
  const measured=buildRegionEvidence(predicted,moduleRegions).find(m=>m.id===cell.module);
  if(measured?.readingRow){
    const row=measured.readingRow,b=measured.readingBox??measured.contentBox,suffix=row.axis.toUpperCase();
    const actual=row.align==='center'?(b['min'+suffix]+b['max'+suffix])/2:b[row.align+suffix];
    const shift=Math.round((row.at-actual)/5)*5;
    if(!Number.isFinite(shift))throw new Error('Bias module reading row is invalid');
    if(shift){
      const moduleRoots=sourceRegionRoots(records,model,measured.members);
      const current=records.map(r=>({...r,atom:edit.get(r.head.id)||r.atom}));
      const translated=translateSourceCells(current,[{id:measured.id,roots:moduleRoots,dx:row.axis==='x'?shift:0,dy:row.axis==='y'?shift:0}]);
      for(const [id,atom] of translated.edit)edit.set(id,atom);
      for(const root of moduleRoots)roots.add(root);
    }
  }
  const validate=source=>{
    const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
    const missing=[...edit].filter(([id,atom])=>Object.entries(atom).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
    return {pass:!missing.length,missing,verifiedEdits:edit.size};
  };
  return {...plan,roots:[...roots],stage:{name:cellId,roots:[...roots]},findings,validate,note:'Reverse complete local bias branches while preserving all external terminals'};
}
