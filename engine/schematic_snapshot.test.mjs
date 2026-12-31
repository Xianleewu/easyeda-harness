import test from 'node:test';
import assert from 'node:assert/strict';
import {schematicSnapshotCode} from './schematic_snapshot.mjs';
import {readCompleteGeometry} from './bridge_windows.mjs';

const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const doc={uuid:'page',parentProjectUuid:'project',documentType:1,tabId:'tab'};
const source=JSON.stringify({type:'DOCHEAD'})+'||'+JSON.stringify({docType:'SCH_PAGE',uuid:'page'})+'|\n';
const empty={getAll:async()=>[]};
function editor(){
  return {sys_FileManager:{getDocumentSource:async()=>source},dmt_SelectControl:{getCurrentDocumentInfo:async()=>doc},
    sch_PrimitiveComponent:empty,sch_PrimitiveWire:empty,sch_PrimitiveText:empty,sch_PrimitiveRectangle:empty,sch_PrimitiveAttribute:empty};
}

test('one bounded source read includes component types, all pin owners and the sheet without sheet pins',async()=>{
  const eda=editor(),run=new AsyncFunction('eda',schematicSnapshotCode(doc));
  eda.sch_PrimitiveComponent={getAll:async()=>[
    {primitiveId:'page',componentType:'sheet'},
    {primitiveId:'part',componentType:'component',getAllPins:async()=>[{primitiveId:'pin'}]},
  ]};
  assert.deepEqual(await run(eda),{source,owners:[['pin','part']],types:[['page','sheet'],['part','component']]});
  for(const field of ['uuid','documentType','parentProjectUuid','tabId']){
    let calls=0;
    eda.dmt_SelectControl.getCurrentDocumentInfo=async()=>calls++?{...doc,[field]:'other'}:doc;
    await assert.rejects(run(eda),/identity changed/);
  }
});

test('bound geometry and rendered labels use one MCP call and reject source drift on either side',async()=>{
  const eda=editor();
  let calls=0,reads=0;
  const run=async code=>{calls++;return {result:await new AsyncFunction('eda',code)(eda)};};
  const capture=()=>readCompleteGeometry({expectedSource:source,run});
  const model=await capture();
  assert.equal(calls,1);
  assert.deepEqual(model.wires,[]);
  assert.deepEqual(await readCompleteGeometry({run}),model);
  assert.equal(calls,3);
  for(const at of [1,2]){
    reads=0;
    eda.sys_FileManager.getDocumentSource=async()=>++reads===at?source+'changed':source;
    await assert.rejects(capture(),/NET_LABEL_SOURCE_DRIFT/);
  }
});

test('a combined source and geometry read retains every pin owner and measured NET label in two calls',async()=>{
  const {readInventory}=await import('./bridge_windows.mjs');
  const eda=editor();
  const labeled=source+JSON.stringify({type:'ATTR',id:'attr'})+'||'+JSON.stringify({
    parentId:'wire',key:'NET',value:'signal',valueVisible:true,x:100,y:-50,align:'LEFT_BOTTOM'})+'|\n';
  eda.sys_FileManager.getDocumentSource=async()=>labeled;
  eda.sch_Primitive={getPrimitivesBBox:async()=>({minX:100,minY:50,maxX:138,maxY:58})};
  const pins=Array.from({length:300},(_,i)=>({primitiveId:String(i)}));
  eda.sch_PrimitiveComponent={getAll:async()=>[{primitiveId:'part',componentType:'part',
    getAllPins:async()=>pins}],getAllPinsByPrimitiveId:async()=>pins};
  let calls=0;
  const run=async code=>{calls++;return {result:await new AsyncFunction('eda',code)(eda)};};
  const data=await readInventory(schematicSnapshotCode(doc),{},run);
  assert.equal(data.owners.length,300);
  const model=await readCompleteGeometry({expectedSource:data.source,run});
  assert.equal(model.components[0].pins.length,300);
  assert.equal(model.netflags[0].bbox.maxX,138);
  assert.equal(calls,2);
  eda.sch_Primitive.getPrimitivesBBox=async()=>undefined;
  await assert.rejects(readCompleteGeometry({expectedSource:data.source,run}),/RENDERED_GEOMETRY_UNKNOWN/);
});
