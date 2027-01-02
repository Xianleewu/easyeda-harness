import test from 'node:test';
import assert from 'node:assert/strict';
import {projectSideChange} from './pcb_side_change.mjs';
const plan={placementMethod:'commandGroup',ref:'A',sameSideAs:'B'};
function board(){
 const records=[{head:{type:'COMPONENT',id:'c'},atom:{layerId:1,angle:0,x:5,y:20}},
 {head:{type:'ATTR',id:'a'},atom:{layerId:3,parentId:'c',key:'Designator',valueVisible:true,value:'A'}}];
 const snapshot={components:[{ref:'A',id:'c',x:5,y:20,rotation:0,layer:1,bbox:{minY:10,maxY:27},
  pads:[{layer:1,y:22,bbox:{minY:21,maxY:23},net:'n'}]},{ref:'B',layer:2}],
  designators:[{id:'a',parent:'c',rotation:0,alignMode:3,visible:true,layer:3}]};
 return {records,snapshot};
}
test('side change reflects real pad and body extents and retains nets',()=>{
 const {records,snapshot}=board();
 const {next}=projectSideChange(records,snapshot,plan);
 assert.deepEqual(next.components[0].pads,[{layer:2,y:18,bbox:{minY:17,maxY:19},net:'n'}]);
 assert.deepEqual(next.components[0].bbox,{minY:13,maxY:30});
 assert.equal(next.designators[0].layer,4);
 assert.equal(snapshot.components[0].layer,1);
});
test('side change refuses routing, drilled pads, locked components and missing mates',()=>{
 for(const mutate of [b=>b.records.push({head:{type:'VIA'}}),b=>b.snapshot.components[0].pads[0].hole={},b=>b.records[0].atom.locked=true,b=>b.snapshot.components.pop()]){
  const b=board();mutate(b);assert.throws(()=>projectSideChange(b.records,b.snapshot,plan),/unrouted|unlocked/);
 }
});
