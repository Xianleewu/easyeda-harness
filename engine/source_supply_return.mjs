import {checkAdjacency,classOfNet} from './token_conformance.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {translateSourceCells,placeSourceAttributes} from './source_layout_ops.mjs';
import {attachedFlagNamePlacement} from './flag_typography.mjs';
import {parseSource} from '../assert_source.mjs';
import {planDecouplingReturn} from './source_decoupling_return.mjs';
import {planLocalSignalNames} from './source_local_names.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {pinShaftWireFindings} from './pin_geometry.mjs';
import {planClampEscape} from './source_clamp_escape.mjs';
import {normalizeParallelAnnotationPlan} from './source_parallel_annotations.mjs';
import {normalizeSupportBridgePlan} from './source_support_bridge_compact.mjs';

const eps=1e-6,up=n=>Math.ceil((n-eps)/5)*5,down=n=>Math.floor((n+eps)/5)*5;
const root=w=>String(w.id||'').replace(/#\d+$/,'');
const on=(p,l)=>Math.abs(l[0]-l[2])<eps?Math.abs(p.x-l[0])<eps&&p.y>=Math.min(l[1],l[3])-eps&&p.y<=Math.max(l[1],l[3])+eps:
  Math.abs(l[1]-l[3])<eps&&Math.abs(p.y-l[1])<eps&&p.x>=Math.min(l[0],l[2])-eps&&p.x<=Math.max(l[0],l[2])+eps;
const one=(xs,message)=>{if(xs.length!==1)throw new Error(message);return xs[0];};

// A proven device/series-inductor/clamp support cell. Lift the switching rail
// above the device fanout, place shunts and the clamp below that rail, and put
// their common return above the untouched input fanout. All roles come from
// numbered nets and physical source roots; no device/net identities are fixed.
export function planSupplyReturn(records,options={}){
  const {model,nets,cellId,cellRegions=[]}=options;
  const cell=cellRegions.find(c=>c.id===cellId);
  if(!cell?.members?.length||!nets)throw new Error('Supply return needs a complete functional cell and nets');
  const defects=checkAdjacency(model,{nets}).deviations.filter(d=>d.kind==='supply-shunt-wrong-side'&&cell.members.includes(d.designator));
  if(!defects.length)throw new Error('Supply return has no measured inverted shunts');
  const parts=model.components.filter(c=>cell.members.includes(c.designator));
  if(!parts.some(c=>/^L\d/i.test(c.designator)))return planDecouplingReturn(records,options,defects);
  const net=(c,p)=>nets[c.designator]?.[p.num],ends=(c,kind)=>c.pins.filter(p=>classOfNet(net(c,p)||'')===kind);
  const caps=defects.map(d=>parts.find(c=>c.designator===d.designator));
  const supply=net(caps[0],ends(caps[0],'power')[0]),ground=net(caps[0],ends(caps[0],'ground')[0]);
  if(caps.some(c=>net(c,ends(c,'power')[0])!==supply||net(c,ends(c,'ground')[0])!==ground))throw new Error('Supply return needs one output domain');
  const series=one(parts.filter(c=>/^L\d/i.test(c.designator)&&c.pins.length===2&&c.pins.some(p=>net(c,p)===supply)&&ends(c,'sig').length===1),'Supply return needs one series element');
  const switchPin=ends(series,'sig')[0],switchNet=net(series,switchPin),loadPin=series.pins.find(p=>p!==switchPin);
  const owner=one(parts.filter(c=>c.pins.length>=3&&c.pins.filter(p=>net(c,p)===switchNet).length===1),'Supply return needs one served device');
  const served=owner.pins.find(p=>net(owner,p)===switchNet);
  const clamp=one(parts.filter(c=>/^D\d/i.test(c.designator)&&c.pins.length===2&&c.pins.some(p=>net(c,p)===switchNet)&&c.pins.some(p=>net(c,p)===ground)),'Supply return needs one local clamp');
  const boot=one(parts.filter(c=>/^C\d/i.test(c.designator)&&c.pins.length===2&&c.pins.some(p=>net(c,p)===switchNet)&&ends(c,'sig').length===2),'Supply return needs one two-signal bridge');
  const bootSwitch=boot.pins.find(p=>net(boot,p)===switchNet),bootOther=boot.pins.find(p=>p!==bootSwitch),bootNet=net(boot,bootOther);
  const servedBoot=one(owner.pins.filter(p=>net(owner,p)===bootNet),'Supply return needs one bridge owner terminal');
  if(served.rot!==0||servedBoot.rot!==180||Math.abs(served.y-servedBoot.y)>eps||switchPin.rot!==180||loadPin.rot!==0||bootSwitch.rot!==0||bootOther.rot!==180)
    throw new Error('Supply return pattern requires opposing horizontal support terminals');
  const byId=new Map(records.map(r=>[r.head.id,r])),edit=new Map(),drop=new Set(),add=[],roots=new Set([owner.id]);
  const rootsAt=p=>[...new Set(model.wires.filter(w=>on(p,w.line)).map(root))];
  const atRoot=p=>one(rootsAt(p),'Supply return has ambiguous physical roots');
  const swRoot=atRoot(served),bootRoot=atRoot(servedBoot),outRoot=atRoot(loadPin);
  const groundRoots=[...new Set(caps.map(c=>atRoot(ends(c,'ground')[0])))],returnRoot=atRoot(clamp.pins.find(p=>net(clamp,p)===ground));
  if(!groundRoots.includes(returnRoot)||new Set([swRoot,bootRoot,outRoot,...groundRoots]).size!==3+groundRoots.length)throw new Error('Supply return roots are not distinct');
  const owned=new Map([[swRoot,new Set([owner.designator,series.designator,clamp.designator,boot.designator])],
    [bootRoot,new Set([owner.designator,boot.designator])],[outRoot,new Set([series.designator,...caps.map(c=>c.designator)])],
    ...groundRoots.map(r=>[r,new Set([...caps.map(c=>c.designator),clamp.designator])])]);
  for(const [r,allowed] of owned){
    if(model.components.some(c=>!allowed.has(c.designator)&&c.pins.some(p=>model.wires.some(w=>root(w)===r&&on(p,w.line)))))
      throw new Error('Supply return has a shared external corridor');
    roots.add(r);for(const rec of records)if(rec.head.type==='LINE'&&rec.atom.lineGroup===r)drop.add(rec.head.id);
  }
  const flagsFor=r=>model.netflags.filter(f=>f.kind!=='sig'&&model.wires.some(w=>root(w)===r&&on(f,w.line)));
  const groundFlags=groundRoots.map(r=>one(flagsFor(r),'Supply return needs one bound flag per original return'));
  const powerFlag=one(flagsFor(outRoot),'Supply return needs one bound output supply');
  if(groundFlags.some(f=>f.net!==ground)||powerFlag.net!==supply)throw new Error('Supply return flag identity disagrees with nets');
  const keepGround=groundFlags[groundRoots.indexOf(returnRoot)];
  for(const r of groundRoots)if(r!==returnRoot)drop.add(r);
  for(const f of groundFlags)if(f!==keepGround){drop.add(f.id);roots.add(f.id);}
  const donor=records.find(r=>r.head.type==='LINE'&&r.atom.lineGroup===swRoot)?.atom;
  if(!donor)throw new Error('Supply return has no line source');
  let ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1,sequence=1;const occupied=new Set(byId.keys());
  const path=(wire,points)=>{for(let i=0;i+1<points.length;i++){
    const a=points[i],b=points[i+1];if(a[0]===b[0]&&a[1]===b[1])continue;
    if(a[0]!==b[0]&&a[1]!==b[1])throw new Error('Supply return attempted a diagonal');
    let id;do{id=`cf${(sequence++).toString(16).padStart(14,'0')}`;}while(occupied.has(id));occupied.add(id);
    add.push({head:{type:'LINE',id,ticket:ticket++},atom:{...donor,lineGroup:wire,startX:a[0],startY:-a[1],endX:b[0],endY:-b[1]}});
  }};
  const move=(c,x,y,rotation)=>{
    for(const [id,a] of translateSourceCells(records,[{id:c.id,roots:[c.id],dx:x-c.x,dy:y-c.y}],{grid:0}).edit)edit.set(id,a);
    edit.set(c.id,{...byId.get(c.id).atom,x,y:-y,rotation});roots.add(c.id);
    return placeGeom(localGeom(c),x,y,rotation,!!c.mirror);
  };
  const pose=(c,predicate)=>one([0,90,180,270].map(rotation=>({rotation,g:placeGeom(localGeom(c),0,0,rotation,!!c.mirror)})).filter(p=>predicate(p.g)),'Supply return has no unique numbered pose');
  const clampSignal=clamp.pins.find(p=>net(clamp,p)===switchNet),clampGround=clamp.pins.find(p=>net(clamp,p)===ground);
  const diodePose=pose(clamp,g=>g.pins.find(p=>p.num===clampSignal.num).rot===90&&g.pins.find(p=>p.num===clampGround.num).rot===270);
  const fanout=Math.max(...owner.pins.filter(p=>p.rot===0&&p!==served).map(p=>p.y));
  if(!Number.isFinite(fanout)||fanout>=served.y)throw new Error('Supply return has no lower input fanout');
  const returnY=up(fanout+5),diodeY=up(returnY+15-diodePose.g.pins.find(p=>p.num===clampGround.num).y);
  const railY=up(diodeY+diodePose.g.pins.find(p=>p.num===clampSignal.num).y+20),spineX=served.x+5;
  const diodeX=served.x-10,diode=move(clamp,diodeX,diodeY,diodePose.rotation);
  const bridgeY=railY+50,inductor=move(series,series.x,railY,series.rotation),bridge=move(boot,boot.x,bridgeY,boot.rotation);
  const output=[];
  for(const c of caps){
    const pp=ends(c,'power')[0],gp=ends(c,'ground')[0],cp=pose(c,g=>g.pins.find(p=>p.num===pp.num).rot===90&&g.pins.find(p=>p.num===gp.num).rot===270);
    const y=down(railY-20-cp.g.pins.find(p=>p.num===pp.num).y),g=move(c,c.x,y,cp.rotation);
    output.push({c,g,power:g.pins.find(p=>p.num===pp.num),ground:g.pins.find(p=>p.num===gp.num)});
  }
  if(output.some(p=>p.ground.y<=returnY)||Math.min(...output.map(p=>p.c.x))<=loadPin.x)throw new Error('Supply return lacks an ordered output bank');
  const bp=bridge.pins.find(p=>p.num===bootSwitch.num),bq=bridge.pins.find(p=>p.num===bootOther.num),
    dk=diode.pins.find(p=>p.num===clampSignal.num),da=diode.pins.find(p=>p.num===clampGround.num);
  const label=one(records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===swRoot&&r.atom.key==='NET'&&r.atom.valueVisible===true),'Supply return needs one real switch name');
  if(label.atom.x>=spineX||label.atom.value!==switchNet)throw new Error('Supply return switch name lacks an outer column');
  const labelY=served.y+10,labelX=down(Math.min(...output.map(p=>p.c.x))-5),branchY=railY-10;
  path(swRoot,[[served.x,served.y],[spineX,served.y],[spineX,labelY],[spineX,branchY],[spineX,railY],[spineX,bridgeY]]);
  path(swRoot,[[inductor.pins.find(p=>p.num===switchPin.num).x,railY],[spineX,railY]]);
  path(swRoot,[[bp.x,bp.y],[spineX,bp.y]]);
  path(swRoot,[[dk.x,dk.y],[dk.x,branchY],[spineX,branchY]]);
  path(swRoot,[[labelX,labelY],[spineX,labelY]]);
  edit.set(label.head.id,{...label.atom,x:labelX,y:-labelY,align:'RIGHT_BOTTOM'});
  const bootLabels=one(records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===bootRoot&&r.atom.key==='NET'&&r.atom.valueVisible===true),'Supply return needs one real bridge name');
  const bootColumn=servedBoot.x-10;
  path(bootRoot,[[servedBoot.x,servedBoot.y],[bootColumn,servedBoot.y],[bootColumn,labelY],[bootColumn,bq.y],[bq.x,bq.y]]);
  path(bootRoot,[[bootLabels.atom.x,labelY],[bootColumn,labelY]]);
  edit.set(bootLabels.head.id,{...bootLabels.atom,y:-labelY});
  const outputX=up(Math.max(...output.map(p=>p.c.x))+10);
  path(outRoot,[[inductor.pins.find(p=>p.num===loadPin.num).x,railY],...output.map(p=>[p.c.x,railY]).sort((a,b)=>a[0]-b[0]),[outputX,railY],[outputX,railY+30]]);
  for(const p of output)path(outRoot,[[p.power.x,p.power.y],[p.power.x,railY]]);
  path(returnRoot,[[da.x,da.y],[da.x,returnY],...output.map(p=>[p.ground.x,returnY]).sort((a,b)=>a[0]-b[0]),[outputX,returnY],[outputX,returnY-20]]);
  for(const p of output)path(returnRoot,[[p.ground.x,p.ground.y],[p.ground.x,returnY]]);
  move(keepGround,outputX,returnY-20,0);move(powerFlag,outputX,railY+30,0);
  const glyph=placeGeom(localGeom({...powerFlag,attrs:[],pins:[]}),outputX,railY+30,0,!!powerFlag.mirror).bbox;
  const name=one(records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===powerFlag.id&&r.atom.valueVisible===true),'Supply return needs one visible supply name');
  edit.set(name.head.id,{...name.atom,...attachedFlagNamePlacement({...powerFlag,x:outputX,y:railY+30,bbox:glyph},5)});
  const annotations=clamp.attrs.filter(a=>a.valueVisible&&a.bbox),ref=one(annotations.filter(a=>a.key==='Designator'),'Supply return needs visible clamp reference'),value=one(annotations.filter(a=>a.key!=='Designator'),'Supply return needs visible clamp model');
  const textX=down(diode.bbox.minX-5-Math.max(...annotations.map(a=>a.bbox.maxX-a.bbox.minX))),textY=down(diode.bbox.minY);
  placeSourceAttributes(records,edit,[{rootId:clamp.id,key:ref.key,x:textX,y:textY,align:'LEFT_BOTTOM'},
    {rootId:clamp.id,key:value.key,x:textX,y:textY+up(ref.bbox.maxY-ref.bbox.minY+2),align:'LEFT_BOTTOM'}]);
  // Construction must satisfy the same local naming rule as repair. Normalize
  // the complete staged graph before returning it to the candidate compiler.
  const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
  const stagedSource=compileSourcePlan(baselineSource,{edit,drop,add},{pinOwners:options.pinOwners,componentTypes:options.componentTypes}).source;
  const twin=predictSourceCandidate(stagedSource,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes:options.componentTypes});
  const stagedModel=enrichNetLabels(twin.model,stagedSource);
  if(checkAdjacency(stagedModel,{nets:twin.nets}).deviations.some(d=>d.kind==='local-support-name-tail')){
    const normal=planLocalSignalNames(parseSource(stagedSource),{...options,model:stagedModel,nets:twin.nets,cellId,cellRegions});
    const finalRecords=parseSource(compileSourcePlan(stagedSource,normal,{pinOwners:options.pinOwners,componentTypes:options.componentTypes}).source),finalById=new Map(finalRecords.map(r=>[r.head.id,r]));
    edit.clear();drop.clear();add.length=0;
    for(const r of records)if(r.head.id){const final=finalById.get(r.head.id);if(!final)drop.add(r.head.id);
      else if(JSON.stringify(final.atom)!==JSON.stringify(r.atom))edit.set(r.head.id,final.atom);}
    for(const r of finalRecords)if(r.head.id&&!byId.has(r.head.id))add.push(r);
    for(const id of normal.roots)roots.add(id);
  }
  const settledSource=compileSourcePlan(baselineSource,{edit,drop,add},{pinOwners:options.pinOwners,componentTypes:options.componentTypes}).source;
  const settledTwin=predictSourceCandidate(settledSource,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes:options.componentTypes});
  const settled=enrichNetLabels(settledTwin.model,settledSource);
  if(pinShaftWireFindings(settled).some(d=>cell.members.includes(d.component))){
    const escape=planClampEscape(parseSource(settledSource),{...options,model:settled,nets:settledTwin.nets,classify:classOfNet});
    const finalRecords=parseSource(compileSourcePlan(settledSource,escape,{pinOwners:options.pinOwners,componentTypes:options.componentTypes}).source),finalById=new Map(finalRecords.map(r=>[r.head.id,r]));
    edit.clear();drop.clear();add.length=0;
    for(const r of records)if(r.head.id){const final=finalById.get(r.head.id);if(!final)drop.add(r.head.id);else if(JSON.stringify(final.atom)!==JSON.stringify(r.atom))edit.set(r.head.id,final.atom);}
    for(const r of finalRecords)if(r.head.id&&!byId.has(r.head.id))add.push(r);
    for(const id of escape.roots)roots.add(id);
  }
  const normalized=normalizeParallelAnnotationPlan(records,{edit,drop,add,roots:[...roots]},
    {...options,classify:classOfNet});
  for(const id of normalized.roots)roots.add(id);
  const compacted=normalizeSupportBridgePlan(records,{edit,drop,add,roots:[...roots]},
    {...options,model,nets,cellId,cellRegions,classify:classOfNet});
  for(const id of compacted.roots)roots.add(id);
  const validate=source=>{
    const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
    const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
    return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing,verifiedEdits:edit.size+add.length};
  };
  return {edit,drop,add,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,note:'Construct a supply-above-return switching support cell with one shared output return'};
}
