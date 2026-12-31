import test from 'node:test';
import assert from 'node:assert/strict';
import { translateSourceCells, sourceRegionRoots, placeSourceAttributes, coLocateSourcePartAnnotations, stackSourcePartAnnotations, reanchorSourceWireEndpoint, branchSourceWireLabel, replaceSingleSegmentSourceWire, findSourceLineSegment, mergeSourcePlans } from './source_layout_ops.mjs';

const R=(type,id,atom)=>({head:{type,id},atom});

test('annotation stacks derive an outside grid layout from real boxes while preserving catalog and source anchors',()=>{
  const source=[R('COMPONENT','part',{x:100,y:-100}),
    R('ATTR','des',{parentId:'part',key:'Designator',value:'P1',x:60,y:-70,valueVisible:true}),
    R('ATTR','value',{parentId:'part',key:'Comment',value:'MODEL',x:60,y:-80,valueVisible:true})];
  const body={minX:100,minY:90,maxX:130,maxY:110};
  const geometry={components:[{designator:'P1',bbox:body,attrs:[
    {key:'Designator',valueVisible:true,x:60,y:70,bbox:{minX:60,minY:70,maxX:70,maxY:78}},
    {key:'Comment',valueVisible:true,x:60,y:80,bbox:{minX:60,minY:80,maxX:88,maxY:87}},
  ]}]};
  const result=stackSourcePartAnnotations(source,new Map(),geometry,['P1']);
  assert.deepEqual(result.placements,[{rootId:'part',key:'Designator',x:100,y:70},{rootId:'part',key:'Comment',x:100,y:80}]);
  assert.equal(result.edit.get('value').value,'MODEL');
  assert.equal(result.edit.has('part'),false);
  assert.equal(source[1].atom.x,60,'baseline remains immutable');
  geometry.components[0].attrs[0].bbox={minX:60,minY:70,maxX:70,maxY:76.75};
  geometry.components[0].attrs[1].bbox={minX:60,minY:78,maxX:88,maxY:89};
  const rounded=stackSourcePartAnnotations(source,new Map(),geometry,['P1']);
  assert.ok(rounded.placements[1].y+(89-78)<=body.minY-2,'rounding must retain body clearance');
  assert.throws(()=>stackSourcePartAnnotations(source,new Map(),{components:[]},['P1']),/Missing unique/);
  assert.throws(()=>stackSourcePartAnnotations(source,new Map(),geometry,['P1'],{grid:0}),/Invalid/);
});

test('annotation stacks subtract pin/wire shadows from the same-side corridor without candidate trials',()=>{
  const source=[R('COMPONENT','part',{x:100,y:-100}),
    R('ATTR','des',{parentId:'part',key:'Designator',value:'P1',x:80,y:-70,valueVisible:true}),
    R('ATTR','value',{parentId:'part',key:'Comment',value:'MODEL',x:80,y:-80,valueVisible:true})];
  const geometry={components:[{designator:'P1',bbox:{minX:100,minY:90,maxX:135,maxY:110},
    pins:[{num:'2',x:120,y:80,rot:270,len:10}],attrs:[
      {key:'Designator',valueVisible:true,x:80,y:70,bbox:{minX:80,minY:70,maxX:90,maxY:78}},
      {key:'Comment',valueVisible:true,x:80,y:80,bbox:{minX:80,minY:80,maxX:108,maxY:87}},
    ]}],wires:[{line:[120,50,120,80]}]};
  const result=stackSourcePartAnnotations(source,new Map(),geometry,['P1']);
  assert.deepEqual(result.placements,[{rootId:'part',key:'Designator',x:90,y:70},{rootId:'part',key:'Comment',x:90,y:80}]);
});
const records=[
  R('COMPONENT','part',{x:10,y:-20,rotation:90}),
  R('ATTR','name',{parentId:'part',key:'Name',x:5,y:-10,value:'part'}),
  R('WIRE','wire',{}),
  R('LINE','line',{lineGroup:'wire',startX:0,startY:-5,endX:20,endY:-5}),
  R('ATTR','net',{parentId:'wire',key:'NET',x:0,y:-5,value:'N'}),
];

test('translateSourceCells rigidly moves roots and descendants in visual coordinates',()=>{
  const p=translateSourceCells(records,[{id:'power',roots:['part','wire'],dx:15,dy:30}]);
  assert.deepEqual(p.edit.get('part'),{x:25,y:-50,rotation:90});
  assert.deepEqual(p.edit.get('name'),{parentId:'part',key:'Name',x:20,y:-40,value:'part'});
  assert.deepEqual(p.edit.get('line'),{lineGroup:'wire',startX:15,startY:-35,endX:35,endY:-35});
  assert.deepEqual(p.edit.get('net'),{parentId:'wire',key:'NET',x:15,y:-35,value:'N'});
});

test('translateSourceCells rejects off-grid, missing and multiply owned roots',()=>{
  assert.throws(()=>translateSourceCells(records,[{id:'a',roots:['part'],dx:1,dy:0}]),/off the 5-unit grid/);
  assert.throws(()=>translateSourceCells(records,[{id:'a',roots:['missing'],dx:5,dy:0}]),/Unknown source root/);
  assert.throws(()=>translateSourceCells(records,[{id:'a',roots:['part'],dx:5,dy:0},{id:'b',roots:['part'],dx:10,dy:0}]),/belongs to both/);
});

test('module roots include complete local wire and flag roots without following equal named stubs into peers',()=>{
  const source=[R('COMPONENT','a',{}),R('COMPONENT','b',{}),R('WIRE','wa',{}),R('WIRE','wb',{}),R('COMPONENT','fa',{}),R('COMPONENT','fb',{})];
  const geometry={components:[{id:'a',designator:'A1',pins:[{x:0,y:0}]},{id:'b',designator:'A2',pins:[{x:100,y:0}]}],
    wires:[{id:'wa#0',net:'VCC',line:[0,0,20,0]},{id:'wb',net:'VCC',line:[100,0,120,0]}],
    netflags:[{id:'fa',kind:'power',x:20,y:0},{id:'fb',kind:'power',x:120,y:0}]};
  assert.deepEqual(sourceRegionRoots(source,geometry,['A1']),['a','wa','fa']);
  geometry.wires[0].line=[0,0,100,0];
  assert.throws(()=>sourceRegionRoots(source,geometry,['A1']),/shared physical corridor/);
  assert.throws(()=>sourceRegionRoots(source,geometry,['A9']),/members missing/);
});

test('mergeSourcePlans rejects ambiguous edit/drop combinations',()=>{
  assert.throws(()=>mergeSourcePlans({edit:new Map([['x',{}]])},{drop:new Set(['x'])}),/both edits and drops/);
  assert.deepEqual(mergeSourcePlans({edit:new Map([['x',{x:1}]])},{roots:['r']}).roots,['r']);
});

test('placeSourceAttributes uses absolute visual coordinates after a cell translation',()=>{
	const visible=records.map(r=>r.head.id==='name'?{...r,atom:{...r.atom,valueVisible:true}}:r);
	const p=translateSourceCells(visible,[{id:'a',roots:['part'],dx:15,dy:30}]);
	placeSourceAttributes(visible,p.edit,[{rootId:'part',key:'Name',x:100,y:200,align:'LEFT_BOTTOM'}]);
	assert.deepEqual(p.edit.get('name'),{parentId:'part',key:'Name',x:100,y:-200,value:'part',valueVisible:true,align:'LEFT_BOTTOM'});
});

test('coLocateSourcePartAnnotations moves a designator beside the value on its existing outside side',()=>{
  const source=[
    R('COMPONENT','part',{x:100,y:-100}),
    R('ATTR','des',{parentId:'part',key:'Designator',value:'P1',x:105,y:-120,valueVisible:true}),
    R('ATTR','name',{parentId:'part',key:'Name',value:'MODEL',x:100,y:-80,valueVisible:true}),
  ];
  const geometry={components:[{designator:'P1',bbox:{minX:100,minY:90,maxX:120,maxY:110},attrs:[
    {key:'Designator',value:'P1',valueVisible:true,x:105,y:120,bbox:{minX:100,minY:120,maxX:110,maxY:128}},
    {key:'Name',value:'MODEL',valueVisible:true,bbox:{minX:100,minY:75,maxX:130,maxY:83}},
  ]}]};
  const result=coLocateSourcePartAnnotations(source,new Map(),geometry,['P1']);
  assert.deepEqual(result.placements,[{rootId:'part',key:'Designator',x:105,y:65}]);
  assert.deepEqual(result.edit.get('des'),{parentId:'part',key:'Designator',value:'P1',x:105,y:-65,valueVisible:true});
  assert.deepEqual(result.roots,['part']);
});

test('coLocateSourcePartAnnotations leaves an already conforming pair untouched and fails closed on incomplete geometry',()=>{
  const source=[
    R('COMPONENT','part',{x:100,y:-100}),
    R('ATTR','des',{parentId:'part',key:'Designator',value:'P1',x:100,y:-70,valueVisible:true}),
    R('ATTR','name',{parentId:'part',key:'Name',value:'MODEL',x:100,y:-80,valueVisible:true}),
  ];
  const geometry={components:[{designator:'P1',bbox:{minX:100,minY:90,maxX:120,maxY:110},attrs:[
    {key:'Designator',value:'P1',valueVisible:true,bbox:{minX:100,minY:65,maxX:110,maxY:73}},
    {key:'Name',value:'MODEL',valueVisible:true,bbox:{minX:100,minY:75,maxX:130,maxY:83}},
  ]}]};
  assert.equal(coLocateSourcePartAnnotations(source,new Map(),geometry,['P1']).edit.size,0);
  assert.throws(()=>coLocateSourcePartAnnotations(source,new Map(),{components:[]},['P1']),/Missing complete source\/geometry evidence/);
});

test('reanchorSourceWireEndpoint keeps the wire orthogonal and moves its visible NET label',()=>{
  const visible=records.map(r=>r.head.id==='net'?{...r,atom:{...r.atom,valueVisible:true,align:'LEFT_BOTTOM'}}:r);
  const edit=new Map();
  reanchorSourceWireEndpoint(visible,edit,{rootId:'wire',from:[0,5],to:[-10,5],align:'RIGHT_BOTTOM'});
  assert.deepEqual(edit.get('line'),{lineGroup:'wire',startX:-10,startY:-5,endX:20,endY:-5});
  assert.deepEqual(edit.get('net'),{parentId:'wire',key:'NET',x:-10,y:-5,value:'N',valueVisible:true,align:'RIGHT_BOTTOM'});
  assert.throws(()=>reanchorSourceWireEndpoint(visible,new Map(),{rootId:'wire',from:[0,5],to:[-10,10]}),/diagonal/);
});

test('branchSourceWireLabel relocates a real label to a continuous orthogonal branch',()=>{
  const visible=records.map(r=>r.head.id==='net'?{...r,atom:{...r.atom,valueVisible:true,align:'LEFT_BOTTOM'}}:r);
  const edit=new Map();
  const add=branchSourceWireLabel(visible,edit,{rootId:'wire',from:[0,5],to:[-10,20],segments:[[10,5,10,20],[10,20,-10,20]],align:'RIGHT_BOTTOM'});
  assert.equal(add.length,2);assert.equal(add[1].atom.endX,-10);assert.equal(add[1].atom.endY,-20);
  assert.deepEqual(edit.get('net'),{parentId:'wire',key:'NET',x:-10,y:-20,value:'N',valueVisible:true,align:'RIGHT_BOTTOM'});
  assert.throws(()=>branchSourceWireLabel(visible,new Map(),{rootId:'wire',from:[0,5],to:[0,20],segments:[[50,5,50,20]]}),/start on/);
});

test('single-segment source wire replacement and exact segment lookup fail closed',()=>{
  const edit=new Map();replaceSingleSegmentSourceWire(records,edit,{rootId:'wire',line:[1,2,1,12]});
  assert.equal(edit.get('line').startX,1);assert.equal(edit.get('line').endY,-12);
  assert.equal(findSourceLineSegment(records,{rootId:'wire',line:[0,5,20,5]}),'line');
  assert.throws(()=>findSourceLineSegment(records,{rootId:'wire',line:[0,0,1,0]}),/0 matches/);
});
