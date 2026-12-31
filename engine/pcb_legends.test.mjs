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
