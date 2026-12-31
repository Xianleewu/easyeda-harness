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
