import {checkAdjacency,checkNoThru} from './token_conformance.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {sourceRegionRoots,translateSourceCells,stackSourcePartAnnotations} from './source_layout_ops.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {buildRegionEvidence} from './region_evidence.mjs';
import {parseSource} from '../assert_source.mjs';
import {planResonatorNameRow} from './source_resonator_names.mjs';
import {planResonatorSide} from './source_resonator_side.mjs';

const up=n=>Math.ceil((n-1e-6)/5)*5,down=n=>Math.floor((n+1e-6)/5)*5;
const root=w=>String(w.id||'').replace(/#\d+$/,'');
const on=(p,l)=>l[0]===l[2]?Math.abs(p.x-l[0])<1e-6&&p.y>=Math.min(l[1],l[3])-1e-6&&p.y<=Math.max(l[1],l[3])+1e-6:
  l[1]===l[3]&&Math.abs(p.y-l[1])<1e-6&&p.x>=Math.min(l[0],l[2])-1e-6&&p.x<=Math.max(l[0],l[2])+1e-6;

// Below a left-side pin bank, upper owner signal serves the lower/left
// resonator end via the outer column; lower owner signal serves its upper/right
// end via the inner column. This ordering gives disjoint signal paths.
export function planResonatorCell(records,{model,nets,cellId,cellRegions=[],moduleRegions=[],pinOwners,componentTypes}={}){
  const cell=cellRegions.find(c=>c.id===cellId);
  if(checkAdjacency(model,{nets}).deviations.some(d=>d.kind==='local-resonator-wrong-service-side'&&cell?.members.includes(d.designator)))
    return planResonatorSide(records,{model,nets,cellId,cellRegions,moduleRegions,pinOwners,componentTypes});
  const presentation=checkAdjacency(model,{nets,requireEvidence:true}).deviations.find(d=>
    ['local-resonator-label-tail','local-resonator-name-off-terminal'].includes(d.kind)&&cell?.members?.includes(d.designator));
  const terminal=checkNoThru(model).deviations.find(d=>d.kind==='wire-through-flag-terminal'&&
    d.refs?.some(ref=>/^[XY]\d/i.test(ref)&&cell?.members?.includes(ref)));
  if(presentation||terminal)return planResonatorNameRow(records,{model,nets,cellId,cellRegions,moduleRegions,pinOwners,componentTypes,
    designator:presentation?.designator||terminal.refs.find(ref=>/^[XY]\d/i.test(ref)&&cell.members.includes(ref))});
  const defects=checkAdjacency(model,{nets,requireEvidence:true}).deviations.filter(d=>d.kind==='local-resonator-not-direct'&&cell?.members?.includes(d.designator));
  if(defects.length!==1)throw new Error('Resonator repair needs one measured remote support cell');
  const d=defects[0],part=model.components.find(c=>c.designator===d.designator),owner=model.components.find(c=>c.designator===d.component);
  const ownerCells=cellRegions.filter(c=>c.members?.includes(owner.designator));
  if(ownerCells.length!==1||ownerCells[0].module!==cell.module)throw new Error('Resonator and owner must have unique cells in the same module');
  const served=d.pins.map(e=>({...e,crystalPin:e.pin,pin:owner.pins.find(p=>String(p.num)===e.servedPin)})).sort((a,b)=>b.pin.y-a.pin.y);
  if(served.some(e=>e.pin.rot!==180)||served[0].pin.x!==served[1].pin.x)throw new Error('Resonator pattern requires a common left-side pin bank');
  const groundPins=part.pins.filter(p=>!d.pins.some(e=>e.pin===String(p.num)));
  const groundNet=groundPins.length===2&&nets[part.designator][groundPins[0].num];
  const ownerGround=owner.pins.filter(p=>(nets[owner.designator]||{})[p.num]===groundNet&&p.rot===180&&p.y<served[1].pin.y);
  if(groundPins.length!==2||groundPins.some(p=>nets[part.designator][p.num]!==groundNet)||ownerGround.length!==1)
    throw new Error('Resonator pattern requires two case returns and one lower owner return');
  const lg=localGeom(part);
  const poses=[0,90,180,270].map(rotation=>({rotation,g:placeGeom(lg,0,0,rotation,!!part.mirror)})).filter(p=>{
    const a=p.g.pins.find(q=>String(q.num)===served[0].crystalPin),b=p.g.pins.find(q=>String(q.num)===served[1].crystalPin);
    return a.rot===180&&b.rot===0&&a.y<b.y&&p.g.pins.every(q=>[0,180].includes(q.rot));
  });
  if(poses.length!==1)throw new Error('Resonator has no unique complementary diagonal pose');
  const pose=poses[0];
  const x=up(served[0].pin.x+15),ceiling=down(Math.min(owner.bbox.minY,...owner.attrs.filter(a=>a.valueVisible&&a.bbox).map(a=>a.bbox.minY))-10);
  const y=down(ceiling-5-pose.g.bbox.maxY),placed=placeGeom(lg,x,y,pose.rotation,!!part.mirror);
  const signal=served.map(e=>({...e,placed:placed.pins.find(p=>String(p.num)===e.crystalPin)}));
  const innerX=served[0].pin.x-25,outerX=innerX-10,upperRow=up(placed.bbox.maxY+4);
  const rightEscape=up(Math.max(...placed.pins.map(p=>p.x))+30),returnX=ownerGround[0].x-5;
  let returnY=down(owner.bbox.minY-4);
  if(innerX>=signal[0].placed.x||Math.min(...served.map(e=>e.pin.y))<=upperRow||returnX<=innerX)
    throw new Error('Resonator has no lower owner escape corridor');
  const byId=new Map(records.map(r=>[r.head.id,r])),owned=new Set(sourceRegionRoots(records,model,[part.designator]));
  const rootsAt=p=>[...new Set(model.wires.filter(w=>on(p,w.line)).map(root))];
  const groundRoot=rootsAt(ownerGround[0]);
  if(groundRoot.length!==1)throw new Error('Owner return root is ambiguous');
  const flagsAt=wire=>model.netflags.filter(f=>f.kind!=='sig'&&model.wires.some(w=>root(w)===wire&&on(f,w.line)));
  const ownerFlags=flagsAt(groundRoot[0]);
  if(ownerFlags.length!==1||ownerFlags[0].net!==groundNet)throw new Error('Owner return needs one verified bound ground flag');
  const groundGlyph=placeGeom(localGeom({...ownerFlags[0],attrs:[],pins:[]}),0,0,0,!!ownerFlags[0].mirror).bbox;
  returnY=Math.max(returnY,up(upperRow+5-groundGlyph.minY));
  if(returnY>ownerGround[0].y)throw new Error('Owner return cannot clear the nested signal corridor');
  const edit=translateSourceCells(records,[{id:part.designator,roots:[part.id],dx:x-part.x,dy:y-part.y}],{grid:0}).edit;
  edit.set(part.id,{...byId.get(part.id).atom,x,y:-y,rotation:pose.rotation});
  const drop=new Set(),add=[],roots=new Set([...owned,groundRoot[0],ownerFlags[0].id,owner.id]);
  const occupied=new Set(byId.keys());let sequence=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
  const donor=records.find(r=>r.head.type==='LINE'&&r.atom.lineGroup===groundRoot[0])?.atom;
  const append=(wire,points)=>{for(let i=0;i+1<points.length;i++){
    const a=points[i],b=points[i+1];if(a[0]===b[0]&&a[1]===b[1])continue;
    if(a[0]!==b[0]&&a[1]!==b[1])throw new Error('Resonator attempted a diagonal');
    let id;do{id=`ce${(sequence++).toString(16).padStart(14,'0')}`;}while(occupied.has(id));occupied.add(id);
    add.push({head:{type:'LINE',id,ticket:ticket++},atom:{...donor,lineGroup:wire,startX:a[0],startY:-a[1],endX:b[0],endY:-b[1]}});
  }};
  const rebuild=(wire,allowed)=>{
    if(model.components.some(c=>!allowed.includes(c.designator)&&(c.pins||[]).some(p=>model.wires.some(w=>root(w)===wire&&on(p,w.line)))))
      throw new Error('Resonator source root serves another component');
    for(const r of records)if(r.head.type==='LINE'&&r.atom.lineGroup===wire)drop.add(r.head.id);
  };
  const moveFlag=(flag,fx,fy)=>{
    const translated=translateSourceCells(records,[{id:flag.id,roots:[flag.id],dx:fx-flag.x,dy:fy-flag.y}],{grid:0});
    for(const [id,a] of translated.edit)edit.set(id,a);
    edit.set(flag.id,{...byId.get(flag.id).atom,x:fx,y:-fy,rotation:0});
  };
  rebuild(groundRoot[0],[owner.designator]);moveFlag(ownerFlags[0],returnX,returnY);
  append(groundRoot[0],[[ownerGround[0].x,ownerGround[0].y],[returnX,ownerGround[0].y],[returnX,returnY]]);
  let leftReturnBox=null;
  for(const p of placed.pins.filter(p=>groundPins.some(q=>String(q.num)===String(p.num)))){
    const old=groundPins.find(q=>String(q.num)===String(p.num)),rs=rootsAt(old);
    if(rs.length!==1||flagsAt(rs[0]).length!==1)throw new Error('Resonator needs one exclusive flag on each case return');
    rebuild(rs[0],[part.designator]);
    const fx=p.x+(p.rot===180?-5:10),fy=p.rot===180?signal[0].placed.y+5:p.y-10;
    const flag=flagsAt(rs[0])[0];
    if(p.rot===180)leftReturnBox=placeGeom(localGeom({...flag,attrs:[],pins:[]}),fx,fy,0,!!flag.mirror).bbox;
    moveFlag(flag,fx,fy);append(rs[0],[[p.x,p.y],[fx,p.y],[fx,fy]]);
  }
  for(const [i,e] of signal.entries()){
    const old=part.pins.find(p=>String(p.num)===e.crystalPin),oldRoots=rootsAt(old),rs=rootsAt(e.pin);
    if(oldRoots.length!==1||rs.length!==1||oldRoots[0]===rs[0]||!owned.has(oldRoots[0]))throw new Error('Resonator signal roots are ambiguous');
    drop.add(oldRoots[0]);rebuild(rs[0],[owner.designator]);roots.add(rs[0]);
    const labels=records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===rs[0]&&r.atom.key==='NET'&&r.atom.valueVisible===true);
    const column=i===0?outerX:innerX,row=i===0?e.placed.y:upperRow;
    if(labels.length!==1||labels[0].atom.value!==e.net||labels[0].atom.x>=column)throw new Error('Resonator requires a proven outer signal-label column');
    const path=i===0?[[e.pin.x,e.pin.y],[column,e.pin.y],[column,row],[e.placed.x,row]]:
      [[e.pin.x,e.pin.y],[column,e.pin.y],[column,row],[rightEscape,row],[rightEscape,e.placed.y],[e.placed.x,e.placed.y]];
    const labelRow=down(leftReturnBox.minY-5),label=model.netflags.find(f=>f.kind==='sig'&&f.wireId===rs[0]);
    if(!label?.bbox)throw new Error('Resonator label has no measured rendered box');
    const labelX=i===0?labels[0].atom.x:rightEscape+up(label.bbox.maxX-label.bbox.minX+5);
    const branchX=i===0?column:rightEscape,branchY=i===0?row:e.placed.y;
    append(rs[0],path);append(rs[0],[[branchX,branchY],[branchX,labelRow],[labelX,labelRow]]);
    edit.set(labels[0].head.id,{...labels[0].atom,x:labelX,y:-labelRow,rotation:0,align:i===0?'LEFT_BOTTOM':'RIGHT_BOTTOM'});
  }
  const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n'),plan={edit,drop,add};
  const predict=()=>{const source=compileSourcePlan(baselineSource,plan,{pinOwners,componentTypes}).source;
    return {source,model:enrichNetLabels(predictSourceCandidate(source,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes}).model,source)};};
  const first=predict();stackSourcePartAnnotations(records,edit,first.model,[part.designator]);
  const candidate=predict(),module=buildRegionEvidence(candidate.model,moduleRegions).find(m=>m.id===cell.module);
  if(module?.readingRow){
    const row=module.readingRow,b=module.readingBox??module.contentBox,suffix=row.axis.toUpperCase(),actual=row.align==='center'?(b['min'+suffix]+b['max'+suffix])/2:b[row.align+suffix];
    const shift=Math.round((row.at-actual)/5)*5;
    if(shift){
      const current=parseSource(candidate.source),moduleRoots=sourceRegionRoots(current,candidate.model,module.members);
      const translation=translateSourceCells(current,[{id:module.id,roots:moduleRoots,dx:row.axis==='x'?shift:0,dy:row.axis==='y'?shift:0}]);
      for(const [id,atom] of translation.edit){if(byId.has(id))edit.set(id,atom);else{const r=add.find(r=>r.head.id===id);if(!r)throw new Error('Resonator translation lost source identity');r.atom=atom;}}
      for(const r of moduleRoots)roots.add(r);
    }
  }
  // The connected-cell constructor and its repair share the same final naming
  // grammar. Never create the newly detected lower presentation tails.
  const connected=predict(),namePlan=planResonatorNameRow(parseSource(connected.source),{
    model:connected.model,nets,designator:part.designator,cellId,cellRegions,moduleRegions,pinOwners,componentTypes});
  const normalized=compileSourcePlan(connected.source,namePlan,{pinOwners,componentTypes}).source;
  const final=new Map(parseSource(normalized).map(r=>[r.head.id,r]));
  edit.clear();drop.clear();add.length=0;
  for(const [id,r] of byId){if(!final.has(id))drop.add(id);else if(JSON.stringify(r.atom)!==JSON.stringify(final.get(id).atom))edit.set(id,final.get(id).atom);}
  for(const [id,r] of final)if(!byId.has(id))add.push(r);
  for(const id of namePlan.roots)roots.add(id);
  const validate=source=>{
    const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
    const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
    return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing,verifiedEdits:edit.size+add.length};
  };
  return {...plan,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,note:'Build a complete local resonator cell with nested signal escapes and clear case returns'};
}
