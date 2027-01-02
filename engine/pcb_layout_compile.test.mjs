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
test('fixed mechanical datum preserves the native curve and primitive type in grouped placement',()=>{
 const f=fixture();
 const path=['R',-100,100,400,200,0,50];
 f.source=f.source.replace('39.3701]','50]').replace('"layerId":11','"layerId":11,"polyType":"BOARD_OUTLINE"');
 f.snapshot.board.source=path;
 f.snapshot.board.cornerRadiusMil=50;
 f.snapshot.outlineCoverage={complete:true,sourceCount:1,supportedCount:1};
 f.plan.policy.cornerRadiusMil=50;
 f.plan.board={bbox:{...f.snapshot.board.bbox},preserveOutline:true};
 f.plan.placementMethod='commandGroup';
 const result=compilePcbLayout(f);
 assert.deepEqual(result.snapshot.board.source,path);
 assert.deepEqual(readRecords(result.source)[1].atom,readRecords(f.source)[1].atom);
 f.plan.board.bbox.minX++;
 assert.throws(()=>compilePcbLayout(f),/measured datum/);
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

test('full placement retires only enumerated obsolete routing and preserves pin bindings',async()=>{
 const {pcbHash}=await import('./pcb_layout_compile.mjs');
 const f=fixture();
 f.source=f.source.replace('"valueVisible":true','"valueVisible":false,"fontFamily":"default","strokeWidth":3');
 f.snapshot.designators[0].visible=false;
 f.source+='\n{"type":"LINE","id":"obsolete"}||{"layerId":1}|';
 f.snapshot.routeLines=[{id:'obsolete'}];
 f.snapshot.drc.findings=[{errorType:'Safe Spacing',obj1:'obsolete',obj2:'pad1'}];
 const manifest=f.plan.retireRouting={baseHash:pcbHash(canonicalPcbSource(f.source)),reason:'new footprint arrangement',objects:[{type:'LINE',id:'obsolete'}],reveal:['P1']};
 const c=compilePcbLayout(f);
 assert.ok(c.report.deterministicPass);
 assert.equal(c.snapshot.routeLines.length,0);
 assert.equal(c.snapshot.designators[0].visible,true);
 assert.equal(c.report.projectedEdgeClearances[0].retired[0],'obsolete');
 assert.equal(readRecords(c.source).filter(r=>r.head.type==='PAD_NET').length,2);
 assert.throws(()=>compilePcbLayout({...f,source:f.source.replace('obsolete','changed')}),/stale/);
 manifest.objects.push({type:'COMPONENT',id:'part0'});
 assert.throws(()=>compilePcbLayout(f),/Unsafe/);
});

test('fixed placements keep measured silk on request and reject stale anchors',()=>{
 const f=fixture();
 const a=f.snapshot.designators[0];Object.assign(a,{x:-10,y:20});
 f.plan.preserveFixedLabels=true;
 f.plan.cells[0].placements[0].rotation=0;
 f.plan.policy.preservedPositions={P1:{x:0,y:0,rotation:0,layer:1}};
 assert.deepEqual(compilePcbLayout(f).snapshot.designators[0],a);
 a.x++;
 assert.throws(()=>compilePcbLayout(f),/Stale fixed label/);
});
test('a compact opposite-face cell preserves identity and reflects a rotated SMD with an assembly-only label',()=>{
 const f=fixture(),op=f.plan.cells[0].placements;
 f.source=f.source.replaceAll('"key":"Designator"','"layerId":3,"key":"Designator"');
 f.plan.placementMethod='commandGroup';
 op[0].annotationOffset=[-10,20];
 op[1]={ref:'P2',offset:[80,0],rotation:90,layer:2};
 Object.assign(f.plan.policy,{assemblyOnly:['P2'],bottomSideExceptions:['P2']});
 const pad=f.snapshot.components[1].pads[0];
 Object.assign(pad,{layer:1,y:3});
 const r=compilePcbLayout(f);
 assert.equal(r.report.deterministicPass,true,JSON.stringify(r.report));
 assert.equal(r.snapshot.components[1].pads[0].x,83);
 assert.deepEqual(r.snapshot.designators.map(a=>[a.visible,a.layer,a.x,a.y]),[[true,3,-10,20],[false,4,80,0]]);
 op[1].annotationOffset=[1,2];assert.throws(()=>compilePcbLayout(f),/designator offset/);
 delete op[1].annotationOffset;
 pad.layer=12;assert.throws(()=>compilePcbLayout(f),/assembly face/);
 op[1].offset=[0,NaN];assert.throws(()=>compilePcbLayout(f),/cell offset/);
});
import {assemblyAccess} from './pcb_placement_qc.mjs';
test('assembly clearance catches same-face rework and opposite-face projections separately',()=>{
 const s=fixture().snapshot,options=[{ref:'P1',clearanceMil:90,oppositeMil:20}];
 assert.equal(assemblyAccess(s.components,options)[0].gap,80);
 s.components[1].layer=2;
 assert.deepEqual(assemblyAccess(s.components,options),[]);
 s.components[1].bbox=s.components[0].bbox;
 assert.equal(assemblyAccess(s.components,options)[0].other,'P2');
 assert.equal(assemblyAccess([],options)[0].kind,'invalid-assembly-access');
});
test('rotated lower-side SMD can return to the upper face without changing its net',()=>{
 const f=fixture(),[a,b]=f.snapshot.components;
 const rows=readRecords(f.source);
 for(const {head,atom}of rows){
  if(head.id===b.id)Object.assign(atom,{layerId:2,angle:90});
  if(atom.key==='Designator')atom.layerId=atom.parentId===b.id?4:3;
 }
 f.source=rows.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)+'|').join('\n');
 rows.push({head:{type:'ATTR',id:'hidden'},atom:{key:'Footprint',angle:90,layerId:4,parentId:b.id,x:null,y:null,value:'package'}});
 f.source=rows.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)+'|').join('\n');
 Object.assign(b,{layer:2,rotation:90});Object.assign(b.pads[0],{x:103,layer:2});
 f.plan.placementMethod='commandGroup';
 f.plan.cells[0].placements=[{ref:a.ref,at:[0,0],annotationOffset:[-10,20]},{ref:b.ref,offset:[80,0],rotation:0,layer:1}];
 f.plan.policy.assemblyOnly=[b.ref];
 const result=compilePcbLayout(f),q=result.snapshot.components[1].pads[0];
 assert.deepEqual([q.layer,q.x,q.y,q.net],[1,80,3,'signal']);
 assert.equal(result.snapshot.designators[1].layer,3);
 assert.equal(readRecords(result.source).find(r=>r.head.id===b.id).atom.layerId,1);
 assert.equal(readRecords(result.source).find(r=>r.head.id==='hidden').atom.angle,0);
});

import {remountPassives} from './pcb_pose.mjs';
test('a routed face change binds two selected nets and transforms the measured pads and hidden assembly label',()=>{
 const {snapshot,source}=fixture(),c=snapshot.components[0];
 c.pads=[-1,1].map((d,i)=>({id:'t'+i,x:d*4,y:d*2,number:String(i+1),layer:1,type:0,net:'n'+i,
  bbox:{minX:d*4-1,maxX:d*4+1,minY:d*2-1,maxY:d*2+1}}));
 snapshot.designators[0].visible=false;
 const records=readRecords(source),label=records.find(r=>r.head.id===c.id+'text');
 Object.assign(label.atom,{valueVisible:false,layerId:3});
 const plan={policy:{assemblyOnly:[c.ref]},remounts:[{ref:c.ref,x:30,y:20,rotation:90,layer:2}]};
 const selected=new Set(['n0','n1']);
 const project=(p=plan,s=selected)=>remountPassives(structuredClone(records),snapshot,p,s);
 assert.throws(()=>project(plan,new Set(['n0'])),/Unsupported routed/);
 assert.throws(()=>project({...plan,policy:{...plan.policy,preservedPositions:{[c.ref]:{x:0,y:0}}}}),/Unsupported routed/);
 assert.throws(()=>project({...plan,remounts:plan.remounts.concat(plan.remounts)}),/Unsupported routed/);
 const result=project();
 assert.deepEqual(result.snapshot.components[0].pads.map(p=>[p.net,p.x,p.y,p.layer]),[['n0',28,16,2],['n1',32,24,2]]);
 assert.equal(result.snapshot.designators[0].layer,4);
 assert.equal(result.moved[0].layer,2);
 assert.equal(c.layer,1);
});
test('same-side four pad rotation preserves a shared return and requires all three nets',()=>{
 const {snapshot,source}=fixture(),c=snapshot.components[0];
 c.pads=['a','b','a','c'].map((net,i)=>({net,x:i,y:0,id:'term'+i,layer:1,type:0,number:String(i+1),bbox:{minX:i-.25,minY:-.25,maxX:i+.25,maxY:.25}}));
 snapshot.designators[0].visible=false;
 const records=readRecords(source),label=records.find(r=>r.head.id===c.id+'text');
 Object.assign(label.atom,{valueVisible:false,layerId:3});
 const project=(layer,scope)=>remountPassives(structuredClone(records),snapshot,
  {policy:{assemblyOnly:[c.ref]},remounts:[{ref:c.ref,x:0,y:0,rotation:90,layer}]},new Set(scope));
 assert.throws(()=>project(2,'abc'),/Unsupported routed/);
 assert.throws(()=>project(1,'bc'),/Unsupported routed/);
 assert.deepEqual(project(1,'abc').snapshot.components[0].pads.map(p=>[p.net,p.y]),[['a',0],['b',1],['a',2],['c',3]]);
});

test('a pinned assembly datum can translate only between measured and declared poses with full pad binding',()=>{
 const {snapshot,source}=fixture(),c=snapshot.components[0];
 c.pads=['a','b','a','c'].map((net,i)=>({net,x:i,y:0,id:'term'+i,layer:1,type:0,number:String(i+1),bbox:{minX:i-.25,minY:-.25,maxX:i+.25,maxY:.25}}));
 snapshot.designators[0].visible=false;
 const records=readRecords(source);
 Object.assign(records.find(r=>r.head.id===c.id+'text').atom,{valueVisible:false,layerId:3});
 const from={x:0,y:0,rotation:0,layer:1},to={...from,y:-10};
 const plan={policy:{assemblyOnly:[c.ref],preservedPositions:{[c.ref]:to}},
  routedDevices:{[c.ref]:{id:c.id,pads:c.pads}},remounts:[{ref:c.ref,from,...to}]};
 const project=p=>remountPassives(structuredClone(records),snapshot,p,new Set('abc'));
 assert.equal(project(plan).snapshot.components[0].pads[0].y,-10);
 for(const change of [{from:undefined},{from:{...from,x:1}},{y:-9},{layer:2}]){
  assert.throws(()=>project({...plan,remounts:[{...plan.remounts[0],...change}]}),/Unsupported routed/);
 }
 assert.throws(()=>project({...plan,routedDevices:{}}),/Unsupported routed/);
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

import {routeEdit} from './pcb_route_edit.mjs';
test('routing can align a hidden passive and turn its terminals only on its original face with both nets',()=>{
 const {snapshot,source}=fixture(),c=snapshot.components[0];
 c.pads=[-1,1].map((d,i)=>({id:'end'+i,x:d*4,y:0,number:String(i+1),layer:1,type:0,net:'n'+i,
  bbox:{minX:d*4-1,maxX:d*4+1,minY:-1,maxY:1}}));
 snapshot.designators[0].visible=false;
 const rows=readRecords(source);
 rows.push({head:{type:'POUR',id:'plane'},atom:{layerId:15}});
 Object.assign(rows.find(r=>r.head.id===c.id+'text').atom,{valueVisible:false,layerId:3});
 const plan={policy:{assemblyOnly:[c.ref],routeLimits:[{net:'n0',layer:1,maxBends:0}]},
  lines:[['n0',1,6,34,20,44,20],['n1',1,6,26,20,16,20]],placements:[{ref:c.ref,x:30,y:20,rotation:180}]};
 const project=(patch={})=>routeEdit({source,records:structuredClone(rows),snapshot,plan:{...plan,...patch}});
 const {next,moved}=project();
 assert.deepEqual(next.components[0].pads.map(p=>[p.net,p.x,p.y,p.layer]),[['n0',34,20,1],['n1',26,20,1]]);
 assert.equal(moved[0].layer,1);
 assert.equal(next.designators[0].visible,false);
 assert.equal(snapshot.components[0].x,0);
 assert.throws(()=>project({lines:plan.lines.slice(1)}),/Unsupported routed/);
 assert.throws(()=>project({placements:[{...plan.placements[0],layer:2}]}),/Invalid routed/);
 rows.find(r=>r.head.id===c.id).atom.locked=true;
 assert.throws(()=>project(),/Unsupported routed/);
});

import {padInteriorTees} from './pcb_route_edit.mjs';
import {checkAppendResidue} from './pcb_restore_copper.mjs';
test('failed append identifies only recorded residues on both sides of restoration',()=>{
 const report=()=>({results:[],deterministicPass:true,deviationCount:0});
 const removed={LINE:['bad'],VIA:['hole']},a=report(),b=report();
 const keep={id:'prior',net:'bus',x:5,y:0};
 const before={routeLines:[keep,{...keep,id:'bad'}],viaDrills:[{...keep,id:'hole',x:9}]};
 assert.equal(checkAppendResidue(a,before,removed),2);
 assert.equal(a.deviationCount,2);assert.equal(a.deterministicPass,false);
 assert.deepEqual(a.results[0].deviations.map(t=>[t.id,t.at]),[['bad',[5,0]],['hole',[9,0]]]);
 assert.equal(checkAppendResidue(b,{routeLines:[keep],viaDrills:[]},removed),0);
 assert.equal(b.deterministicPass,true);
});
test('new pad spans flag intermediate centres in either direction but allow separate pad landings',()=>{
 const pads=[0,50,100,150].map(y=>({x:0,y,net:'bus',layer:1,type:0,id:String(y),bbox:{minX:-10,maxX:10,minY:y-10,maxY:y+10}}));
 const line=(y,Y,x=0)=>['bus',1,6,x,y,x,Y];
 for(const span of [line(0,150),line(150,0)]){
  assert.deepEqual(padInteriorTees([span],[span],pads).map(i=>[i.kind,i.at]),
   [50,100].map(y=>['pad-chain-interior-split',[0,y]]));
  assert.deepEqual(padInteriorTees([span],[],pads),[]);
 }
 for(const traces of [[line(0,45),line(55,95),line(105,150)],[line(0,150,4)]])
  assert.deepEqual(padInteriorTees(traces,traces,pads),[]);
});
test('a new pad-to-via span through another pad centre identifies the native split in either direction',()=>{
 const pads=[0,20].map(x=>({net:'a',type:0,layer:1,id:'p'+x,x,y:.02,bbox:{minX:x-5,maxX:x+5,minY:-5,maxY:5}}));
 const vias=[['a',40,0,8,4]];
 const check=(segments,v=vias)=>padInteriorTees(segments,segments,pads,v);
 for(const [a,b] of [[0,40],[40,0]]){
  const span=['a',1,4,a,0,b,0];
  const [issue]=check([span]);
  assert.equal(issue.kind,'pad-via-interior-split');
  assert.equal(issue.pad,'p20');
  assert.deepEqual(issue.via,[40,0]);
  assert.deepEqual(check([span],[]),[]);
 }
 assert.deepEqual(check([['a',1,4,0,0,18,0],['a',1,4,22,0,40,0]]),[]);
 assert.deepEqual(check([['a',2,4,0,0,40,0]]),[]);
});
test('a newly generated tee within a surface pad reports the interior stub before native splitting',()=>{
 const pads=[{net:'a',layer:1,type:0,id:'p',bbox:{minX:0,minY:0,maxX:24,maxY:24}}];
 const leg=['a',1,5,12,18,40,18],trunk=['a',1,5,12,52,12,12];
 const split=[['a',1,5,12,52,12,18],['a',1,5,12,18,12,12]];
 for(const segments of [[trunk],split]){
  const [d]=padInteriorTees([leg,...segments],segments,pads);
  assert.equal(d.pad,'p');assert.deepEqual(d.at,[12,18]);assert.deepEqual(d.stub,[12,12]);
 }
 for(const lines of [[leg,split[0]],[leg,['a',1,5,6,52,6,12]],[leg,['a',2,5,12,52,12,12]]])
  assert.deepEqual(padInteriorTees(lines,lines,pads),[]);
 assert.deepEqual(padInteriorTees([leg,trunk],[],pads),[]);
});

test('two added collinear ends at one pad can be lost during editor reload',()=>{
 const pad={type:0,layer:1,net:'test',id:'p',bbox:{minX:-10,minY:-10,maxX:10,maxY:10}};
 const line=(a,b)=>['test',1,8,0,a,0,b];
 for(const pair of [[line(-20,1),line(1,20)],[line(20,1),line(-20,1)],[line(1,-20),line(1,6)]]){
  const hits=padInteriorTees(pair,pair,[pad]);
  assert.equal(hits.length,1);assert.equal(hits[0].kind,'collinear-pad-split');
  assert.deepEqual(hits[0].at,[0,1]);assert.equal(hits[0].pad,pad.id);
  assert.deepEqual(padInteriorTees(pair,pair.slice(1),[pad]),[]);
 }
 for(const pair of [[line(-20,-4),line(4,20)],[line(-20,11),line(11,20)],[line(-20,0),['test',1,8,0,0,20,20]]])
  assert.deepEqual(padInteriorTees(pair,pair,[pad]),[]);
});

test('a same-width bridge split at a new off-pad tee identifies both terminals in either direction',()=>{
 const pads=[0,60].map(x=>({net:'sig',type:0,layer:1,id:'pad'+x,bbox:{minX:x-9,maxX:x+9,minY:-9,maxY:9}}));
 const line=(x,y,X,Y)=>['sig',1,8,x,y,X,Y];
 const branch=line(40,0,40,-45);
 const a=line(0,0,40,0),b=line(40,0,60,0);
 for(const data of [[a,b,branch],[branch,line(60,0,40,0),line(40,0,0,0)]]){
  const hits=padInteriorTees(data,data,pads);
  assert.equal(hits.length,1);assert.equal(hits[0].kind,'split-pad-bridge');
  assert.deepEqual(hits[0].pads.sort(),['pad0','pad60']);
  assert.deepEqual(hits[0].at,[40,0]);
 }
 for(const data of [[a,b],[a,branch],[a,b,line(40,0,45,0)],[line(0,0,60,0),line(60,-5,60,-30)]])
  assert.deepEqual(padInteriorTees(data,data,pads),[]);
 assert.deepEqual(padInteriorTees([a,b,branch],[a,b],pads),[]);
});

test('a single bound placement batch checks interacting cells and fails closed on stale or incomplete inputs',async t=>{
 const {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync}=await import('node:fs');
 const {spawnSync}=await import('node:child_process');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {publishBrief}=await import('./design_brief.mjs');
 const dir=mkdtempSync(join(tmpdir(),'cells-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const {snapshot,source,plan}=fixture();
 const document={...snapshot.document,parentProjectUuid:'project',documentType:3},capturedAt=new Date().toISOString();
 const artifacts={source:join(dir,'source.txt'),snapshot:join(dir,'pcb-snapshot.json')};
 writeFileSync(artifacts.source,source);
 writeFileSync(artifacts.snapshot,JSON.stringify({...snapshot,document,capturedAt}));
 writeFileSync(join(dir,'pcb-context.json'),JSON.stringify({schema:'easyeda-harness-pcb-context/v1',
   document,capturedAt,artifacts,actionQueue:[],state:{}}));
 publishBrief(dir,true);
 const file=join(dir,'plan.json'),cli=workflowCli(dir);
 const run=()=>{
  writeFileSync(file,JSON.stringify(plan));
  return spawnSync(process.execPath,[cli,'batch',file,'--pcb','board'],{encoding:'utf8',
    env:{...process.env,EASYEDA_ARTIFACT_DIR:dir,EASYEDA_CLI:'missing',EASYEDA_EFFICIENCY:'0',
      EASYEDA_DOCUMENT_UUID:'board',EASYEDA_PROJECT_UUID:'project'}});
 };
 plan.cells=snapshot.components.map((c,i)=>({id:'cell'+i,placements:[{ref:c.ref,at:[i*100,0]}]}));
 const green=run();
 assert.equal(green.status,0,green.stderr+green.stdout);
 const result=JSON.parse(green.stdout);
 assert.equal(result.cells.length,2);
 assert.equal(result.cells[0].pads,1);
 assert.equal(JSON.parse(readFileSync(result.fullBatch)).cells[1].id,'cell1');
 plan.cells[1].placements[0].at=[10,0];
 const red=run();
 assert.equal(red.status,1,red.stderr);
 assert.ok(JSON.parse(red.stdout).cells.every(c=>c.findings>0));
 plan.cells[1]=plan.cells[0];
 const invalid=run();
 assert.match(invalid.stderr,/duplicate cell id.*repeated member.*unassigned part/);
 writeFileSync(artifacts.source,'changed');
 assert.match(run().stderr,/Changed brief evidence/);
 assert.equal(existsSync(join(dir,'pcb-preflight-receipt.json')),false);
});
