import {checkAdjacency,checkCellSpacing,classOfNet} from './token_conformance.mjs';
import {tokenById} from './design_tokens.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {inverseBBox,placeBBox} from './eda_transform.mjs';
import {attachedFlagNamePlacement} from './flag_typography.mjs';
import {translateSourceCells,stackSourcePartAnnotations,sourceRegionRoots} from './source_layout_ops.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {buildRegionEvidence} from './region_evidence.mjs';
import {parseSource} from '../assert_source.mjs';
import {enrichNetLabels} from './source_labels.mjs';
const eps=1e-6,up=n=>Math.ceil((n-eps)/5)*5,root=w=>String(w.id||'').replace(/#\d+$/,'');
const on=(p,l)=>Math.abs(l[0]-l[2])<eps?Math.abs(p.x-l[0])<eps&&p.y>=Math.min(l[1],l[3])-eps&&p.y<=Math.max(l[1],l[3])+eps:
 Math.abs(l[1]-l[3])<eps&&Math.abs(p.y-l[1])<eps&&p.x>=Math.min(l[0],l[2])-eps&&p.x<=Math.max(l[0],l[2])+eps;
const one=(xs,msg)=>{if(xs.length!==1)throw new Error(msg);return xs[0];};

// One owner, one local decoupling branch, one real supply flag and one real
// return. Rebuild the complete shared owner supply bank, never an isolated
// capacitor coordinate. Callers can reserve space by rigidly moving complete
// declared support cells before this operation; the full compiler checks it.
export function planVerticalDecoupling(records,{model,nets,cellId,cellRegions=[],moduleRegions=[],pinOwners={},componentTypes={},reflow=false,compact=false}={}){
 model=enrichNetLabels({...model,netflags:(model.netflags||[]).filter(f=>f.kind!=='sig')},
  records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n'));
 const cell=cellRegions.find(c=>c.id===cellId);
 let findings=checkAdjacency(model,{nets,requireEvidence:true}).deviations.filter(d=>['supply-shunt-horizontal','supply-shunt-wrong-side'].includes(d.kind)&&cell?.members.includes(d.designator));
 let minimumReturnY=null;
 if(reflow||compact){
  const measured=buildRegionEvidence(model,cellRegions),current=measured.find(c=>c.id===cellId);
  const flows=(current?.flowTo||[]).filter(f=>f.axis==='y'&&f.direction==='decreasing');
  const defects=checkCellSpacing(model,{cellRegions:measured}).deviations;
  if(reflow){
   if(flows.length!==1||!defects.some(d=>d.kind==='cell-flow-reversed'&&d.cell===cellId||
     d.kind==='cell-gap'&&[d.a,d.b].includes(cellId)&&[d.a,d.b].includes(flows[0].cell)))
    throw Error('Decoupling reflow needs a measured support-cell spacing violation');
   const peer=one(measured.filter(c=>c.id===flows[0].cell),'Decoupling reflow peer is ambiguous');
   minimumReturnY=peer.contentBox.maxY+tokenById('T-CELL-SPACING').value.minGap;
  }
  if(compact&&!defects.some(d=>d.kind==='cell-overlap'&&[d.a,d.b].includes(cellId)))throw Error('Compact decoupling needs a measured overlapping cell');
  findings=model.components.filter(c=>/^C\d/i.test(c.designator||'')&&cell.members.includes(c.designator)&&c.pins?.length===2)
   .flatMap(c=>{const ground=c.pins.filter(p=>classOfNet(nets[c.designator]?.[p.num]||'')==='ground'),power=c.pins.filter(p=>classOfNet(nets[c.designator]?.[p.num]||'')==='power');
    return ground.length===1&&power.length===1?[{designator:c.designator,groundPin:String(ground[0].num),powerPin:String(power[0].num)}]:[];});
 }
 if(!findings.length)throw new Error('Vertical decoupling requires measured horizontal shunts');
 const byId=new Map(records.map(r=>[r.head.id,r])),edit=new Map(),drop=new Set(),add=[],roots=new Set(),occupied=new Set(byId.keys()),sideByDesignator={};
 let seq=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
 const rootsAt=p=>[...new Set(model.wires.filter(w=>on(p,w.line)).map(root))];
 const path=(wire,points)=>{
  const donor=one(records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===wire).slice(0,1),'Decoupling source wire is missing').atom;
  for(let i=0;i+1<points.length;i++){
   const a=points[i],b=points[i+1];if(a[0]===b[0]&&a[1]===b[1])continue;
   if(a[0]!==b[0]&&a[1]!==b[1])throw new Error('Decoupling attempted a diagonal');
   let id;do{id=`dc${(seq++).toString(16).padStart(14,'0')}`;}while(occupied.has(id));occupied.add(id);
   add.push({head:{type:'LINE',id,ticket:ticket++},atom:{...donor,startX:a[0],startY:-a[1],endX:b[0],endY:-b[1]}});
  }
 };
 const move=(c,x,y,rotation)=>{
  for(const [id,a] of translateSourceCells(records,[{id:c.id,roots:[c.id],dx:x-c.x,dy:y-c.y}],{grid:0}).edit)edit.set(id,a);
  edit.set(c.id,{...byId.get(c.id).atom,x,y:-y,rotation});roots.add(c.id);
 };
 for(const d of findings){
  const c=model.components.find(c=>c.designator===d.designator),gp=c.pins.find(p=>String(p.num)===d.groundPin),pp=c.pins.find(p=>String(p.num)===d.powerPin);
  const sr=one(rootsAt(pp),'Decoupling supply root is ambiguous'),gr=one(rootsAt(gp),'Decoupling return root is ambiguous');
  const attached=(wire)=>model.components.filter(q=>q!==c&&q.pins.some(p=>model.wires.some(w=>root(w)===wire&&on(p,w.line))));
  const owner=one(attached(sr),'Decoupling needs one physical owner');
  if(!cell.members.includes(owner.designator)||attached(gr).length)throw new Error('Decoupling root serves another cell or component');
  const ps=owner.pins.filter(p=>nets[owner.designator]?.[p.num]===nets[c.designator]?.[pp.num]&&model.wires.some(w=>root(w)===sr&&on(p,w.line)));
  if(!ps.length||ps.some(p=>p.rot!==ps[0].rot||Math.abs(p.x-ps[0].x)>eps)||![0,180].includes(ps[0].rot))
   throw new Error('Decoupling requires one same-side owner supply bank');
  const sf=one(model.netflags.filter(f=>f.kind!=='sig'&&model.wires.some(w=>root(w)===sr&&on(f,w.line))),'Decoupling needs one bound supply flag');
  const gf=one(model.netflags.filter(f=>f.kind!=='sig'&&model.wires.some(w=>root(w)===gr&&on(f,w.line))),'Decoupling needs one bound return flag');
  const pose=one([0,90,180,270].map(rotation=>({rotation,g:placeGeom(localGeom(c),0,0,rotation,!!c.mirror)})).filter(p=>
   p.g.pins.find(p=>String(p.num)===d.powerPin).rot===90&&p.g.pins.find(p=>String(p.num)===d.groundPin).rot===270),
   'Decoupling has no unique numbered vertical pose');
  const left=ps[0].rot===180,powerOffset=pose.g.pins.find(p=>String(p.num)===d.powerPin).y,groundOffset=pose.g.pins.find(p=>String(p.num)===d.groundPin).y;
  // Right-side named signal endpoints occupy a real text/escape corridor.
  // Reserve that entire envelope before choosing the supply column.
  const localLabels=model.netflags.filter(f=>f.kind==='sig'&&f.bbox&&f.x>ps[0].x&&
   Math.abs(f.y-ps[0].y)<=40&&model.wires.some(w=>root(w)===f.wireId&&owner.pins.some(p=>on(p,w.line))));
  const labelEdge=Math.max(ps[0].x,...localLabels.map(f=>f.bbox.maxX));
  const x=left?up(owner.bbox.minX+45):up(Math.max(c.x,ps[0].x+40,labelEdge+40));
  let y=left?up(owner.bbox.maxY+25+20-groundOffset):up(Math.max(...ps.map(p=>p.y))-10-powerOffset);
  if(minimumReturnY!==null){
   const glyph=placeBBox(inverseBBox(gf.bbox,gf.x,gf.y,gf.rotation,!!gf.mirror),0,0,0,!!gf.mirror);
   y=Math.max(y,up(minimumReturnY-groundOffset+20-glyph.minY));
  }
  if(compact){
   if(!left)throw Error('Compact upper decoupling requires a left-side owner supply bank');
   const glyph=placeBBox(inverseBBox(gf.bbox,gf.x,gf.y,gf.rotation,!!gf.mirror),0,0,0,!!gf.mirror);
   const returnAt=up(owner.bbox.maxY+tokenById('T-GRID').value.grid-glyph.minY);
   y=returnAt+tokenById('T-GRID').value.grid-groundOffset;
  }
  const py=y+powerOffset,gy=y+groundOffset,railY=py+10,returnY=gy-(compact?tokenById('T-GRID').value.grid:20);
  const powerGlyph=placeBBox(inverseBBox(sf.bbox,sf.x,sf.y,sf.rotation,!!sf.mirror),0,0,0,!!sf.mirror);
  const flagY=compact?Math.max(railY+tokenById('T-GRID').value.grid,py+up(tokenById('T-GRID').value.grid-powerGlyph.minY)):railY+15;
  const crossingFanout=!left&&localLabels.some(f=>f.y>Math.min(...ps.map(p=>p.y))&&f.y<railY);
  const escapeX=left?ps[0].x-10:crossingFanout?up(labelEdge+10):ps[0].x+15;
  move(c,x,y,pose.rotation);sideByDesignator[c.designator]='right';
  for(const r of records)if(r.head.type==='LINE'&&[sr,gr].includes(r.atom.lineGroup))drop.add(r.head.id);
  const ys=[...new Set([...ps.map(p=>p.y),railY])].sort((a,b)=>a-b);
  for(let i=0;i+1<ys.length;i++)path(sr,[[escapeX,ys[i]],[escapeX,ys[i+1]]]);
  for(const p of ps)path(sr,[[p.x,p.y],[escapeX,p.y]]);
  path(sr,[[escapeX,railY],[x,railY]]);path(sr,[[x,py],[x,railY],[x,flagY]]);
  path(gr,[[x,gy],[x,returnY]]);
  for(const [f,fy] of [[sf,flagY],[gf,returnY]]){
   move(f,x,fy,0);
   const bbox=placeBBox(inverseBBox(f.bbox,f.x,f.y,f.rotation,!!f.mirror),x,fy,0,!!f.mirror);
   for(const r of records)if(r.head.type==='ATTR'&&r.atom.parentId===f.id&&r.atom.key==='Global Net Name'&&r.atom.valueVisible===true)
    edit.set(r.head.id,{...r.atom,...attachedFlagNamePlacement({...f,x,y:fy,rotation:0,bbox},5)});
  }
  roots.add(sr);roots.add(gr);roots.add(owner.id);
 }
 const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n'),plan={edit,drop,add};
 const predict=()=>predictSourceCandidate(compileSourcePlan(baselineSource,plan,{pinOwners,componentTypes}).source,
  {baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes}).model;
 stackSourcePartAnnotations(records,edit,predict(),findings.map(d=>d.designator),{sideByDesignator});
 const module=buildRegionEvidence(predict(),moduleRegions).find(m=>m.id===cell.module),row=module?.readingRow;
 if(row){
  const suffix=row.axis.toUpperCase(),b=module.readingBox??module.contentBox,actual=row.align==='center'?(b['min'+suffix]+b['max'+suffix])/2:b[row.align+suffix],shift=Math.round((row.at-actual)/5)*5;
  if(shift){
   const source=compileSourcePlan(baselineSource,plan,{pinOwners,componentTypes}).source,current=parseSource(source),modelAfter=predict();
   const moduleRoots=sourceRegionRoots(current,modelAfter,module.members);
   for(const [id,a] of translateSourceCells(current,[{id:module.id,roots:moduleRoots,dx:row.axis==='x'?shift:0,dy:row.axis==='y'?shift:0}]).edit){
    const r=add.find(r=>r.head.id===id);if(r)r.atom=a;else edit.set(id,a);
   }
   for(const id of moduleRoots)roots.add(id);
  }
 }
 const validate=source=>{
  const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
  const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
  return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing,verifiedEdits:edit.size+add.length};
 };
 return {...plan,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,findings,note:'Build complete vertical decoupling branches and coherent owner supply banks'};
}
