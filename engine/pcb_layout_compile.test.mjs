import test from 'node:test';
import {workflowCli} from '../test/cli_fixture.mjs';
import assert from 'node:assert/strict';
import {compilePcbLayout,projectPcbPoint,canonicalPcbSource} from './pcb_layout_compile.mjs';
import {readRecords} from './source_transaction.mjs';

function fixture(){
 const components=['P1','P2'].map((ref,i)=>({id:'part'+i,ref,x:i*100,y:0,rotation:0,layer:1,bbox:{minX:i*100-10,minY:-10,maxX:i*100+10,maxY:10},pads:[{id:'pad'+i,number:'1',net:'signal',x:i*100,y:0,bbox:{minX:i*100-5,minY:-5,maxX:i*100+5,maxY:5}}]}));
 const designators=components.map(c=>({id:c.id+'text',parent:c.id,ref:c.ref,value:c.ref,visible:true,fontSize:20,rotation:0,bbox:{minX:c.x-10,minY:20,maxX:c.x+10,maxY:40}}));
 const rows=[{head:{type:'DOCHEAD'},atom:{docType:'PCB',uuid:'board'}},{head:{type:'POLY',id:'outline'},atom:{layerId:11,path:['R',-100,100,400,200,0,39.3701]}}];
 for(const c of components){rows.push({head:{type:'COMPONENT',id:c.id},atom:{x:c.x,y:c.y,angle:0,layerId:1,attrs:{'Unique ID':c.id}}});rows.push({head:{type:'ATTR',id:c.id+'text'},atom:{parentId:c.id,key:'Designator',value:c.ref,valueVisible:true,fontSize:20,x:c.x-10,y:20,origin:'LEFT_BOTTOM',angle:0}});rows.push({head:{type:'PAD_NET',id:c.id+'net'},atom:{parentId:c.id,padNumber:'1',net:'signal'}});}
 return {source:rows.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)+'|').join('\n'),snapshot:{document:{uuid:'board'},components,designators,board:{bbox:{minX:-100,minY:-100,maxX:300,maxY:100},cornerRadiusMil:39.3701},drc:{verified:true,findings:[]}},plan:{cells:[{id:'functional',placements:[{ref:'P1',at:[0,0],rotation:90},{ref:'P2',to:'P1',side:'right'}]}],policy:{expectedConnectors:[],density:{minComponentUtilization:0.01}}}};
}
test('measured orthogonal attachment preserves every pad net and source binding',()=>{
 const f=fixture(),r=compilePcbLayout(f);
 assert.equal(r.report.deterministicPass,true,JSON.stringify(r.report));
 assert.equal(r.source.endsWith('|'),false,'record delimiter must not create a trailing empty PCB record');
 assert.deepEqual(projectPcbPoint({x:10,y:0},{x:0,y:0,rotation:0},{x:20,y:30,rotation:90}),{x:20,y:40});
 const padRecords=s=>readRecords(s).filter(x=>x.head.type==='PAD_NET').map(({head,atom})=>({head,atom}));
 assert.deepEqual(padRecords(r.source),padRecords(f.source));
 assert.equal(r.snapshot.designators.every(a=>a.rotation===0),true);
});
test('missing parts, stale poses, empty pads and invalid geometry fail before any live call',()=>{
 for(const corrupt of [f=>f.plan.cells[0].placements.pop(),f=>f.snapshot.components[0].x++,f=>f.snapshot.components[0].pads=[],f=>f.plan.cells[0].placements[1].gapMil=10]){
  const f=fixture();corrupt(f);assert.throws(()=>compilePcbLayout(f));
 }
});
test('source persistence retains changed binding and placement while ignoring only transient headers',()=>{
 const f=fixture(),rows=readRecords(f.source);rows[0].atom.updateTime=123;
 const s=rows=>rows.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)+'|').join('\n');
 assert.equal(canonicalPcbSource(f.source),canonicalPcbSource(s(rows)));
 rows[2].atom.x=1;assert.notEqual(canonicalPcbSource(f.source),canonicalPcbSource(s(rows)));
});
test('an unoutlined baseline receives exactly one deterministic source outline',()=>{
 const f=fixture();f.source=f.source.split('\n').filter(l=>!l.includes('"type":"POLY"')).join('\n');f.snapshot.board=null;
 const a=compilePcbLayout(f),b=compilePcbLayout(f);
 assert.equal(a.report.deterministicPass,true);assert.equal(a.source,b.source);
 assert.equal(readRecords(a.source).filter(r=>r.head.type==='POLY').length,1);
});
test('mechanical datum constrains the outline without relaxing pad clearance',()=>{
 const f=fixture();
 f.plan.board={bbox:{minX:-40,minY:-50,maxX:120,maxY:60}};
 const c=compilePcbLayout(f);
 assert.deepEqual(c.snapshot.board.bbox,f.plan.board.bbox);
 assert.ok(c.report.deterministicPass);
 f.plan.board.bbox.minX=-11;
 assert.ok(compilePcbLayout(f).report.results.some(r=>r.deviations.some(d=>d.kind==='pad-edge-clearance')));
 f.plan.board.bbox.maxY=null;
 assert.throws(()=>compilePcbLayout(f),/mechanical/);
});
test('offline edge projection requires an identified moved pad, rule and clearance, never changes native evidence',()=>{
 for(const mode of ['resolved','missing','rule','tight','unrelated']){
  const f=fixture(),rows=readRecords(f.source);
  rows[1].atom.width=10;
  rows.push({head:{type:'RULE',id:JSON.stringify(['RULE','SAFE','base'])},atom:{ruleState:'DEFAULT',ruleContext:{safeSpacing:[{layerId:1,isOpen:true,content:[[mode==='tight'?100:12]]}]}}});
  f.source=rows.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)+'|').join('\n');
  f.snapshot.components[1].pads[0].layer=1;
  f.snapshot.drc.findings.push({errorType:'Clearance Error',errorObjType:mode==='unrelated'?'Pad to Pad':'Board Outline to SMD Pad',objs:['outline',mode==='missing'?'none':'pad1'],ruleName:mode==='rule'?'other':'base'});
  const c=compilePcbLayout(f);
  assert.equal(c.report.deterministicPass,mode==='resolved',mode);
  assert.equal(c.report.projectedEdgeClearances.length,mode==='resolved'?1:0);
  assert.equal(c.snapshot.drc.findings.length,1);
  assert.ok(c.baselineReport.deviationCount>0);
 }
});
test('group placement projects a closed rectangular layer 11 polyline with the native subtype',()=>{
 const f=fixture();f.plan.placementMethod='commandGroup';
 f.source=f.source.replace('"layerId":11','"layerId":11,"polyType":"BOARD_OUTLINE"');
 const line=readRecords(compilePcbLayout(f).source).find(r=>r.head.type==='POLY').atom;
 assert.equal(line.polyType,'NORMAL');assert.equal(line.layerId,11);assert.equal(line.path[0],'R');
});
test('reopen preserves signed component quarter turns, other changes stay significant',()=>{
 const turn=a=>canonicalPcbSource(JSON.stringify({type:'COMPONENT',id:'p'})+'||'+JSON.stringify({angle:a}));
 assert.equal(turn(270),turn(-90));assert.notEqual(turn(90),turn(-90));assert.notEqual(turn(270.001),turn(-90));
});
test('a stationary label at a quantization boundary keeps its exact saved anchor',()=>{
 const f=fixture(),c=compilePcbLayout(f),a=c.snapshot.designators[0];
 const rows=readRecords(c.source),label=rows.find(r=>r.head.id===a.id);
 label.atom.x=a.x=Number((label.atom.x+0.0001).toFixed(4));
 const source=rows.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
 const next=compilePcbLayout({snapshot:c.snapshot,source,plan:f.plan});
 assert.equal(next.snapshot.designators[0].x,a.x);
});
test('compact attachment uses the array floor only for an aligned same-cell pair',()=>{
 const f=fixture(),[a,b]=f.plan.cells[0].placements;
 a.rotation=0;b.gapMil=20;
 f.plan.policy.passiveArrays=[{id:'pair',members:[a.ref,b.ref],axis:'x',maxGapMil:24}];
 const result=compilePcbLayout(f);
 assert.equal(result.report.deterministicPass,true,JSON.stringify(result.report));
 for(const change of [{offsetMil:1},{rotation:90},{gapMil:19},{side:'top'}]){
  const bad=structuredClone(f);
  Object.assign(bad.plan.cells[0].placements[1],change);
  assert.throws(()=>compilePcbLayout(bad),/clearance/);
 }
 delete f.plan.policy.passiveArrays;
 assert.throws(()=>compilePcbLayout(f),/clearance/);
});

test('offline spacing prediction must bind both moved device boxes and a real rule',()=>{
 for(const mode of ['ok','unknown','rule','narrow']){
  const f=fixture();
  f.plan.cells[0].placements[1].gapMil=55;
  f.snapshot.drc.findings.push({errorType:'Clearance Error',errorObjType:'Device to Device',objs:['part0',mode==='unknown'?'none':'part1'],ruleName:'spacing'});
  if(mode!=='rule')f.source+='\n'+JSON.stringify({type:'RULE',id:JSON.stringify(['RULE','OTHER','spacing'])})+'||'+JSON.stringify({ruleState:'DEFAULT',ruleContext:{deviceClearance:mode==='narrow'?70:5}})+'|';
  const c=compilePcbLayout(f);
  assert.equal(c.report.projectedDeviceClearances.length,mode==='ok'?1:0);
  assert.equal(c.snapshot.drc.findings.length,1);
 }
});

test('routed label translation clears the measured drill without touching copper or component poses',()=>{
 const f=fixture();
 f.source+='\n{"type":"VIA","id":"hole"}||{"centerX":11,"centerY":30,"holeDiameter":6}|';
 f.snapshot.designators[0].x=-10;f.snapshot.designators[0].y=20;
 f.plan={kind:'silk',placementMethod:'commandGroup',moves:[{ref:'P1',x:-16,y:20}],policy:f.plan.policy};
 const r=compilePcbLayout(f);
 const hit=r.baselineReport.results.flatMap(x=>x.deviations).find(x=>x.kind==='designator-over-via-drill');
 assert.equal(hit.ref,'P1');assert.equal(hit.hole.id,'hole');assert.equal(hit.gapMil,-2);
 assert.equal(r.report.deviationCount,r.baselineReport.deviationCount-1);
 const fixed=s=>readRecords(s).filter(x=>x.head.id!=='part0text').map(({head,atom})=>({head,atom}));
 assert.deepEqual(fixed(r.source),fixed(f.source));
 f.plan.moves.push(f.plan.moves[0]);assert.throws(()=>compilePcbLayout(f),/translation/);
 f.plan.moves.pop();f.source=f.source.replace('holeDiameter":6','holeDiameter":0');
 assert.throws(()=>compilePcbLayout(f),/drill geometry/);
});

test('PCB CLI delta uses the complete gates and preserves both green and blocked exits',async t=>{
 const {mkdtempSync,writeFileSync,readFileSync,rmSync}=await import('node:fs');
 const {spawnSync}=await import('node:child_process');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const dir=mkdtempSync(join(tmpdir(),'pcb-delta-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const {snapshot,source,plan}=fixture();
 snapshot.sourceArtifact=join(dir,'source.txt');
 writeFileSync(snapshot.sourceArtifact,source);
 writeFileSync(join(dir,'pcb-snapshot.json'),JSON.stringify(snapshot));
 const file=join(dir,'plan.json'),cli=workflowCli(dir);
 for(const blocked of [false,true]){
  if(blocked)plan.policy.density.minComponentUtilization=0.95;
  writeFileSync(file,JSON.stringify(plan));
  const launch=args=>spawnSync(process.execPath,[cli,'pcb-compile',file,...args],{
    encoding:'utf8',env:{...process.env,EASYEDA_ARTIFACT_DIR:dir,EASYEDA_CLI:'missing',EASYEDA_EFFICIENCY:'0'}});
  const ordinary=launch([]),compact=launch(['--delta']);
  assert.equal(ordinary.status,blocked?1:0,ordinary.stderr);
  assert.equal(compact.status,ordinary.status,compact.stderr);
  const original=JSON.parse(ordinary.stdout),view=JSON.parse(compact.stdout);
  assert.equal(view.candidateDeviation,original.deviation);
  assert.equal(view.deterministicPass,!blocked);
  assert.equal(JSON.parse(readFileSync(view.fullReport,'utf8')).deviationCount,original.deviation);
  assert.equal(view.totals.afterOnly+view.totals.retained,original.findings.reduce((n,r)=>n+r.deviations.length,0));
 }
});
