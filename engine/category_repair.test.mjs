import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {selectOrientationCell,selectAnnotationCell,selectModuleAlignment,selectBiasCell,selectSupportBridgeCell,selectDividerCell,selectLocalClampCell,selectAutomaticRepair,runCategoryRepair,planAnnotationOverlapCleanup} from './category_repair.mjs';
import {checkNoOverlap} from './token_conformance.mjs';
import {compileSourcePlan,readRecords} from './source_transaction.mjs';

test('pin-number overlap selects and reflows the complete measured annotation pair',()=>{
 const box=(minX,minY,maxX,maxY)=>({minX,minY,maxX,maxY});
 const model={components:[{id:'part',designator:'J9',bbox:box(100,100,140,140),attrs:[
  {key:'Designator',value:'J9',valueVisible:true,x:105,y:80,bbox:box(105,80,113,88)},
  {key:'Name',value:'MODEL',valueVisible:true,x:105,y:90,bbox:box(105,90,125,98)}],
  pins:[{num:'5',x:130,y:90,rot:270,len:10,labels:[
   {id:'number',key:'Pin Number',value:'5',bbox:box(120,94,128,98)}]}]}],wires:[],netflags:[]};
 const report=checkNoOverlap(model),context={actionQueue:[{token:'T-NOOVERLAP',priority:2,deviations:report.deviations}],
  regionEvidence:{cellRegions:[{id:'interface',members:['J9']}]}};
 assert.equal(report.conform,false);
 assert.deepEqual(selectAutomaticRepair(context),{category:'annotation-overlap',cell:'interface'});
 const line=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom);
 const source=[line('COMPONENT','part',{x:120,y:-120}),
  ...model.components[0].attrs.map((a,i)=>line('ATTR','a'+i,{parentId:'part',key:a.key,value:a.value,x:a.x,y:-a.y,valueVisible:true}))].join('|\n');
 const plan=planAnnotationOverlapCleanup(readRecords(source),{model,context,cellId:'interface'});
 const compiled=compileSourcePlan(source,plan);
 assert.equal(plan.validate(compiled.source).pass,true);
 assert.equal(plan.edit.size,2);
 for(const attr of model.components[0].attrs){
  const atom=readRecords(compiled.source).find(r=>r.head.type==='ATTR'&&r.atom.key===attr.key).atom,dx=atom.x-attr.x,dy=-atom.y-attr.y;
  attr.bbox=box(attr.bbox.minX+dx,attr.bbox.minY+dy,attr.bbox.maxX+dx,attr.bbox.maxY+dy);
 }
 assert.equal(checkNoOverlap(model).conform,true);
});

test('automatic selection dispatches mixed known adjacency defects without hiding higher-priority or unknown findings',()=>{
	const c={state:{deviationCount:2},actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:[
		{kind:'supply-shunt-wrong-side',designator:'C9'},{kind:'pull-bias-wrong-side',designator:'R9'}]}],
		regionEvidence:{cellRegions:[{id:'supply',members:['C9']},{id:'bias',members:['R9']}]}};
	assert.deepEqual(selectAutomaticRepair(c),{category:'bias-orientation',cell:'bias'});
	assert.equal(c.actionQueue[0].deviations.length,2,'authoritative context is not mutated');
	const unknown=structuredClone(c);unknown.actionQueue[0].deviations.push({kind:'unsupported'});
	assert.throws(()=>selectAutomaticRepair(unknown),/lacks a primitive/);
	assert.throws(()=>selectAutomaticRepair({...c,actionQueue:[...c.actionQueue,{token:'T-DRC',priority:0,deviations:[{kind:'native-drc'}]}]}),/T-DRC/);
	assert.throws(()=>selectAutomaticRepair({state:{deviationCount:1},actionQueue:[]}),/actionable/);
	const dependency=structuredClone(c);dependency.actionQueue[0].deviations.push({kind:'local-clamp-not-direct',designator:'D9',series:'L9',component:'U9'});
	dependency.regionEvidence.cellRegions.push({id:'catch',members:['D9','L9','U9']});
	assert.deepEqual(selectAutomaticRepair(dependency),{category:'local-clamp',cell:'catch'},'physical clamp roots are established before supply-return assembly');
});

test('automatic bias-bank selection preserves complete served-owner cell scope',()=>{
	const c={state:{deviationCount:1},actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:[
		{kind:'pull-bias-horizontal',designator:'R9',served:[{designator:'U9',at:[40,20]}]}]}],
		regionEvidence:{cellRegions:[{id:'support',members:['R9','U9']}]}};
	assert.deepEqual(selectAutomaticRepair(c),{category:'bias-bank',cell:'support'});
	c.regionEvidence.cellRegions=[{id:'support',members:['R9']},{id:'other',members:['U9']}];
	assert.throws(()=>selectAutomaticRepair(c),/cross-cell/);
});

test('automatic connector return selection uses the declared interface cell',()=>{
	const c={state:{deviationCount:1},actionQueue:[{token:'T-CONN-MOUNT',priority:3,deviations:[
		{kind:'connector-mount-ground-not-downward',component:'J9',at:[50,80]}]}],
		regionEvidence:{cellRegions:[{id:'interface',members:['J9']}]}};
	assert.deepEqual(selectAutomaticRepair(c),{category:'connector-return',cell:'interface'});
});

test('automatic cell separation requires one measured upper relation and its exact overlap pair',()=>{
 const c={actionQueue:[{token:'T-CELL-SPACING',priority:5,deviations:[
  {kind:'cell-flow-reversed',cell:'support',peer:'core',axis:'y',direction:'decreasing'},
  {kind:'cell-overlap',a:'support',b:'core'}]}],regionEvidence:{cellRegions:[{id:'support',module:'main'},{id:'core',module:'main'}]}};
 assert.deepEqual(selectAutomaticRepair(c),{category:'support-partition',cell:'support'});
 const bad=structuredClone(c);bad.actionQueue[0].deviations.push({kind:'cell-gap',a:'unrelated',b:'core'});
 assert.throws(()=>selectAutomaticRepair(bad),/cannot hide unrelated/);
 assert.throws(()=>selectAutomaticRepair({...c,actionQueue:[{token:'T-NOTHRU',priority:1,deviations:[{kind:'unknown'}]},...c.actionQueue]}),/lacks a primitive/);
});

test('automatic workflow switches existing classes, proves every batch, and audits only once after the complete queue is green',()=>{
	const h=harness(),run=(node,args,options)=>{
		const result=h.run(node,args,options);
		if(args[1]==='lint'){
			const count=h.calls.filter(c=>c.args[1]==='commit').length,file=path.join(h.dir,'workflow-context.json'),c=JSON.parse(readFileSync(file));
			c.state={deviationCount:Math.max(0,2-count),commercialConform:count>=2};
			c.actionQueue=count===0?context().actionQueue:count===1?[{token:'T-MODULE-SPACING',priority:5,deviations:[{kind:'module-reading-row-misaligned',module:'module'}]}]:[];
			writeFileSync(file,JSON.stringify(c));
		}
		if(args[1]==='commit'){
			const file=path.join(h.dir,'last-commit-verification.json'),v=JSON.parse(readFileSync(file));
			v.afterGate.deviationCount=2-h.calls.filter(c=>c.args[1]==='commit').length;writeFileSync(file,JSON.stringify(v));
		}
		return result;
	};
	const out=runCategoryRepair({repo:'/repo',artifactDir:h.dir,category:'auto',run});
	assert.equal(out.measurement.pass,true);
	assert.deepEqual(out.measurement.batches.map(b=>[b.category,b.before,b.after]),[['flag-orientation',2,1],['module-alignment',1,0]]);
	assert.equal(h.calls.filter(c=>c.args[1]==='audit').length,1);
	assert.equal(h.calls.filter(c=>c.args[0].endsWith('compile.mjs')).length,2);
});

const context=(count=1)=>({document:{uuid:'doc'},state:{deviationCount:count,commercialConform:count===0},
	actionQueue:count?[{token:'T-FLAG-ORIENT',priority:3,deviations:[{kind:'ground-flag-points-upward',id:'flag',at:[20,20]}]}]:[],
	regionEvidence:{cellRegions:[{id:'cell',contentBox:{minX:0,minY:0,maxX:100,maxY:100}}]}});

test('bias category batches the complete cell and refuses unrelated adjacency or higher-priority defects',()=>{
	const c={actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:[
		{kind:'pull-bias-wrong-side',designator:'R9'},{kind:'pull-bias-wrong-side',designator:'R8'}]}],
		regionEvidence:{cellRegions:[{id:'cell',members:['R9','R8']}]}};
	assert.equal(selectBiasCell(c),'cell');
	assert.throws(()=>selectBiasCell({...c,actionQueue:[{token:'T-NOTHRU',priority:1},...c.actionQueue]}),/higher-priority/);
	assert.throws(()=>selectBiasCell({...c,regionEvidence:{cellRegions:[]}}),/ambiguous/);
	c.actionQueue[0].deviations.push({kind:'too-far',designator:'R7'});
	assert.throws(()=>selectBiasCell(c),/only measured vertical bias/);
});

test('support bridge category requires unique shared-owner cell and no higher-priority defects',()=>{
	const c={actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:[
		{kind:'local-support-bridge-not-direct',designator:'C9',component:'U9'}]}],
		regionEvidence:{cellRegions:[{id:'support',members:['C9','U9']}]}};
	assert.equal(selectSupportBridgeCell(c),'support');
	assert.throws(()=>selectSupportBridgeCell({...c,actionQueue:[{token:'T-NOTHRU',priority:1},...c.actionQueue]}),/higher-priority/);
	assert.throws(()=>selectSupportBridgeCell({...c,regionEvidence:{cellRegions:[{id:'other',members:['C9']}]}}),/cross-cell/);
	c.actionQueue[0].deviations[0].kind='too-far';
	assert.throws(()=>selectSupportBridgeCell(c),/lacks a primitive/);
});

test('divider category selects the complete local pair and owner, refusing cross-cell or higher-priority work',()=>{
	const c={actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:[{kind:'divider-junction-not-direct',refs:['R8','R9'],component:'U9'}]}],
		regionEvidence:{cellRegions:[{id:'divider',members:['R8','R9','U9']}]}};
	assert.equal(selectDividerCell(c),'divider');
	assert.throws(()=>selectDividerCell({...c,actionQueue:[{token:'T-NOTHRU',priority:1},...c.actionQueue]}),/higher-priority/);
	assert.throws(()=>selectDividerCell({...c,regionEvidence:{cellRegions:[]}}),/cross-cell/);
});

test('local clamp category requires the diode, series element and owner in one cell',()=>{
	const c={actionQueue:[{token:'T-ADJACENCY',priority:3,deviations:[{kind:'local-clamp-not-direct',designator:'D9',series:'L9',component:'U9'}]}],
		regionEvidence:{cellRegions:[{id:'catch',members:['D9','L9','U9']}]}};
	assert.equal(selectLocalClampCell(c),'catch');
	assert.throws(()=>selectLocalClampCell({...c,actionQueue:[{token:'T-NOTHRU',priority:1},...c.actionQueue]}),/higher-priority/);
	assert.throws(()=>selectLocalClampCell({...c,regionEvidence:{cellRegions:[]}}),/cross-cell/);
});

function harness({failCompile=false,staleVerification=false}={}){
	const dir=mkdtempSync(path.join(tmpdir(),'category-repair-')),calls=[];
	let count=1;
	const run=(_node,args,options)=>{
		calls.push({args,env:options.env});
		if(args[1]==='lint'){
			const c=context(count),report=path.join(dir,'report.json');
			c.artifacts={report};
			writeFileSync(report,JSON.stringify({windowId:'window',document:{uuid:'doc'}}));
			writeFileSync(path.join(dir,'workflow-context.json'),JSON.stringify(c));
			return{status:count?1:0};
		}
		if(args[0].endsWith('compile.mjs'))return{status:failCompile?1:0};
		if(args[1]==='commit'){
			count=0;
			if(!staleVerification)writeFileSync(path.join(dir,'last-commit-verification.json'),JSON.stringify({
				document:{uuid:'doc'},persistence:{pass:true},deliveryGate:{pass:true},afterGate:{deviationCount:0}}));
		}
		if(args[1]==='audit')writeFileSync(path.join(dir,'workflow-audit.json'),JSON.stringify({windowId:'window',
			document:{uuid:'doc'},pass:true,sourcePass:true,live:{coverage:{complete:true},conform:true,tier1:{conform:true},tier2:[],
				shots:['fresh.png'],drc:{evidence:{verified:true}}}}));
		return{status:0};
	};
	return{dir,run,calls};
}

test('category repair compiles one complete cell, uses only wf commit for writes, then proves readback and final audit',()=>{
	const h=harness(),out=runCategoryRepair({repo:'/repo',artifactDir:h.dir,category:'flag-orientation',run:h.run});
	assert.equal(out.measurement.pass,true);
	assert.equal(out.measurement.efficiencyVerified,true);
	assert.deepEqual(out.measurement.batches.map(b=>[b.before,b.after]),[[1,0]]);
	assert.deepEqual(h.calls.map(c=>path.basename(c.args[0])==='compile.mjs'?'compile':c.args[1]),
		['lint','compile','lint','commit','lint','audit']);
	for(const call of h.calls.slice(1))assert.equal(call.env.EASYEDA_DOCUMENT_UUID,'doc');
	assert.equal(h.calls.find(c=>c.args[1]==='commit').env.EASYEDA_REPAIR_STAGE,'1');
	assert.equal(h.calls.find(c=>c.args[0].endsWith('compile.mjs')).env.EASYEDA_REPAIR_STAGE,'1');
});

test('a red offline candidate stops the category command before any live write, preserving failed timing',()=>{
	const h=harness({failCompile:true});
	assert.throws(()=>runCategoryRepair({repo:'/repo',artifactDir:h.dir,category:'flag-orientation',run:h.run}),/compile:cell failed/);
	assert.equal(h.calls.some(c=>c.args[1]==='commit'),false);
	const metric=JSON.parse(readFileSync(path.join(h.dir,'fix-performance.json')));
	assert.equal(metric.efficiencyVerified,false);
	assert.equal(metric.baseline.deviationCount,1);
});

test('a successful commit process without fresh persistence proof stops instead of retrying',()=>{
	const h=harness({staleVerification:true});
	assert.throws(()=>runCategoryRepair({repo:'/repo',artifactDir:h.dir,category:'flag-orientation',run:h.run}),/verification is stale/);
	assert.equal(h.calls.filter(c=>c.args[1]==='commit').length,1);
	assert.equal(h.calls.some(c=>c.args[1]==='audit'),false);
});

test('a green baseline audit cannot establish the five-minute repair KPI',()=>{
	const h=harness();
	const run=(node,args,options)=>{
		const result=h.run(node,args,options);
		if(args[1]==='lint'){
			const file=path.join(h.dir,'workflow-context.json'),c=JSON.parse(readFileSync(file));
			Object.assign(c,context(0));writeFileSync(file,JSON.stringify(c));
		}
		return result;
	};
	const out=runCategoryRepair({repo:'/repo',artifactDir:h.dir,category:'flag-orientation',run});
	assert.equal(out.measurement.pass,true);
	assert.equal(out.measurement.efficiencyVerified,false);
	assert.equal(out.measurement.batches.length,0);
});

test('category selection fails closed on higher-priority defects, unsupported repairs or ambiguous ownership',()=>{
	const c=context();
	assert.throws(()=>selectOrientationCell({...c,actionQueue:[{token:'T-NOTHRU',priority:1},...c.actionQueue]}),/higher-priority/);
	assert.throws(()=>selectOrientationCell({...c,regionEvidence:{cellRegions:[]}}),/ambiguous/);
	const bad=structuredClone(c);bad.actionQueue[0].deviations[0].kind='unsupported';
	assert.throws(()=>selectOrientationCell(bad),/lacks a primitive/);
});

test('annotation category batches every overlapping annotation pair in its uniquely measured functional cell',()=>{
	const attr=ref=>({kind:'attribute',parentId:ref,tag:`attr:${ref}.Name`});
	const c={actionQueue:[{token:'T-NOOVERLAP',priority:2,deviations:[{kind:'overlap',pairs:[
		{a:attr('A1'),b:attr('A2')},{a:attr('A1'),b:attr('A3')},
	]}]}],regionEvidence:{cellRegions:[{id:'one',members:['A1','A2','A3']}]}};
	assert.equal(selectAnnotationCell(c),'one');
	assert.throws(()=>selectAnnotationCell({...c,actionQueue:[{token:'T-NOTHRU',priority:1},...c.actionQueue]}),/higher-priority/);
	assert.throws(()=>selectAnnotationCell({...c,regionEvidence:{cellRegions:[{id:'one',members:['A1']},{id:'two',members:['A2','A3']}]}}),/cross-cell/);
	c.actionQueue[0].deviations[0].pairs[0].b.kind='component';
	assert.throws(()=>selectAnnotationCell(c),/only component annotation/);
});

test('annotation category locates both own-pin and peer-pin crossings while moving only the affected text pair',()=>{
	const c={actionQueue:[{token:'T-NOTHRU-TEXT',priority:1,deviations:[
		{kind:'pin-through-text',component:'A1',pin:'2',text:'attr:A2.Comment'},
	]}],regionEvidence:{cellRegions:[{id:'one',members:['A1','A2']}]}};
	assert.equal(selectAnnotationCell(c),'one');
	c.actionQueue[0].deviations[0].text='label[SIG]';
	assert.throws(()=>selectAnnotationCell(c),/pin\/annotation/);
});

test('module alignment refuses to hide a spacing defect or a higher-priority finding',()=>{
	const c={actionQueue:[{token:'T-MODULE-SPACING',priority:5,deviations:[{kind:'module-reading-row-misaligned',module:'a'}]}]};
	assert.equal(selectModuleAlignment(c),'a');
	assert.throws(()=>selectModuleAlignment({...c,actionQueue:[{token:'T-NOTHRU',priority:1},...c.actionQueue]}),/higher-priority/);
	c.actionQueue[0].deviations.push({kind:'module-gap'});
	assert.throws(()=>selectModuleAlignment(c),/only measured reading-row/);
});

test('annotation category batches label/annotation crowding without treating arbitrary label defects as movable part text',()=>{
	const c={actionQueue:[{token:'T-LABEL-CROWD',priority:2,deviations:[
		{kind:'label-annotation-gap',text:'attr:C9.Designator',designator:'C9',gap:0.8}]}],
		regionEvidence:{cellRegions:[{id:'control',members:['C9']}]}};
	assert.equal(selectAnnotationCell(c),'control');
	c.actionQueue[0].deviations[0].kind='label-text-gap';
	assert.throws(()=>selectAnnotationCell(c),/only label\/annotation/);
});
