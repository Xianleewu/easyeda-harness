import test from 'node:test';
import assert from 'node:assert/strict';
import {constraintFields,fieldForLine,fieldPadGap} from './pcb_constraint_fields.mjs';
import {validateCopper} from './pcb_copper_compile.mjs';

const board={bbox:{minX:0,minY:0,maxX:500,maxY:300}};
const record=(type,id,atom)=>({head:{type,id:Array.isArray(id)?JSON.stringify(id):id},atom});
function sample(){
 const profile=(family,local,body)=>record('RULE',['RULE',family,local?'s':'d'],
  {ruleState:local?'NORMAL':'DEFAULT',ruleContext:{unit:'mil',...body}});
 return [
  record('REGION','a',{partitionId:'',groupId:0,layerId:1,width:.2,prohibitType:[],
   path:[['R',80,200,160,110,0,0]],locked:false,name:'a',regionType:'CONSTRAINT'}),
  record('RULE_SELECTOR',['RULE_SELECTOR',['REGION','a']],{ruleOrder:2,
   ruleKeyValue:{TRACK:'s',SAFE:'s'},copperValue:{},innerPlaneValue:{},parent:null}),
  ...[false,true].flatMap(local=>[
   profile('TRACK',local,{track:{isOpen:true,content:[{layerId:1,stroMin:local?4:5},{layerId:2,stroMin:5}]}}),
   profile('SAFE',local,{isForAll:'ALL',safeSpacing:[{layerId:1,isOpen:true,
    content:[[4.0158],[local?4.0158:5.9843,5.9843],[5.9843,5.9843,5.9843]]}]})
  ])
 ];
}
test('a local constraint binds a single source selector and only the declared matrix entry',()=>{
 for(const mutate of [
  a=>a.splice(1,1),a=>a.push(a[1]),a=>a[0].atom.prohibitType.push('via'),
  a=>a[0].atom.path[0][5]=90,a=>a[0].atom.layerId=2,a=>a[0].atom.netName='ref',
  a=>a[0].atom.path[0][1]=0,a=>a[1].atom.ruleKeyValue.TRACK='d',
  a=>a[4].atom.ruleContext.track.content[1].stroMin=4,
  a=>a[5].atom.ruleContext.safeSpacing[0].content[2][0]=4,
  a=>a[5].atom.ruleContext.safeSpacing[0].content[1][0]=3.9,
  a=>a.push(record('RULE_SELECTOR',['RULE_SELECTOR',['NET','z']],a[1].atom))
 ]){
  const a=sample();mutate(a);
  assert.throws(()=>constraintFields(a,board),/Unverified local copper/);
 }
});
test('both endcaps and a circular surface pad must fit one field on the same layer',()=>{
 const fields=constraintFields(sample(),board),line={x:82,y:100,X:238,Y:195,r:2,l:1};
 const field=fieldForLine(fields,line);
 assert.equal(field.minWidth,4);
 for(const change of [{x:81.99},{X:238.01},{l:2},{l:0},{y:91},{Y:199}])
  assert.equal(fieldForLine(fields,{...line,...change}),undefined);
 const pad={p:{minX:80,maxX:90,minY:120,maxY:130},circle:{r:5},l:1};
 assert.equal(fieldPadGap({field},pad),4.0158);
 for(const change of [{circle:null},{p:undefined},{l:2},{l:0},{p:{...pad.p,minX:79.99}}])
  assert.equal(fieldPadGap({field},{...pad,...change}),undefined);
});
test('independent local rectangles must not overlap or share an edge',()=>{
 const rows=sample(), [region,selector]=sample();
 region.head.id='b';
 selector.head.id=JSON.stringify(['RULE_SELECTOR',['REGION','b']]);
 rows.push(region,selector);
 for(const x of [90,240]){
  region.atom.path[0][1]=x;
  assert.throws(()=>constraintFields(rows,board),/Unverified local copper rules for b/);
 }
 region.atom.path[0][1]=241;
 assert.deepEqual(constraintFields(rows,board).map(f=>f.id),['a','b']);
});
test('the source copper judge enforces localized width and spacing without changing unscoped limits',()=>{
 const pad=(net,n,x,y)=>({id:n,number:n,net,layer:1,x,y,type:0,hole:null,
  shape:['ELLIPSE',10,10],specialPad:[],bbox:{minX:x-5,maxX:x+5,minY:y-5,maxY:y+5}});
 function inspect({regions=true,start=100,width=4,offset=11.1}={}){
  const pads=[pad('a','1',start,130),pad('a','2',200,130),pad('b','3',150,130+offset)];
  const s={board,components:[{ref:'X',pads}],routeLines:[],viaDrills:[],fills:[]};
  const source=[...(regions?sample():[]),record('POUR','p',{layerId:15,netName:'b'}),record('LINE','l',{netName:'a',layerId:1,
   width,startX:start,startY:130,endX:200,endY:130})].map(v=>JSON.stringify(v.head)+'||'+JSON.stringify(v.atom)).join('|\n');
  return validateCopper(s,source,{pairs:[],planes:[],vias:[],lines:[]}).map(v=>v.kind);
 }
 assert.deepEqual(inspect(),[]);
 assert.ok(inspect({regions:false}).includes('copper-clearance'));
 assert.ok(inspect({regions:false}).includes('copper-dimension'));
 assert.ok(inspect({start:81}).includes('copper-dimension'));
 assert.ok(inspect({width:3.99}).includes('copper-dimension'));
 assert.ok(inspect({offset:11.0157}).includes('copper-clearance'));
});

test('undersize through vias need both a matching native net selector and a bound array escape',()=>{
 const defaultSize={unit:'mil',minRadius:9,defRadius:12,maxRadius:190,minInner:4,defInner:6,maxInner:120};
 const pad=(x,y,id)=>({id,number:id,net:id==='1'?'n':'',layer:1,type:0,hole:null,x,y,
  shape:['ELLIPSE',10,10],specialPad:[],bbox:{minX:x-5,maxX:x+5,minY:y-5,maxY:y+5}});
 function review(edit){
  const pads=[pad(85,85,'1'),pad(115,85,'2'),pad(115,115,'3'),pad(85,115,'4')];
  const s={board,components:[{ref:'X',pads}],routeLines:[],viaDrills:[],fills:[]};
  const rows=[
   record('RULE',['RULE','RADIUS','d'],{ruleState:'DEFAULT',ruleContext:defaultSize}),
   record('RULE',['RULE','RADIUS','p'],{ruleState:'NORMAL',
    ruleContext:{...defaultSize,minRadius:7,defRadius:7,minInner:3,defInner:3}}),
   record('RULE_SELECTOR',['RULE_SELECTOR',['NET','n']],{ruleOrder:4,ruleKeyValue:{RADIUS:'p'},copperValue:{},innerPlaneValue:{},parent:null}),
   record('VIA','v',{netName:'n',centerX:100,centerY:100,viaDiameter:14,holeDiameter:6,
    viaType:'NORMAL',unusedInnerLayers:[],ruleName:''}),
   record('POUR','p',{layerId:15,netName:'n'})];
  edit?.(rows,s);
  const text=rows.map(t=>JSON.stringify(t.head)+'||'+JSON.stringify(t.atom)).join('|\n');
  return validateCopper(s,text,{pairs:[],planes:[],lines:[],vias:[]}).filter(f=>f.kind==='copper-dimension');
 }
 assert.deepEqual(review(),[]);
 assert.throws(()=>review(a=>a.push(a[2])),/Duplicate or invalid record ID/);
 for(const change of [
  a=>a.splice(2,1),a=>a[2].atom.ruleOrder++,a=>a[2].atom.ruleKeyValue.RADIUS='d',
  a=>a[1].atom.ruleContext.maxInner++,a=>a[3].atom.centerX++,
  a=>a[3].atom.holeDiameter=5,a=>a[3].atom.viaType='BLIND',
  a=>a[3].atom.unusedInnerLayers=[15],a=>a[3].atom.ruleName='other',
  (_,s)=>s.components[0].pads.pop(),(_,s)=>s.components[0].pads[1].layer=2,
  (_,s)=>s.components[0].pads[1].shape[0]='RECT',
  (_,s)=>s.components.push({ref:'Y',pads:s.components[0].pads.splice(2)})
 ]){
  const [issue]=review(change);
  assert.equal(issue.id,'v');
  assert.equal(issue.n,'n');
 }
});
