import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildRegionEvidence} from './region_evidence.mjs';

const comp=(designator,x)=>({designator,bbox:{minX:x,minY:0,maxX:x+10,maxY:10},attrs:[],pins:[{num:'1',x:x+10,y:5}]});

test('region evidence includes local wire/flag geometry but excludes cross-region interfaces',()=>{
	const model={
		components:[comp('J1',0),comp('U1',100)],
		wires:[
			{id:'local',net:'LOCAL',line:[10,5,30,5]},
			{id:'cross-a',net:'BUS',line:[10,5,50,5]},
			{id:'cross-b',net:'BUS',line:[110,5,80,5]},
		],
		netflags:[{net:'LOCAL',x:30,y:5,bbox:{minX:28,minY:3,maxX:32,maxY:7},nameBox:{minX:25,minY:8,maxX:35,maxY:16}}],
	};
	const r=buildRegionEvidence(model,[{id:'input',members:['J1']},{id:'core',members:['U1']}]);
	assert.equal(r[0].contentBox.maxX,35,'local flag name is included');
	assert.equal(r[1].contentBox.minX,100,'cross-region BUS segments are excluded from both content boxes');
});

test('disconnected same-name supply roots keep each built-in flag inside its local region',()=>{
	const model={
		components:[comp('U1',0),comp('U2',100)],
		wires:[
			{id:'pwr-a',net:'+V',line:[10,5,30,5]},
			{id:'pwr-b',net:'+V',line:[110,5,130,5]},
		],
		netflags:[
			{id:'fa',net:'+V',x:30,y:5,bbox:{minX:28,minY:3,maxX:32,maxY:9},nameBox:{minX:25,minY:12,maxX:35,maxY:20}},
			{id:'fb',net:'+V',x:130,y:5,bbox:{minX:128,minY:3,maxX:132,maxY:9},nameBox:{minX:125,minY:12,maxX:135,maxY:20}},
		],
	};
	const r=buildRegionEvidence(model,[{id:'a',members:['U1']},{id:'b',members:['U2']}]);
	assert.deepEqual(r.map(x=>x.contentBox.maxY),[20,20]);
	assert.deepEqual(r.map(x=>x.contentBox.maxX),[35,135]);
});

test('runtime-unnamed flag roots retain the same measured regions as explicitly named candidate roots',()=>{
	const flags=[{id:'fa',net:'GND',x:30,y:5,bbox:{minX:28,minY:-10,maxX:32,maxY:3}},
		{id:'fb',net:'GND',x:130,y:5,bbox:{minX:128,minY:-10,maxX:132,maxY:3}}];
	const wires=[{id:'a',net:'',line:[10,5,30,5]},{id:'b',net:'',line:[110,5,130,5]}];
	const model={components:[comp('U1',0),comp('U2',100)],wires,netflags:flags};
	const defs=[{id:'a',members:['U1']},{id:'b',members:['U2']}];
	const live=buildRegionEvidence(model,defs),candidate=buildRegionEvidence({...model,wires:wires.map(w=>({...w,net:'GND'}))},defs);
	assert.deepEqual(live,candidate);
	assert.equal(live[0].contentBox.minY,-10);
	assert.equal(live[1].contentBox.maxX,132);
});

test('membership is fail-closed for missing or duplicate parts',()=>{
	assert.throws(()=>buildRegionEvidence({components:[comp('U1',0)]},[{id:'a',members:['U2']}]),/missing/);
	assert.throws(()=>buildRegionEvidence({components:[comp('U1',0)]},[{id:'a',members:['U1']},{id:'b',members:['U1']}]),/multiple/);
});

test('live repair evidence preserves missing members without hiding later object-level gates',()=>{
	const regions=buildRegionEvidence({components:[comp('U1',0)],wires:[],netflags:[]},[
		{id:'core',members:['U1','Y1']},{id:'timing',members:['Y1']},
	],{allowMissingMembers:true});
	assert.deepEqual(regions[0].missingMembers,['Y1']);
	assert.ok(regions[0].contentBox);
	assert.deepEqual(regions[1],{id:'timing',members:['Y1'],missingMembers:['Y1'],contentBox:null,box:null});
});

test('complete live evidence cannot omit a fitted component',()=>{
	const model={components:[comp('U1',0),comp('C1',40)],wires:[],netflags:[]};
	assert.throws(()=>buildRegionEvidence(model,[{id:'core',members:['U1']}],{requireComplete:true}),/incomplete.*C1/i);
});

test('runtime placeholder attribute boxes at the origin do not expand a region',()=>{
	const c=comp('U1',100);
	c.attrs=[{key:'Name',valueVisible:true,bbox:{minX:0,minY:0,maxX:0,maxY:0}}];
	const wires=[{net:'LOCAL',line:[110,5,130,5],attrs:[
		{key:'Relevance',bbox:{minX:0,minY:0,maxX:0,maxY:0}},
		{key:'NET',valueVisible:false,bbox:{minX:0,minY:0,maxX:0,maxY:0}},
	]}];
	const [region]=buildRegionEvidence({components:[c],wires,netflags:[]},[{id:'core',members:['U1']}]);
	assert.deepEqual(region.contentBox,{minX:100,minY:0,maxX:130,maxY:10});
});

test('functional reading boxes are remeasured from a declared member on every model',()=>{
 const model={components:[comp('U9',100)],wires:[{line:[110,5,130,5],net:'GND'}],
  netflags:[{id:'ground',net:'GND',x:130,y:5,bbox:{minX:120,minY:-60,maxX:140,maxY:5}}]};
 const defs=[{id:'core',members:['U9'],readingRow:{id:'flow',axis:'y',align:'center',at:5,anchor:'U9'},readingBox:{minY:999}}];
 const region=buildRegionEvidence(model,defs)[0];
 assert.equal(region.contentBox.minY,-60);
 assert.deepEqual(region.readingBox,model.components[0].bbox);
 model.components[0].bbox={minX:100,minY:50,maxX:110,maxY:60};
 assert.equal(buildRegionEvidence(model,defs)[0].readingBox.minY,50);
});
