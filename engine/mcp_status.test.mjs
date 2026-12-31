import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectMcpTarget,readMcpStatus,verifyMcpIdentity} from './mcp_status.mjs';

const session = {sessionId:'a',status:'alive',mode:'ONLINE'};
const identity = {online:true,projectUuid:'p',documentUuid:'d',documentType:1,version:'4'};
function desktop({sessions=[session],info=identity,env={},ok=true}={}) {
  const calls=[];
  const tools=['help','call'].map(method=>({name:'lceda-pro.'+method}));
  async function call(name,{path,input}) {
    calls.push([name,path]);
    if(name.endsWith('.help')) return {path,inputSchema:{properties:{session:{},code:{}}}};
    if(path==='session.list') return {ok,path,data:sessions};
    assert.equal(path,'invoke');
    assert.equal(input.session,'a');
    assert.doesNotMatch(input.code,/save\(|setDocumentSource|\.open|\.close/);
    return {ok,path,data:info};
  }
  return {calls,read:()=>inspectMcpTarget({tools,call,env})};
}

test('native MCP checks command schemas, reuses the selected session and reads only identity',async()=>{
  const {read,calls}=desktop({sessions:[session,{...session,sessionId:'b'}],env:{EASYEDA_SESSION_ID:'a'}});
  assert.deepEqual(await read(),{transport:'desktop-mcp',sessionId:'a',mode:'ONLINE',...identity});
  assert.deepEqual(calls.map(([n,p])=>n.split('.')[1]+':'+p),['help:session.list','call:session.list','help:invoke','call:invoke']);
});
test('no invocation on ambiguous, offline or stale desktop sessions',async()=>{
  for(const sessions of [[],[session,{...session,sessionId:'b'}],[{...session,status:'closed'}]]) {
    const {read,calls}=desktop({sessions});
    await assert.rejects(read,/EASYEDA_SESSION_ID/);
    assert.equal(calls.length,2);
  }
});
test('status rejects a failed command, malformed reply, and mismatched identity',async()=>{
  await assert.rejects(desktop({ok:false}).read,/MCP_FAIL/);
  await assert.rejects(desktop({info:{}}).read,/identity/);
  for(const key of ['EASYEDA_DOCUMENT_UUID','EASYEDA_PROJECT_UUID'])
    await assert.rejects(desktop({env:{[key]:'other'}}).read,new RegExp(key));
  await assert.rejects(readMcpStatus(['--unknown']),/Usage/);
  await assert.rejects(readMcpStatus([],{EASYEDA_WINDOW_ID:'w',EASYEDA_SESSION_ID:'s'}),/conflicts/);
});
test('Gateway MCP pins get_status to a connected runtime without invoking scripts or DRC',async()=>{
  const tools=[{name:'eda_context'},{name:'eda_project'}];
  const win={clientId:'w',online:true,consumer:true};
  const calls=[];
  const call=async(name,params)=>{
    calls.push([name,params]);
    if(name==='eda_context') return {window:win,windows:[win,{...win,consumer:false}],eda:{version:'4'}};
    return {ok:true,project:{uuid:'p'},documents:[{uuid:'d',type:'sch',active:true}]};
  };
  const inspect=window=>inspectMcpTarget({gateway:true,env:{EASYEDA_WINDOW_ID:window},tools,call});
  assert.equal((await inspect('w')).documentUuid,'d');
  assert.deepEqual(calls,[['eda_context',{window:'w'}],['eda_project',{action:'get_status',window:'w'}]]);
  await assert.rejects(inspect('other'),/EASYEDA_WINDOW_ID/);
  assert.equal(calls.length,3);
});

test('cross-transport verification requires both UUIDs and rejects drift or missing identities',()=>{
  const desktop={sessionId:'s',projectUuid:'p',documentUuid:'d'};
  const gateway={windowId:'w',projectUuid:'p',documentUuid:'d'};
  const result=verifyMcpIdentity(desktop,gateway);
  assert.equal(result.sessionId,'s');
  assert.equal(result.windowId,'w');
  for(const key of ['projectUuid','documentUuid']) {
    assert.throws(()=>verifyMcpIdentity(desktop,{...gateway,[key]:'other'}),new RegExp(key));
    assert.throws(()=>verifyMcpIdentity({...desktop,[key]:null},{...gateway,[key]:null}),new RegExp(key));
  }
});
