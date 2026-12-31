import test from 'node:test';
import assert from 'node:assert/strict';
import {SNAPSHOT_CODE,assertCanvasPng,canvasCaptureCode,netLabelGeometryCode,assertRenderedTextCoverage} from './bridge_windows.mjs';
import {enrichNetLabels,assertNetLabelCoverage} from './source_labels.mjs';
test('acceptance capture collapses the DRC panel before region zoom without clearing results or navigating references',async()=>{
 const calls=[],doc={uuid:'drawing',tabId:'drawing@project'},eda={
  dmt_SelectControl:{getCurrentDocumentInfo:async()=>doc},
  sys_PanelControl:{closeBottomPanel:()=>calls.push('collapse')},
  dmt_EditorControl:{zoomToRegion:async(...args)=>{calls.push(args);return true;},getCurrentRenderedAreaImage:async()=>new Blob(['image'],{type:'image/png'})}};
 const run=async options=>new (Object.getPrototypeOf(async function(){}).constructor)('eda','setTimeout',canvasCaptureCode(options))(eda,fn=>fn());
 const options={region:{left:0,right:400,top:300,bottom:0},documentUuid:doc.uuid,prepareViewport:true};
 await run(options);assert.deepEqual(calls,['collapse',[0,400,300,0,doc.tabId]]);
 calls.length=0;await run({...options,prepareViewport:false});assert.deepEqual(calls,[[0,400,300,0,doc.tabId]],'reference capture leaves panels alone');
 calls.length=0;await assert.rejects(run({...options,documentUuid:'other'}),/identity changed/);assert.deepEqual(calls,[]);
 const code=canvasCaptureCode(options);assert.doesNotMatch(code,/clear\(|openDocument\(|activateDocument\(|toggleBottomPanelLockState\(|\.save\(|setDocumentSource\(/);
});
test('fresh but unreadable strip canvases cannot pass visual capture',()=>{
 const png=Buffer.alloc(24);Buffer.from('89504e470d0a1a0a','hex').copy(png);png.writeUInt32BE(1377,16);png.writeUInt32BE(77,20);
 assert.throws(()=>assertCanvasPng(png),/1377x77/);
 png.writeUInt32BE(900,20);assert.deepEqual(assertCanvasPng(png),{width:1377,height:900});
 assert.throws(()=>assertCanvasPng(Buffer.from('not an image')),/measurable PNG/);
});
test('canonical capture reads real sheet objects even when primitive-id lookup omits them',async()=>{
 const eda={sch_PrimitiveComponent:{getAll:async()=>[{primitiveId:'frame',componentType:'sheet',x:0,y:0,rotation:0}],
  getAllPrimitiveId:async()=>[],getAllPinsByPrimitiveId:async()=>[]},
  sch_Primitive:{getPrimitiveByPrimitiveId:async()=>null,getPrimitivesBBox:async ids=>ids[0]==='frame'?
   {minX:0,minY:0,maxX:100,maxY:80}:{minX:50,minY:0,maxX:90,maxY:10}},
  sch_PrimitiveAttribute:{getAll:async()=>[{primitiveId:'title',key:'title',value:'Drawing',valueVisible:true}]},
  sch_PrimitiveWire:{getAll:async()=>[]},sch_PrimitiveText:{getAll:async()=>[]},sch_PrimitiveRectangle:{getAll:async()=>[]}};
 const capture=new (Object.getPrototypeOf(async function(){}).constructor)('eda',SNAPSHOT_CODE);
 const model=await capture(eda);
 assert.equal(model.components.length,0);assert.equal(model.sheetEvidence.id,'frame');
 assert.deepEqual(model.sheetEvidence.bbox,{minX:0,minY:0,maxX:100,maxY:80});
 assert.deepEqual(model.sheetEvidence.attrs[0].bbox,{minX:50,minY:0,maxX:90,maxY:10});
});

test('wire labels are measured by source ID despite absent runtime enumeration, with exact source and geometry coverage guards',async()=>{
 const source=JSON.stringify({type:'ATTR',id:'wire-name'})+'||'+JSON.stringify({parentId:'wire',key:'NET',value:'WIDE_BUS',x:100,y:-50,valueVisible:true,align:'LEFT_BOTTOM'});
 const requests=[],eda={sys_FileManager:{getDocumentSource:async()=>source},
  sch_PrimitiveAttribute:{getAll:async()=>[]},sch_Primitive:{getPrimitivesBBox:async ids=>{requests.push(ids);return {minX:100,minY:50,maxX:138,maxY:58};}}};
 const run=()=>new (Object.getPrototypeOf(async function(){}).constructor)('eda',netLabelGeometryCode(source))(eda);
 const geometry=await run();assert.deepEqual(requests,[['wire-name']]);
 let model=enrichNetLabels({netflags:[],_netLabelGeometry:geometry,_requireRenderedLabels:true},source);
 assertNetLabelCoverage(model,source);assert.equal(model.netflags[0].bbox.maxX,138);
 eda.sch_Primitive.getPrimitivesBBox=async()=>undefined;
 model=enrichNetLabels({netflags:[],_netLabelGeometry:await run(),_requireRenderedLabels:true},source);
 assert.throws(()=>assertNetLabelCoverage(model,source),/RENDERED_GEOMETRY_UNKNOWN.*wire-name/);
 eda.sys_FileManager.getDocumentSource=async()=>source.replace('WIDE_BUS','CHANGED_BUS');
 await assert.rejects(run(),/SOURCE_DRIFT/);
});

test('acceptance cannot replace missing or degenerate visible annotation, flag or text geometry with estimates',()=>{
 const good={minX:0,minY:0,maxX:10,maxY:8};
 const model={components:[{id:'part',designator:'U9',attrs:[{key:'Comment',value:'Model',valueVisible:true,bbox:good}]}],
  netflags:[{id:'rail',nameVisible:true,nameBox:good}],texts:[{id:'note',text:'Note',bbox:good}]};
 assert.deepEqual(assertRenderedTextCoverage(model),{complete:true});
 for(const mutate of [m=>m.components[0].attrs[0].bbox=null,m=>m.netflags[0].nameBox=null,m=>m.texts[0].bbox={minX:0,minY:0,maxX:0,maxY:0}]){
  const m=structuredClone(model);mutate(m);assert.throws(()=>assertRenderedTextCoverage(m),/RENDERED_GEOMETRY_UNKNOWN/);
 }
 model.components[0].attrs[0].valueVisible=false;model.components[0].attrs[0].bbox=null;
 assertRenderedTextCoverage(model);
});

test('canonical capture includes actual library pin-number text and refuses failed child enumeration',async()=>{
 const eda={sch_PrimitiveComponent:{getAll:async()=>[{primitiveId:'part',componentType:'part',designator:'J9',x:100,y:100}],
  getAllPinsByPrimitiveId:async()=>[{primitiveId:'pin',pinNumber:'5',x:110,y:80,rotation:270,pinLength:10}]},
  sch_Primitive:{getPrimitivesBBox:async()=>({minX:100,minY:83,maxX:108,maxY:87})},
  sch_PrimitiveAttribute:{getAll:async id=>id==='pin'?[{primitiveId:'number',key:'Pin Number',value:'5',valueVisible:true,x:108,y:87,rotation:90}]:[]},
  sch_PrimitiveWire:{getAll:async()=>[]},sch_PrimitiveText:{getAll:async()=>[]},sch_PrimitiveRectangle:{getAll:async()=>[]}};
 const run=()=>new (Object.getPrototypeOf(async function(){}).constructor)('eda',SNAPSHOT_CODE)(eda);
 const m=await run();assert.equal(m.components[0].pins[0].id,'pin');assert.equal(m.components[0].pins[0].labels[0].id,'number');assertRenderedTextCoverage(m);
 eda.sch_PrimitiveAttribute.getAll=async id=>{if(id==='pin')throw Error('unavailable');return [];};
 await assert.rejects(run(),/unavailable/);
});
