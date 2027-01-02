import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyPcbReadback,verifyPcbGeometry,createPcbReceipt,verifyPcbReceipt,commitPcbLayout,recoverPcbLayout} from './pcb_layout_transaction.mjs';
import {compilePcbLayout} from './pcb_layout_compile.mjs';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const repo=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source='{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"board"}|\n{"type":"PAD_NET","id":"pad"}||{"net":"supply","padNumber":"1"}|';
test('PCB exact readback detects electrical residue and missing records',()=>{
 assert.equal(verifyPcbReadback(source,source).pass,true);
 const changed=source.replace('supply','return');
 const result=verifyPcbReadback(source,changed);
 assert.equal(result.pass,false);assert.equal(result.deviations[0].id,'pad');
 assert.equal(verifyPcbReadback(source,source.split('\n')[0]).pass,false);
});
test('native ticket renumbering preserves exact object identity and payload, never electrical changes',()=>{
 const withTickets=source.replace('"id":"pad"','"id":"pad","ticket":10'),renumbered=withTickets.replace('"ticket":10','"ticket":1000');
 assert.equal(verifyPcbReadback(withTickets,renumbered).pass,true);
 assert.equal(verifyPcbReadback(withTickets,renumbered.replace('supply','return')).pass,false);
 assert.equal(verifyPcbReadback(withTickets,renumbered.replace('"id":"pad"','"id":"other"')).pass,false);
});
test('geometry verification catches an incorrect rigid-body projection and pad-net changes',()=>{
 const c={ref:'P1',x:10,y:20,rotation:0,bbox:{minX:0,minY:0,maxX:20,maxY:40},pads:[{number:'1',net:'supply'}]};
 const s={components:[c]};assert.equal(verifyPcbGeometry(s,s).pass,true);
 const rotated=rotation=>({components:[{...c,rotation}]});
 assert.equal(verifyPcbGeometry(rotated(270),rotated(-90.00000001)).pass,true);
 for(const invalid of [undefined,null,90])assert.equal(verifyPcbGeometry(rotated(270),rotated(invalid)).pass,false);
 const changed=structuredClone(s);changed.components[0].bbox.maxX++;
 changed.components[0].pads[0].net='return';
 assert.deepEqual(verifyPcbGeometry(s,changed).deviations.map(d=>d.kind),['body-projection-mismatch','pad-net-mismatch']);
});
test('PCB receipt binds full measured geometry, policy and executable rules',()=>{
 const state={repo,source,contextText:'{"document":"board"}',planText:'{"cells":[]}',planPath:'/private/plan.json',snapshotText:'{"components":[]}',documentUuid:'board'};
 const receipt=createPcbReceipt(state);
 assert.equal(verifyPcbReceipt(receipt,state).pass,true);
 for(const key of ['snapshotText','planText','contextText','source'])assert.equal(verifyPcbReceipt(receipt,{...state,[key]:state[key]+' '}).pass,false,key);
 assert.equal(verifyPcbReceipt({...receipt,pcbRuleSha256:{}},state).pass,false);
 assert.equal(verifyPcbReceipt({...receipt,executionSha256:{}},state).pass,false);
});
function transactionFixture(t){
 const outDir=mkdtempSync(path.join(tmpdir(),'pcb-transaction-'));t.after(()=>rmSync(outDir,{recursive:true,force:true}));
 const document={uuid:'board',documentType:3,parentProjectUuid:'project',tabId:'board@project'};
 const rows=[{head:{type:'DOCHEAD'},atom:{docType:'PCB',uuid:'board'}},{head:{type:'POLY',id:'outline'},atom:{layerId:11,path:['R',0,0,600,400,0,39.3701]}},
 {head:{type:'COMPONENT',id:'part'},atom:{x:0,y:-100,angle:0,layerId:1,attrs:{'Unique ID':'part'}}},
 {head:{type:'ATTR',id:'text'},atom:{parentId:'part',key:'Designator',value:'P1',valueVisible:true,fontSize:20,x:-10,y:-75,angle:0,origin:'LEFT_BOTTOM'}}];
 const source=rows.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
 const snapshot={document,board:{bbox:{minX:0,minY:-400,maxX:600,maxY:0},cornerRadiusMil:39.3701},outlineCoverage:{complete:true},
 components:[{id:'part',ref:'P1',x:0,y:-100,rotation:0,layer:1,bbox:{minX:-10,minY:-110,maxX:10,maxY:-90},pads:[{number:'1',net:'signal',x:0,y:-100,bbox:{minX:-5,minY:-105,maxX:5,maxY:-95}}]}],
 designators:[{id:'text',parent:'part',ref:'P1',value:'P1',visible:true,fontSize:20,rotation:0,bbox:{minX:-10,minY:-75,maxX:10,maxY:-55}}],drc:{verified:true,findings:[]}};
 const plan={cells:[{id:'functional',placements:[{ref:'P1',at:[100,-100]}]}],policy:{expectedConnectors:[],density:{minComponentUtilization:0.01}}};
 const sourcePath=path.join(outDir,'source.txt'),snapshotPath=path.join(outDir,'snapshot.json'),planPath=path.join(outDir,'plan.json');
 const planText=JSON.stringify(plan),snapshotText=JSON.stringify(snapshot),contextText=JSON.stringify({document,windowId:'window',artifacts:{source:sourcePath,snapshot:snapshotPath,plan:planPath}});
 for(const [file,text] of [[sourcePath,source],[snapshotPath,snapshotText],[planPath,planText],[path.join(outDir,'pcb-context.json'),contextText]])writeFileSync(file,text);
 writeFileSync(path.join(outDir,'pcb-preflight-receipt.json'),JSON.stringify(createPcbReceipt({repo,source,contextText,planText,planPath,snapshotText,documentUuid:document.uuid})));
 const compiled=compilePcbLayout({source,snapshot,plan}),state={source,writes:0,saves:0,closes:0,opens:0};
 const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>document},sys_FileManager:{getDocumentSource:async()=>state.source,setDocumentSource:async s=>{state.writes++;state.source=s;return true;}},
 pcb_Document:{save:async()=>{state.saves++;return true;}},dmt_EditorControl:{closeDocument:async()=>{state.closes++;return true;},openDocument:async()=>{state.opens++;return document.tabId;}}};
 const execute=async code=>({result:await new Function('eda','return (async()=>{'+code+'})()')(eda)});
 return {repo,outDir,planPath,execute,list:async()=>({windows:[{windowId:'window',connected:true}]}),capture:async()=>compiled.snapshot,state,source,compiled,pause:async()=>{}};
}
test('accepted PCB transaction writes once, saves once and proves reloaded source and geometry',async t=>{
 const f=transactionFixture(t),result=await commitPcbLayout(f);
 assert.equal(result.persisted,true);assert.equal(result.report.deviationCount,0);
 assert.deepEqual([f.state.writes,f.state.saves,f.state.closes,f.state.opens],[1,1,1,1]);
});
test('a failed post-write gate restores exact PCB source and reloads the rollback',async t=>{
 const f=transactionFixture(t),capture=f.capture;
 f.capture=async()=>({...await capture(),drc:{verified:true,findings:[{errorType:'Clearance Error'}]}});
 await assert.rejects(()=>commitPcbLayout(f),/geometry\/DRC failed/);
 assert.equal(verifyPcbReadback(f.source,f.state.source).pass,true);
 assert.deepEqual([f.state.writes,f.state.saves,f.state.closes,f.state.opens],[2,2,2,2]);
});
test('optimistic guard preserves concurrent user edits and never rolls them back',async t=>{
 const f=transactionFixture(t),execute=f.execute;
 f.execute=async code=>{if(code.includes('attempted:false'))f.state.source=f.source+'|\n{"type":"PAD_NET","id":"user"}||{"padNet":"user-edit"}';return execute(code);};
 await assert.rejects(()=>commitPcbLayout(f),/guard failed without writing/);
 assert.equal(f.state.writes,0);assert.equal(f.state.saves,0);assert.match(f.state.source,/user-edit/);
});
test('PCB lost save reply is verified after reconnect without repeating write or save',async t=>{
 const f=transactionFixture(t),execute=f.execute;let disconnected=false;
 f.list=async()=>({windows:[{windowId:disconnected?'replacement':'window',connected:true}]});
 f.execute=async code=>{const response=await execute(code);if(code.includes('attempted:true,accepted:true')&&!disconnected){disconnected=true;throw Error('EDA window disconnected');}return response;};
 const result=await commitPcbLayout(f);
 assert.equal(result.persisted,true);assert.equal(result.windowId,'replacement');
 assert.deepEqual([f.state.writes,f.state.saves,f.state.closes,f.state.opens],[1,1,1,1]);
});
test('unknown changes after a failed write are diagnosed without destructive rollback',async t=>{
 const f=transactionFixture(t),capture=f.capture;
 f.capture=async()=>{f.state.source+='|\n{"type":"PAD_NET","id":"user-change"}||{"net":"other"}';return {...await capture(),drc:{verified:true,findings:[{errorType:'Clearance Error'}]}};};
 await assert.rejects(()=>commitPcbLayout(f),/rollback refused unknown source/);
 assert.equal(f.state.writes,1);assert.match(f.state.source,/user-change/);
});
test('read-only PCB recovery proves the recorded candidate survived reopen without writing or saving',async t=>{
 const f=transactionFixture(t),candidatePath=path.join(f.outDir,'recorded-candidate.txt'),actualPath=path.join(f.outDir,'recovered-source.txt');
 f.state.source=f.compiled.source;writeFileSync(candidatePath,f.compiled.source);writeFileSync(actualPath,f.compiled.source);
 f.capture=async()=>({...f.compiled.snapshot,sourceArtifact:actualPath});
 const result=await recoverPcbLayout({...f,candidatePath});
 assert.equal(result.persisted,true);assert.equal(result.report.deviationCount,0);
 assert.deepEqual([f.state.writes,f.state.saves,f.state.closes,f.state.opens],[0,0,1,1]);
 f.state.source=f.source;
 await assert.rejects(()=>recoverPcbLayout({...f,candidatePath}),/one exact/);
 assert.equal(f.state.writes,0);
});
test('a rejected unchanged PCB preserves the API error without a redundant restore',async t=>{
 const f=transactionFixture(t),execute=f.execute;
 f.execute=code=>execute(code.replace('await eda.sys_FileManager.setDocumentSource','(()=>{throw Error("read only")})'));
 await assert.rejects(()=>commitPcbLayout(f),/setDocumentSource: read only/);
 assert.equal(f.state.writes,0);assert.equal(f.state.saves,0);
});
import {checkGroupSource,applyPcbGroup} from './pcb_group_placement.mjs';
test('group placement accepts equivalent angles only and rejects unexpected changes before save',async t=>{
 const f=transactionFixture(t),src=f.source;
 const turn=src.replace('"angle":0','"angle":360');
 assert.notEqual(src,turn);
 assert.equal(checkGroupSource(src,src,turn).pass,true);
 assert.equal(checkGroupSource(src,src,src.replace('"angle":0','"angle":90')).pass,false);
 let rolled=false;
 const run=async code=>{
  if(code.includes('beginCommandGroup'))return {groupId:'g'};
  if(code.includes('rollbackCommandGroup'))rolled=true;
  if(code.startsWith('return await eda.sys_FileManager'))return src;
  return true;
 };
 await assert.rejects(()=>applyPcbGroup({source:src,target:f.compiled.source,run,diagnose:()=>{}}),/differs before save/);
 assert.equal(rolled,true);
});
test('only attached default draw order normalization is allowed during grouped moves',()=>{
 const text='{"type":"COMPONENT","id":"c"}||{"angle":0}|\n{"type":"ATTR","id":"a"}||{"parentId":"c","zIndex":7,"angle":0}';
 assert.ok(checkGroupSource(text,text,text.replace(':7',':-1')).pass);
 assert.ok(!checkGroupSource(text,text,text.replace(':7',':2')).pass);
 assert.ok(!checkGroupSource(text,text,text.replace(':7',':-1').replace('"parentId":"c"','"parentId":"x"')).pass);
});
test('new outline ID is editor assigned but layer, size and shape must match',()=>{
 const before='{"type":"DOCHEAD"}||{"docType":"PCB"}';
 const target=before+'|\n{"type":"POLY","id":"candidate"}||{"layerId":11,"path":["R",0,0,800,400,0,40],"width":10,"polyType":"BOARD_OUTLINE","zIndex":1}';
 const live=target.replace('candidate','native').replace('BOARD_OUTLINE','NORMAL');
 assert.ok(checkGroupSource(before,target,live).pass);
 assert.ok(!checkGroupSource(before,target,live.replace('800','801')).pass);
 assert.ok(!checkGroupSource(before,target,live.replace('11','12')).pass);
 assert.ok(!checkGroupSource(target,target,live).pass);
});
test('grouped replacement rolls back if native copper deletion rejects a batch',async t=>{
 const f=transactionFixture(t);
 const source=f.source.trim().replace(/\|$/,'')+'|\n{"type":"LINE","id":"obsolete"}||{"layerId":1}';
 const log=[];
 const run=async code=>{
  log.push(code);
  if(code.includes('beginCommandGroup'))return {groupId:'g'};
  if(code.includes('rollbackCommandGroup'))return true;
  if(code.startsWith('return await eda.sys_FileManager'))return source;
  return false;
 };
 await assert.rejects(()=>applyPcbGroup({source,target:f.compiled.source,run,diagnose:()=>{},retireRouting:{objects:[{id:'obsolete',type:'LINE'}]}}),/routing removal rejected/);
 assert.ok(log.some(code=>code.includes('rollbackCommandGroup')));
 assert.ok(!log.some(code=>code.includes('commitCommandGroup')));
});

test('fixed outline and stationary locked parts receive no placement writes',async()=>{
 const row=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom)+'|';
 const source=[row('POLY','b',{layerId:11,path:['R',0,0,300,400]}),
  row('COMPONENT','fixed',{x:1,y:1,angle:0,locked:true}),
  row('COMPONENT','movable',{x:2,y:2,angle:0})].join('\n');
 const target=source.replace('"x":2','"x":3');
 const writes=[];
 const run=async code=>{
  if(code.includes('beginCommandGroup'))return {groupId:'g'};
  if(code.startsWith('return await eda.sys_FileManager'))return target;
  if(code.includes('Primitive'))writes.push(code);
  return true;
 };
 assert.equal(await applyPcbGroup({source,target,run,diagnose:assert.fail}),target);
 assert.equal(writes.length,1);
 assert.match(writes[0],/movable/);assert.doesNotMatch(writes[0],/fixed|Polyline/);
 await assert.rejects(()=>applyPcbGroup({source,target:target.replace('"x":1','"x":4'),run}),/Invalid placement/);
});
import {lockedResidue} from './pcb_layout_transaction.mjs';
test('locked residue recovery requires the exact failed pose, prior identity and unchanged binding',()=>{
 const make=(x,v=true,value='P1')=>source+'\n'+JSON.stringify({type:'COMPONENT',id:'c'})+'||'+JSON.stringify({locked:true,layerId:2,x,y:0})+'|\n'+JSON.stringify({type:'ATTR',id:'a'})+'||'+JSON.stringify({key:'Designator',parentId:'c',x,y:0,valueVisible:v,value});
 const allowed=[{id:'c',layer:2,x:0,y:0,reason:'move'}],old=make(0),target=make(10,false);
 assert.equal(lockedResidue(old,target,target,allowed)[0].x,10);
 assert.throws(()=>lockedResidue(old,make(11,false),target,allowed));
 assert.throws(()=>lockedResidue(old,target,target,[]));
 assert.throws(()=>lockedResidue(old,make(10,false,'P2'),make(10,false,'P2'),allowed));
});
test('recovery accepts exact native track merges only, without hiding gaps or changed metadata',async()=>{
 const {verifyStraightMerges}=await import('./pcb_layout_transaction.mjs');
 const track=(id,x,X,n='a')=>JSON.stringify({type:'LINE',id})+'||'+JSON.stringify({startX:x,startY:1,endX:X,endY:1,netName:n,layerId:2,width:7,locked:false});
 const before=track('a',1,8)+'|\n'+track('b',11,8),after=track('c',11,1);
 assert.ok(verifyStraightMerges(before,after));
 for(const bad of [track('c',1,10.9999),track('c',1,11,'b'),after+'|\n'+track('d',1,8),after.replace('"width":7','"width":8')])
  assert.equal(verifyStraightMerges(before,bad),false);
 assert.equal(verifyStraightMerges(before+'|\n'+track('dup',1,8),after),false);
});

test('a partial append can only restore missing new tracks with exact failed-source evidence',async()=>{
 const {missingAppendOnly,verifyPcbReadback}=await import('./pcb_layout_transaction.mjs');
 const line=(id,n)=>JSON.stringify({id,type:'LINE'})+'||'+JSON.stringify({netName:n,locked:false,width:8,layerId:1,startX:1,startY:1,endX:1,endY:4});
 const before=line('a','one'),both=before+'|\n'+line('b','two'),attempt=both+'|\n'+line('c','three');
 const diff=verifyPcbReadback(attempt,both);
 assert.equal(missingAppendOnly(before,attempt,both,diff,both),true);
 for(const v of [before,attempt,both.replace('one','other')])
  assert.equal(missingAppendOnly(before,attempt,both,diff,v),false);
 for(const v of [line('b','two'),both.replace('two','other'),attempt,before])
  assert.equal(missingAppendOnly(before,attempt,v,verifyPcbReadback(attempt,v),v),false);
 assert.equal(missingAppendOnly(before,attempt,both,{pass:false},both),false);
});
