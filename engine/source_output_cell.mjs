import {inferLowSideOutputCells,outputCellNameFindings} from './output_cell_roles.mjs';
import {classOfNet} from './token_conformance.mjs';
import {tokenById} from './design_tokens.mjs';
import {HALF_GRID as G,GND_MIN_CLEARANCE,wire} from './cell_helpers.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {attachedFlagNamePlacement,attachedFlagNameBox} from './flag_typography.mjs';
import {translateSourceCells,sourceRegionRoots,stackSourcePartAnnotations} from './source_layout_ops.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {buildRegionEvidence} from './region_evidence.mjs';
import {parseSource} from '../assert_source.mjs';
import {signalNameLeafFindings} from './signal_name_geometry.mjs';
import {normalizeConnectorSideGroundPlan} from './source_connector_side_ground.mjs';

const near=(a,b)=>Math.abs(a-b)<1e-6,up=n=>Math.ceil((n-1e-6)/G)*G;
const root=id=>String(id||'').replace(/#\d+$/,'');
const on=(p,l)=>near(l[0],l[2])?near(p.x,l[0])&&p.y>=Math.min(l[1],l[3])-1e-6&&p.y<=Math.max(l[1],l[3])+1e-6:
 near(l[1],l[3])&&near(p.y,l[1])&&p.x>=Math.min(l[0],l[2])-1e-6&&p.x<=Math.max(l[0],l[2])+1e-6;
const one=(a,message)=>{if(a.length!==1)throw Error(message);return a[0];};

// One typed low-side output cell. Coordinates follow numbered terminals,
// actual glyph/text envelopes and a finite clearance interval, never trials.
export function planOutputCell(records,{model,nets,profiles=[],cellId,cellRegions=[],moduleRegions=[],pinOwners,componentTypes}={}){
 const cell=cellRegions.find(c=>c.id===cellId);
 const role=one(inferLowSideOutputCells(model,{nets,classify:classOfNet}).filter(c=>c.refs.every(r=>cell?.members.includes(r))),
  'Output repair requires one complete proven functional cell');
 if(!outputCellNameFindings([role]).length&&!signalNameLeafFindings(model).some(d=>role.refs.some(r=>d.refs.includes(r))))throw Error('Output cell has no measured presentation tails');
 const {switch:q,control,output,ground,bias,series,clamp,connector,biasSignal,seriesSignal,clampSignal,connectorSignal,controlRoot,outputRoot,controlName,outputName}=role;
 if(!near(control.y,seriesSignal.y)||biasSignal.rot!==90||clampSignal.rot!==0||connectorSignal.rot!==180)
  throw Error('Output cell has unsupported numbered-pin escape axes');
 const byId=new Map(records.map(r=>[r.head.id,r])),edit=new Map(),drop=new Set(),add=[],roots=new Set(sourceRegionRoots(records,model,cell.members));
 const rootsAt=p=>[...new Set(model.wires.filter(w=>on(p,w.line)).map(w=>root(w.id)))];
 const graph=p=>one(rootsAt(p),'Output source terminal has ambiguous roots');
 const flagAt=wire=>one(model.netflags.filter(f=>f.kind!=='sig'&&model.wires.some(w=>root(w.id)===wire&&on(f,w.line))),
  'Output rail requires one real bound flag');
 const exclusive=(wire,refs)=>{if(model.components.some(c=>!refs.includes(c.designator)&&c.pins.some(p=>model.wires.some(w=>root(w.id)===wire&&on(p,w.line)))))
  throw Error('Output reconstruction cannot touch a shared physical root');};
 exclusive(controlRoot,[q.designator,series.designator,bias.designator]);exclusive(outputRoot,[q.designator,clamp.designator,connector.designator]);
 const occupied=new Set(byId.keys());let sequence=1,ticket=Math.max(...records.map(r=>Number(r.head.ticket)||0))+1;
 const append=(wireRoot,points)=>{const donor=records.find(r=>r.head.type==='LINE'&&r.atom.lineGroup===wireRoot)?.atom;
  if(!donor)throw Error('Output root has no source line donor');const l=wire('',points).line;
  for(let i=0;i+3<l.length;i+=2){if(near(l[i],l[i+2])&&near(l[i+1],l[i+3]))continue;
   let id;do{id=`cf${(sequence++).toString(16).padStart(14,'0')}`;}while(occupied.has(id));occupied.add(id);
   add.push({head:{type:'LINE',id,ticket:ticket++},atom:{...donor,lineGroup:wireRoot,startX:l[i],startY:-l[i+1],endX:l[i+2],endY:-l[i+3]}});
  }};
 const reset=wire=>{for(const r of records)if(r.head.type==='LINE'&&r.atom.lineGroup===wire)drop.add(r.head.id);roots.add(wire);};
 const move=(part,x,y,rotation=part.rotation)=>{
  for(const [id,atom] of translateSourceCells(records,[{id:part.id,roots:[part.id],dx:x-part.x,dy:y-part.y}],{grid:0}).edit)edit.set(id,atom);
  edit.set(part.id,{...byId.get(part.id).atom,x,y:-y,rotation});roots.add(part.id);
  return {...part,...placeGeom(localGeom(part),x,y,rotation,!!part.mirror),x,y,rotation};
 };
 const placeFlag=(flag,x,y,rotation=flag.rotation)=>{
  const posed=move({...flag,attrs:[],pins:[]},x,y,rotation);
  if(flag.nameVisible!==false&&flag.nameBox){const a=one(records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===flag.id&&r.atom.key==='Global Net Name'&&r.atom.valueVisible===true),
   'Output flag lacks one complete visible net name');
   const next={...posed,nameBox:flag.nameBox};edit.set(a.head.id,{...a.atom,...attachedFlagNamePlacement(next)});posed.nameBox=attachedFlagNameBox(next);
  }return posed;
 };
 const connectorPower=one(connector.pins.filter(p=>classOfNet(nets[connector.designator]?.[p.num]||'')==='power'),
  'Output connector has ambiguous power terminals');
 if(connectorPower.rot!==180)throw Error('Output connector supply needs a leftward escape');
 const powerRoot=graph(connectorPower),powerFlag=flagAt(powerRoot);exclusive(powerRoot,[connector.designator]);
 if(powerFlag.rotation!==90||!powerFlag.nameBox)throw Error('Output connector needs a measured side-facing supply flag');
 const powerX=connectorPower.x-2*G,powerDx=powerX-powerFlag.x;
 // Preserve this already measured, rule-conforming typography while relocating
 // its complete flag. Its text and glyph bound both sides of the switch lane.
 const supplyBox={...powerFlag.bbox,minX:powerFlag.bbox.minX+powerDx,maxX:powerFlag.bbox.maxX+powerDx};
 const supplyName={...powerFlag.nameBox,minX:powerFlag.nameBox.minX+powerDx,maxX:powerFlag.nameBox.maxX+powerDx};
 const textWidth=controlName.bbox.maxX-controlName.bbox.minX,gap=tokenById('T-LABEL-CROWD').value.minTextGap;
 const minShift=Math.max(0,biasSignal.x+textWidth+G-control.x,supplyName.maxX+G-output.x);
 const dx=up(minShift),maxShift=supplyBox.minX-gap-output.x;
 if(dx>maxShift+1e-6)throw Error('Measured output typography leaves no switch escape lane');
 const movedQ=move(q,q.x+dx,q.y),qc=movedQ.pins.find(p=>String(p.num)===String(control.num)),qo=movedQ.pins.find(p=>String(p.num)===String(output.num)),qg=movedQ.pins.find(p=>String(p.num)===String(ground.num));
 const biasY=qc.y-2*G-(biasSignal.y-bias.y),movedBias=move(bias,bias.x,biasY),bs=movedBias.pins.find(p=>String(p.num)===String(biasSignal.num)),bg=one(movedBias.pins.filter(p=>p!==bs),'Output bias has incomplete pins');
 if(bg.rot!==270||!near(bs.x,bg.x)||bs.y<=bg.y)throw Error('Output bias lacks a vertical downward return');
 const mounting=connector.pins.filter(p=>classOfNet(nets[connector.designator]?.[p.num]||'')==='ground');
 if(mounting.length<2||!mounting.every(p=>[90,270].includes(p.rot)))throw Error('Output connector lacks the complete top/bottom mounting-return pattern');
 for(const mountingRoot of new Set(mounting.map(graph)))exclusive(mountingRoot,[connector.designator]);
 const branches=mounting.map(p=>({p,y:p.y+(p.rot===90?1:-1)*GND_MIN_CLEARANCE}));
 const top=Math.max(...branches.map(p=>p.y)),bottom=Math.min(...branches.map(p=>p.y));
 const diodeY=up(Math.max(clampSignal.y,top+G+(outputName.bbox.maxY-outputName.bbox.minY)));
 const movedClamp=move(clamp,clamp.x,clamp.y+diodeY-clampSignal.y),ds=movedClamp.pins.find(p=>String(p.num)===String(clampSignal.num));
 const groundY=Math.min(bg.y,qg.y,bottom)-GND_MIN_CLEARANCE;
 for(const [part,pin] of [[bias,bg],[q,qg]]){
  const original=part.pins.find(p=>String(p.num)===String(pin.num)),rail=graph(original),flag=flagAt(rail);exclusive(rail,[part.designator]);
  if(flag.nameVisible===true)throw Error('Output local return requires a hidden duplicate ground name');
  reset(rail);placeFlag(flag,pin.x,groundY,0);append(rail,[[pin.x,pin.y],[pin.x,groundY]]);
 }
 reset(powerRoot);
 for(const [id,atom] of translateSourceCells(records,[{id:powerFlag.id,roots:[powerFlag.id],dx:powerDx,dy:connectorPower.y-powerFlag.y}],{grid:0}).edit)edit.set(id,atom);
 append(powerRoot,[[connectorPower.x,connectorPower.y],[powerX,connectorPower.y]]);
 reset(controlRoot);append(controlRoot,[[seriesSignal.x,seriesSignal.y],[bs.x,qc.y],[qc.x,qc.y]]);
 append(controlRoot,[[bs.x,qc.y],[bs.x,bs.y]]);
 const outputSpine=ds.x+2*G;
 if(outputSpine>=connectorSignal.x||qo.x>=outputSpine)throw Error('Output cell lacks a nested clamp/connector corridor');
 reset(outputRoot);append(outputRoot,[[qo.x,qo.y],[qo.x,connectorSignal.y],[outputSpine,connectorSignal.y],[connectorSignal.x,connectorSignal.y]]);
 const nameY=Math.floor((ds.y-G-(outputName.bbox.maxY-outputName.bbox.minY))/G)*G;
 const nameX=Math.floor((outputSpine-(outputName.bbox.maxX-outputName.bbox.minX)-2*G)/G)*G;
 if(nameY<=connectorSignal.y)throw Error('Output cell has no internal horizontal name lane');
 append(outputRoot,[[ds.x,ds.y],[outputSpine,ds.y],[outputSpine,nameY],[outputSpine,connectorSignal.y]]);
 const dp=one(movedClamp.pins.filter(p=>p!==ds),'Output clamp has incomplete pins'),oldDp=clamp.pins.find(p=>String(p.num)===String(dp.num)),diodeRail=graph(oldDp),diodeSupply=flagAt(diodeRail);
 exclusive(diodeRail,[clamp.designator]);if(dp.rot!==180||diodeSupply.x>=dp.x||diodeSupply.rotation!==0)throw Error('Output clamp supply lacks the outward upper corridor');
 const sy=Math.max(diodeSupply.y,dp.y+GND_MIN_CLEARANCE);reset(diodeRail);placeFlag(diodeSupply,diodeSupply.x,sy);
 append(diodeRail,[[dp.x,dp.y],[diodeSupply.x,dp.y],[diodeSupply.x,sy]]);
 for(const [wireId,pin,align] of [[controlRoot,qc,'RIGHT_BOTTOM'],[outputRoot,{x:outputSpine,y:nameY},'RIGHT_BOTTOM']]){
  const attr=one(records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===wireId&&r.atom.key==='NET'&&r.atom.valueVisible===true),
   'Output cell needs one real visible NET assignment per local signal');
  edit.set(attr.head.id,{...attr.atom,x:pin.x,y:-pin.y,rotation:0,align});
 }
 const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n'),plan={edit,drop,add};
 let source=compileSourcePlan(baselineSource,plan,{pinOwners,componentTypes}).source;
 let twin=predictSourceCandidate(source,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes});
 let complete=enrichNetLabels(twin.model,source);
 const stacked=stackSourcePartAnnotations(parseSource(source),new Map(),complete,[bias.designator,connector.designator,clamp.designator],
  {sideByDesignator:{[connector.designator]:'above',[clamp.designator]:'below'}});
 for(const [id,atom] of stacked.edit)edit.set(id,atom);
 // Numeric mounting roles are proven by the output topology. Reuse the same
 // side-local constructor as the standalone repair, before reading-row fit.
 const mountingProfiles=[...profiles.filter(p=>p.ref!==connector.designator),{ref:connector.designator,pins:Object.fromEntries(mounting.map(p=>[p.num,{role:'mount'}]))}];
 Object.assign(plan,{roots:[...roots],stage:{name:cellId,roots:[...roots]}});
 normalizeConnectorSideGroundPlan(records,plan,{model,nets,profiles:mountingProfiles,cellId,cellRegions,pinOwners,componentTypes});
 for(const id of plan.roots)roots.add(id);
 source=compileSourcePlan(baselineSource,plan,{pinOwners,componentTypes}).source;
 twin=predictSourceCandidate(source,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes});
 complete=enrichNetLabels(twin.model,source);
 const module=buildRegionEvidence(complete,moduleRegions).find(m=>m.id===cell.module);
 if(module?.readingRow){const r=module.readingRow,s=r.axis.toUpperCase(),b=module.readingBox??module.contentBox,actual=r.align==='center'?(b['min'+s]+b['max'+s])/2:b[r.align+s];
  const shift=Math.round((r.at-actual)/G)*G;
  if(shift){const current=parseSource(source),owned=sourceRegionRoots(current,complete,module.members);
   for(const [id,atom] of translateSourceCells(current,[{id:module.id,roots:owned,dx:r.axis==='x'?shift:0,dy:r.axis==='y'?shift:0}],{grid:0}).edit){
    const a=add.find(r=>r.head.id===id);if(a)a.atom=atom;else edit.set(id,atom);
   }for(const id of owned)roots.add(id);
  }
 }
 const validate=source=>{const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
  const missing=[...edit,...add.map(r=>[r.head.id,r.atom])].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
  return {pass:!missing.length&&[...drop].every(id=>!actual.has(id)),missing,verifiedEdits:edit.size+add.length};};
 return {...plan,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,note:'Reconstruct a complete low-side output cell with measured name lanes and common downward returns'};
}
