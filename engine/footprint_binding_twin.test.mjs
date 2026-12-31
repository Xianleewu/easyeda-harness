import test from 'node:test';
import assert from 'node:assert/strict';
import {predictFootprintBindings} from './footprint_binding_twin.mjs';
test('only materialize a footprint with live identical pads and unchanged terminals',()=>{
 const row=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom);
 const src=(value,x=3)=>[row('COMPONENT','p',{x}),row('ATTR','a',{parentId:'p',key:'Footprint',value})].join('\n');
 const lib=(id,width=7)=>({verified:true,resolvedLibraryUuid:'local',footprintUuid:id,sourceText:[
   row('DOCHEAD',undefined,{uuid:id,docType:'FOOTPRINT'}),row('META','META',{}),
   row('DOCHEAD',undefined,{uuid:id,docType:'FOOTPRINT'}),row('META','META',{}),
   ...['1','2'].map(num=>row('PAD',num,{num,defaultPad:{width}}))].join('\n')});
 const nets={P1:{1:'A',2:'B'}};
 const ctx={baselineSource:src(null),baselineNets:nets,candidateExpectedNets:nets,
  authoritativeNetlist:{projectId:'local',components:{c:{props:{Designator:'P1',Footprint:'old'}}}},
  baselineGeometry:{wires:[],components:[{id:'p',designator:'P1',pins:[{num:'1'},{num:'2'}],attrs:[{key:'Footprint',value:'old'}]}]}};
 const predict=(s=src('new'),next=lib('new'))=>predictFootprintBindings(s,ctx,[lib('old'),next]);
 assert.deepEqual(predict().nets,nets);
 assert.throws(()=>predict(src('new',4)),/Non-binding/);
 assert.throws(()=>predict(undefined,lib('new',8)),/land pattern/);
 assert.throws(()=>predict(undefined,{...lib('new'),verified:false}),/Missing project/);
 ctx.baselineGeometry.wires.push({line:[1,2,3,4]});
 assert.throws(()=>predict(),/wire inventory/);
});
