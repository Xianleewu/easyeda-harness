import test from 'node:test';
import assert from 'node:assert/strict';
import {flagNameGeometry,attachedFlagNamePlacement,clearFlagTranslation} from './flag_typography.mjs';
import {checkFlagOrient} from './token_conformance.mjs';

const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY});
test('detached supply text is measured from the outward glyph edge on all four sides',()=>{
  const cases=[
    {rotation:270,bbox:box(104,44,111,56),nameBox:box(140,46,160,54),side:'right',gap:29,placement:{x:116,y:-50,align:'LEFT_MIDDLE',rotation:0}},
    {rotation:90,bbox:box(89,44,96,56),nameBox:box(40,46,60,54),side:'left',gap:29,placement:{x:84,y:-50,align:'RIGHT_MIDDLE',rotation:0}},
    {rotation:0,bbox:box(94,54,106,61),nameBox:box(90,80,110,88),side:'top',gap:19,placement:{x:100,y:-66,align:'CENTER_BOTTOM',rotation:0}},
    {rotation:180,bbox:box(94,39,106,46),nameBox:box(90,12,110,20),side:'bottom',gap:19,placement:{x:100,y:-34,align:'CENTER_TOP',rotation:0}},
  ];
  for(const c of cases){
    const f={id:'supply',net:'VDD',x:100,y:50,nameVisible:true,...c};
    const g=flagNameGeometry(f);
    assert.equal(g.side,c.side);assert.equal(g.gap,c.gap);
    assert.deepEqual(attachedFlagNamePlacement(f),c.placement);
    const d=checkFlagOrient({components:[],wires:[],netflags:[f]}).deviations.find(d=>d.kind==='power-flag-name-detached');
    assert.equal(d.gap,c.gap);assert.equal(d.id,'supply');assert.deepEqual(d.bodyBox,c.bbox);
  }
});

test('a one-grid name gap passes exactly; hidden names are handled by the existing visibility finding',()=>{
  const f={id:'supply',net:'VDD',x:100,y:50,rotation:270,bbox:box(104,44,111,56),nameBox:box(121,46,141,54)};
  const run=f=>checkFlagOrient({components:[],wires:[],netflags:[f]});
  assert.equal(run(f).conform,true);
  assert.ok(run({...f,nameBox:box(121.01,46,141.01,54)}).deviations.some(d=>d.kind==='power-flag-name-detached'));
  const hidden=run({...f,nameVisible:false,nameBox:box(140,46,160,54)});
  assert.deepEqual(hidden.deviations.map(d=>d.kind),['power-flag-name-hidden']);
});

test('terminal movement subtracts all obstacle shadows and accepts exact boundary contact',()=>{
  assert.equal(clearFlagTranslation([box(0,0,10,10)],[box(5,0,15,10)],{dx:1,dy:0,maxDistance:20}),15);
  assert.equal(clearFlagTranslation([box(0,0,10,10)],[box(-5,0,5,10)],{dx:-1,dy:0,maxDistance:20}),15);
  assert.equal(clearFlagTranslation([box(0,0,10,10)],[box(0,5,10,15)],{dx:0,dy:1,maxDistance:15}),15);
  assert.throws(()=>clearFlagTranslation([box(0,0,10,10)],[box(0,0,50,10)],{dx:1,dy:0,maxDistance:20}),/no clear finite/);
});
