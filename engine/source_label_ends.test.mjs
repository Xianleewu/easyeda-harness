import test from 'node:test';
import assert from 'node:assert/strict';
import {planLabelEnds} from './source_label_ends.mjs';

const row=(type,id,atom)=>({head:{type,id},atom});
const plan=(records,model)=>planLabelEnds(records,{model:{_labelCoverage:true,...model},
 cellRegions:[{id:'unit',members:['part']}],cellId:'unit'});
test('bend a single pin escape with a measured label and preserve the wire group',()=>{
 const records=[row('LINE','s',{lineGroup:'w',startX:10,startY:0,endX:10,endY:-30}),
  row('ATTR','a',{key:'NET',parentId:'w',valueVisible:true,value:'pulse',x:10,y:-30})];
 const label={kind:'sig',net:'pulse',x:10,y:30,wireId:'w',sourceAttrId:'a',bbox:{minX:10,maxX:40},bboxEvidence:'rendered'};
 const model={components:[{designator:'part',x:0,pins:[{x:10,y:0}]}],
  wires:[{id:'w',line:[10,0,10,30],net:'pulse'}],netflags:[label]};
 const {add,edit}=plan(records,model);
 assert.equal(add.length,1);
 assert.equal(add[0].atom.lineGroup,'w');
 assert.equal(add[0].atom.endX,edit.get('a').x);
 assert.ok(edit.get('a').x>40);
 assert.equal(edit.get('a').align,'RIGHT_BOTTOM');
 label.bboxEvidence='estimated';
 assert.throws(()=>plan(records,model),/Missing measured endpoint/);
});
test('only a bound flag can move with its visible text and horizontal wire',()=>{
 const model={components:[{designator:'part',bbox:{minX:-5,maxX:5,minY:-15,maxY:15},
  pins:[{x:5,y:0},{x:5,y:10}]}],wires:[{line:[5,0,30,0]},{line:[5,10,60,10]}],
  netflags:[{id:'f',x:30,y:0,kind:'ground'},{id:'g',x:60,y:10,kind:'ground'}]};
 const records=[row('LINE','s',{lineGroup:'w',startX:5,startY:0,endX:30,endY:0}),
  row('COMPONENT','f',{x:30,y:0}),row('ATTR','a',{parentId:'f',valueVisible:true,x:35})];
 assert.throws(()=>plan(records,model),/bound single-terminal/);
 records.push(row('ATTR','h',{parentId:'f',key:'Global Net Name'}));
 const {edit}=plan(records,model);
 assert.equal(edit.get('a').x,65);
 assert.equal(edit.get('s').endX,60);
 assert.equal(edit.get('f').x,60);
 assert.ok(!edit.has('h'));
});
