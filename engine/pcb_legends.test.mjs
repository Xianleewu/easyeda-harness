import test from 'node:test';
import assert from 'node:assert/strict';
import {validateLegends} from './pcb_legends.mjs';
test('marking envelopes cannot cross the edge, each other or a via',()=>{
 const snapshot={components:[],designators:[],board:{bbox:{minX:0,minY:0,maxX:500,maxY:300}},viaDrills:[{x:75,y:100,diameter:12}]};
 const item={x:140,y:110,size:40,width:6,text:'A'};
 validateLegends(snapshot,[item]);
 for(const x of [4,74,490])assert.throws(()=>validateLegends(snapshot,[{...item,x}]),/clearance/);
 assert.throws(()=>validateLegends(snapshot,[item,{...item,text:'B'}]),/clearance/);
});
import {legendStrokes,checkPadLegends,legendGeometry} from './pcb_pad_legend.mjs';
import {applyPadLegends} from './pcb_legends.mjs';
test('pad marks bind the physical face, pad number, net and exact stroke paths',()=>{
 const item={ref:'a',pin:'1',net:'u',x:110,y:50,text:'A+'};
 const pad={number:'1',net:'u',layer:2,x:110,y:100,id:'p',bbox:{minX:80,maxX:140,minY:75,maxY:125}};
 const base={components:[{ref:'a',layer:2,pads:[pad],bbox:pad.bbox}],board:{bbox:{minX:0,minY:0,maxX:250,maxY:250}},
  viaDrills:[],designators:[],markingBoxes:[],silkPaths:[]};
 const {strokes,issues}=checkPadLegends(base,[item]);
 assert.equal(issues[0].kind,'missing-pad-legend');
 assert.equal(strokes[0].layerId,4);
 assert.equal(strokes[0].path[0]+legendStrokes(item,3).strokes[0].path[0],220);
 const marked={...base,silkPaths:strokes};
 assert.deepEqual(checkPadLegends(marked,[item]).issues,[]);
 assert.throws(()=>checkPadLegends(base,[{...item,net:'v'}]),/Unbound/);
 assert.equal(checkPadLegends({...marked,viaDrills:[{id:'v',x:112,y:50,diameter:10}]},[item]).issues[0].obstacle,'v');
 assert.equal(checkPadLegends(marked,[item],{p:9}).issues[0].obstacle,'p');
 assert.equal(checkPadLegends({...marked,silkPaths:strokes.slice(1)},[item]).issues[0].missing.length,1);
 assert.deepEqual(legendGeometry([{head:{type:'POLY',id:'a'},atom:{layerId:11}}]),[]);
});
test('native pad marking batch rolls back a partial write and verifies original source',async()=>{
 const log=[];
 const run=async code=>{
  log.push(code);
  if(code.includes('getDocumentSource'))return 'before';
  if(code.includes('beginCommandGroup'))return {groupId:2};
  if(code.includes('rollbackCommandGroup'))return true;
  return 0;
 };
 await assert.rejects(applyPadLegends({source:'before',strokes:[{}],run,canonical:x=>x}),/creation failed/);
 assert.match(log.at(-2),/rollbackCommandGroup/);
 assert.match(log.at(-1),/getDocumentSource/);
});
test('closed letter outlines retain clockwise winding on both board faces',()=>{
 for(const layer of [3,4]){
  for(const {path} of legendStrokes({text:'DO',x:40,y:50},layer).strokes){
   const xy=[path.slice(0,2)];
   for(let i=3;i<path.length;i+=2)xy.push(path.slice(i,i+2));
   assert.deepEqual(xy.at(-1),xy[0]);
   assert.ok(xy.slice(1).reduce((sum,[x,y],i)=>sum+xy[i][0]*y-xy[i][1]*x,0)<0);
  }
 }
});
