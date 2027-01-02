import test from 'node:test';
import assert from 'node:assert/strict';
import { extractBoardOutlineSources,buildPcbSnapshot,pcbCandidateWindows,assertPcbProject } from './pcb_live_snapshot.mjs';

test('copies sharing a PCB UUID require an explicit active project and connected window to disambiguate',()=>{
 const a={connected:true,windowId:'a'},b={connected:true,windowId:'b'},list=[a,b,{connected:false,windowId:'c'}];
 assert.deepEqual(pcbCandidateWindows(list,'a'),[a,b]);
 assert.deepEqual(pcbCandidateWindows(list,'b','copy'),[b]);
 for(const wrong of ['','c'])assert.throws(()=>pcbCandidateWindows(list,wrong,'copy'),/connected window/);
 const doc={documentType:3,uuid:'board',parentProjectUuid:'copy'};
 assert.doesNotThrow(()=>assertPcbProject(doc,'board','copy'));
 for(const mismatch of [{parentProjectUuid:'original'},{uuid:'other'},{documentType:1}])
  assert.throws(()=>assertPcbProject({...doc,...mismatch},'board','copy'),/does not match/);
});

test('unoutlined PCB baseline retains evidence without inventing a passing outline or empty native DRC',()=>{
 const raw={document:{documentType:3,uuid:'pcb'},source:'{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"pcb"}|',components:[],designators:[],drc:[]};
 const snapshot=buildPcbSnapshot(raw,{allowUnoutlined:true});
 assert.equal(snapshot.board,null);assert.equal(snapshot.outlineCoverage.complete,false);
 assert.throws(()=>buildPcbSnapshot(raw),/exactly one/);
 for(const drc of [null,false,true,{}])assert.throws(()=>buildPcbSnapshot({...raw,drc},{allowUnoutlined:true}),/native DRC evidence/);
 assert.throws(()=>buildPcbSnapshot({...raw,drc:[{}]},{allowUnoutlined:true}),/Unrecognized/);
 assert.throws(()=>buildPcbSnapshot({...raw,drc:[{list:[{__truncatedItems:1,total:201}]}]},{allowUnoutlined:true}),/Truncated.*201/);
 assert.throws(()=>buildPcbSnapshot({...raw,document:{documentType:3,uuid:'other'}},{allowUnoutlined:true}),/identity/);
});

test('extracts a generic rectangular PCB outline from document source', () => {
	const source = [
		'{"type":"LAYER"}||{"layerId":11}|',
		'{"type":"POLY","id":"outline"}||{"layerId":11,"path":["R",0,0,800,500,0,39.3701],"polyType":"NORMAL"}|',
		'{"type":"POLY","id":"copper"}||{"layerId":1,"path":["R",0,0,50,50,0,0]}|',
	].join('\n');
	assert.deepEqual(extractBoardOutlineSources(source), [['R', 0, 0, 800, 500, 0, 39.3701]]);
});

import {readPcbBatches} from './pcb_live_snapshot.mjs';
test('bounded geometry reads require complete batches and stable source across DRC',async()=>{
 const a='{"type":"COMPONENT","id":"a"}||{}|\n',b=a.replace('"a"','"b"');
 const doc={uuid:'doc',parentProjectUuid:'project'};
 const read=async(_,stage)=>stage==='source'?a+b:stage==='DRC'?{source:a+b,drc:[]}:
   {components:[{id:stage==='geometry-0'?'a':'b'}],designators:[]};
 assert.equal((await readPcbBatches(doc,read,1)).components.length,2);
 await assert.rejects(readPcbBatches(doc,read,2),/Incomplete PCB batch/);
 await assert.rejects(readPcbBatches(doc,(c,s)=>s==='DRC'?{source:b,drc:[]}:read(c,s),1),/source changed/);
 const rule='{"type":"RULE","id":"constraint"}||{"ruleContext":{"width":10}}|';
 await assert.rejects(readPcbBatches(doc,(_,stage)=>stage==='source'?rule:{source:rule.replace('10','20'),drc:[]}),/constraint.*ruleContext\.width/);
});

test('explicit PCB discovery combines ownership and active identity without opening tabs',async()=>{
 const {probePcb}=await import('./pcb_live_snapshot.mjs');
 const target={windowId:'a',pcbUuid:'board',projectUuid:'project'};
 const doc={uuid:'board',documentType:3,parentProjectUuid:'project',tabId:'tab'};
 let calls=0,reads=0,final=doc,boards=[{pcb:{uuid:'board'}}];
 const eda={dmt_Board:{getAllBoardsInfo:async()=>boards},
  dmt_SelectControl:{getCurrentDocumentInfo:async()=>++reads%2?doc:final}};
 const run=async(code,options)=>{
  calls++;
  assert.equal(options.windowId,'a');
  return {result:await new (Object.getPrototypeOf(async function(){}).constructor)('eda',code)(eda)};
 };
 assert.deepEqual(await probePcb(target,run),{windowId:'a',active:doc});
 assert.deepEqual([calls,reads],[1,2]);
 for(const field of ['uuid','parentProjectUuid','documentType','tabId']){
  final={...doc,[field]:'changed'};
  await assert.rejects(probePcb(target,run),/explicit project|tab changed/);
 }
 final=doc;boards=[];
 assert.equal(await probePcb(target,run),null);
 assert.equal(await probePcb({...target,projectUuid:''},run),null);
});
test('PCB batch guard catches a tab switch before fetching source',async()=>{
 const doc={uuid:'board',documentType:3,parentProjectUuid:'project',tabId:'tab'};
 const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>({...doc,tabId:'other'})}};
 await assert.rejects(readPcbBatches(doc,code=>new (Object.getPrototypeOf(async function(){}).constructor)('eda',code)(eda)),/PCB window changed/);
});

test('bounded pad concurrency preserves all pins and packs validated ratline pages with DRC',async()=>{
 const doc={documentType:3,uuid:'board',parentProjectUuid:'project',tabId:'tab'};
 const source='{"type":"COMPONENT","id":"one"}||{}|';
 const pins=Array.from({length:333},(_,i)=>({getState_PrimitiveId:()=>String(i),getState_PadNumber:()=>i,
  getState_Net:()=>'',getState_X:()=>i,getState_Y:()=>1,getState_Layer:()=>1,getState_PadType:()=>0,getState_Hole:()=>null}));
 const part={getState_PrimitiveId:()=>'one',getState_Designator:()=>'part',getState_X:()=>0,getState_Y:()=>0,
  getState_Layer:()=>1,getState_Rotation:()=>0,getAllPins:()=>pins};
 let running=0,peak=0,pageCalls=0,bad=false;
 const stages=[];
 const eda={dmt_SelectControl:{getCurrentDocumentInfo:()=>doc},sys_FileManager:{getDocumentSource:()=>source},
  pcb_Primitive:{getPrimitivesBBox:async ([id])=>{
   running++;peak=Math.max(peak,running);
   if(Number(id)%3===0)await new Promise(r=>setImmediate(r));
   running--;return {x:0,y:0,width:1,height:1};
  }},
  pcb_PrimitiveComponent:{getAll:()=>[part]},pcb_PrimitiveAttribute:{getAll:()=>[]},
  pcb_Net:{getNetlist:()=> 'export'},
  pcb_Drc:{checkDetailed:()=>({violations:[],state:'passed',totalCount:0,failedItems:0})},
  pcb_Document:{getCalculatingRatlineStatus:()=> 'active',getRatlines:({cursor=0,limit})=>{
   pageCalls++;
   const hasMore=cursor+limit<274;
   return {total:bad&&cursor===100?275:274,hasMore,nextCursor:hasMore?cursor+limit:null,
    items:Array.from({length:Math.min(limit,274-cursor)},(_,i)=>({primitiveId:cursor+i}))};
  }}};
 const run=()=>readPcbBatches(doc,async(code,stage)=>{
  stages.push(stage);
  return new (Object.getPrototypeOf(async function(){}).constructor)('eda',code)(eda);
 },32,{includeNetlist:true,initialSource:source});
 const result=await run();
 assert.equal(peak,16);
 assert.equal(result.components[0].pads.length,333);
 assert.deepEqual(result.components[0].pads.map(p=>p.number),pins.map((p,i)=>i));
 assert.equal(pageCalls,3);
 assert.deepEqual(stages,['geometry-0','DRC']);
 assert.equal(result.ratlines.length,274);
 assert.equal(result.netlists,'export');
 bad=true;
 await assert.rejects(run(),/ratline total/);
});
