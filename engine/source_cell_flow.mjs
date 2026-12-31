import {checkCellSpacing} from './token_conformance.mjs';
import {sourceRegionRoots,translateSourceCells} from './source_layout_ops.mjs';
import {compileSourcePlan} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';
import {enrichNetLabels} from './source_labels.mjs';
import {buildRegionEvidence} from './region_evidence.mjs';
import {parseSource} from '../assert_source.mjs';
import {tokenById} from './design_tokens.mjs';

// Restore one declared relation with a rigid functional-cell move. A second
// rigid translation retains the module's reading row in the same transaction.
// Neither operation changes electrical records or manufactures connectivity.
export function planCellFlow(records,{model,nets,cellId,cellRegions=[],moduleRegions=[],pinOwners,componentTypes}={}){
  const cells=buildRegionEvidence(model,cellRegions),cell=cells.find(c=>c.id===cellId);
  const defects=checkCellSpacing(model,{cellRegions:cells}).deviations.filter(d=>d.kind==='cell-flow-reversed'&&d.cell===cellId);
  if(!cell||defects.length!==1)throw new Error('Cell flow repair needs one measured reversed relation');
  const d=defects[0],modules=moduleRegions.filter(m=>m.id===cell.module&&cell.members.every(r=>m.members?.includes(r)));
  if(modules.length!==1)throw new Error('Cell flow lacks unique enclosing module evidence');
  const roots=sourceRegionRoots(records,model,cell.members),moves=translateSourceCells(records,[{id:cellId,roots,
    dx:d.axis==='x'?d.suggestedShift:0,dy:d.axis==='y'?d.suggestedShift:0}]);
  const edit=moves.edit,baselineSource=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('\n');
  const row=modules[0].readingRow;
  if(row){
    if(!['x','y'].includes(row.axis)||!['min','max','center'].includes(row.align)||!Number.isFinite(row.at))throw new Error('Cell flow has an invalid module reading row');
    const source=compileSourcePlan(baselineSource,{edit},{pinOwners,componentTypes}).source;
    const candidate=enrichNetLabels(predictSourceCandidate(source,{baselineSource,baselineGeometry:model,baselineNets:nets,componentTypes}).model,source);
    const region=buildRegionEvidence(candidate,moduleRegions).find(m=>m.id===cell.module),b=region.readingBox??region.contentBox,suffix=row.axis.toUpperCase();
    const actual=row.align==='center'?(b['min'+suffix]+b['max'+suffix])/2:b[row.align+suffix];
    const grid=tokenById('T-GRID').value.grid,shift=Math.round((row.at-actual)/grid)*grid;
    if(shift){
      const current=parseSource(source),moduleRoots=sourceRegionRoots(current,candidate,region.members);
      const translated=translateSourceCells(current,[{id:region.id,roots:moduleRoots,dx:row.axis==='x'?shift:0,dy:row.axis==='y'?shift:0}]);
      for(const [id,atom] of translated.edit)edit.set(id,atom);
      for(const root of moduleRoots)if(!roots.includes(root))roots.push(root);
    }
  }
  const validate=source=>{
    const actual=new Map(parseSource(source).map(r=>[r.head.id,r.atom]));
    const missing=[...edit].filter(([id,a])=>Object.entries(a).some(([k,v])=>JSON.stringify(actual.get(id)?.[k])!==JSON.stringify(v))).map(([id])=>id);
    return {pass:!missing.length,missing,verifiedEdits:edit.size};
  };
  return {edit,drop:new Set(),add:[],roots,stage:{name:cellId,roots},validate,note:'Restore declared functional-cell flow and retain the enclosing reading row'};
}
