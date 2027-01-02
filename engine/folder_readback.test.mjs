import test from 'node:test';
import assert from 'node:assert/strict';
import {assertNativeReadback,assertNativePackages,folderCommand} from './folder_readback.mjs';
import {routeJobEvidence,validateBoardNetlist,pairEndpointEvidence} from './folder_readback.mjs';
import {canTrialFrozenBoard,frozenRepourTrial} from './folder_readback.mjs';
import {repourOpenKeys} from './folder_readback.mjs';
test('scratch repour binds a reference via and patch and refuses unknown opens',()=>{
 const plan={action:'rebuild-copper',deferPlacementForTrial:true,refillReference:'r',policy:{preservedPositions:{X:{}}}};
 const open=(obj1Type,obj1)=>({errorType:'No Connection',ruleName:'Common',obj1Type,obj1});
 const findings=[open('SMD Pad','a'),open('Fill Region','f'),open('Via','v')];
 const snapshot={drc:{verified:true,findings},components:[{ref:'X',pads:['a','b'].map(id=>({id,net:'r'}))}],
  viaDrills:[{id:'v',net:'r'}],fills:[{id:'f',netName:'r'}]};
 const report={results:[{id:'PCB-PRESERVED-PLACEMENT',pass:true},{id:'PCB-NATIVE-DRC',pass:false,deviations:findings}]};
 assert.equal(frozenRepourTrial(plan,report,snapshot),true);
 assert.equal(frozenRepourTrial({...plan,options:{}},report,snapshot),false);
 assert.equal(frozenRepourTrial({...plan,refillReference:'x'},report,snapshot),false);
 assert.equal(repourOpenKeys(snapshot,'r').length,3);
 for(const f of [open('Track','v'),open('Via','f'),{...open('Via','v'),net:'x'},open('SMD Pad','unknown')]){
  assert.equal(repourOpenKeys({...snapshot,drc:{findings:[f]}},'r'),null);
 }
});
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
test('blank pair references are attributed only with unique polarized pads and unchanged source',()=>{
  const source=['{"type":"DOCHEAD"}||{"uuid":"doc","client":"first"}|',...
    ['plus','minus'].map((net,i)=>JSON.stringify({type:'NET',id:JSON.stringify(['NET',net])})+
      '||'+JSON.stringify({differentialName:'pair',isPositiveNet:!i})+'|')].join('\n');
  const part=(ref,a,b)=>({id:'part-'+ref,ref,pads:[a,b].map((number,i)=>
    ({id:ref+i,number,net:i?'minus':'plus',x:i,y:3}))});
  const components=[part('left','a','b'),part('right','c','d')];
  const run=(list=components,from='.a/.b',to='.c/.d',before=source,freePads=[])=>
    pairEndpointEvidence([{index:0,pair:'pair',from,to}],{components:list,freePads},source,before)[0];
  const found=run(components,'.a/.b','.c/.d',source.replace('first','next'));
  assert.equal(found.status,'distinct-components');
  assert.deepEqual(found.to.map(p=>[p.ref,p.pad,p.x]),[['right','right0',0],['right','right1',1]]);
  assert.equal(run(components,'.b/.a').status,'unresolved');
  assert.equal(run([...components,part('extra','e','f')]).status,'unresolved');
  const ambiguous=[components[0],part('other','a','b')];
  assert.equal(run(ambiguous,'.a/.b','.a/.b').status,'unresolved');
  assert.equal(run(ambiguous,'left.a/.b','.a/.b').to[0].ref,'other');
  assert.equal(run(components,'.a/.b','.c/.d',source,[{net:'minus'}]).status,'unresolved');
  assert.throws(()=>run(components,'.a/.b','.c/.d',source.replace('doc','other')),/Changed sandbox/);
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

test('single-pad openings require a unique endpoint on a known multi-pad net',()=>{
 const options={existingPrimitiveMode:'keep',engineConfig:{keepExisting:true},RoutingNets:['a']};
 const plan={action:'isolated-local-repair',deferPlacementForTrial:true,rebuildAfter:true,options,policy:{preservedPositions:{P1:{}}}};
 const report={results:[{id:'PCB-PRESERVED-PLACEMENT',pass:true}]};
 const pads=[{id:'e1',net:'a'},{id:'e2',net:'a'}];
 const row={errorType:'No Connection',ruleName:'Common',obj1:'e1',obj1Type:'SMD Pad'};
 const trial=(changes={},list=pads)=>canTrialFrozenBoard(plan,report,{
   components:[{ref:'P1',pads:list}],drc:{verified:true,findings:[{...row,...changes}]}});
 assert.equal(trial(),true);
 assert.equal(trial({obj1Type:'TH Pad'}),true);
 for(const changes of [{obj1:'missing'},{obj2:'e2'},{net:'b'},{obj1Type:'Fill Region'},{ruleName:'Other'},{errorType:'Netlist Error'}])
   assert.equal(trial(changes),false);
 for(const list of [[pads[0]],[...pads,pads[0]],[...pads,pads[1]],[pads[0],{id:'e2',net:''}]])
   assert.equal(trial({},list),false);
});

import {importDiagnosticTarget} from './folder_readback.mjs';
test('import diagnosis requires a native property mismatch within one board',()=>{
 const profile={pcbs:{p:{uuid:'p',board:'b'}},schematics:{s:{uuid:'s',board:'b'}},sheets:{one:{schematic:'s'}}};
 const page={doc:{parentProjectUuid:'x',uuid:'one'},netlist:{projectId:'x'},drc:[]};
 const snapshot={document:{uuid:'p',parentProjectUuid:'x'},drc:{verified:true,findings:[
   {errorType:'Netlist Error',ruleName:'Import Changes',obj1Type:'Schematic Netlist',obj2Type:'PCB Netlist'}]}};
 const target=()=>importDiagnosticTarget(profile,snapshot,page);
 assert.equal(target(),'s');
 profile.schematics.s.board='c';assert.throws(target,/Unbound/);profile.schematics.s.board='b';
 page.netlist.projectId='other';assert.throws(target,/Unbound/);page.netlist.projectId='x';
 snapshot.drc.findings.push({errorType:'Clearance Error'});assert.throws(target,/Unbound/);
 snapshot.drc.findings=[];assert.throws(target,/Unbound/);
});

import {validateRoutingScope} from './folder_readback.mjs';
test('job configuration cannot silently ignore an engine override or widen the measured net set',()=>{
 const s={components:[{ref:'X',pads:[{net:'a'},{net:'b',number:'2',x:3,y:7}]}]};
 const options={optimization:2,RoutingNets:['a'],engineConfig:{skipNets:['b']}};
 const run=(change={})=>validateRoutingScope({...options,...change},s);
 run();
 assert.throws(()=>run({optimization:undefined}),/ignores engineConfig/);
 assert.throws(()=>run({optimization:1}),/ignores engineConfig/);
 assert.throws(()=>run({layers:[1]}),/engineConfig.layers/);
 assert.throws(()=>run({engineConfig:{skipNets:[]}}),/X.*2.*3.*7/);
 assert.throws(()=>run({engineConfig:{skipNets:['a','b']}}),/scope mismatch/);
 assert.throws(()=>run({engineConfig:{skipNets:['b'],extraPairs:[{name:'pair',p:'a',n:'b'}]}}),/outside/);
 assert.throws(()=>run({RoutingNets:['a','lost']}),/lost/);
 validateRoutingScope({optimization:1,RoutingNets:['a']},s);
});

import {nativeGridEvidence} from './folder_readback.mjs';
test('native grid evidence reports coarsening and binds only unique sealed endpoints',()=>{
 const logs=[{message:' 0.5 grid 60 x 50 pitch 2.5000 routing layers 1,2'},
   {message:' sealed precheck: .A1(BUS) .B3(PWR) (15ms)'}];
 const p={id:'p',number:'A1',net:'BUS',x:12,y:5,layer:1},q={...p,number:'B3',net:'PWR',id:'q'};
 const s={components:[{ref:'X',pads:[p,q]},{ref:'Y',pads:[{...q,id:'r'}]}]};
 const result=nativeGridEvidence({logs},{pitch:1.25},s);
 assert.equal(result.mismatch,true);
 assert.deepEqual(result.grids,[{cols:60,rows:50,pitchMil:2.5}]);
 assert.deepEqual(result.sealed,[{number:'A1',net:'BUS',match:{ref:'X',id:'p',x:12,y:5,layer:1},candidates:1},
   {number:'B3',net:'PWR',match:null,candidates:2}]);
 assert.equal(nativeGridEvidence({logs},{pitch:2.5},s).mismatch,false);
 assert.equal(nativeGridEvidence({}, {pitch:1},s).mismatch,null);
});
