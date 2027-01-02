import test from 'node:test';
import assert from 'node:assert/strict';
import {lastPcbDrc,waitForSchematic,diagnostic,detailedPcbFindings,fullNetlist} from './editor_checks.mjs';
import {backendFor,checkedTool} from './editor_mcp.mjs';

test('pinned sessions cannot silently switch to a different transport',()=>{
  assert.equal(backendFor('',{}),'auto');
  assert.equal(backendFor('desktop:abc',{}),'desktop');
  assert.equal(backendFor('abc',{}),'gateway');
  assert.throws(()=>backendFor('abc',{EASYEDA_SESSION_ID:'abc'}),/conflicts/);
  assert.throws(()=>backendFor('desktop:a',{EASYEDA_SESSION_ID:'b'}),/conflicts/);
  assert.throws(()=>backendFor('desktop:a',{EASYEDA_TRANSPORT:'gateway'}),/conflicts/);
});

test('timeout recovery checks one matching late task and never repeats a write',async()=>{
  for(const [id,truncated,ok] of [['x',false,true],['other',false,false],['x',true,false]]){
    const calls=[];
    const send=async(name,args)=>{
      calls.push(name);
      if(name==='eda_task'){
        assert.deepEqual(args,{taskId:'x'});
        return {structuredContent:{taskId:id,result:{status:'ok',truncated,result:{saved:true}}}};
      }
      return {isError:true,content:[{text:JSON.stringify({error:{code:'TASK_TIMEOUT',message:'private'},taskId:'x'})}]};
    };
    const value=checkedTool(send,'eda_script',{},1000);
    if(ok) assert.deepEqual(await value,{saved:true});
    else await assert.rejects(value,e=>e.taskId==='x'&&!e.message.includes('private'));
    assert.deepEqual(calls,['eda_script','eda_task']);
  }
});

test('canvas and disk must both settle after a save, with page identity checked again',async()=>{
  const doc={uuid:'page',documentType:1,parentProjectUuid:'project'};
  let page=doc,canvas=true,disk=true,change=false;
  const eda={
    dmt_SelectControl:{getCurrentDocumentInfo:async()=>page},
    sch_Document:{waitForAllDocsConsistent:async()=>({ok:canvas})},
    sch_SourceDocument:{waitForPersistReady:async({projectId})=>{
      assert.equal(projectId,'project');
      if(change)page={...doc,uuid:'other'};
      return {ok:disk};
    }},
  };
  const run=async code=>({result:await new Function('eda','return (async()=>{'+code+'})()')(eda)});
  const wait=()=>waitForSchematic('page',{run,afterSave:true});
  await wait();
  canvas=false;await assert.rejects(wait,/canvas/);
  canvas=true;disk=false;await assert.rejects(wait,/persistence/);
  disk=true;change=true;await assert.rejects(wait,/changed/);
});

test('Gateway netlist truncation requires reading the full file on the same pinned window',async()=>{
  let calls=0;
  const run=async(code,options)=>{
    assert.equal(options.windowId,'w');assert.match(code,/getNetlistFile/);
    calls++;return {result:'full'};
  };
  const read=text=>fullNetlist({windowId:'w'},async(tool,args)=>{
    assert.equal(tool,'eda_check');assert.equal(args.action,'get_netlist');
    return {ok:true,netlist:text};
  },run);
  assert.equal(await read('data'),'data');assert.equal(calls,0);
  assert.equal(await read('x'.repeat(60001)),'full');assert.equal(calls,1);
});

test('PCB detail rejects unknown, incomplete, truncated and contradictory native evidence',()=>{
  const ok={state:'passed',failedItems:0,totalCount:0,violations:[]};
  assert.deepEqual(detailedPcbFindings(ok),[]);
  const failed={...ok,state:'failed',totalCount:1,violations:[{errorType:'clearance'}]};
  assert.equal(detailedPcbFindings(failed).length,1);
  for(const patch of [{state:'checking'},{failedItems:1},{totalCount:2},{violations:[{}]},{state:'passed'}])
    assert.throws(()=>detailedPcbFindings({...failed,...patch}),/Incomplete/);
});

test('a successful MCP response with violations fails the diagnostic and never issues preflight',async()=>{
  const state={windowId:'w',documentType:'pcb',projectUuid:'p',documentUuid:'d'};
  const send=async(name,args)=>{
    assert.equal(name,'eda_check');assert.equal(args.window,'w');assert.equal(args.strict,true);
    return {ok:true,total:2,passed:false};
  };
  const report=await diagnostic('--drc',{status:async()=>state,send});
  assert.equal(report.pass,false);assert.equal(report.preflight,false);
  let calls=0;
  await assert.rejects(diagnostic('--drc',{status:async()=>({...state,documentUuid:String(++calls)}),send}),/Target changed/);
  await assert.rejects(diagnostic('--drc',{status:async()=>state,send:async()=>({ok:true,incomplete:true})}),/Incomplete/);
});

test('last PCB DRC preserves client objects and location without triggering another check',async()=>{
  const doc={documentType:3,uuid:'board',parentProjectUuid:'project'};
  const finding={errorType:'Safe Spacing',obj1:'pad',obj2:'slot',position:{x:25,y:10}};
  const result={state:'failed',failedItems:0,totalCount:1,violations:[finding]};
  let active=doc;
  const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>active},
    pcb_Drc:{getDrcResult:async()=>result}};
  const read=()=>lastPcbDrc(eda,doc.uuid,doc.parentProjectUuid);
  assert.deepEqual(detailedPcbFindings((await read()).result),[finding]);
  eda.pcb_Drc.getDrcResult=async()=>{active={...doc,parentProjectUuid:'other'};return result;};
  await assert.rejects(read,/PCB changed/);
  await assert.rejects(read,/PCB changed/);
});
