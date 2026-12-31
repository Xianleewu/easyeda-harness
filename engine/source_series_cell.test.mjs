import test from 'node:test';
import assert from 'node:assert/strict';
import {addClonedSeriesCell}from './source_series_cell.mjs';
const r=(type,id,atom)=>({head:{type,id,ticket:1},atom});
const records=[r('COMPONENT','part',{x:20,y:-20}),r('ATTR','ref',{parentId:'part',key:'Designator',value:'R8'}),r('ATTR','dev',{parentId:'part',key:'Device',value:'verified-device'}),r('ATTR','name',{parentId:'part',key:'Name',value:'={Value}'}),r('WIRE','wire',{}),r('LINE','line',{lineGroup:'wire',startX:0,startY:0,endX:10,endY:0})];
const spec={templateId:'part',wireRootId:'wire',ref:'R9',center:{x:50,y:60},rotation:270,annotation:{designator:{x:30,y:50},value:{x:30,y:60}},upstreamSegments:[[50,40,50,30]],downstreamSegments:[[50,80,50,90]],downstreamNet:null,cutLineIds:['line']};
test('series cell preserves verified device identity, separates wire roots, and converts coordinates once',()=>{
 const p=addClonedSeriesCell(records,spec);
 assert.deepEqual([...p.drop],['line']);
 assert.equal(p.add.find(r=>r.head.type==='COMPONENT').atom.y,-60);
 assert.equal(p.add.find(r=>r.atom.key==='Device').atom.value,'verified-device');
 assert.equal(p.add.find(r=>r.atom.key==='Designator').atom.value,'R9');
 assert.equal(p.add.some(r=>r.atom.key==='NET'),false);
 assert.equal(p.add.filter(r=>r.head.type==='LINE').length,2);
 assert.equal(p.add.find(r=>r.head.type==='LINE').atom.endY,-30);
});
test('series cell refuses diagonal paths and cuts outside the verified root',()=>{
 assert.throws(()=>addClonedSeriesCell(records,{...spec,upstreamSegments:[[1,2,3,4]]}),/orthogonal/);
 assert.throws(()=>addClonedSeriesCell(records,{...spec,cutLineIds:['other']}),/cuts/);
 assert.throws(()=>addClonedSeriesCell(records,{...spec,downstreamNet:'SERIES_OUT'}),/hidden NET/);
});
