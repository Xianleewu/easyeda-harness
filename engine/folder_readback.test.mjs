import test from 'node:test';
import assert from 'node:assert/strict';
import {assertNativeReadback,assertNativePackages,folderCommand} from './folder_readback.mjs';
import {routeJobEvidence,validateBoardNetlist} from './folder_readback.mjs';
import {canTrialFrozenBoard,frozenRepourTrial} from './folder_readback.mjs';
test('repour trial requires explicit isolated scope and every placement lock',()=>{
 const p={action:'rebuild-copper',deferPlacementForTrial:true,policy:{preservedPositions:{X:{}}}};
 const r={results:[{id:'PCB-PRESERVED-PLACEMENT',pass:true},{id:'PCB-PLACEMENT',pass:false,deviations:[{kind:'component-clearance'}]}]};
 const s={components:[{ref:'X'}],drc:{verified:true,findings:[{errorType:'Connection Error',net:'a'}]}};
 assert.equal(frozenRepourTrial(p,r,s),true);
 for(const patch of [{deferPlacementForTrial:false},{options:{}},{action:'auto'},{policy:{}}])
   assert.equal(frozenRepourTrial({...p,...patch},r,s),false);
 assert.equal(frozenRepourTrial(p,r,{...s,components:[{ref:'Y'}]}),false);
 s.drc.findings.push({errorType:'Clearance Error'});
 assert.equal(frozenRepourTrial(p,r,s),false);
});
test('isolated trial restricts existing copper, movement, selected nets and DRC classes',()=>{
 const options={existingPrimitiveMode:'keep',engineConfig:{keepExisting:true},RoutingNets:['a']};
 const p={action:'isolated-local-repair',deferPlacementForTrial:true,rebuildAfter:true,options,policy:{preservedPositions:{P1:{}}}};
 const r={results:[{id:'PCB-PRESERVED-PLACEMENT',pass:true},{id:'PCB-PLACEMENT',pass:false,deviations:[{kind:'off-grid-origin'}]}]};
 const s={components:[{ref:'P1'}],drc:{verified:true,findings:[{errorType:'Connection Error',net:'a'}]}};
 const trial=()=>canTrialFrozenBoard(p,r,s);
 assert.equal(trial(),true);
 for(const change of [{deferPlacementForTrial:false},{policy:{}},{options:{...options,RoutingNets:['b']}},
   {options:{...options,existingPrimitiveMode:'remove'}}])assert.equal(canTrialFrozenBoard({...p,...change},r,s),false);
 r.results[0].pass=false;assert.equal(trial(),false);r.results[0].pass=true;
 s.drc.findings.push({errorType:'Clearance Error'});assert.equal(trial(),false);
});
test('open PCB tabs require a unique measured footprint and pad match',()=>{
 const d={uuid:'one',documentType:3,parentProjectUuid:'job'};
 const snapshot={document:d,components:[{ref:'X',footprint:{uuid:'f'},pads:[{number:'1',net:'n'}]}]};
 const list=(net,Footprint='f')=>JSON.stringify({projectId:'job',components:{x:{props:{Designator:'X',Footprint},pinInfoMap:{1:{net}}}}});
 const read=a=>validateBoardNetlist(d,d,a,'one',snapshot);
 assert.equal(read([list('b'),list('n'),list('n','g')]).netlist.components.x.pinInfoMap[1].net,'n');
 assert.throws(()=>read([list('n'),list('n')]),/Ambiguous/);
 assert.throws(()=>read([list('b')]),/Ambiguous/);
 assert.throws(()=>validateBoardNetlist(d,d,[list('n')],'one'),/snapshot/);
});
test('PCB netlist diagnostic binds both reads to the requested document and project',()=>{
  const doc={uuid:'sheet',parentProjectUuid:'job',documentType:3};
  const valid=JSON.stringify({projectId:'job',components:{one:{}}});
  const verify=(after,text=valid)=>validateBoardNetlist(doc,after,text,'sheet');
  assert.deepEqual(verify(doc).netlist.components,{one:{}});
  for(const change of [{uuid:'other'},{parentProjectUuid:'other'},{documentType:1}])
    assert.throws(()=>verify({...doc,...change}),/changed/);
  assert.throws(()=>verify(doc,valid.replace('job','other')),/project mismatch/);
  for(const components of [{},[],null,1])assert.throws(()=>verify(doc,JSON.stringify({components})),/Missing/);
});
test('completed worker retains unresolved pair endpoints outside the log tail',()=>{
  const logs=[{message:'0.5 PAIR FAIL pair .a/.b > part.c/.d same part 0ms'},
    {message:'PAIR FAIL other part.a/part.b > part.c/part.d same part 0ms'},
    null,{message:'PAIR FAIL unrelated failed search'}, {message:'done'}];
  const report=routeJobEvidence('run',{jobId:'run',state:'completed'},{logs});
  assert.equal(report.canReadResult,true);
  assert.equal(report.pairFailures.length,2);
  assert.deepEqual(report.pairFailures[0],{
    index:0,pair:'pair',from:'.a/.b',to:'part.c/.d',kind:'missing-native-pair-reference',
    missingRefs:[{side:'from',index:0,pin:'a'},{side:'from',index:1,pin:'b'},{side:'to',index:1,pin:'d'}]});
  assert.equal(report.pairFailures[1].kind,'native-same-component');
  assert.deepEqual(report.pairFailures[1].missingRefs,[]);
});
test('interrupted polling checks native job identity and ignores stale log progress',()=>{
  const current={jobId:'job',state:'completed',progress:100};
  assert.equal(routeJobEvidence('job',current,{progress:0.2}).canReadResult,true);
  for(const change of [{state:'running'},{state:'failed'},{partial:true}]){
    assert.equal(routeJobEvidence('job',{...current,...change},{progress:1}).canReadResult,false);
  }
  assert.throws(()=>routeJobEvidence('other',current),/identity/);
  assert.throws(()=>routeJobEvidence('job',null),/identity/);
});

const evidence={doc:{uuid:'page'},netlist:{components:{part:{}}},drc:[]};

test('a fatal symbol with a visible designator but no terminals cannot vanish from a nonempty netlist',()=>{
  const geometry={components:[{id:'bad',designator:'ref',x:10,y:20,pins:[]}]};
  const drc=[{type:'fatalError',primitives:[{sheet:'page',primitiveId:'bad'}]}];
  assert.throws(()=>assertNativeReadback({...evidence,geometry,drc},'page'),/ref .*bad.*10,20.*META/);
  drc[0].primitives[0].sheet='other';
  assert.doesNotThrow(()=>assertNativeReadback({...evidence,geometry,drc},'page'));
});

test('native package guard rejects stale bindings even when the display name agrees',()=>{
  const spec={'Supplier Part':'order-key',Footprint:'binding',FootprintName:'package'};
  const item={props:{Designator:'ref',...spec}};
  assert.doesNotThrow(()=>assertNativePackages({item},{ref:spec}));
  for(const key of Object.keys(spec)){
    assert.throws(()=>assertNativePackages({item},{ref:{...spec,[key]:'different'}}),new RegExp('ref '+key+' expected different'));
  }
  assert.throws(()=>assertNativePackages({item},{absent:spec}),/absent missing/);
  assert.throws(()=>assertNativePackages({item,other:item},{ref:spec}),/duplicate/);
  for(const invalid of [null,{},[],{ref:{}}])assert.throws(()=>assertNativePackages({item},invalid));
});

test('folder readback binds the requested page and requires both native responses',()=>{
  assert.doesNotThrow(()=>assertNativeReadback(evidence,'page'));
  assert.throws(()=>assertNativeReadback(evidence,'another'),/identity/);
  assert.throws(()=>assertNativeReadback({...evidence,drc:null},'page'),/DRC/);
  for(const components of [null,[],{},'invalid'])
    assert.throws(()=>assertNativeReadback({...evidence,netlist:{components}},'page'),/component map/);
});
test('folder navigation refuses invalid destinations before starting the CLI',()=>{
  assert.throws(()=>folderCommand('folder-readback',['session','bad-id']),/UUID/);
  assert.throws(()=>folderCommand('open-folder',['wf.mjs']),/manifest/);
});

import {requireRouteSession} from './folder_readback.mjs';
test('route experiments cannot target an interactive or unrelated project',()=>{
 const path='/tmp/RouteSandbox-test/f.eprj3';
 const session={headless:true,origin:'cli',status:'alive',mode:'HALF_OFFLINE',path,sessionId:'one'};
 assert.doesNotThrow(()=>requireRouteSession(session,'one',path));
 for(const edit of [{headless:false},{origin:'user'},{mode:'ONLINE'},{sessionId:'two'},{path:'/tmp/other/f.eprj3'}])
  assert.throws(()=>requireRouteSession({...session,...edit},'one',path),/isolated/);
});

import {onlyPourConflicts} from './folder_readback.mjs';
test('a native repour may repair only verified stale poured copper, never other faults',()=>{
 const report={results:[{id:'PCB-NATIVE-DRC',pass:false}]};
 const drc={verified:true,findings:[{errorType:'Clearance Error',obj2:{typeName:'Copper Region(Filled)'}}]};
 assert.ok(onlyPourConflicts(report,{drc}));
 assert.ok(!onlyPourConflicts(report,{drc:{...drc,verified:false}}));
 assert.ok(!onlyPourConflicts({results:[...report.results,{id:'PCB-BOARD',pass:false}]},{drc}));
 drc.findings.push({errorType:'Clearance Error',obj2:{typeName:'Track'}});
 assert.ok(!onlyPourConflicts(report,{drc}));
});

import {readAfterPageOpen} from './folder_readback.mjs';
test('only the known cold page read can use a second guarded invocation',()=>{
 let count=0;
 const cold=()=>{count++;throw Error("Netlist unavailable: Error: TypeError: Cannot read properties of undefined (reading 'text')")};
 assert.equal(readAfterPageOpen(()=>count?'ready':cold()),'ready');
 assert.throws(()=>readAfterPageOpen(cold),/Netlist unavailable/);
 assert.equal(count,3);
 assert.throws(()=>readAfterPageOpen(()=>{count++;throw Error('wrong page')}),/wrong page/);
 assert.equal(count,4);
});

import {boundFolderFootprints,verifyFolderFootprints} from './folder_readback.mjs';
test('detached footprint evidence requires the exact project library and all bound references',()=>{
 const fp='0123456789abcdef',project='folder';
 const part=Designator=>({props:{Designator,Footprint:fp}});
 const value={doc:{parentProjectUuid:project},netlist:{projectId:project,components:{first:part('a'),second:part('b')}}};
 const requests=boundFolderFootprints(value,['a','b']);
 assert.deepEqual(requests,[{footprintUuid:fp,libraryUuid:project}]);
 const row={verified:true,footprintUuid:fp,resolvedLibraryUuid:project};
 assert.deepEqual(verifyFolderFootprints(requests,[row]),[row]);
 assert.throws(()=>verifyFolderFootprints(requests,[{...row,resolvedLibraryUuid:''}]),/Unverified/);
 assert.throws(()=>verifyFolderFootprints(requests,[]),/Incomplete/);
 assert.throws(()=>boundFolderFootprints(value,['unbound']),/ambiguous/);
 value.netlist.projectId='another';
 assert.throws(()=>boundFolderFootprints(value,['a']),/project/);
});
