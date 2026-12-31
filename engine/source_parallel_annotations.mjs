import {parallelAnnotationBanks,parallelAnnotationFindings,annotationPair} from './parallel_annotation_geometry.mjs';
import {rootsAt,wireRoot,pointOnWire} from './series_feed_roles.mjs';
import {translateSourceCells,sourceRegionRoots,stackSourcePartAnnotations} from './source_layout_ops.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {parseSource} from '../assert_source.mjs';
import {tokenById} from './design_tokens.mjs';
import {bankSupplyFindings} from './bank_supply_geometry.mjs';
import {planBankSupply} from './source_bank_supply.mjs';

// Reconstruct a full repeated shunt bank's measured annotation corridors.
// Move the complete passive column, rail vertices and attached flags together;
// keep shared spines and every numbered connection. No coordinate enumeration.
export function planParallelAnnotations(records,{model,nets,classify,cellId,cellRegions=[],pinOwners,componentTypes}={}){
 const cell=cellRegions.find(c=>c.id===cellId);if(!cell)throw Error('Parallel annotations need a declared cell');
 const findings=parallelAnnotationFindings(model,{nets,classify});
 const banks=parallelAnnotationBanks(model,{nets,classify}).filter(b=>b.members.every(c=>cell.members.includes(c.designator))&&
  findings.some(d=>d.powerRoot===b.powerRoot&&d.refs.every(r=>b.members.some(c=>c.designator===r))));
 if(!banks.length)throw Error('Parallel annotations need an inconsistent physical shunt bank');
 const edit=new Map(),roots=new Set(sourceRegionRoots(records,model,cell.members));
 const grid=tokenById('T-GRID').value.grid,gap=tokenById('T-LABEL-CROWD').value.minTextGap;
 const up=n=>Math.ceil((n-1e-6)/grid)*grid;
 for(const bank of banks){
  const pairs=bank.members.map(annotationPair);if(pairs.some(p=>!p))throw Error('Parallel bank lacks complete measured annotations');
  const widths=pairs.map(p=>Math.max(...p.map(a=>a.bbox.maxX-a.bbox.minX)));
  let x=bank.members[0].x;
  for(const [i,c] of bank.members.entries()){
   if(i){const previous=bank.members[i-1],pitch=up((previous.bbox.maxX-previous.x)+gap+grid+widths[i-1]+gap+(c.x-c.bbox.minX));
    x=Math.max(c.x,up(x+pitch));}
   const dx=x-c.x;if(Math.abs(dx)<1e-6)continue;
   const connected=[...new Set(c.pins.flatMap(p=>rootsAt(model,p)))];
   if(connected.length!==2)throw Error('Parallel column has ambiguous electrical roots');
   const corridors=c.pins.map(p=>{
    const root=rootsAt(model,p);if(root.length!==1)throw Error('Parallel terminal has ambiguous source ownership');
    let minY=p.y,maxY=p.y,changed=true;
    const lines=model.wires.filter(w=>wireRoot(w.id)===root[0]&&Math.abs(w.line[0]-c.x)<1e-6&&Math.abs(w.line[2]-c.x)<1e-6)
     .map(w=>[Math.min(w.line[1],w.line[3]),Math.max(w.line[1],w.line[3])])
     .filter(([a,b])=>p.rot===90?a>=p.y-1e-6:b<=p.y+1e-6);
    while(changed){changed=false;for(const [a,b] of lines)if(a<=maxY+1e-6&&b>=minY-1e-6){
     const lo=Math.min(a,minY),hi=Math.max(b,maxY);if(lo<minY-1e-6||hi>maxY+1e-6){minY=lo;maxY=hi;changed=true;}}}
    if(Math.abs(maxY-minY)<1e-6)throw Error('Parallel terminal has no measured outward column');
    return {root:root[0],minY,maxY};
   });
   const inColumn=(root,y)=>corridors.some(q=>q.root===root&&y>=q.minY-1e-6&&y<=q.maxY+1e-6);
   if(model.components.some(other=>other!==c&&other.pins?.some(p=>Math.abs(p.x-c.x)<1e-6&&
    model.wires.some(w=>inColumn(wireRoot(w.id),p.y)&&pointOnWire(p,w.line)))))
    throw Error('Parallel column shares its axis with another numbered terminal');
   const flags=model.netflags.filter(f=>f.kind!=='sig'&&Math.abs(f.x-c.x)<1e-6&&
    model.wires.some(w=>inColumn(wireRoot(w.id),f.y)&&pointOnWire(f,w.line)));
   const shifts=translateSourceCells(records,[{id:c.id,roots:[c.id,...flags.map(f=>f.id)],dx,dy:0}],{grid:0});
   for(const [id,a] of shifts.edit)edit.set(id,a);
   for(const rec of records){
    if(rec.head.type==='LINE'&&connected.includes(rec.atom.lineGroup)){
     const a={...(edit.get(rec.head.id)||rec.atom)};let changed=false;
     for(const side of ['start','end'])if(Math.abs(a[side+'X']-c.x)<1e-6&&inColumn(rec.atom.lineGroup,-a[side+'Y'])){a[side+'X']=x;changed=true;}
     if(changed)edit.set(rec.head.id,a);
    }
    if(rec.head.type==='ATTR'&&inColumn(rec.atom.parentId,-rec.atom.y)&&rec.atom.key==='NET'&&Math.abs(rec.atom.x-c.x)<1e-6)
     edit.set(rec.head.id,{...rec.atom,x});
   }
  }
 }
 const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const preliminary=compileSourcePlan(baselineSource,{edit,roots:[...roots]},{pinOwners,componentTypes}).source;
 const twin=predictSourceCandidate(preliminary,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes});
 const complete=enrichNetLabels(twin.model,preliminary),refs=banks.flatMap(b=>b.members.map(c=>c.designator));
 const stacked=stackSourcePartAnnotations(parseSource(preliminary),new Map(),complete,refs,
  {grid,rowGap:gap,sideByDesignator:Object.fromEntries(refs.map(r=>[r,'right']))});
 for(const [id,a] of stacked.edit)edit.set(id,a);
 const validate=source=>{const byId=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
  const missing=[...edit].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(byId.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
  return {pass:!missing.length,missing,verifiedEdits:edit.size};};
 return {edit,roots:[...roots],stage:{name:cellId,roots:[...roots]},validate,
  note:'Construct complete parallel shunt annotation banks with measured text corridors'};
}

// Existing cell constructors share the same grammar as repair. Compose source
// deltas before returning a candidate; do not regenerate mixed annotation banks.
export function normalizeParallelAnnotationPlan(records,plan,options){
 const {model,nets,classify,cellId,cellRegions=[],pinOwners,componentTypes}=options;
 const baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
 const cell=cellRegions.find(c=>c.id===cellId);
 for(const [findings,build] of [[parallelAnnotationFindings,planParallelAnnotations],[bankSupplyFindings,planBankSupply]]){
 const stagedSource=compileSourcePlan(baselineSource,plan,{pinOwners,componentTypes}).source;
 const twin=predictSourceCandidate(stagedSource,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes});
 const complete=enrichNetLabels(twin.model,stagedSource);
 if(!findings(complete,{nets:twin.nets,classify}).some(d=>d.refs.every(r=>cell?.members.includes(r))))continue;
 const normal=build(parseSource(stagedSource),{...options,model:complete,nets:twin.nets});
 const finalRecords=parseSource(compileSourcePlan(stagedSource,normal,{pinOwners,componentTypes}).source);
 const original=new Map(records.map(r=>[r.head.id,r])),final=new Map(finalRecords.map(r=>[r.head.id,r]));
 plan.edit.clear();plan.drop??=new Set();plan.drop.clear();plan.add??=[];plan.add.length=0;
 for(const r of records)if(r.head.id){const actual=final.get(r.head.id);
  if(!actual)plan.drop.add(r.head.id);else if(JSON.stringify(actual.atom)!==JSON.stringify(r.atom))plan.edit.set(r.head.id,actual.atom);}
 for(const r of finalRecords)if(r.head.id&&!original.has(r.head.id))plan.add.push(r);
 plan.roots=[...new Set([...(plan.roots||[]),...normal.roots])];
 }
 return plan;
}
