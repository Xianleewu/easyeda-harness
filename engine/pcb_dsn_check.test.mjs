import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDsn,verifyPcbDsn} from './pcb_dsn_check.mjs';
const text='(PCB "board \\"test\\"" (resolution mil 1000) (structure (boundary (path signal 0 0 0 200 0 200 200 0 200))) (placement (component virtual (place flat 0 0 front 0))) (library (image virtual (pin stack a 90 100) (pin stack b 110 100)) (padstack stack)) (network (net "control signal" (pins flat-a)) (class default "control signal" (rule (width 10) (clearance 6)))))';
const snapshot={board:{bbox:{minX:-100,minY:-100,maxX:100,maxY:100}},components:[{ref:'P1',pads:[{number:'1',net:'control signal',x:-10,y:0},{number:'2',net:'',x:10,y:0}]}]};
test('native delimiter and rectangle must preserve the actual outline and network records',()=>{
 const native=text.replace('(resolution','(parser (string_quote ")) (resolution')
  .replace('(structure','(structure (boundary (rect pcb 0 0 200 200))');
 const result=verifyPcbDsn(native,snapshot);
 assert.equal(result.pass,true);assert.equal(result.netCount,1);assert.equal(result.pads,2);
 const changed=verifyPcbDsn(native.replace('0 0 200 200','0 0 190 200'),snapshot);
 assert.deepEqual(changed.deviations,[{kind:'dsn-boundary-disagreement',edge:'maxX',expected:200,actual:190}]);
 assert.throws(()=>verifyPcbDsn(native.replace('(structure','(structure (boundary (path signal 0 0 0 100 0 0 100))'),snapshot),/one boundary/);
});

test('DSN parser preserves quoted names and rejects malformed nesting and escapes',()=>{
 assert.equal(parseDsn(text)[1],'board "test"');
 for(const t of [text.slice(0,-1),text+')','(PCB "unterminated)','(other x)'])assert.throws(()=>parseDsn(t));
});
test('flattened native images prove complete pad geometry and exact connected and unconnected nets',()=>{
 const r=verifyPcbDsn(text,snapshot);assert.equal(r.pass,true);assert.equal(r.pads,2);assert.equal(r.nativeImageCount,1);
 assert.deepEqual(r.translationMil,[100,100]);assert.deepEqual(r.netRules[0].widthsMm,[.254]);
 assert.equal(r.manufacturingAccepted,false);
});
test('native interchange verification diagnoses missing pads, changed nets, unexpected pads and wrong board size',()=>{
 assert.equal(verifyPcbDsn(text.replace('(pin stack b 110 100)',''),snapshot).deviations[0].kind,'dsn-pad-coverage');
 assert.equal(verifyPcbDsn(text.replace('(pins flat-a)','(pins flat-b)'),snapshot).deviations.filter(d=>d.kind==='dsn-pad-net').length,2);
 assert.ok(verifyPcbDsn(text.replace('(pin stack b 110 100)','(pin stack b 110 100) (pin stack c 130 100)'),snapshot).deviations.some(d=>d.kind==='dsn-unexpected-pad'));
 assert.ok(verifyPcbDsn(text.replace('200 0 200 200','210 0 210 200'),snapshot).deviations.some(d=>d.kind==='dsn-outline-size'));
 assert.throws(()=>verifyPcbDsn(text.replace('front 0','back 0'),snapshot),/Unsupported/);
 assert.throws(()=>verifyPcbDsn(text.replace('(pins flat-a)','(pins flat-a flat-a)'),snapshot),/multiply assigned/);
});
test('measured pad centers preserve precision without widening tolerance for quantized SDK origins',()=>{
 const s=structuredClone(snapshot);s.components[0].pads[0]={...s.components[0].pads[0],x:-9.9,bbox:{minX:-11.95,maxX:-7.95,minY:-2,maxY:2}};
 const native=text.replace('stack a 90 100','stack a 90.05 100');
 assert.equal(verifyPcbDsn(native,s).pass,true);
 assert.ok(verifyPcbDsn(native.replace('90.05 100','90.08 100'),s).deviations.some(d=>d.kind==='dsn-pad-coverage'));
 s.components[0].pads[0].x=-9;
 assert.ok(verifyPcbDsn(native,s).deviations.some(d=>d.kind==='dsn-unproven-pad-center'));
});
test('back placements require a matching bottom component and reflected local pin offsets',()=>{
 const native=text.replace('flat 0 0 front 0','flat 100 100 back 0').replace('a 90 100','a 10 0').replace('b 110 100','b -10 0');
 const s=structuredClone(snapshot);
 Object.assign(s.components[0],{ref:'flat',layer:2,rotation:180});
 assert.equal(verifyPcbDsn(native,s).pass,true);
 assert.equal(verifyPcbDsn(native.replace('a 10 0','a 12 0'),s).pass,false);
 s.components[0].layer=1;
 assert.throws(()=>verifyPcbDsn(native,s),/Unsupported/);
});
test('offset polygon needs both measured extents and a matching named pin',()=>{
 const native=text.replace('(padstack stack)','(padstack stack (shape (polygon Top 0 -2 -2 7 -2 7 1 -2 1)))');
 const s=structuredClone(snapshot),p=s.components[0].pads[0];
 s.components[0].ref='flat';p.number='a';p.bbox={minX:-12,maxX:-3,minY:-2,maxY:1};
 assert.equal(verifyPcbDsn(native,s).pass,true);
 const changed=()=>verifyPcbDsn(native,s).deviations.some(d=>d.kind==='dsn-unproven-pad-center');
 p.number='c';assert.ok(changed());p.number='a';
 p.bbox.maxY+=.03;assert.ok(changed());p.bbox.maxY=1;
 p.x+=.06;assert.ok(changed());
});
