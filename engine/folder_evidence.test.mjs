import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {appendFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {workflowCli} from '../test/cli_fixture.mjs';
import {archiveBrief,checkPadNets,publishFolder} from './folder_evidence.mjs';
import {readBrief,invalidateBrief} from './design_brief.mjs';

const uuid='a'.repeat(16);
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'folder-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const cli=workflowCli(dir),file=name=>join(dir,name),exe=file('editor.cjs');
  writeFileSync(exe,String.raw`#!/usr/bin/env node
const fs=require('node:fs'),args=process.argv.slice(2);
const env=process.env,uuid='a'.repeat(16);
const d={uuid,parentProjectUuid:'project',documentType:3,tabId:'tab'};
const part={id:'part',ref:'item',x:0,y:0,rotation:0,layer:1,footprint:{uuid:'land'},bbox:{minX:-5,minY:-5,maxX:5,maxY:5},
  pads:[{id:'pad',number:'1',x:0,y:0,net:'signal',bbox:{minX:-1,minY:-1,maxX:1,maxY:1}}]};
const rows=[['DOCHEAD','doc',{uuid,docType:'PCB'}],['COMPONENT','part',{x:0,y:0,layerId:1,angle:0}],
  ['VIA','hole',{netName:'signal',centerX:10,centerY:5,holeDiameter:5,viaDiameter:10}],
  ['LINE','trace',{netName:'signal',startX:0,startY:0,endX:10,endY:5,width:4,layerId:1}]];
const source=rows.map(([type,id,a])=>JSON.stringify({type,id})+'||'+JSON.stringify(a)+'|').join('\n');
const eda={
 dmt_SelectControl:{getCurrentDocumentInfo:()=>d},
 sys_FileManager:{getDocumentSource:()=>source},
 pcb_Drc:{checkDetailed:()=>({totalCount:1,failedItems:0,state:'failed',violations:[{errorType:'Connection Error',net:'signal'}]})},
 pcb_Net:{getNetlist:()=>JSON.stringify({projectId:'project',components:{part:{props:{Designator:'item',Footprint:'land'},pinInfoMap:{1:{net:env.BAD?'other':'signal'}}}}})},
 pcb_Document:{getCalculatingRatlineStatus:()=> 'active',getRatlines:()=>({items:[],total:0}),getAutoJobLog:()=>({logs:[]}),getAutoJobStatus:id=>({jobId:id,state:env.STATE||'completed'})}
};
(async()=>{
 const code=args.at(-1);
 fs.appendFileSync(env.EASYEDA_ARTIFACT_DIR+'/calls',JSON.stringify(args)+'\n');
 if(args[0]==='session')return [{sessionId:'session',origin:'cli',headless:true,status:'alive',mode:'HALF_OFFLINE',path:'/RouteSandbox-test/project'}];
 if(code.includes('pcb_PrimitiveComponent'))return {components:[part],designators:[]};
 return Function('eda','return (async()=>{'+code+'})()')(eda);
})().then(value=>console.log(JSON.stringify({ok:true,value}))).catch(e=>{console.log(JSON.stringify({ok:false,error:e.message}));process.exitCode=1;});
`,{mode:0o700});
  const run=(args,env)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',env:{...process.env,
    EASYEDA_EFFICIENCY:'0',EASYEDA_CLI:exe,EASYEDA_ARTIFACT_DIR:dir,EASYEDA_PROJECT_UUID:'project',
    EASYEDA_DOCUMENT_UUID:uuid,EASYEDA_CLI_NO_SANDBOX:'0',...env}});
  const capture=(options=[],env)=>run(['folder-readback','session',uuid,'--pcb',...options],env);
  return {dir,file,run,capture,load:name=>JSON.parse(readFileSync(file(name)))};
}

test('bundle uses open, geometry and guarded DRC+netlist, binds all evidence and never issues a receipt',t=>{
  const {capture,dir,file,load}=setup(t);
  const result=capture(['--bundle']);
  assert.equal(result.status,0,result.stderr);
  assert.equal(readFileSync(file('calls'),'utf8').trim().split('\n').length,3);
  assert.equal(existsSync(file('pcb-preflight-receipt.json')),false);
  const args=['--pcb',uuid,'--ref','item','--pad','1',...['nets','vias','pads','tracks','drc'].flatMap(v=>['--view',v])];
  const v=readBrief(dir,args,{});
  assert.equal(v.stage,'routing');
  assert.equal(v.connectivity.matchedPads,1);
  assert.equal(v.drc.items[0].errorType,'Connection Error');
  assert.equal(v.nets.items[0].open,1);
  assert.equal(v.vias.items[0].id,'hole');
  assert.equal(v.segments.items[0].X,10);
  assert.equal(v.terminals.items[0].number,'1');
  const n=load('pcb-netlist.json').netlist;
  n.components.part.pinInfoMap[2]={net:'other'};
  assert.throws(()=>checkPadNets(load('pcb-snapshot.json'),n),/coverage/);
  for(const name of ['pcb-readback.json','pcb-snapshot.source.txt','pcb-netlist.json','pcb-snapshot.json','pcb-folder-context.json']){
    const data=readFileSync(file(name));
    appendFileSync(file(name),' ');
    assert.throws(()=>readBrief(dir,args,{}),/Changed brief evidence/);
    writeFileSync(file(name),data);
  }
  invalidateBrief(dir,true);
  publishFolder(dir,load('pcb-snapshot.json'),{origin:'route-sandbox'});
  assert.equal(readBrief(dir,args,{}).connectivity.matchedPads,1);
  invalidateBrief(dir,true);
  appendFileSync(file('pcb-netlist.json'),' ');
  assert.throws(()=>publishFolder(dir,load('pcb-snapshot.json'),{origin:'route-sandbox'}),/netlist changed/);
  const bad=capture(['--bundle'],{BAD:'1'});
  assert.equal(bad.status,1);
  assert.match(bad.stderr,/net mismatch/);
  assert.throws(()=>readBrief(dir,args,{}),/unavailable/);
  assert.throws(()=>archiveBrief(dir,args,{}),/unbound/);
});

test('historical replay requires exact raw reconstruction, including derived diagnostics',t=>{
  const {capture,dir,file,load}=setup(t);
  const result=capture();
  assert.equal(result.status,0,result.stderr);
  assert.equal(readBrief(dir,['--pcb',uuid],{}).origin,'folder');
  for(const name of ['.folder-capture','.easyeda-pcb-brief-v1.json','pcb-folder-context.json'])rmSync(file(name));
  const args=['--pcb',uuid,'--view','vias'];
  assert.equal(archiveBrief(dir,args,{}).origin,'unbound-archive');
  assert.throws(()=>archiveBrief(dir,args,{EASYEDA_PROJECT_UUID:'other'}),/identity/);
  const snapshot=load('pcb-snapshot.json');
  snapshot.drc.planeError='drift';
  writeFileSync(file('pcb-snapshot.json'),JSON.stringify(snapshot));
  assert.throws(()=>archiveBrief(dir,args,{}),/differs/);
});

test('resume observes an existing job, saves diagnostics, and never starts, rebuilds or saves',t=>{
  const {capture,dir,file,load,run}=setup(t);
  const result=capture();
  assert.equal(result.status,0,result.stderr);
  const {document}=load('pcb-snapshot.json');
  mkdirSync(file('routing-experiment'));
  writeFileSync(file('routing-experiment/job.json'),JSON.stringify({jobId:'job',state:'running'}));
  writeFileSync(file('routing-experiment/before.txt'),readFileSync(file('pcb-snapshot.source.txt')));
  writeFileSync(file('pcb-context.json'),JSON.stringify({session:'session',manifest:'/RouteSandbox-test/project',document}));
  const args=['inspect','--route-sandbox','session','--wait'];
  const done=run(args);
  assert.equal(done.status,0,done.stderr);
  const r=JSON.parse(done.stdout);
  assert.equal(r.readOnly,true);
  assert.equal(r.planBound,false);
  assert.ok(r.briefDir.startsWith(dir));
  assert.equal(readBrief(r.briefDir,['--pcb',uuid],{}).origin,'route-result');
  for(const name of ['route-report.json','copper-audit.json'])assert.ok(existsSync(join(r.briefDir,name)));
  const failed=run(args,{STATE:'failed'});
  assert.equal(failed.status,1);
  assert.equal(load('routing-experiment/monitor.json').outcome,'failed');
  writeFileSync(file('routing-experiment/binding.json'),JSON.stringify({jobId:'other'}));
  writeFileSync(file('routing-experiment/routing-plan.json'),'{}');
  assert.match(run(args).stderr,/binding mismatch/);
  assert.doesNotMatch(readFileSync(file('calls'),'utf8'),/startAutoRouting|rebuildAllCopperRegions|\.save\(/);
});
