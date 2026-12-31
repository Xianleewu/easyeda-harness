import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {withEditorWorkflow,withEditor} from './editor_mcp.mjs';
import {executeCode} from './bridge_client.mjs';
import {captureGatewayRegion} from './mcp_view.mjs';

function scratch(t) {
  const dir=mkdtempSync(join(tmpdir(),'mcp-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('real SDK stdio uses one MCP handshake, exact targeting and unique operation IDs',async t=>{
  const dir=scratch(t);
  const previous={...process.env};
  t.after(()=>{
    for(const key of ['EASYEDA_GATEWAY_DIR','EASYEDA_TRANSPORT','EASYEDA_WINDOW_ID','EASYEDA_SESSION_ID']){
      if(previous[key]===undefined) delete process.env[key]; else process.env[key]=previous[key];
    }
  });
  process.env.EASYEDA_GATEWAY_DIR=dir;
  process.env.EASYEDA_TRANSPORT='gateway';
  process.env.EASYEDA_WINDOW_ID='target';
  delete process.env.EASYEDA_SESSION_ID;
  const log=join(dir,'calls');
  writeFileSync(join(dir,'bridge.mjs'),`
    import {createInterface} from 'node:readline';
    import {appendFileSync} from 'node:fs';
    if(process.argv[2]!=='--mcp-stdio')process.exit(1);
    const seen=new Set();
    for await(const line of createInterface({input:process.stdin})){
      const {id,method,params}=JSON.parse(line);
      if(id===undefined)continue;
      appendFileSync(${JSON.stringify(log)},method+'\\n');
      let result;
      if(method==='initialize') result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'mock',version:'1'}};
      if(method==='tools/list')result={tools:['eda_context','eda_project','eda_script'].map(name=>({name,inputSchema:{type:'object'}}))};
      if(method==='tools/call'){
        const key=params._meta.idempotencyKey;
        if(!key || seen.has(key))process.exit(2);
        seen.add(key);
        let data;
        if(params.name==='eda_context')data={window:{clientId:'target',online:true,consumer:true}};
        else{
          if(params.arguments.window!=='target')process.exit(3);
          data=await new Function('return (async()=>{'+params.arguments.code+'})()')();
        }
        result={content:[{type:'text',text:JSON.stringify(data)}]};
      }
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    }
  `);
  const large='示例😀'.repeat(30000);
  assert.equal((await executeCode('return '+JSON.stringify(large))).result,large);
  const array=(await executeCode('return Array.from({length:501},(_,i)=>i)')).result;
  assert.equal(array[500],500);
  await assert.rejects(executeCode('return true',{windowId:'wrong'}),/MCP_WINDOW_REQUIRED/);
  assert.equal(readFileSync(log,'utf8').split('\n').filter(s=>s==='initialize').length,1);
});

test('Gateway capture validates actual PNG bytes and a stable tab before publishing',async t=>{
  const dir=scratch(t),outFile=join(dir,'result.png');
  const bytes=Buffer.from('89504e470d0a1a0a','hex');
  const connect=async(_,fn)=>fn({call:async(name,args)=>{
    if(name==='eda_context')return {runtime:'desktop',window:{clientId:'w'}};
    if(name==='eda_project')return {ok:true,documents:[{uuid:'doc',active:true,tabId:'tab',type:'sch'}]};
    assert.equal(name,'eda_view');
    assert.equal(args.tabId,'tab');
    if(args.action==='zoom_to_region')return {ok:true,zoomed:true};
    assert.equal(args.overwrite,false);
    writeFileSync(args.path,bytes);
    return {ok:true,saved:true,path:args.path,bytes:bytes.length};
  }});
  assert.equal(await captureGatewayRegion({windowId:'w',region:{left:0,right:1,top:1,bottom:0},outFile},connect),true);
  assert.deepEqual(readFileSync(outFile),bytes);
  assert.deepEqual(readdirSync(dir),['result.png']);
  await assert.rejects(captureGatewayRegion({windowId:'w',documentUuid:'different',region:{},outFile},connect),/target changed/);
});

function mockGateway(t) {
  const dir=scratch(t);
  const log=join(dir,'calls');
  writeFileSync(join(dir,'bridge.mjs'),`
    import {createInterface} from 'node:readline';
    import {appendFileSync} from 'node:fs';
    const record=message=>appendFileSync(${JSON.stringify(log)},message+'\\n');
    for await (const line of createInterface({input:process.stdin})){
      const {id,method,params}=JSON.parse(line);
      if(id===undefined)continue;
      record(method);
      if(method==='tools/call')process.exit(1);
      const result=method==='initialize'
        ? {protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'mock',version:'1'}}
        : {tools:['eda_context','eda_project'].map(name=>({name,inputSchema:{type:'object'}}))};
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    }
    record('closed');
  `);
  const env={EASYEDA_GATEWAY_DIR:dir};
  return {
    dir, get:(backend='gateway')=>withEditor(backend,editor=>editor,env),
    count:method=>readFileSync(log,'utf8').split('\n').filter(m=>m===method).length,
  };
}

test('auto fallback and pinned Gateway share one connection across waits, then close on failure',async t=>{
  const {dir,get,count}=mockGateway(t);
  const previous=process.env.PATH;
  try {
    // Make the default desktop command unavailable without starting a real editor.
    process.env.PATH=dir;
    await assert.rejects(withEditorWorkflow(async()=>{
      const first=await get('auto');
      assert.equal(first.gateway,true);
      assert.equal(await get(),first);
      await new Promise(resolve=>setTimeout(resolve,300));
      assert.equal(await withEditorWorkflow(()=>get('auto')),first);
      await assert.rejects(get('desktop'),{code:'ENOENT'});
      assert.equal(count('initialize'),1);
      throw Error('command failed');
    }),/command failed/);
    assert.equal(count('closed'),1);
  } finally {
    process.env.PATH=previous;
  }
});

test('a transport loss retires aliases and never replays the interrupted request',async t=>{
  const {dir,get,count}=mockGateway(t);
  const previous=process.env.PATH;
  try {
    process.env.PATH=dir;
    await withEditorWorkflow(async()=>{
      const first=await get('auto');
      await assert.rejects(withEditor('gateway',editor=>editor.call('eda_project',{}),{EASYEDA_GATEWAY_DIR:dir}));
      assert.equal(count('tools/call'),1);
      const fresh=await get('auto');
      assert.notEqual(fresh,first);
      assert.equal(await get(),fresh);
    });
    assert.equal(count('initialize'),2);
    assert.equal(count('tools/call'),1);
    assert.equal(count('closed'),1);
  } finally {
    process.env.PATH=previous;
  }
});

test('parallel calls share a handshake within a command, concurrent commands stay isolated',async t=>{
  const {get,count}=mockGateway(t);
  const run=()=>withEditorWorkflow(async()=>{
    const [a,b]=await Promise.all([get(),get()]);
    assert.equal(a,b);
    return a;
  });
  const [a,b]=await Promise.all([run(),run()]);
  assert.notEqual(a,b);
  assert.equal(count('initialize'),2);
  assert.equal(count('closed'),2);
});
