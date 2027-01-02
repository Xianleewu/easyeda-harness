import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewEscapeRings} from './pcb_escape_review.mjs';
const rules={minWidth:5,padGap:6,viaGap:6,minViaDiameter:18,minDrill:8};
function array(pitch){
 const pads=[];
 for(const i of [-1,0,1])for(const j of [-1,0,1]){
  const x=pitch*i,y=pitch*j;
  pads.push({id:'p'+pads.length,number:String(pads.length),type:0,layer:1,net:i||j?'other':'a',
   bbox:{minX:x-5,minY:y-5,maxX:x+5,maxY:y+5},shape:['ELLIPSE',10,10],specialPad:[]});
 }
 return {components:[{ref:'X',pads}]};
}
test('a complete ring can block both a trace and a through drill, or only a trace',()=>{
 const [h]=reviewEscapeRings(array(22),rules);
 assert.equal(h.opening,12);assert.equal(h.required,17);assert.equal(h.viaExcluded,true);
 assert.deepEqual(h.center,[0,0]);assert.equal(h.ring.length,8);
 assert.equal(reviewEscapeRings(array(26),{...rules,minViaDiameter:14})[0].viaExcluded,false);
 assert.deepEqual(reviewEscapeRings(array(27),rules),[]);
 assert.throws(()=>reviewEscapeRings(array(22),{...rules,minWidth:NaN}));
});
test('ignore partial, irregular, same-net and unknown rings',()=>{
 for(const patch of [{net:'a'},{shape:['RECT',10,10]},{layer:2},{bbox:{minX:-27,maxX:-17,minY:-26,maxY:-16}}]){
  const s=array(22);Object.assign(s.components[0].pads[0],patch);
  assert.deepEqual(reviewEscapeRings(s,rules),[]);
 }
});
