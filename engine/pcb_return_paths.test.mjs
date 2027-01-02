import test from 'node:test';
import assert from 'node:assert/strict';
import {returnPaths} from './pcb_return_paths.mjs';

function board(edit=()=>{},second=false){
  const records=[],row=(type,id,atom)=>records.push([{type,id},atom]);
  for(const layerId of [15,16])row('LAYER','l'+layerId,{use:true,layerType:'SIGNAL',layerId});
  row('POUR','p',{netName:'r',layerId:15,path:[['R',0,200,200,200,0,0]],pourType:{pourType:'SOLID',fineness:8},keepIsland:false});
  const outer=[0,0,'L',20,0,'L',20,20,'L',0,20,'L',0,0];
  const hole=[9,10,'ARC',180,11,10,'ARC',180,9,10];
  edit(outer,hole);
  row('POURED','["POURED","p"]',{pourFill:[{fill:true,strokeWidth:0,path:[outer,hole]}]});
  if(second){
    row('POUR','q',{...records[2][1],layerId:16});
    row('POURED','["POURED","q"]',{pourFill:[{fill:true,strokeWidth:0,path:[outer]}]});
  }
  for(const [id,net,x] of [['a','s',100],['b','r',150]])
    row('VIA',id,{netName:net,centerX:x,centerY:100,holeDiameter:8,viaDiameter:18});
  const line=(id,layerId,netName,startX,startY,endX,endY)=>row('LINE',id,
    {netName,layerId,width:6,startX,startY,endX,endY});
  line('inside',1,'t',20,80,180,80);
  line('edge',1,'t',20,88,180,88);
  line('cross',1,'t',20,100,180,100);
  line('via',1,'s',100,100,160,160);
  line('reverse',2,'s',100,100,60,80);
  line('outside',1,'s',1,10,80,10);
  return records.map(([head,atom])=>JSON.stringify(head)+'||'+JSON.stringify(atom)).join('|\n');
}
const snapshot={drc:{verified:true,planeTree:{net:'r'}}};

test('native return screening reports interior crossings, edge-only findings, transitions and unpoured layer',()=>{
  const {summaries,findings,transitions}=returnPaths(board(),snapshot,'15,16');
  const scoped=returnPaths(board(),snapshot,'15,16',new Set(['t','missing']));
  assert.deepEqual(scoped.missing,['missing']);
  assert.equal(scoped.findings.length,2);
  assert.equal(scoped.transitions.length,0);
  const both=returnPaths(board(undefined,true),snapshot,'15,16');
  assert.equal(both.summaries[1].inside,1);
  assert.equal(both.summaries[0].foreignOpening,2);
  assert.equal(summaries[0].inside,1);
  assert.deepEqual(findings.map(f=>[f.track,f.kind,f.edgeBand]),[
    ['edge','foreignOpening',true],['cross','foreignOpening',false],
    ['via','viaOpening',false],['outside','unknownOpening',false],
    ['reverse','noReferencePour',false]]);
  assert.equal(findings[1].openings[0].vias[0].id,'a');
  assert.deepEqual(transitions[0].nearest,{id:'b',distanceMil:50});
});

test('unsupported scale, open contours and missing layer evidence fail closed',()=>{
  assert.throws(()=>returnPaths(board(),snapshot,'15,17'),/layer/);
  assert.throws(()=>returnPaths(board(),{},'15,16'),/reference/);
  assert.throws(()=>returnPaths(board(o=>o[3]=210),snapshot,'15,16'),/bounds/);
  assert.throws(()=>returnPaths(board((o,h)=>h.pop()),snapshot,'15,16'),/segment/);
  assert.throws(()=>returnPaths(board((o,h)=>h[9]=12),snapshot,'15,16'),/Open/);
});
