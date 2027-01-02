import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewDrillSilk} from './pcb_drill_silk_review.mjs';

const drill={id:'d',net:'ref',x:0,y:0,diameter:8};
const stroke={id:'a',kind:'stroke',points:[[-10,10],[0,5],[10,10]],width:2,error:0.02};
const remote={...stroke,id:'b',points:[[2,10],[10,2]],error:0};
const film=(...items)=>({items,count:items.length});
const films={top:film(stroke),bottom:film(remote)};
test('swept bend includes aperture and chord error, not empty corners of the box',()=>{
 const {nearest,findings}=reviewDrillSilk([drill],films);
 assert.equal(nearest.length,2);
 assert.ok(nearest[1].gap>3);
 assert.deepEqual(findings,[{face:'top',via:'d',net:'ref',x:0,y:0,diameter:8,object:'a',gap:-0.02}]);
});
test('report all touches including a filled region interior and a round endpoint',()=>{
 const area={id:'r',kind:'region',points:[[-9,-8],[7,-8],[7,9],[-9,9],[-9,-8]],width:0,error:0};
 const touch={...stroke,error:0,points:[[0,5],[0,5]]};
 const r=reviewDrillSilk([drill],{top:film(remote),bottom:film(touch,area)});
 assert.deepEqual(r.findings.map(h=>[h.face,h.object,h.gap]),[['bottom','a',0],['bottom','r',-4]]);
 assert.equal(r.nearest[1].object,'r');
});
test('fail closed on missing films, mismatched counts and ambiguous objects',()=>{
 for(const top of [undefined,film(),{...film(stroke),count:2},film(stroke,stroke),
  film({...stroke,error:undefined}),film({...stroke,width:-1}),film({...stroke,points:[[0,0],[1,NaN]]}),
  film({...stroke,kind:'region',width:0}),film({...stroke,kind:'arc'})])
  assert.throws(()=>reviewDrillSilk([drill],{...films,top}),/silk/);
 for(const a of [[],[drill,drill],[{...drill,diameter:0}]])
  assert.throws(()=>reviewDrillSilk(a,films),/drill/);
});
