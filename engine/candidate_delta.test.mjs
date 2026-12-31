import test from 'node:test';
import assert from 'node:assert/strict';
import {candidateDelta} from './candidate_delta.mjs';

test('equal-count regressions are visible across both domains, stable field order and repeated rows are respected',()=>{
  for(const pcb of [true,false]){
    const make=deviations=>pcb?{results:[{id:'PCB-X',pass:false,deviations}],deviationCount:3}:
      {tier2:[{token:'T-X',conform:false,deviations}],deviationCount:3};
    const item={ref:'part',at:[1,2]};
    const before=make([item,item,{ref:'peer'}]);
    const after=make([{at:[1,2],ref:'part'},{ref:'part',at:[2,1]},{ref:'peer'}]);
    const raw=JSON.stringify([before,after]);
    const result=candidateDelta(before,after);
    assert.deepEqual(result.totals,{beforeOnly:1,afterOnly:1,retained:2});
    assert.deepEqual(result.rules[0].firstAfterOnly.at,[2,1]);
    assert.deepEqual(result.rules[0].firstBeforeOnly.at,[1,2]);
    assert.equal(result.nativeDrc,'requires-live-verification');
    assert.equal(JSON.stringify([before,after]),raw);
  }
});

test('scope changes and missing coverage never count as passing, comparison precedes display clipping',()=>{
  const d={kind:'spacing',details:'~'.repeat(800)};
  const before={tier1:{token:'T-DRC',conform:false,deviations:[d]},tier2:[{token:'T-X',conform:false,deviations:[]}]};
  const after={tier1:{token:'T-DRC',conform:false,deviations:[{...d,details:d.details+'x'}]},tier2:[{token:'T-Y',conform:true,deviations:[]}]};
  const delta=candidateDelta(before,after);
  assert.equal(delta.rules[0].firstAfterOnly.truncated,true);
  assert.equal(delta.totals.afterOnly,1);
  assert.equal(delta.rules.find(r=>r.rule==='T-X').afterPass,null);
  assert.equal(delta.rules.find(r=>r.rule==='T-Y').beforePass,null);
});

test('schematic CLI delta keeps the offline verdict, full diagnostics and blocked exit',async t=>{
  const {mkdtempSync,writeFileSync,readFileSync,rmSync}=await import('node:fs');
  const {spawnSync}=await import('node:child_process');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {createWorkflowReceipt}=await import('./workflow_receipt.mjs');
  const dir=mkdtempSync(join(tmpdir(),'sch-delta-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const write=(name,value)=>{
    const file=join(dir,name);writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));return file;
  };
  const document={uuid:'page',documentType:1,parentProjectUuid:'project'};
  const source=[['DOCHEAD','head',{docType:'SCH_PAGE',uuid:document.uuid}],
    ['COMPONENT','item',{x:40,y:-40}],['ATTR','ref',{parentId:'item',key:'Designator',value:'part'}]]
    .map(([type,id,data])=>JSON.stringify({type,id})+'||'+JSON.stringify(data)+'|').join('\n');
  const tokenEvidenceText=JSON.stringify({moduleRegions:[{id:'module',members:['part']}],cellRegions:[{id:'cell',members:['part']}],
    sheetBounds:{minX:0,minY:0,maxX:200,maxY:200},titleBlockKeepout:{minX:180,minY:0,maxX:200,maxY:20}});
  const model={components:[{id:'item',designator:'part',x:40,y:40,pins:[],attrs:[],bbox:{minX:30,minY:30,maxX:50,maxY:50}}],wires:[],netflags:[],texts:[],rectangles:[]};
  const live={geometryArtifact:write('geometry',model),
    netlistArtifact:write('netlist',{components:{item:{props:{Designator:'part'},pinInfoMap:{}}}}),
    tier1:{token:'T-DRC',conform:true,detail:{error:0,warn:0,info:0}},tier2:[],coverage:{complete:true},
    drc:{error:0,warn:0,info:0,evidence:{verified:true}},deviationCount:0};
  const tokenEvidencePath=write('evidence',tokenEvidenceText);
  const contextText=JSON.stringify({document,artifacts:{source:write('source',source),pinOwners:write('pins',{}),
    report:write('report',{document,live,componentTypes:{item:'part'}}),tokenEvidence:tokenEvidencePath}});
  write('workflow-context.json',contextText);
  write('workflow-preflight-receipt.json',createWorkflowReceipt({repo:process.cwd(),documentUuid:document.uuid,source,
    contextText,tokenEvidenceText,tokenEvidencePath}));
  const plan=write('plan.mjs','export default ()=>({predictCandidate:async()=>({model:'+JSON.stringify(model)+',nets:{part:{}}})});');
  const compile=args=>spawnSync(process.execPath,['compile.mjs',plan,...args],{encoding:'utf8',env:{...process.env,
    EASYEDA_ARTIFACT_DIR:dir,EASYEDA_TOKEN_EVIDENCE:tokenEvidencePath,EASYEDA_EFFICIENCY:'0',EASYEDA_REPAIR_STAGE:'0',EASYEDA_CLI:'missing'}});
  const full=compile([]),delta=compile(['--delta']);
  const line=delta.stdout.split('\n').find(l=>l.startsWith('{"prewritePass"'));
  assert.ok(line,delta.stderr);
  const view=JSON.parse(line);
  assert.equal(delta.status,full.status);
  assert.equal(delta.status,1);
  assert.equal(view.prewritePass,false);
  const report=JSON.parse(readFileSync(view.fullReport,'utf8'));
  assert.deepEqual(view.rules,candidateDelta(live,report).rules);
  assert.equal(view.candidateDeviation,report.deviationCount);
  assert.ok(view.rules.length);
});
