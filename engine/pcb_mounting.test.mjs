import test from 'node:test';
import assert from 'node:assert/strict';
import {checkMountingSeats,mountingRegions} from './pcb_mounting.mjs';
const seat={name:'seat',x:100,y:100,drill:80,reserve:180};
const pad={centerX:100,centerY:100,layerId:12,plated:false,hole:{holeType:'ROUND',width:80,height:80},defaultPad:{padType:'ELLIPSE',width:80,height:80}};
const blank={board:{bbox:{minX:0,minY:0,maxX:500,maxY:500}},routeLines:[],components:[],viaDrills:[],designators:[],markingBoxes:[],freePads:[]};
test('mounting seat checks outside radius of vias, tracks, text and rounded board limits',()=>{
 const check=s=>checkMountingSeats({...blank,...s},[seat]).issues.map(i=>i.kind);
 assert.deepEqual(check({}),[]);
 assert.deepEqual(check({viaDrills:[{id:'v',x:200,y:100,outer:24,diameter:10}]}),['seat-via']);
 assert.deepEqual(check({routeLines:[{id:'t',x:195,y:5,X:195,Y:210,width:12}]}),['seat-track']);
 assert.deepEqual(check({markingBoxes:[{id:'s',bbox:{minX:150,maxX:280,minY:80,maxY:90}}]}),['seat-object']);
 assert.deepEqual(check({board:{...blank.board,cornerRadiusMil:150}}),['seat-edge']);
});
test('only an unplated round free pad of exactly the requested drill passes',()=>{
 const check=(freePads,regions=mountingRegions([seat]))=>checkMountingSeats({...blank,freePads,regions},[seat],true).issues;
 assert.equal(check([pad],[]).length,2);
 assert.deepEqual(check([pad]),[]);
 for(const list of [[],[pad,pad],[{...pad,plated:true}],[{...pad,layerId:1}],[{...pad,netName:'signal'}],[{...pad,hole:null}]])
  assert.equal(check(list)[0].kind,'missing-or-invalid-npth');
});
import {verifyMountingGroup} from './pcb_mounting_transaction.mjs';
import {canonicalPcbSource} from './pcb_layout_compile.mjs';
test('a mounting group needs both circular pour exclusions and unchanged original records',()=>{
 const row=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom);
 const original=row('DOCHEAD','p',{docType:'PCB'});
 const current=[original,row('PAD','h',pad),...mountingRegions([seat]).map(a=>row('REGION','r'+a.layerId,a))].join('|\n');
 const created=[{pad:'h',regions:[1,2].map(layer=>({layer,id:'r'+layer,rules:[7],shape:['CIRCLE',100,100,90]}))}];
 const check=c=>verifyMountingGroup(original,c,[seat],created,canonicalPcbSource);
 assert.ok(check(current));
 assert.throws(()=>check(current+'|\n'+row('LINE','extra',{})),/Unexpected/);
 created[0].regions[1].shape[3]=10;
 assert.throws(()=>check(current),/keepout/);
});
