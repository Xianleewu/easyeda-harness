import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeFootprintSource, sanitizePassiveFootprintSource, editableFootprintDocumentSource, transplantFootprintGeometry, parseEasyEdaRecords, auditPassiveFootprints, passiveKind } from './passive_footprint_audit.mjs';

const rec = (type, id, atom) => `${JSON.stringify({ type, id })}||${JSON.stringify(atom)}|`;
const pad = (num, x) => rec('PAD', `p${num}`, { layerId: 1, num: String(num), centerX: x, centerY: 0,
	defaultPad: { padType: 'RECT', width: 31.5, height: 35.4 }, hole: null, padAngle: 0 });
const source = silk => [pad(1, -28), pad(2, 28), ...silk].join('\n');
const centralSilk = [rec('POLY', 's1', { layerId: 3, width: 5, path: [-6, 13, 'L', 6, 13] })];
const outerSilk = [
	rec('POLY', 's1', { layerId: 3, width: 6, path: [17, -26, 'L', 55, -26] }),
	rec('POLY', 's2', { layerId: 3, width: 6, path: [55, -26, 'L', 55, 26] }),
];

test('footprint title is irrelevant: actual outer top silk fails', () => {
	const r = analyzeFootprintSource(source(outerSilk));
	assert.equal(r.conform, false);
	assert.ok(r.deviations.some(d => d.kind === 'outer-top-silkscreen'));
});

test('two small SMD pads with only a central top-silk mark pass', () => {
	const r = analyzeFootprintSource(source(centralSilk));
	assert.equal(r.conform, true);
	assert.equal(r.detail.pads, 2);
});

test('no-silk policy rejects even inner marks and preserves paste and hidden metadata',()=>{
	const raw=source([...centralSilk,rec('RECT','back',{layerId:4}),
		rec('FILL','paste',{layerId:7}),rec('ATTR','name',{layerId:3,valueVisible:false})]);
	const policy={noSilkscreen:true};
	assert.deepEqual(analyzeFootprintSource(raw,policy).deviations.map(d=>d.id),['s1','back']);
	const result=sanitizePassiveFootprintSource(raw,{policy});
	assert.equal(result.after.conform,true);
	assert.deepEqual(parseEasyEdaRecords(result.source).map(r=>r.head.id),['p1','p2','paste','name']);
});

test('suspect pad evidence distinguishes zero drill records, real holes and layer mismatches without granting a pass', () => {
	for (const [layerId, hole, reason] of [
		[1, { width: 0, height: 0 }, 'verify-zero-size-hole-record'],
		[1, { width: 0, height: 4 }, 'hole-record-present'],
		[1, {}, 'hole-record-present'],
		[2, null, 'unexpected-pad-layer'],
	]) {
		const atom = { ...parseEasyEdaRecords(pad(2, 28))[0].atom, layerId, hole };
		const r = analyzeFootprintSource([pad(1, -28), rec('PAD', 'p2', atom)].join('\n'));
		assert.equal(r.conform, false);
		assert.deepEqual(r.deviations, [{ kind: 'not-two-terminal-smd', pads: [
			{num: '2', layerId, centerX: 28, centerY: 0, hole, reason},
		] }]);
	}
});

test('missing source and oversize copper fail closed', () => {
	assert.equal(analyzeFootprintSource('').conform, false);
	const huge = [
		rec('PAD', 'p1', { layerId: 1, num: '1', centerX: -80, centerY: 0, defaultPad: { width: 70, height: 70 }, hole: null }),
		rec('PAD', 'p2', { layerId: 1, num: '2', centerX: 80, centerY: 0, defaultPad: { width: 70, height: 70 }, hole: null }),
	].join('\n');
	assert.ok(analyzeFootprintSource(huge).deviations.some(d => d.kind === 'copper-envelope-too-large'));
});

test('every placed passive gets its own row even when the footprint is shared', () => {
	const components = ['R1', 'R2', 'C1'].map(designator => ({ designator, value: '1', attrs: [{ key: 'Footprint', value: 'fp' }] }));
	const electricalByRef = Object.fromEntries(components.map(c => [c.designator, { status: 'PASS', note: 'verified' }]));
	const r = auditPassiveFootprints(components, { sourcesByFootprint: { fp: source(centralSilk) }, electricalByRef });
	assert.equal(r.rows.length, 3);
	assert.equal(r.conform, true);
	assert.deepEqual(r.rows.map(x => x.ref), ['R1', 'R2', 'C1']);
});

test('per-item electrical evidence is mandatory and REVIEW does not become PASS', () => {
	const components = [{ designator: 'C1', attrs: [{ key: 'Footprint', value: 'fp' }] }];
	const missing = auditPassiveFootprints(components, { sourcesByFootprint: { fp: source(centralSilk) } });
	assert.equal(missing.footprintConform, true);
	assert.equal(missing.electricalConform, false);
	const review = auditPassiveFootprints(components, { sourcesByFootprint: { fp: source(centralSilk) }, electricalByRef: { C1: { status: 'REVIEW' } } });
	assert.equal(review.conform, false);
});

test('passive classification stays generic', () => {
	assert.equal(passiveKind({ designator: 'R27' }), 'resistor');
	assert.equal(passiveKind({ designator: 'C12' }), 'capacitor');
	assert.equal(passiveKind({ designator: 'U1' }), null);
});

test('sanitizer removes only outer top silk and preserves pads while rebinding metadata',()=>{
	const input=[rec('DOCHEAD','doc',{docType:'FOOTPRINT',uuid:'old'}),rec('META','META',{title:'old'}),...source([...outerSilk,...centralSilk]).trim().split('\n')].join('\n');
	const out=sanitizePassiveFootprintSource(input,{uuid:'new',title:'SMALL'});
	assert.equal(out.removedTopSilk,2);
	assert.equal(out.after.conform,true);
	assert.match(out.source,/\"uuid\":\"new\"/);
	assert.match(out.source,/\"title\":\"SMALL\"/);
	assert.equal(parseInt(String(out.after.detail.pads)),2);
});

test('downloaded library bundles become one editable PCB document before library update',()=>{
	const catalogue=[rec('DOCHEAD','catalogue',{docType:'FOOTPRINT',uuid:'old'}),rec('META','META',{title:'old'})];
	const drawing=[rec('DOCHEAD','drawing',{docType:'FOOTPRINT',uuid:'old'}),...source(centralSilk).trim().split('\n')];
	const output=editableFootprintDocumentSource([...catalogue,...drawing].join('\n'),{uuid:'new'});
	const rows=parseEasyEdaRecords(output);
	assert.equal(rows.filter(row=>row.head.type==='DOCHEAD').length,1);
	assert.equal(rows[0].atom.docType,'PCB');
	assert.equal(rows[0].atom.uuid,'new');
	assert.equal(rows.filter(row=>row.head.type==='PAD').length,2);
});

test('geometry transplant preserves target editor identity and retickets donor primitives',()=>{
	const template=[rec('DOCHEAD','target',{docType:'PCB',client:'current',uuid:'target'}),rec('CANVAS','canvas',{unit:'mm'}),rec('ATTR','fp',{key:'Footprint',value:'old'})].join('\n');
	const donor=[rec('DOCHEAD','donor',{docType:'PCB',client:'stale',uuid:'donor'}),...source(centralSilk).trim().split('\n')].join('\n');
	const out=transplantFootprintGeometry(template,donor,{uuid:'target',title:'SMALL'});
	const rows=parseEasyEdaRecords(out.source);
	assert.equal(rows[0].atom.client,'current');
	assert.equal(rows[0].atom.uuid,'target');
	assert.equal(rows.find(row=>row.head.type==='ATTR').atom.value,'SMALL');
	assert.equal(rows.filter(row=>row.head.type==='PAD').length,2);
	assert.ok(rows.filter(row=>['PAD','POLY'].includes(row.head.type)).every(row=>Number.isFinite(row.head.ticket)));
	assert.equal(out.audit.conform,true);
});

test('geometry transplant drops derived empty-net cache records from a damaged footprint template',()=>{
	const template=[
		rec('DOCHEAD','target',{docType:'FOOTPRINT',uuid:'target',client:'live'}),
		rec('NET','["NET",""]',{netType:null}),
		rec('ATTR','attr',{key:'Footprint',value:'SMALL'}),
	].join('\n');
	const donor=[rec('DOCHEAD','donor',{docType:'PCB',uuid:'donor'}),...source(centralSilk).trim().split('\n')].join('\n');
	const out=transplantFootprintGeometry(template,donor,{uuid:'target'});
	assert.equal(parseEasyEdaRecords(out.source).some(record=>record.head.type==='NET'),false);
	assert.equal(out.audit.conform,true);
});

test('sanitizer fails closed for non-passive or oversize geometry unless a reviewed policy is supplied',()=>{
	assert.throws(()=>sanitizePassiveFootprintSource(''),/empty|unreadable/);
	const wide=[pad(1,-80),pad(2,80)].join('\n');
	assert.throws(()=>sanitizePassiveFootprintSource(wide),/still fails/);
	assert.equal(sanitizePassiveFootprintSource(wide,{policy:{maxCopperLongMil:220,maxCopperShortMil:60}}).after.conform,true);
});

import {reconcileSurfacePads} from './passive_footprint_audit.mjs';
test('drill rotation never rotates copper and cannot silently clear a frozen gate',()=>{
 const s=source([]).replaceAll('"padAngle":0','"padAngle":0,"relativeAngle":90');
 const result=analyzeFootprintSource(s,{maxCopperLongMil:89});
 assert.deepEqual(result.detail.copperBox,analyzeFootprintSource(source([])).detail.copperBox);
 assert.equal(result.deviations[0].kind,'legacy-copper-envelope-review');
 assert.equal(analyzeFootprintSource(s.replaceAll('"padAngle":0','"padAngle":90')).detail.copperLongMil,91.4);
});
test('repair only exact zero drill placeholders with same-origin, matched surface geometry',()=>{
 const archive=id=>[rec('DOCHEAD','h',{docType:'FOOTPRINT',uuid:id}),rec('META','m',{source:'catalog|library'}),source([])].join('\n');
 const old=archive('a').replaceAll('"hole":null','"hole":{"holeType":"ROUND","width":0,"height":0}');
 const donor=archive('b');
 const repaired=reconcileSurfacePads(old,donor);
 assert.equal(analyzeFootprintSource(old).conform,false);
 assert.equal(analyzeFootprintSource(repaired).conform,true);
 assert.deepEqual(analyzeFootprintSource(repaired).detail.copperBox,analyzeFootprintSource(old).detail.copperBox);
 for(const bad of [donor.replace('catalog','other'),donor.replace('31.5','32'),archive('a'),old,donor+'\nbad'])
  assert.throws(()=>reconcileSurfacePads(old,bad));
 for(const bad of [old.replace('"height":0','"height":1'),old.replace('"layerId":1','"layerId":2'),old.replace('ROUND','SLOT')])
  assert.throws(()=>reconcileSurfacePads(bad,donor));
});

test('measured reflow limits also catch gap, individual land and symmetry faults inside a passing envelope',()=>{
 const reflowPattern={landLength:[31,32],landWidth:[35,36],span:[87,89],gap:[24,25]};
 const inspect=(s,r=reflowPattern)=>analyzeFootprintSource(s,{reflowPattern:r});
 assert.ok(inspect(source([])).conform);
 assert.equal(inspect(source([]),{...reflowPattern,span:null}).conform,false);
 const gap=inspect(source([]).replaceAll('31.5','32').replaceAll('28','27.5'));
 assert.ok(gap.deviations.some(x=>x.key==='gap'&&x.value===23));
 const off=inspect(source([]).replace('31.5','30.5'));
 assert.ok(off.deviations.some(x=>x.kind==='asymmetric-reflow-pattern'));
 assert.ok(off.deviations.some(x=>x.key==='landLength'&&x.pin==='1'));
 assert.equal(inspect(source([]).replace('"padAngle":0','"padAngle":90')).conform,false);
});

test('optional paired marks include stroke width in pad clearance and reject outlines',()=>{
 const mark=(id,y,w=5)=>rec('POLY',id,{layerId:3,width:w,path:[-3,y,'L',3,y]});
 const run=marks=>analyzeFootprintSource(source(marks),{centerMarks:{minWidthMil:4,clearanceMil:6}});
 const ok=[mark('a',10),mark('b',-10)];
 assert.ok(run(ok).conform);
 assert.ok(!run([]).conform);
 assert.ok(!run([...ok,...outerSilk]).conform);
 assert.ok(!run([mark('a',10,8),ok[1]]).conform);
 assert.ok(!run([mark('a',12),ok[1]]).conform);
});

test('closed polygon lands use drawing coordinates and still enforce copper and silk limits', () => {
	const contour = [-42,16,'L',-14,16,-14,-16,-42,-16,-42,16];
	const audit = (path, silk=[], angle=0) => analyzeFootprintSource([
		rec('PAD','p1',{layerId:1,num:'1',centerX:-28,centerY:0,padAngle:angle,hole:null,
			defaultPad:{padType:'POLYGON',path}}),pad(2,28),...silk].join('\n'));
	assert.equal(audit(contour).conform,true);
	assert.equal(audit(contour).detail.copperBox.minX,-42);
	assert.equal(audit(contour,outerSilk).conform,false);
	assert.equal(audit(contour.map(x=>x===-42?-110:x)).conform,false);
	for (const path of [contour.slice(0,-2),contour.with(2,'ARC'),contour.with(3,null),
		contour.with(4,'L'),[0,0,'L',1,1,2,2,0,0]])
		assert.ok(audit(path).deviations.some(d=>d.kind==='pad-geometry-missing'));
	assert.equal(audit(contour,[],45).conform,false);
});
