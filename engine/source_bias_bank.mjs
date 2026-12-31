import { checkAdjacency } from './token_conformance.mjs';
import { localGeom, placeGeom } from './local_geom.mjs';
import { inverseBBox, placeBBox } from './eda_transform.mjs';
import { attachedFlagNamePlacement } from './flag_typography.mjs';
import { translateSourceCells, stackSourcePartAnnotations, sourceRegionRoots } from './source_layout_ops.mjs';
import { compileSourcePlan } from './source_transaction.mjs';
import { predictSourceCandidate } from './source_candidate_twin.mjs';
import { buildRegionEvidence } from './region_evidence.mjs';
import { parseSource } from '../assert_source.mjs';

const eps=1e-6, up=n=>Math.ceil((n-eps)/5)*5, root=w=>String(w.id||'').replace(/#\d+$/,'');
const on=(p,l)=>l[0]===l[2]?Math.abs(p.x-l[0])<eps&&p.y>=Math.min(l[1],l[3])-eps&&p.y<=Math.max(l[1],l[3])+eps:
  l[1]===l[3]&&Math.abs(p.y-l[1])<eps&&p.x>=Math.min(l[0],l[2])-eps&&p.x<=Math.max(l[0],l[2])+eps;
const one=(xs,message)=>{if(xs.length!==1)throw new Error(message);return xs[0];};

// Compile a complete bank of proven bias resistors into vertical branches.
// The served symbol and named free endpoint stay fixed. Only an exclusive
// one-resistor rail is reconstructed; a shared bus needs its own typed cell.
export function planVerticalBiasBank(records,{model,nets,cellId,cellRegions=[],moduleRegions=[],pinOwners={},componentTypes={}}={}) {
  const cell=cellRegions.find(c=>c.id===cellId);
  if(!cell?.members?.length||!model||!nets)throw new Error('Bias bank requires measured cell geometry and authoritative nets');
  const findings=checkAdjacency(model,{nets,requireEvidence:true}).deviations.filter(d=>d.kind==='pull-bias-horizontal'&&cell.members.includes(d.designator));
  if(!findings.length)throw new Error('Bias bank has no proven horizontal bias branches');
  const byId=new Map(records.map(r=>[r.head.id,r])),edit=new Map(),drop=new Set(),add=[],roots=new Set(),occupied=new Set(byId.keys());
  let seq=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
  const sideByDesignator={};
  const rootsAt=p=>[...new Set(model.wires.filter(w=>on(p,w.line)).map(root))];
  const path=(wire,points)=>{
    const donor=records.find(r=>r.head.type==='LINE'&&r.atom.lineGroup===wire)?.atom;
    if(!donor)throw new Error(`Bias bank lacks source wire ${wire}`);
    for(let i=0;i+1<points.length;i++){
      const a=points[i],b=points[i+1];if(a[0]===b[0]&&a[1]===b[1])continue;
      if(a[0]!==b[0]&&a[1]!==b[1])throw new Error('Bias bank attempted a diagonal');
      let id;do{id=`ba${(seq++).toString(16).padStart(14,'0')}`;}while(occupied.has(id));occupied.add(id);
      add.push({head:{type:'LINE',id,ticket:ticket++},atom:{...donor,lineGroup:wire,startX:a[0],startY:-a[1],endX:b[0],endY:-b[1]}});
    }
  };
  for(const d of findings){
    const c=model.components.find(c=>c.designator===d.designator),signal=c.pins.find(p=>String(p.num)===d.signalPin),rail=c.pins.find(p=>String(p.num)===d.railPin);
    const signalRoot=one(rootsAt(signal),'Bias signal root is ambiguous'),railRoot=one(rootsAt(rail),'Bias rail root is ambiguous');
    if(signalRoot===railRoot)throw new Error('Bias numbered terminals are shorted');
    const owner=one(model.components.filter(q=>q!==c&&q.pins.some(p=>model.wires.some(w=>root(w)===signalRoot&&on(p,w.line)))),
      'Bias bank requires one physical served owner');
    if(!cell.members.includes(owner.designator))throw new Error('Bias bank crosses a functional cell');
    const served=one(owner.pins.filter(p=>nets[owner.designator]?.[p.num]===d.net&&model.wires.some(w=>root(w)===signalRoot&&on(p,w.line))),
      'Bias bank requires one served terminal');
    if(![0,180].includes(served.rot))throw new Error('Bias bank requires a horizontal outward served pin');
    if(model.components.some(q=>q!==c&&q.pins.some(p=>model.wires.some(w=>root(w)===railRoot&&on(p,w.line)))))
      throw new Error('Bias bank cannot reconstruct a shared rail');
    const flag=one(model.netflags.filter(f=>f.kind!=='sig'&&model.wires.some(w=>root(w)===railRoot&&on(f,w.line))),
      'Bias bank requires one real rail flag');
    const label=one(model.netflags.filter(f=>f.kind==='sig'&&f.wireId===signalRoot),'Bias bank requires one named signal free endpoint');
    if(Math.abs(label.y-served.y)>eps)throw new Error('Bias bank label must occupy the served signal row');
    const sign=served.rot===0?1:-1,vertical=d.railClass==='power'?1:-1;
    sideByDesignator[c.designator]=sign>0?'right':'left';
    const pose=one([0,90,180,270].map(rotation=>({rotation,g:placeGeom(localGeom(c),0,0,rotation,!!c.mirror)})).filter(p=>{
      const s=p.g.pins.find(q=>String(q.num)===d.signalPin),r=p.g.pins.find(q=>String(q.num)===d.railPin);
      return Math.abs(s.x-r.x)<eps&&Math.sign(r.y-s.y)===vertical;
    }),'Bias bank has no unique numbered-pin pose');
    const s0=pose.g.pins.find(q=>String(q.num)===d.signalPin),r0=pose.g.pins.find(q=>String(q.num)===d.railPin);
    const x=served.x+sign*20,sy=vertical>0?up(owner.bbox.maxY+10):-up(-owner.bbox.minY+10),y=sy-s0.y;
    const placed=placeGeom(localGeom(c),x,y,pose.rotation,!!c.mirror),railY=y+r0.y,flagY=railY+vertical*20;
    if(Math.sign(label.x-x)!==sign)throw new Error('Bias bank lacks an outward label corridor');
    for(const [id,a] of translateSourceCells(records,[{id:c.id,roots:[c.id],dx:x-c.x,dy:y-c.y}],{grid:0}).edit)edit.set(id,a);
    edit.set(c.id,{...byId.get(c.id).atom,x,y:-y,rotation:pose.rotation});
    const flagPose=0;
    const flagBox=placeBBox(inverseBBox(flag.bbox,flag.x,flag.y,flag.rotation,!!flag.mirror),x,flagY,flagPose,!!flag.mirror);
    const nextFlag={...flag,x,y:flagY,rotation:flagPose,bbox:flagBox};
    for(const [id,a] of translateSourceCells(records,[{id:flag.id,roots:[flag.id],dx:x-flag.x,dy:flagY-flag.y}],{grid:0}).edit)edit.set(id,a);
    edit.set(flag.id,{...byId.get(flag.id).atom,x,y:-flagY,rotation:flagPose});
    for(const r of records)if(r.head.type==='ATTR'&&r.atom.parentId===flag.id&&r.atom.key==='Global Net Name'&&r.atom.valueVisible===true)
      edit.set(r.head.id,{...r.atom,...attachedFlagNamePlacement(nextFlag,5)});
    for(const r of records)if(r.head.type==='LINE'&&[signalRoot,railRoot].includes(r.atom.lineGroup))drop.add(r.head.id);
    path(signalRoot,[[served.x,served.y],[x,served.y],[label.x,label.y]]);
    path(signalRoot,[[x,served.y],[x,sy]]);
    path(railRoot,[[x,railY],[x,flagY]]);
    for(const id of [c.id,signalRoot,railRoot,flag.id])roots.add(id);
  }
  const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n'),plan={edit,drop,add};
  const predict=()=>predictSourceCandidate(compileSourcePlan(baselineSource,plan,{pinOwners,componentTypes}).source,
    {baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes}).model;
  stackSourcePartAnnotations(records,edit,predict(),findings.map(d=>d.designator),{sideByDesignator});
  const region=buildRegionEvidence(predict(),moduleRegions).find(m=>m.id===cell.module),row=region?.readingRow;
  if(row){
    const suffix=row.axis.toUpperCase(),b=region.readingBox??region.contentBox,actual=row.align==='center'?(b['min'+suffix]+b['max'+suffix])/2:b[row.align+suffix];
    const shift=Math.round((row.at-actual)/5)*5;
    if(shift){
      const moduleRoots=sourceRegionRoots(records,model,region.members);
      const current=[...records.filter(r=>!drop.has(r.head.id)).map(r=>({...r,atom:edit.get(r.head.id)||r.atom})),...add];
      const moved=translateSourceCells(current,[{id:region.id,roots:moduleRoots,dx:row.axis==='x'?shift:0,dy:row.axis==='y'?shift:0}]);
      for(const [id,a] of moved.edit){const r=add.find(r=>r.head.id===id);if(r)r.atom=a;else edit.set(id,a);}
      for(const id of moduleRoots)roots.add(id);
    }
  }
  const validate=source=>{
    const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
    const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
    return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing,verifiedEdits:edit.size+add.length};
  };
  return {...plan,roots:[...roots],stage:{name:cellId,roots:[...roots]},findings,validate,note:'Construct complete vertical bias branches from numbered terminals and measured owner corridors'};
}
