import test from 'node:test';
import assert from 'node:assert/strict';
import { boardFromOutlineSource, judgePcbPlacement, rectangleUnionArea } from './pcb_placement_qc.mjs';

test('fixed outline checks individual axes, including a swapped or undersize board', () => {
	const s = base();
	const check = boardLimits => judgePcbPlacement(s, {...policy(), boardLimits}).results
		.find(r => r.id === 'PCB-BOARD').deviations.filter(r => r.kind === 'board-dimension');
	assert.deepEqual(check({widthMm: 15.24, heightMm: 10.16}), []);
	assert.deepEqual(check({widthMm: 10.16, heightMm: 15.24}).map(d => d.axis), ['width', 'height']);
	for (const heightMm of [11, 10, 0, null, '10.16', NaN]) {
		const [issue] = check({heightMm});
		assert.equal(issue.axis, 'height');
		assert.deepEqual(issue.bbox, s.board.bbox);
	}
	s.board.bbox.maxX += 0.00009;
	assert.deepEqual(check({widthMm: 15.24}), []);
	s.board.bbox.maxX += 0.001;
	assert.equal(check({widthMm: 15.24}).length, 1);
});

test('surface mating needs an outward normal and vertical footprint evidence',()=>{
 const s=base(),c=s.components[0];
 c.footprint={uuid:'f'};
 const directionEvidence={basis:'vendor drawing',footprintUuid:'f',rotation:0,mount:'vertical'};
 const check=matingVector=>judgePcbPlacement(s,{expectedConnectors:[c.ref],
  connectors:[{ref:c.ref,edge:'surface',matingVector,directionEvidence}]}).results.find(r=>r.id==='PCB-CONNECTORS').pass;
 assert.ok(check([0,0,1]));
 for(const v of [[0,1],[0,1,1],[0,0,-1],null])assert.equal(check(v),false);
 c.layer=2;
 assert.ok(check([0,0,-1]));
 delete directionEvidence.mount;
 assert.equal(check([0,0,-1]),false);
});

test('preserved origins, board sides and equivalent rotations are checked independently of other gates', () => {
	const s = base();
	const check = preservedPositions => judgePcbPlacement(s,{ preservedPositions }).results
		.find(r => r.id === 'PCB-PRESERVED-PLACEMENT');
	const pose = { x: 100, y: -100, layer: 1, rotation: -360 };
	assert.equal(check({ P1: pose }).pass, true);
	for (const invalid of [null, {}, [], { P1: { y: 1 } }, { absent: pose }])
		assert.equal(check(invalid).pass, false);
	Object.assign(s.components[0], { x: 460, y: -101, rotation: 90, layer: 2 });
	const [issue] = check({ P1: pose }).deviations;
	assert.deepEqual(issue.changed, ['x','y','rotation','layer']);
	assert.deepEqual(issue.objects[0].at, [460,-101]);
});

const component = (ref, x, y, box, extra = {}) => ({ id: `id-${ref}`, ref, x, y, rotation: 0, layer: 1, bbox: box,
 pads:[{number:'1',x,y,bbox:{minX:x-1,minY:y-1,maxX:x+1,maxY:y+1}}],...extra });
const base = () => ({
	board: { ...boardFromOutlineSource(['R', 0, 0, 600, 400, 0, 39.3701]) },
	components: [
		component('P1', 100, -100, { minX: 70, minY: -120, maxX: 130, maxY: -80 }),
		component('P2', 180, -100, { minX: 150, minY: -120, maxX: 210, maxY: -80 }),
		component('U1', 400, -200, { minX: 350, minY: -250, maxX: 450, maxY: -150 }),
	],
	designators: [
		{ ref: 'P1', parent: 'id-P1', rotation: 0, bbox: { minX: 80, minY: -65, maxX: 110, maxY: -45 } },
		{ ref: 'P2', parent: 'id-P2', rotation: 0, bbox: { minX: 160, minY: -65, maxX: 190, maxY: -45 } },
		{ ref: 'U1', parent: 'id-U1', rotation: 0, bbox: { minX: 385, minY: -140, maxX: 415, maxY: -120 } },
	],
	drc: { verified:true,findings: [{ errorType: 'Connection Error', errorObjType: 'SMD Pad' }] },
});
const policy = () => ({
	stage: 'placement',
	expectedConnectors:[],
	density: { minComponentUtilization: 0.05 },
	maxOuterMarginMil: 160,
	modules: [
		{ id: 'interface', box: { minX: 40, minY: -140, maxX: 240, maxY: -40 } },
		{ id: 'control', box: { minX: 320, minY: -280, maxX: 480, maxY: -110 } },
	],
	cells: [
		{ id: 'entry', module: 'interface', members: ['P1', 'P2'], box: { minX: 50, minY: -130, maxX: 230, maxY: -70 } },
		{ id: 'logic', module: 'control', members: ['U1'], box: { minX: 340, minY: -260, maxX: 460, maxY: -140 } },
	],
	passiveArrays: [{ id: 'paired-support', members: ['P1', 'P2'], axis: 'x' }],
	alignGroups: [{ id: 'support-row', members: ['P1', 'P2'], axis: 'y' }],
	visualReview: { status: 'pass', artifact: 'synthetic.png' },
});

test('density is explicit and measured from rectangle union area', () => {
	assert.equal(rectangleUnionArea([
		{ minX: 0, minY: 0, maxX: 10, maxY: 10 },
		{ minX: 5, minY: 0, maxX: 15, maxY: 10 },
	]), 150);
	const missing = policy(); delete missing.density;
	let report = judgePcbPlacement(base(), missing);
	assert.ok(report.results.find(result => result.id === 'PCB-DENSITY').deviations.some(item => item.kind === 'missing-density-declaration'));
	const strict = policy(); strict.density.minComponentUtilization = 0.07;
	report = judgePcbPlacement(base(), strict);
	assert.ok(report.results.find(result => result.id === 'PCB-DENSITY').deviations.some(item => item.kind === 'component-utilization'));
});

test('outline constraints and vertical connector edge gap use measured bounds', () => {
	const check = (edge, maxGapMil, ref = 'P1') => judgePcbPlacement(base(), {
		...policy(), boardLimits: { maxAreaMm2: 155, minAspect: 1.5 },
		edgeProximity: [{ ref, edge, maxGapMil }],
	}).results.find(r => r.id === 'PCB-BOARD').deviations;
	assert.deepEqual(check('left', 70), []);
	assert.equal(check('top', 79)[0].gap, 80);
	assert.equal(check('right', 469)[0].gap, 470);
	assert.equal(check('bottom', 279)[0].gap, 280);
	assert.equal(check('left', 100, 'absent')[0].kind, 'edge-proximity');
	const report = judgePcbPlacement(base(), { ...policy(), boardLimits: { maxAreaMm2: 150, minAspect: 1.6 } });
	assert.deepEqual(report.results.find(r => r.id === 'PCB-BOARD').deviations.map(d => d.kind), ['board-area', 'board-aspect']);
});

test('rectangle outline preserves rotation and round in the documented field order', () => {
	const board = boardFromOutlineSource(['R', 10, 20, 600, 400, 0, 39.3701]);
	assert.deepEqual(board.bbox, { minX: 10, minY: -380, maxX: 610, maxY: 20 });
	assert.equal(board.rotation, 0);
	assert.equal(board.cornerRadiusMil, 39.3701);
});

test('commercial placement passes complete geometry, policy and placement-stage DRC', () => {
	const report = judgePcbPlacement(base(), policy());
	assert.equal(report.deterministicPass, true, JSON.stringify(report.results));
	assert.equal(report.pass, false, 'a policy claiming visual pass cannot accept a PCB');
});

test('0.5 mm clearance applies only to a declared aligned same-cell passive array', () => {
	const snapshot = base();
	snapshot.components[1].bbox = { minX: 145, minY: -120, maxX: 205, maxY: -80 }; // 15 mil gap
	let report = judgePcbPlacement(snapshot, policy());
	assert.ok(report.results.find(result => result.id === 'PCB-PLACEMENT').deviations.some(item => item.kind === 'component-clearance'));
	snapshot.components[1].bbox = { minX: 150, minY: -120, maxX: 210, maxY: -80 }; // 20 mil > 0.5 mm
	report = judgePcbPlacement(snapshot, policy());
	assert.equal(report.results.find(result => result.id === 'PCB-PLACEMENT').pass, true);
	const withoutException = policy(); withoutException.passiveArrays = [];
	report = judgePcbPlacement(snapshot, withoutException);
	assert.ok(report.results.find(result => result.id === 'PCB-PLACEMENT').deviations.some(item => item.kind === 'component-clearance'));
});

test('passive array relaxation fails when rotations or functional cells differ', () => {
	const snapshot = base(); snapshot.components[1].rotation = 90;
	let report = judgePcbPlacement(snapshot, policy());
	assert.ok(report.results.find(result => result.id === 'PCB-PLACEMENT').deviations.some(item => item.kind === 'passive-array-rotation'));
	const split = policy(); split.cells[0].members = ['P1']; split.cells.push({ id: 'other', module: 'interface', members: ['P2'], box: { minX: 140, minY: -130, maxX: 230, maxY: -70 } });
	report = judgePcbPlacement(base(), split);
	assert.ok(report.results.find(result => result.id === 'PCB-PLACEMENT').deviations.some(item => item.kind === 'passive-array-cell'));
});

test('repeated channel geometry compares role-relative offsets', () => {
	const snapshot = base();
	snapshot.components.push(component('P3', 100, -300, { minX: 70, minY: -320, maxX: 130, maxY: -280 }));
	snapshot.components.push(component('P4', 180, -290, { minX: 150, minY: -310, maxX: 210, maxY: -270 }));
	snapshot.designators.push({ ref: 'P3', parent: 'id-P3', rotation: 0, bbox: { minX: 80, minY: -265, maxX: 110, maxY: -245 } });
	snapshot.designators.push({ ref: 'P4', parent: 'id-P4', rotation: 0, bbox: { minX: 160, minY: -255, maxX: 190, maxY: -235 } });
	const p = policy(); p.modules[0].box.minY = -340; p.cells[0].box.minY = -330; p.cells[0].members.push('P3', 'P4');
	p.repeatedGroups = [{ id: 'paired-channels', anchorRole: 'input', instances: [{ input: 'P1', output: 'P2' }, { input: 'P3', output: 'P4' }] }];
	const report = judgePcbPlacement(snapshot, p);
	assert.ok(report.results.find(result => result.id === 'PCB-ALIGNMENT').deviations.some(item => item.kind === 'repeated-geometry'));
});

test('routed stage does not waive connection findings and visual review remains separate', () => {
	const p = policy(); p.stage = 'routed'; delete p.visualReview;
	const report = judgePcbPlacement(base(), p);
	assert.equal(report.deterministicPass, false);
	assert.equal(report.pass, false);
	assert.equal(report.visualReview.status, 'required');
});

test('policy references fail closed when a passive-array member is absent', () => {
	const p = policy();
	p.passiveArrays[0].members.push('P9');
	const report = judgePcbPlacement(base(), p);
	assert.ok(report.results.find(result => result.id === 'PCB-COVERAGE').deviations.some(item => item.kind === 'unknown-passive-array-member'));
});

test('native evidence, own-part designator interference and pad-edge clearance cannot pass silently',()=>{
 const s=base();delete s.drc.verified;
 s.designators[0].bbox={...s.components[0].bbox};
 s.components[0].pads=[{number:'1',bbox:{minX:1,minY:-30,maxX:5,maxY:-20}}];
 const r=judgePcbPlacement(s,policy());
 assert.ok(r.results.find(x=>x.id==='PCB-NATIVE-DRC').deviations.some(x=>x.kind==='unverified-native-drc'));
 assert.ok(r.results.find(x=>x.id==='PCB-BOARD').deviations.some(x=>x.kind==='pad-edge-clearance'));
 assert.ok(r.results.find(x=>x.id==='PCB-DESIGNATORS').deviations.some(x=>x.kind==='designator-on-component'&&x.component==='P1'));
});
test('connector mating direction is bound to the verified footprint and actual rotation',()=>{
 const s=base(),p=policy();p.expectedConnectors=['P1'];
 s.components[0].footprint={uuid:'footprint'};
 p.connectors=[{ref:'P1',edge:'left',matingVector:[-1,0],directionEvidence:{footprintUuid:'footprint',rotation:0,basis:'measured opening axis'}}];
 let r=judgePcbPlacement(s,p);assert.equal(r.results.find(x=>x.id==='PCB-CONNECTORS').pass,true);
 s.components[0].rotation=90;r=judgePcbPlacement(s,p);
 const d=r.results.find(x=>x.id==='PCB-CONNECTORS').deviations.find(d=>d.kind==='connector-direction-evidence');
 assert.equal(d.objects[0].ref,'P1');assert.deepEqual(d.objects[0].bbox,s.components[0].bbox);
});
test('aligned rows verify ordered pitch and identify both endpoints of a spacing error',()=>{
 const p=policy(),s=base(),group=p.alignGroups[0];
 const check=()=>judgePcbPlacement(s,p).results.find(r=>r.id==='PCB-ALIGNMENT').deviations;
 group.pitchMil=80;
 assert.deepEqual(check(),[]);
 s.components[1].x+=3;
 const [bad]=check();
 assert.equal(bad.kind,'alignment-pitch');
 assert.equal(bad.actual,83);
 assert.deepEqual(bad.objects.map(o=>o.ref),group.members);
 s.components[1].y+=4;
 assert.deepEqual(check()[0].points.map(p=>p.y),[-100,-96]);
 group.members.push('unknown');
 assert.deepEqual(check()[0].missing,['unknown']);
});
test('array checks adjacent measured gaps in spatial order, reporting loose endpoints',()=>{
 const p=policy(),s=base(),g=p.passiveArrays[0];
 g.maxGapMil=24;g.members.reverse();
 const check=()=>judgePcbPlacement(s,p).results.find(r=>r.id==='PCB-PLACEMENT').deviations;
 assert.deepEqual(check(),[]);
 s.components[1].bbox.minX+=6;
 assert.equal(check()[0].kind,'passive-array-too-loose');
 assert.equal(check()[0].gap,26);
 assert.deepEqual(check()[0].objects.map(o=>o.ref),['P1','P2']);
 g.maxGapMil=10;
 assert.equal(check()[0].kind,'invalid-passive-array-maximum');
});

import {padOutlineClearance} from './pcb_placement_qc.mjs';
test('rounded corners reduce pad clearance on both edges even when the rectangular margin passes',()=>{
 const board={bbox:{minX:0,minY:0,maxX:200,maxY:200},cornerRadiusMil:40};
 const at=(x,y)=>padOutlineClearance(board,{minX:x,minY:y,maxX:x+5,maxY:y+5});
 for(const x of [18,177])for(const y of [18,177])assert.ok(Math.abs(at(x,y)-(40-22*Math.SQRT2))<1e-6);
 assert.equal(at(18,44),18);
 assert.ok(at(28,28)>20);
});
test('long thin outlines cannot evade maximum side by meeting the area limit',()=>{
 const s=base();
 s.board=boardFromOutlineSource(['R',0,0,4000,300,0,39.37]);
 const check=()=>judgePcbPlacement(s,{boardLimits:{maxAreaMm2:1000,maxSideMm:100}}).results.find(r=>r.id==='PCB-BOARD').deviations.some(d=>d.kind==='board-size');
 assert.ok(check());
 s.board=boardFromOutlineSource(['R',0,0,3900,300,0,39.37]);
 assert.ok(!check());
});
test('mating face projection uses the drawing offset from origin, independent of courtyard',()=>{
 const s=base(),c=s.components[0];c.footprint={uuid:'f'};
 const check=faceOffsetMil=>judgePcbPlacement(s,{expectedConnectors:[c.ref],connectors:[{
  ref:c.ref,edge:'left',matingVector:[-1,0],minProjectionMil:12,
  directionEvidence:{basis:'drawing',rotation:0,footprintUuid:'f',faceOffsetMil}
 }]}).results.find(r=>r.id==='PCB-CONNECTORS').pass;
 assert.ok(check(112));assert.equal(check(111),false);assert.equal(check(undefined),false);
});

test('pad-specific unrouted evidence is retained for routing and does not excuse stray copper',()=>{
 const s=base();
 s.components.slice(0,2).forEach((c,i)=>Object.assign(c.pads[0],{id:'pin'+i,net:'signal'}));
 const d={errorType:'No Connection',ruleName:'Common',obj1Type:'SMD Pad',obj1:'pin0'};
 const run=(stage,changes={})=>judgePcbPlacement({...s,drc:{verified:true,findings:[{...d,...changes}]}},{...policy(),stage}).results.find(r=>r.id==='PCB-NATIVE-DRC');
 assert.equal(run('placement').detail.unrouted[0].pad,'pin0');
 assert.equal(run('routed').pass,false);
 for(const change of [{obj1:'unknown'},{obj1Type:'Via'},{obj2:'pin1'}])assert.equal(run('placement',change).pass,false);
 s.components[1].pads[0].net='other';
 assert.equal(run('placement').pass,false);
});

test('opposite silk and SMD bodies may coincide but a multilayer pad excludes both faces',()=>{
 const s=base(),[a,b]=s.components,[x,y]=s.designators;
 b.layer=2;b.bbox=a.bbox;x.layer=3;y.layer=4;y.bbox=x.bbox;
 const pad=a.pads[0];pad.hole=['ROUND',10];pad.layer=1;
 const issues=()=>judgePcbPlacement(s,policy()).results.flatMap(o=>o.deviations);
 assert.ok(!issues().some(i=>/opposite-pad|designator-overlap/.test(i.kind)));
 pad.layer=12;
 assert.ok(issues().some(i=>i.kind==='opposite-pad-clearance'&&i.other===b.ref&&i.pad==='1'&&i.gap===0));
 pad.bbox=y.bbox;
 assert.ok(issues().some(i=>i.kind==='designator-on-opposite-pad'&&i.ref===b.ref));
 y.layer=3;
 assert.ok(issues().some(i=>i.kind==='designator-overlap'));
});

test('drill clearance includes land corners and both sides, only contained thermal holes are exempt',async()=>{
 const {viaLandGaps}=await import('./pcb_placement_qc.mjs');
 const bbox={minX:0,minY:0,maxX:40,maxY:40};
 const hole={id:'via',x:43,y:44,diameter:8};
 const snap={components:[{ref:'P',pads:[1,2].map(layer=>({number:layer,layer,bbox}))}],viaDrills:[hole]};
 const review=()=>viaLandGaps(snap,{minimumMil:2,thermal:['P.1']});
 assert.deepEqual(review().map(v=>[v.layer,v.gapMil]),[[1,1],[2,1]]);
 hole.x=44;hole.y=45;assert.deepEqual(review(),[]);
 hole.x=20;hole.y=20;assert.deepEqual(review().map(v=>v.layer),[2]);
 hole.x=2;assert.equal(review().length,2);
 hole.diameter=0;assert.throws(review);
});

test('via mask clearance uses the expanded corners, not one margin for all pad numbers',async()=>{
 const {viaLandGaps}=await import('./pcb_placement_qc.mjs');
 const bbox={minX:0,minY:0,maxX:20,maxY:20};
 const snap={components:[{ref:'J',pads:['one','two'].map((id,i)=>({id,number:'1',layer:i+1,bbox}))}],
  viaDrills:[{id:'drill',x:26,y:28,diameter:8}]};
 const mask={minimumMil:3.5,expansionByPadMil:{one:1,two:2}};
 const review=()=>viaLandGaps(snap,{minimumMil:5,mask});
 const [hit]=review();assert.equal(review().length,1);
 assert.equal(hit.kind,'via-drill-near-mask');assert.equal(hit.layer,2);assert.equal(hit.padId,'two');
 assert.deepEqual(hit.at,[26,28]);assert.equal(hit.gapMil,6);assert.equal(hit.maskGapMil,Math.hypot(4,6)-4);
 delete mask.expansionByPadMil.one;assert.throws(review,/Missing solder mask expansion/);
 mask.expansionByPadMil.one=-5;snap.viaDrills[0].x=20;
 assert.equal(review().length,2);assert.ok(review().every(d=>d.kind==='via-drill-near-smd'));
 mask.minimumMil=0;assert.throws(review,/Invalid drill-to-mask/);
});
