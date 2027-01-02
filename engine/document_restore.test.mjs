import test from 'node:test';
import assert from 'node:assert/strict';
import {restoreDocument,assertPcbSwitch} from './document_restore.mjs';

const target={uuid:'original-page',parentProjectUuid:'original-project',documentType:1,tabId:'original-tab'};
function platform({project='original-project',doc={...target},tab=true,openProject=true,wrongParent=false,emptyTree=false}={}){
  const calls=[];
  const eda={
    dmt_SelectControl:{getCurrentDocumentInfo:async()=>doc},
    dmt_Project:{getCurrentProjectInfo:async()=>({uuid:project,data:emptyTree?[]:[{schematic:{page:[{uuid:target.uuid}]}}]}),openProject:async id=>{
      calls.push(['project',id]);if(!openProject)return false;project=id;doc={uuid:'0',documentType:0};return true;
    }},
    dmt_EditorControl:{activateDocument:async id=>{calls.push(['activate',id]);if(tab)doc={...target};return tab;},
      openDocument:async id=>{calls.push(['open',id]);if(project!==target.parentProjectUuid)return undefined;
        doc={...target,parentProjectUuid:wrongParent?'other-project':project};return target.tabId;}}
  };
  return {eda,calls};
}
const options={attempts:2,pause:async()=>{}};

test('native import restoration reopens the original project before its missing page',async()=>{
  const p=platform({project:'imported-project',doc:{uuid:'0',documentType:0},tab:false});
  assert.deepEqual(await restoreDocument(p.eda,target,options),target);
  assert.deepEqual(p.calls,[['project',target.parentProjectUuid],['open',target.uuid]]);
});
test('a library-tab detour focuses the schematic by UUID without trusting remembered tabs',async()=>{
  const p=platform({doc:{uuid:'library',documentType:4}});
  assert.deepEqual(await restoreDocument(p.eda,target,options),target);
  assert.deepEqual(p.calls,[['open',target.uuid]]);
  assert.deepEqual(await restoreDocument(p.eda,target,options),target);
  assert.equal(p.calls.length,1);
});
test('failed project navigation blocks document access and identical page UUID cannot hide a wrong project',async()=>{
  const p=platform({project:'other-project',doc:{...target,parentProjectUuid:'other-project'},openProject:false});
  await assert.rejects(restoreDocument(p.eda,target,options),/reopen original project/);
  assert.deepEqual(p.calls,[['project',target.parentProjectUuid]]);
  const wrong=platform({doc:{uuid:'0',documentType:0},tab:false,wrongParent:true});
  await assert.rejects(restoreDocument(wrong.eda,target,options),/document and project identity/);
});
test('the serialized bridge implementation retains the same identity checks',async()=>{
  const p=platform({project:'imported-project',doc:null,tab:false});
  const serialized=Function(`return (${restoreDocument.toString()});`)();
  assert.deepEqual(await serialized(p.eda,target,options),target);
  await assert.rejects(serialized(p.eda,{uuid:target.uuid},options),/requires document and project identity/);
});
test('a matching project UUID with an unloaded document tree blocks ghost-tab creation',async()=>{
  const p=platform({project:'other-project',doc:null,tab:false,emptyTree:true});
  await assert.rejects(restoreDocument(p.eda,target,options),/document tree unavailable.*reconnect/);
  assert.deepEqual(p.calls,[['project',target.parentProjectUuid]]);
});

test('session navigation checks the sole current PCB, saved state and bound destination',()=>{
  const from={uuid:'a',parentProjectUuid:'b',documentType:3};
  const dest={...from,uuid:'c',parentProjectUuid:'d'};
  const tab={type:'pcb',active:true,uuid:'a'};
  const state={ok:true,project:{uuid:'b'},documents:[tab]};
  const check=(s=state,t=dest,c={pass:true})=>assertPcbSwitch(s,from,t,c);
  check();
  for(const documents of [[],[tab,tab],[{...tab,dirty:true}],[{...tab,saved:false}],[{...tab,uuid:'other'}]])
    assert.throws(()=>check({...state,documents}),/blocked/);
  assert.throws(()=>check(state,dest,{pass:false}),/blocked/);
  assert.throws(()=>check(state,target),/destination/);
  assertPcbSwitch(state,from,target,{pass:true},1);
  assert.throws(()=>assertPcbSwitch(state,from,dest,{pass:true},1),/destination/);
  assert.throws(()=>assertPcbSwitch(state,from,target,{pass:false},1),/blocked/);
  assert.throws(()=>assertPcbSwitch(state,from,{...target,documentType:2},{pass:true},2),/destination/);
});

import {focusProjectPcb} from './document_restore.mjs';
test('a closed board requires unique online project membership before opening',async()=>{
 const pcb={uuid:'pcb',parentProjectUuid:'p',documentType:3};
 const boards=[{pcb}];
 const eda={sys_Environment:{isOnlineMode:()=>true},dmt_Project:{getCurrentProjectInfo:async()=>({uuid:'p'})},
   dmt_SelectControl:{getCurrentDocumentInfo:async()=>({parentProjectUuid:'p'})},dmt_Board:{getAllBoardsInfo:async()=>boards}};
 const open=(t=pcb)=>focusProjectPcb(eda,t,async(e,d)=>d);
 assert.equal(await open(),pcb);
 await assert.rejects(open({...pcb,parentProjectUuid:'q'}),/unique PCB/);
 await assert.rejects(open({...pcb,uuid:'other'}),/unique PCB/);
 boards.push({pcb});await assert.rejects(open(),/unique PCB/);
});
