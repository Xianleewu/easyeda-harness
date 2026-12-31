import test from 'node:test';
import assert from 'node:assert/strict';
import { planFlagOrientationCleanup } from './source_flag_orientation.mjs';

const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY});
const records=[{head:{type:'COMPONENT',id:'flag'},atom:{x:40,y:-80,rotation:180}},
	{head:{type:'LINE',id:'line'},atom:{startX:40,startY:-50,endX:40,endY:-80,lineGroup:'wire'}}];
const options={sheetBounds:box(0,0,100,100),cellId:'cell',cellRegions:[{id:'cell',contentBox:box(10,10,90,95)}],
	model:{components:[],netflags:[{id:'flag',net:'GND',x:40,y:80,rotation:180,bbox:box(30,90,50,100)}],
		wires:[{id:'wire',net:'GND',line:[40,50,40,80]}]}};

test('upward ground compiles a side entry under its original wire root without changing connectivity',()=>{
	const p=planFlagOrientationCleanup(records,options);
	assert.equal(p.edit.get('flag').rotation,90);
	assert.equal(p.edit.get('flag').x,55);
	assert.equal(p.add[0].atom.lineGroup,'wire');
	assert.equal(p.add[0].atom.startX,40);
	assert.equal(p.add[0].atom.endX,55);
});

test('side selection uses actual obstacle and sheet geometry; neither side clear fails before live',()=>{
	const obstacle={bbox:box(60,65,95,95),attrs:[]};
	const p=planFlagOrientationCleanup(records,{...options,model:{...options.model,components:[obstacle]}});
	assert.equal(p.edit.get('flag').rotation,270);
	assert.equal(p.edit.get('flag').x,25);
	assert.throws(()=>planFlagOrientationCleanup(records,{...options,model:{...options.model,
		components:[obstacle,{bbox:box(0,65,25,95)}]}}),/no proven side-entry corridor/);
});

test('orientation cleanup rejects mismatched snapshot coordinates and ambiguous wire roots',()=>{
	assert.throws(()=>planFlagOrientationCleanup([{...records[0],atom:{...records[0].atom,x:41}},records[1]],options),/identity mismatch/);
	assert.throws(()=>planFlagOrientationCleanup([...records,{...records[1],head:{type:'LINE',id:'second'}}],options),/one terminal/);
});

test('flag corridors also reserve executable module gaps, rather than relying on the page border alone',()=>{
	const p=planFlagOrientationCleanup(records,{...options,
		cellRegions:[{...options.cellRegions[0],module:'own'}],
		moduleRegions:[{id:'peer',contentBox:box(125,0,200,100)}]});
	assert.equal(p.edit.get('flag').rotation,270);
});

test('a new side-entry leg cannot touch a different wire root even when the flag body clears it',()=>{
	const p=planFlagOrientationCleanup(records,{...options,model:{...options.model,
		wires:[...options.model.wires,{id:'other',net:'VDD',line:[50,50,50,95]}]}});
	assert.equal(p.edit.get('flag').rotation,270);
});

test('supply text repair measures the glyph edge and changes only its visible name record',()=>{
	const f={id:'supply',net:'VDD',x:40,y:50,rotation:270,bbox:box(44,44,51,56),nameBox:box(80,46,100,54)};
	const rs=[{head:{type:'COMPONENT',id:'supply'},atom:{x:40,y:-50,rotation:270}},
		{head:{type:'ATTR',id:'name'},atom:{parentId:'supply',key:'Global Net Name',value:'VDD',valueVisible:true,x:80,y:-50,align:'LEFT_MIDDLE'}}];
	const p=planFlagOrientationCleanup(rs,{...options,model:{components:[],wires:[],netflags:[f]}});
	assert.equal(p.edit.size,1);assert.equal(p.add.length,0);assert.equal(p.drop.size,0);
	assert.deepEqual(p.edit.get('name'),{...rs[1].atom,x:56,y:-50,rotation:0});
	assert.equal(p.edit.get('name').value,'VDD');
});

test('a crowded supply name shortens its exclusive stem by the nearest clear grid displacement',()=>{
	const f={id:'supply',net:'VDD',x:50,y:50,rotation:90,bbox:box(39.5,44.5,45.5,55.5),nameBox:box(-6.84,46,10,54)};
	const rs=[{head:{type:'COMPONENT',id:'supply'},atom:{x:50,y:-50,rotation:90}},
		{head:{type:'ATTR',id:'name'},atom:{parentId:'supply',key:'Global Net Name',value:'VDD',valueVisible:true,x:10,y:-50,align:'RIGHT_MIDDLE'}},
		{head:{type:'LINE',id:'stem'},atom:{lineGroup:'supply-root',startX:90,startY:-50,endX:50,endY:-50}}];
	const ground={id:'ground',net:'GND',x:5,y:40,rotation:90,bbox:box(14.5,29.5,24.5,50.5)};
	const opt={...options,model:{components:[],wires:[{id:'supply-root',line:[90,50,50,50]}],netflags:[f,ground]}};
	const p=planFlagOrientationCleanup(rs,opt);
	assert.equal(p.edit.get('supply').x,60);
	assert.equal(p.edit.get('stem').endX,60);
	assert.equal(p.edit.get('name').x,44.5);
	assert.equal(p.edit.get('name').value,'VDD');
	assert.equal(p.add.length,0);
	assert.ok(p.roots.includes('supply-root'));
	const blocked={...opt,model:{...opt.model,components:[{bbox:box(25,40,95,60),attrs:[]}]}};
	assert.throws(()=>planFlagOrientationCleanup(rs,blocked),/no clear finite terminal corridor/);
});

test('a named upward return preserves its measured upper extent after the turn',()=>{
 const opts={...options,sheetBounds:box(0,0,150,150),cellRegions:[{id:'cell',contentBox:box(0,0,140,140)}],
  model:{...options.model,netflags:[{...options.model.netflags[0],nameVisible:true,nameBox:box(32,104,48,109)}]}};
 const name={head:{type:'ATTR',id:'caption'},atom:{parentId:'flag',key:'Name',valueVisible:true,x:40,y:-106}};
 const plan=planFlagOrientationCleanup([...records,name],opts);
 assert.equal(plan.edit.get('flag').y,-100);
 assert.equal(plan.edit.get('line').endY,-100);
 assert.equal(plan.edit.get('caption').y,-100);
 assert.equal(plan.add[0].atom.startY,-100);
 assert.equal(plan.add[0].atom.endY,-100);
 assert.throws(()=>planFlagOrientationCleanup([...records,name],{...opts,model:{...opts.model,
  wires:[...options.model.wires,{id:'other',line:[35,87,45,87]}]}}),/no proven/);
});
