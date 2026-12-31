import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {planLocalSignalRename} from './source_signal_names.mjs';
import {measuredCandidateLabels} from './candidate_preflight.mjs';
import {parseNetLabels} from './source_labels.mjs';

function fixture(){
  const records=[{head:{type:'DOCHEAD'},atom:{docType:'SCH_PAGE',uuid:'abc'}}];
  const model={components:[{designator:'X'},{designator:'Y'}],netflags:[]};
  for(const id of ['a','b']){
    const x=id==='a'?20:40;
    records.push({head:{id,type:'WIRE'},atom:{}},
      {head:{id:id+'t',type:'ATTR'},atom:{key:'NET',parentId:id,value:'A',valueVisible:true,x,y:-25,align:'LEFT_BOTTOM'}});
    model.netflags.push({sourceAttrId:id+'t',wireId:id,net:'A'});
  }
  const evidence={highSpeedProfiles:[{pairs:[{positive:'B',negative:'C'}]}],
    functionalTopologyProfiles:[{components:[{ref:'X',pins:{1:{nets:['A']}}}]}]};
  const signals=[{before:'A',after:'Z',source:'pin table',endpoints:['X.1','Y.2']}];
  return {records,options:{model,evidence,signals,nets:{X:{1:'A'},Y:{2:'A',3:'D'}}}};
}

test('local signal renaming covers every stub and cannot split or merge nets',()=>{
  const {records,options}=fixture();
  const plan=planLocalSignalRename(records,options);
  assert.deepEqual([...plan.edit.values()].map(a=>a.value),['Z','Z']);
  assert.deepEqual(plan.pinNetChanges.map(p=>p.ref),['X','Y']);
  const name=e=>e.functionalTopologyProfiles[0].components[0].pins[1].nets[0];
  assert.equal(name(plan.tokenEvidenceAfter),'Z');
  assert.equal(name(options.evidence),'A');
  for(const after of ['B','d','GND']){
    assert.throws(()=>planLocalSignalRename(records,{...options,signals:[{...options.signals[0],after}]}),/colliding/);
  }
  options.nets.X[4]='A';
  assert.throws(()=>planLocalSignalRename(records,options),/endpoint/);
  delete options.nets.X[4];
  options.model.netflags.pop();
  assert.throws(()=>planLocalSignalRename(records,options),/coverage/);
});

test('detached label geometry is bound to all candidate bytes and exact styles',t=>{
  const dir=mkdtempSync(join(tmpdir(),'labels-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'capture.json');
  const s=fixture().records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  const rows=parseNetLabels(s).map(({sourceAttrId:id,wireId,net,x,y,align,rotation,style,bbox})=>
    ({id,wireId,net,x,y,align,rotation,style,bbox}));
  const save=()=>writeFileSync(file,JSON.stringify({ok:true,value:{doc:{uuid:'abc',documentType:1},
    pageSource:s,geometry:{_requireRenderedLabels:true,_netLabelGeometry:rows}}}));
  save();
  assert.equal(measuredCandidateLabels(s,file).length,2);
  assert.throws(()=>measuredCandidateLabels(s.replace('20','30'),file),/source mismatch/);
  rows[0].style.fontSize=90;save();
  assert.throws(()=>measuredCandidateLabels(s,file),/Invalid measured/);
  rows.pop();save();
  assert.throws(()=>measuredCandidateLabels(s,file),/incomplete/);
});
