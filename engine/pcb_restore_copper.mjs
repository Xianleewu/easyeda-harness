// Restore only a recorded failed group, with exact source and previously
// verified geometry. No arbitrary document imports or changed electrical data.
import {readRecords} from './source_transaction.mjs';
import {judgePcbPlacement,viaDrills} from './pcb_placement_qc.mjs';
import {routeLines} from './pcb_route_limits.mjs';
import {validateCopper,checkNativeFill} from './pcb_copper_compile.mjs';
import {isDeepStrictEqual as equal} from 'node:util';
export function restoreCopper({records,snapshot,plan,source},canonical,hash){
 const {target,evidence,delta,policy}=plan,rows=readRecords(target);
 if(!equal(evidence.document,snapshot.document)||rows.find(r=>r.head.type==='DOCHEAD')?.atom.uuid!==snapshot.document.uuid||
  !equal(evidence.routeLines,routeLines(rows))||!equal(evidence.viaDrills,viaDrills(rows))||
  !evidence.drc?.verified||evidence.drc.findings.length||policy.stage!=='routed')throw Error('Unverified restoration target');
 const expected=new Map(rows.map(r=>[r.head.id,r])),diff=new Map(delta.map(d=>[d.id,d]));
 for(const {head,atom} of records){
  const r=expected.get(head.id);
  expected.delete(head.id);
  if(head.type==='DOCHEAD'&&r?.head.type==='DOCHEAD'&&r.atom.docType===atom.docType)continue;
  if(r?.head.type===head.type&&equal(r.atom,atom))continue;
  const d=diff.get(head.id);
  if(!d||d.type!==head.type||!equal(d.actual,atom)||!equal(d.expected,r?.atom??null))throw Error('Unexpected rollback difference '+head.id);
  diff.delete(head.id);
  if(!r&&head.type==='LINE'&&!atom.locked)continue;
  if(r?.head.type===head.type){
   if(head.type==='POURED')continue;
   if(head.type==='ATTR'&&atom.zIndex===-1&&equal({...atom,zIndex:r.atom.zIndex},r.atom))continue;
   if(head.type==='LINE'&&['startX','startY','endX','endY'].some(k=>Math.abs(atom[k]-r.atom[k])<.00011&&equal({...atom,[k]:r.atom[k]},r.atom)))continue;
  }
  throw Error('Unsafe rollback record '+head.id);
 }
 if(diff.size||expected.size)throw Error('Incomplete restoration coverage');
 checkNativeFill(rows.filter(r=>r.head.type!=='POURED').map(r=>r.raw.replace(/\|$/,'')).join('|\n'),target,canonical);
 const report=judgePcbPlacement(evidence,policy),baselineReport=judgePcbPlacement(snapshot,policy);
 const issues=validateCopper(evidence,target,plan);
 if(issues.length){report.results.push({id:'PCB-COPPER',pass:false,deviations:issues});report.deviationCount+=issues.length;report.deterministicPass=false;}
 const repair=delta.filter(r=>r.type==='LINE'&&r.expected).map(({id,expected:t})=>({id,pose:{startX:t.startX,startY:t.startY,endX:t.endX,endY:t.endY}}));
 const remove={LINE:delta.filter(r=>r.type==='LINE'&&!r.expected).map(r=>r.id),VIA:[]};
 return {copper:true,delta:{repair,remove,insert:{LINE:[],VIA:[]},moved:[]},source:target,policy,snapshot:evidence,report,baselineReport,baselineHash:hash(source),candidateHash:hash(target)};
}
