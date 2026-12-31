import test from 'node:test';
import assert from 'node:assert/strict';
import {bindReloadedSource,reopenSavedSource,readAcrossReconnect,reloadSavedSource,writeOnceThenReload,recoverClosedSavedSource} from './reload_binding.mjs';
const source=JSON.stringify({type:'DOCHEAD'})+'||'+JSON.stringify({uuid:'doc',docType:'SCH_PAGE'})+'\n'+JSON.stringify({type:'WIRE',id:'wire'})+'||{}';
const document={uuid:'doc',documentType:1,parentProjectUuid:'project'};
const options={windowId:'old',document,expectedSource:source};
test('a rejected reload identifies changed records without accepting them or logging source',async()=>{
 const changed=source.replace('||{}','||{"thickness":2}');
 await assert.rejects(()=>bindReloadedSource({...options,list:async()=>({windows:[{windowId:'old'}]}),
  execute:async()=>({result:{document,source:changed}})}),error=>{
   assert.match(error.message,/changed wire/);
   assert.equal(error.rejectedReadbacks[0].source,changed);
   assert.doesNotMatch(JSON.stringify(error),/thickness/);
   return true;
 });
});
test('PCB reconnect requires the exact PCB project, type and complete electrical source',async()=>{
 const pcbSource=source.replace('SCH_PAGE','PCB'),pcbDocument={...document,documentType:3};
 const args={...options,document:pcbDocument,expectedSource:pcbSource,list:async()=>({windows:[{windowId:'new'}]}),execute:async()=>({result:{document:pcbDocument,source:pcbSource}})};
 assert.equal((await bindReloadedSource(args)).windowId,'new');
 await assert.rejects(()=>bindReloadedSource({...args,execute:async()=>({result:{document,source:pcbSource}})}),/one exact/);
 await assert.rejects(()=>bindReloadedSource({...args,execute:async()=>({result:{document:pcbDocument,source:pcbSource.replace('wire','changed')}})}),/one exact/);
});
test('PCB reload guards importer-normalized headers and reopens without writing or saving',async()=>{
 const pcbSource=source.replace('SCH_PAGE','PCB'),pcbDocument={...document,documentType:3,tabId:'tab'};
 const normalized=pcbSource.replace('"id":"wire"','"id":"wire","ticket":99');
 let closes=0,opens=0;
 const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>pcbDocument},sys_FileManager:{getDocumentSource:async()=>normalized},
 dmt_EditorControl:{closeDocument:async()=>{closes++;return true;},openDocument:async()=>{opens++;return 'tab';}}};
 const result=await reloadSavedSource({...options,document:pcbDocument,expectedSource:pcbSource,list:async()=>({windows:[{windowId:'new'}]}),
 execute:async code=>{assert.doesNotMatch(code,/setDocumentSource|\.save\(/);return {result:await new Function('eda','return (async()=>{'+code+'})()')(eda)};}});
 assert.equal(result.persistence.pass,true);assert.equal(closes,1);assert.equal(opens,1);
});
test('closed-page recovery requires fresh transaction phase, same loaded project and exact saved source without writing',async()=>{
 const time=new Date().toISOString(),phase={phase:'reopen-bound-document',document,time},calls=[];
 const args={...options,current:{uuid:'0',documentType:0},phase,candidate:{document},list:async()=>({windows:[{windowId:'old'}]}),
  execute:async code=>{calls.push(code);assert.doesNotMatch(code,/setDocumentSource|sch_Document\.save|closeDocument/);
   if(code.includes('return await eda.dmt_Project.getCurrentProjectInfo'))return {result:{uuid:'project',data:[{uuid:'doc'}]}};
   if(code.includes('Restoring a closed tab')||code.includes('containsDocument'))return {result:document};
   return {result:{document,source}};
  }};
 assert.equal((await recoverClosedSavedSource(args)).persistence.pass,true);
 assert.equal(calls.filter(c=>c.includes('openDocument')).length,1);
 for(const change of [{current:{uuid:'other',documentType:1}},{phase:{...phase,phase:'write-and-save'}},{now:Date.parse(time)+3600001},
  {candidate:{document:{...document,uuid:'other'}}}]){
  await assert.rejects(()=>recoverClosedSavedSource({...args,...change}),/transaction identity/);
 }
 await assert.rejects(()=>recoverClosedSavedSource({...args,execute:async()=>({result:{uuid:'other',data:[]}})}),/tree mismatch/);
 await assert.rejects(()=>recoverClosedSavedSource({...args,execute:async code=>code.includes('getCurrentProjectInfo')?args.execute(code):
  code.includes('containsDocument')?{result:document}:{result:{document,source:source+'\n'+JSON.stringify({type:'WIRE',id:'changed'})+'||{}'}}}),/one exact/);
});
test('a lost save reply issues one mutation and accepts only exact source surviving reopen on a replacement socket',async()=>{
 let writes=0;const calls=[];
 const result=await writeOnceThenReload({...options,pause:async()=>{},write:async()=>{writes++;throw Error('EDA window old disconnected');},
  list:async()=>({windows:[{windowId:'new'}]}),execute:async(code,opts)=>{
   calls.push(code);assert.equal(opts.windowId,'new');assert.doesNotMatch(code,/setDocumentSource|sch_Document\.save/);
   if(code.includes('closeDocument'))return {result:true};if(code.includes('openDocument'))return {result:'tab'};
   return {result:{document,source}};
  }});
 assert.equal(writes,1);assert.equal(result.persistence.pass,true);assert.match(result.replyLost,/disconnected/);
 assert.equal(calls.filter(c=>c.includes('closeDocument')).length,1);assert.equal(calls.filter(c=>c.includes('openDocument')).length,1);
});
test('timeout and explicit save failure cannot use lost-reply recovery or repeat the mutation',async()=>{
 for(const message of ['Bridge request timed out','save failed']){
  let writes=0,reads=0;
  await assert.rejects(()=>writeOnceThenReload({...options,pause:async()=>{},write:async()=>{writes++;throw Error(message);},
   bind:async()=>{reads++;},reload:async()=>{reads++;}}),new RegExp(message));
  assert.equal(writes,1);assert.equal(reads,0);
 }
});
test('lost save reply with same socket or mismatched source never initiates navigation',async()=>{
 for(const same of [false,true]){
  let writes=0,navigation=0;
  await assert.rejects(()=>writeOnceThenReload({...options,pause:async()=>{},write:async()=>{writes++;throw Error('window disconnected');},
   list:async()=>({windows:[{windowId:same?'old':'new'}]}),execute:async()=>({result:{document,source:same?source:source+'\n'+JSON.stringify({type:'WIRE',id:'other'})+'||{}'}}),
   reload:async()=>{navigation++;}}),same?/disconnected/:/one exact/);
  assert.equal(writes,1);assert.equal(navigation,0);
 }
});
test('an unsaved candidate disappearing after reopen is rejected without another write or save',async()=>{
 let writes=0,closed=false;
 await assert.rejects(()=>writeOnceThenReload({...options,pause:async()=>{},write:async()=>{writes++;throw Error('window disconnected');},
  list:async()=>({windows:[{windowId:'new'}]}),execute:async code=>{
   assert.doesNotMatch(code,/setDocumentSource|sch_Document\.save/);
   if(code.includes('closeDocument')){closed=true;return {result:true};}if(code.includes('openDocument'))return {result:'tab'};
   return {result:{document,source:closed?source+'\n'+JSON.stringify({type:'WIRE',id:'old-copy'})+'||{}':source}};
  }}),/one exact/);
 assert.equal(writes,1);
});
test('reload rebind requires exact persisted source on the same project and document',async()=>{
 const result=await bindReloadedSource({...options,list:async()=>({windows:{windows:[{windowId:'new',connected:true}]}}),
  execute:async(code,opts)=>{assert.equal(opts.windowId,'new');assert.doesNotMatch(code,/setDocumentSource|save\(/);return {result:{document,source}};}});
 assert.equal(result.rebound,true);assert.equal(result.persistence.pass,true);
});
test('reload rebind rejects wrong projects, source drift and ambiguous connections',async()=>{
 const list=async()=>({windows:{windows:[{windowId:'new',connected:true}]}});
 for(const value of [{document:{...document,parentProjectUuid:'other'},source},{document,source:source+'\n'+JSON.stringify({type:'WIRE',id:'extra'})+'||{}'}])
  await assert.rejects(()=>bindReloadedSource({...options,list,execute:async()=>({result:value})}),/one exact/);
 await assert.rejects(()=>bindReloadedSource({...options,list:async()=>({windows:[{windowId:'a'},{windowId:'b'}]}),
  execute:async()=>({result:{document,source}})}),/one exact/);
});
test('an existing original socket cannot silently switch to a different window',async()=>{
 let calls=[];
 await assert.rejects(()=>bindReloadedSource({...options,list:async()=>({windows:[{windowId:'old'},{windowId:'new'}]}),
  execute:async(code,{windowId})=>{calls.push(windowId);return {result:{document:{...document,uuid:'other'},source}};}}),/one exact/);
 assert.deepEqual(calls,['old']);
});

test('a disconnected reopen is resolved by exact readback without repeating navigation or writes',async()=>{
 const calls=[];
 const result=await reopenSavedSource({...options,list:async()=>({windows:[{windowId:'new'}]}),
  execute:async(code,{windowId})=>{calls.push({code,windowId});if(code.includes('openDocument'))throw Error('EDA window old disconnected');return {result:{document,source}};}});
 assert.equal(result.rebound,true);assert.equal(calls.filter(call=>call.code.includes('openDocument')).length,1);
 assert.equal(calls[1].windowId,'new');assert.doesNotMatch(calls[1].code,/setDocumentSource|save\(/);
});

test('read retry follows one newly verified connection and never retries a timeout or the same connection',async()=>{
 let seen=[];
 const args={...options,read:async window=>{seen.push(window);if(window==='old')throw Error('window disconnected');return 'evidence';},bind:async()=>({windowId:'new'})};
 assert.equal((await readAcrossReconnect(args)).value,'evidence');assert.deepEqual(seen,['old','new']);
 await assert.rejects(()=>readAcrossReconnect({...args,bind:async()=>({windowId:'old'})}),/disconnected/);
 await assert.rejects(()=>readAcrossReconnect({...args,read:async()=>{throw Error('timeout');},bind:async()=>assert.fail('timeout must not rebind')}),/timeout/);
});

test('brief socket absence and a disconnect during identity read require fresh connection evidence',async()=>{
 let lists=0,pauses=0,reads=[];
 const result=await bindReloadedSource({...options,pause:async()=>{pauses++;},
  list:async()=>({windows:++lists===1?[]:[{windowId:lists<3?'old':'new'}]}),
  execute:async(code,{windowId})=>{reads.push(windowId);if(windowId==='old')throw Error('window disconnected');return {result:{document,source}};}});
 assert.equal(result.windowId,'new');assert.equal(pauses,1);assert.deepEqual(reads,['old','new']);
});

test('saved reload resolves a replacement socket before closing and refuses source drift before navigation',async()=>{
 const calls=[],args={...options,list:async()=>({windows:[{windowId:'new'}]}),execute:async(code,{windowId})=>{
  calls.push({code,windowId});assert.equal(windowId,'new');
  if(code.includes('closeDocument'))return {result:true};if(code.includes('openDocument'))return {result:'tab'};
  return {result:{document:{...document,tabId:'tab'},source}};
 }};
 assert.equal((await reloadSavedSource(args)).persistence.pass,true);
 assert.equal(calls.filter(c=>c.code.includes('closeDocument')).length,1);
 assert.equal(calls.filter(c=>c.code.includes('openDocument')).length,1);
 assert.ok(calls.every(c=>!c.code.includes('setDocumentSource')&&!c.code.includes('.save(')));
 await assert.rejects(()=>reloadSavedSource({...args,execute:async()=>({result:{document,source:source+'\n'+JSON.stringify({type:'WIRE',id:'changed'})+'||{}'}})}),/one exact/);
});

test('reload guard uses the importer-normalized source and rejects a change between binding and close',async()=>{
 const actual=source.split('\n').map(l=>{const [head,atom]=l.split('||');return JSON.stringify({...JSON.parse(head),ticket:17})+'||'+atom;}).join('\n');
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 for(const drift of [false,true]){
  let reads=0,closes=0,opens=0;
  const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>({...document,tabId:'tab'})},sys_FileManager:{getDocumentSource:async()=>{
   reads++;return drift&&reads>1?actual+'\n'+JSON.stringify({type:'WIRE',id:'changed'})+'||{}':actual;}},
   dmt_EditorControl:{closeDocument:async()=>{closes++;return true;},openDocument:async()=>{opens++;return 'tab';}}};
  const run=()=>reloadSavedSource({...options,list:async()=>({windows:[{windowId:'new'}]}),execute:async code=>({result:await new AsyncFunction('eda',code)(eda)})});
  if(drift){await assert.rejects(run,/changed before reload/);assert.equal(closes+opens,0);}
  else {assert.equal((await run()).persistence.pass,true);assert.equal(closes,1);assert.equal(opens,1);}
 }
});
