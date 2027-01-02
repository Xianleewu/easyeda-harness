import {boundCapture,briefFinding} from './design_brief.mjs';

// Every cell is part of the same candidate. Collect construction errors
// before the compiler, then assign findings from the full board to all
// affected cells. A local count of zero cannot clear a global failure.
export function batchInput(dir,args,plan){
  if(args.length!==3||args[1]!=='--pcb'||!args[2])throw Error('Usage: wf batch plan.json --pcb UUID');
  const {model:snapshot,source}=boundCapture(dir,{pcb:args[2]});
  validateCells(snapshot,plan);
  return {snapshot,source,plan};
}

export function validateCells(snapshot,plan){
  if(plan.kind||!Array.isArray(plan.cells)||!plan.cells.length)throw Error('Expected a functional placement plan');
  const ids=new Set(),assigned=new Set(),refs=new Set(snapshot.components.map(c=>c.ref));
  const issues=[];
  for(const cell of plan.cells){
    const {id,placements}=cell;
    if(typeof id!=='string'||!id.trim()||ids.has(id))issues.push({id,issue:'missing or duplicate cell id'});
    ids.add(id);
    if(!Array.isArray(placements)||!placements.length){issues.push({id,issue:'empty cell'});continue;}
    const local=new Set();
    for(const [i,op] of placements.entries()){
      const {ref,at,offset,to}=op;
      if(!refs.has(ref)||assigned.has(ref))issues.push({id,ref,issue:'unknown or repeated member'});
      if(i===0?(!Array.isArray(at)||at.length!==2||!at.every(Number.isFinite)||offset!=null||to!=null):
        (at!=null||(offset!=null?to!=null:!local.has(to))))
        issues.push({id,ref,issue:'expected one anchor then relative same-cell attachments'});
      local.add(ref);
      assigned.add(ref);
    }
  }
  for(const ref of refs)if(!assigned.has(ref))issues.push({ref,issue:'unassigned part'});
  if(issues.length)throw Error('Invalid batch: '+JSON.stringify(issues));
}

export function reviewCells(compiled){
  const {snapshot,policy,report}=compiled;
  const parts=new Map(snapshot.components.map(c=>[c.ref,c]));
  const cells=policy.cells.map(({id,module,members,box})=>{
    const pads=members.flatMap(ref=>parts.get(ref).pads);
    return {id,module,members,box,pads:pads.length,nets:new Set(pads.map(p=>p.net).filter(Boolean)).size,findings:[]};
  });
  const global=[];
  for(const rule of report.results){
    for(const [index,d] of rule.deviations.entries()){
      const row={rule:rule.id,index,evidence:briefFinding(d)};
      const refs=[d.ref,d.designator,d.a,d.b,...(Array.isArray(d.refs)?d.refs:[])];
      const affected=cells.filter(c=>d.cell===c.id||d.module===c.module||
        (d.kind==='module-box-overlap'?[d.a,d.b].includes(c.module):refs.some(ref=>c.members.includes(ref))));
      if(!affected.length)global.push(row);
      for(const cell of affected)cell.findings.push(row);
    }
  }
  return {scope:'offline-placement',document:snapshot.document,capturedAt:snapshot.capturedAt,
    baselineHash:compiled.baselineHash,candidateHash:compiled.candidateHash,cells,global};
}

export function batchSummary(review){
  return {scope:review.scope,cells:review.cells.map(({id,members,pads,nets,findings})=>({
    id,parts:members.length,pads,nets,findings:findings.length,first:findings[0]})),
    globalFindings:review.global.length,firstGlobal:review.global[0]};
}
