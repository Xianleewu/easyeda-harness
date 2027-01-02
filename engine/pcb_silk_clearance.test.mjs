import assert from 'node:assert/strict';
import test from 'node:test';
import {trimSilkSource,verifySilkTrial,silkOperations} from './pcb_silk_clearance.mjs';
import {readRecords} from './source_transaction.mjs';

const hit={ref:'P',via:'hole',x:10,y:50,hole:8,net:'n'};
const spec={uuid:'f',name:'part',members:['P'],trimSilk:[{id:'s',segment:0,cut:[-12,12],conflicts:[hit]}],
 drillProof:[{...hit,before:-0.1,after:0.1}]};
const snapshot={document:{documentType:3,uuid:'pcb',parentProjectUuid:'board'},drc:{verified:true,findings:[]},
 components:[{ref:'P',layer:1,x:10,y:50,rotation:90,footprint:{uuid:'f',name:'part',libraryUuid:'board'},pads:[{number:'1'}]}],
 viaDrills:[{id:'hole',diameter:8,net:'n',x:10,y:50}],designators:[],fills:[],routeLines:[]};
const stroke={path:[-30,0,'L',30,0],width:6,layerId:3,groupId:0,polyType:'NORMAL'};
function source(changes={}){
 return [['DOCHEAD','d',{docType:'FOOTPRINT',uuid:'f'}],['META','m',{title:'part'}],['PAD','p',{num:'1'}],
  ['POLY','s',{...stroke,...changes}],['POLY','dot',{...stroke,path:['CIRCLE',0,5,2]}]]
 .map(([type,id,a])=>JSON.stringify({type,id})+'||'+JSON.stringify(a)+'|').join('\n');
}
test('silk cut preserves corners, round marks, original IDs and both tails',()=>{
 const s=source(),after=trimSilkSource(s,spec,snapshot);
 assert.deepEqual(silkOperations(s,after),{replace:[{id:'s',path:[-30,0,'L',-12,0]}],
  add:[{id:'split_s',width:6,path:[12,0,'L',30,0]}],remove:[]});
 assert.deepEqual(silkOperations(after,s).remove,['split_s']);
 assert.deepEqual(readRecords(s).filter(r=>r.head.id!=='s'),readRecords(after).filter(r=>!['s','split_s'].includes(r.head.id)));
 const box=source({path:[-30,0,'L',30,0,30,40,-30,40,-30,0]});
 assert.deepEqual(silkOperations(box,trimSilkSource(box,spec,snapshot)),{
  replace:[{id:'s',path:[12,0,'L',30,0,30,40,-30,40,-30,0,-12,0]}],remove:[],add:[]});
 for(const x of [{locked:true},{path:['CIRCLE',0,0,15]},{layerId:1},{groupId:1},{path:[-30,0,'L',30,1]}])
  assert.throws(()=>trimSilkSource(source(x),spec,snapshot));
 for(const x of [{id:'p'},{id:'dot'},{cut:[-1,2]},{cut:[-40,12]},{conflicts:[]},{segment:1}]){
  assert.throws(()=>trimSilkSource(s,{...spec,trimSilk:[{...spec.trimSilk[0],...x}]},snapshot));
 }
});
test('silk trial rejects changed pad, copper, drill, marker or missing native proof',()=>{
 const trial=structuredClone(snapshot);
 trial.document.parentProjectUuid=trial.components[0].footprint.libraryUuid='trial';
 verifySilkTrial(spec,'board',snapshot,trial);
 for(const change of [s=>s.components[0].pads[0].number='2',s=>s.fills.push({}),s=>s.viaDrills[0].x++,
   s=>s.drc.findings.push({}),s=>s.drc.verified=false]){
  const altered=structuredClone(trial);change(altered);
  assert.throws(()=>verifySilkTrial(spec,'board',snapshot,altered));
 }
 assert.throws(()=>verifySilkTrial({...spec,drillProof:[]},'board',snapshot,trial));
});
