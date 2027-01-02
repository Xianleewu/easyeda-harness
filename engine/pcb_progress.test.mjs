import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync,readFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {publishBrief,readBrief} from './design_brief.mjs';
import {boardProgress,compareBoards,workGroups} from './pcb_progress.mjs';
import {airwireRows} from './pcb_airwires.mjs';
import {camLayers,compareLayers} from './pcb_cam_compare.mjs';
import {boardPace} from './pcb_pace.mjs';
import {canonicalPcbSource,pcbHash} from './pcb_layout_compile.mjs';

const env={EASYEDA_EFFICIENCY:'0',EASYEDA_PROJECT_UUID:'project'};
function capture(t,project,minute){
  const dir=mkdtempSync(join(tmpdir(),'progress-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const document={documentType:3,uuid:'board',parentProjectUuid:project,tabId:'tab'};
  const capturedAt=new Date(minute*60000).toISOString();
  const source='{"type":"DOCHEAD"}||{"uuid":"board","docType":"PCB"}|';
  const components=[0,1,2].map(i=>({id:'c'+i,ref:'part'+i,x:i,y:2,layer:1,
    pads:[{id:'p'+i,number:'1',net:'link',x:i,y:0,layer:1}]}));
  const ratlines=[1,2].map(i=>({primitiveId:'r'+i,net:'link',startId:'p0',endId:'p'+i,start:{x:0,y:0},end:{x:i,y:0}}));
  const model={document,capturedAt,components,ratlines,designators:[],routeLines:[],viaDrills:[],fills:[],regions:[],
    drc:{verified:true,findings:[{errorType:'No Connection',obj1:'p0'}]}};
  const artifacts={source:join(dir,'source'),snapshot:join(dir,'snapshot')};
  writeFileSync(artifacts.source,source);
  writeFileSync(artifacts.snapshot,JSON.stringify(model));
  writeFileSync(join(dir,'pcb-context.json'),JSON.stringify({schema:'easyeda-harness-pcb-context/v1',document,capturedAt,artifacts,actionQueue:[],state:{}}));
  publishBrief(dir,true);
  return {dir,model,source,artifacts};
}

test('progress compares three bound captures without writing or changing project scope',async t=>{
  const current=capture(t,'project',2),early=capture(t,'project',1),copy=capture(t,'trial',1);
  const args=['--pcb','board','--before',early.dir,'--trial',copy.dir,'--trial-project','trial','--limit','1'];
  const files=readdirSync(current.dir);
  const result=await boardProgress(current.dir,args,env);
  assert.equal(result.ratlines.groups,2);
  assert.equal(result.ratlines.nextOffset,1);
  assert.deepEqual(result.trial.changes,{});
  assert.deepEqual(result.delta.ratlines.byNet,[]);
  assert.deepEqual(readdirSync(current.dir),files);
  await assert.rejects(boardProgress(current.dir,args.slice(0,6),env),/Expected progress/);
  await assert.rejects(boardProgress(current.dir,args.map(a=>a==='trial'?'wrong':a),env),/target mismatch/);
  await assert.rejects(boardProgress(early.dir,['--pcb','board','--before',current.dir],env),/earlier/);
  writeFileSync(copy.artifacts.source,'drift');
  await assert.rejects(boardProgress(current.dir,args,env),/Changed brief evidence/);
});

test('airwire pages show physical endpoints, group by cell and expose missing or ambiguous object links',t=>{
  const {dir,model}=capture(t,'project',1);
  const scoped=readBrief(dir,['--pcb','board','--ref','part1','--view','airwires'],env);
  assert.equal(scoped.airwires.total,1);
  assert.deepEqual(scoped.airwires.items[0].to.at,[1,0]);
  const policy={cells:[{id:'group',members:['part1','part2']}]};
  const edges=airwireRows(model);
  assert.equal(workGroups(edges,policy)[0].count,2);
  assert.throws(()=>workGroups(edges,{cells:[...policy.cells,...policy.cells]}),/Ambiguous/);
  model.ratlines[0].startId='unknown';
  assert.equal(airwireRows(model)[0].from.kind,'unresolved');
  model.ratlines[0].net='wrong';
  assert.throws(()=>airwireRows(model),/net mismatch/);
  delete model.ratlines;
  assert.throws(()=>airwireRows(model),/No captured/);
});

test('native DRC renumbering preserves multiplicity and reports real object or position changes',t=>{
  const {model}=capture(t,'project',1);
  const a={...model.drc.findings[0],globalIndex:'err1',position:{x:1,y:2}};
  model.drc.findings=[a,{...a,globalIndex:'err2'}];
  const next=structuredClone(model);
  next.drc.findings.forEach((r,i)=>r.globalIndex='err'+(90+i));
  assert.deepEqual(compareBoards(model,next).drc.added,{});
  next.drc.findings.pop();
  assert.equal(compareBoards(model,next).drc.removed['No Connection'],1);
  next.drc.findings[0].position.x=3;
  const diff=compareBoards(model,next).drc;
  assert.equal(diff.removed['No Connection'],2);
  assert.equal(diff.firstAdded.globalIndex,'err90');
  assert.equal(diff.firstAdded.position.x,3);
  assert.equal(model.drc.findings[0].globalIndex,'err1');
});

test('per-net regressions and duplicate copper survive equal totals',t=>{
  const {model}=capture(t,'project',1);
  model.fills=[{id:'old',path:[1,2],layerId:1}];
  const next=structuredClone(model);
  next.fills.push({...next.fills[0],id:'second'});
  next.ratlines[0].net='another';
  next.components[0].pads[0].net='another';
  next.drc.findings[0].obj1='p1';
  const result=compareBoards(model,next);
  assert.equal(result.changes.fills.added,1);
  assert.equal(result.ratlines.byNet.length,2);
  assert.equal(result.changes.pinNets.removed,1);
  assert.equal(result.drc.firstAdded.obj1,'p1');
});

test('CAM diagnostics bind both hashes, preserve differences and resolve simple aperture renumbering',t=>{
  const c=capture(t,'project',1);
  const file=join(c.dir,'fabrication.zip'),data=Buffer.from('mock');
  writeFileSync(file,data);
  writeFileSync(file+'.json',JSON.stringify({schema:'easyeda-harness-pcb-cam-export/v1',format:'gerber',
    sourceUnchanged:true,document:c.model.document,bytes:data.length,fileSha256:pcbHash(data),sourceSha256:pcbHash(canonicalPcbSource(c.source))}));
  const layers=(id,time,tool='1',extra='')=>camLayers(file,c,(_,args)=>{
    if(args[0]==='-Z1')return Buffer.from('board.GTL\nholes.DRL\n');
    const stamp='EasyEDA Pro v4.0, 2026-01-01 00:00:0'+time;
    if(args[2].endsWith('DRL'))return Buffer.from(';'+stamp+'\nX10Y10');
    return Buffer.from('G04 '+stamp+'*\n%ADD'+id+'C,'+tool+'*%\nG54D'+id+'*\nX10Y10D03*\n'+extra);
  });
  const first=layers(10,0),second=layers(11,1);
  const result=compareLayers(first,second);
  assert.deepEqual(result.timestampOnly,['holes.DRL']);
  assert.equal(result.different[0].sameSelectedOperations,true);
  for(const other of [layers(11,1,'2'),layers(11,1,'1','D11*')])
    assert.equal(compareLayers(first,other).different[0].sameSelectedOperations,false);
  assert.equal(result.manufacturingAccepted,false);
  writeFileSync(file,'edit');
  assert.throws(()=>layers(11,1),/Unbound/);
});

test('pace merges parallel calls, excludes other boards, resets after inactivity and distinguishes a stall from the hour mark',()=>{
  const minute=60000,doc={uuid:'d',parentProjectUuid:'p'};
  const document=createHash('sha256').update(JSON.stringify(['p','d'])).digest('hex').slice(0,24);
  const row=(n,edges)=>({document,start:n*minute,durationMs:minute,captures:[{phase:'pcb'}],openEdges:edges});
  const rows=[row(0,9),row(1,8),row(1,8),row(15,7),{...row(16,6),document:'other'}];
  const s=boardPace(rows,doc,17*minute);
  assert.equal(s.workflowMinutes,3);
  assert.equal(s.outsideWorkflowMinutes,14);
  assert.equal(s.lastRatlines,7);
  assert.equal(s.checkpoint,'stalled');
  assert.equal(boardPace(rows,doc,50*minute),null);
  rows.push(row(42,5),row(60,3));
  assert.equal(boardPace(rows,doc,61*minute).checkpoint,'hour');
  rows.push({...row(100,2),outcome:'persisted',exit:0});
  assert.equal(boardPace(rows,doc,102*minute).writes,1);
  assert.equal(boardPace(rows,doc,102*minute).commands,1);
});
