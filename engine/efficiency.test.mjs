import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {appendFileSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {captureStats,compareProjects,historicalCaptures,loadEvents,summarize} from './efficiency_report.mjs';

const row=(id,options={})=>({v:1,id,command:'commit',durationMs:20,project:'one',document:'page',
  calls:{},rules:[],captures:[],exit:0,start:100,outcome:'ok',...options});
function privateDir(t){
  const dir=mkdtempSync(path.join(tmpdir(),'eff-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
test('a persisted child counts once, command time excludes children, stages and rule coverage include children',()=>{
  const rows=[row('a'),row('b',{parent:'a',command:'srccommit',durationMs:10,outcome:'persisted',
    calls:{write:{ms:3,count:1}},rules:['T-X','T-X']}),row('c',{project:'two',durationMs:44,rules:['T-X']})];
  const r=summarize(rows);
  assert.deepEqual([r.commands,r.processes,r.commandMs,r.verifiedWrites,r.msPerWrite],[2,3,64,1,64]);
  assert.equal(r.breakdown[0].medianMs,32);
  assert.deepEqual(r.rules,[{name:'T-X',count:2,projects:2}]);
  assert.deepEqual(r.stages,[{name:'write',ms:3,count:1}]);
  assert.match(r.hints[0],/T-X/);
  const projects=compareProjects([...rows,row('d',{start:1,durationMs:120,outcome:'persisted'})],50);
  assert.equal(projects[0].previous,null);
  assert.equal(projects[1].previous.msPerWrite,120);
  assert.equal(projects[1].msPerWrite,20);
});
test('recovery and pending review are separate from verified writes, failed commands and rollback attempts',()=>{
  const r=summarize(['persisted','readback','review-pending','blocked','identity','readback','persisted'].map((outcome,i)=>
    row(String(i),{outcome,exit:i<5?1:0,rollback:i===6?'verified':undefined})));
  assert.equal(r.verifiedWrites,0);
  assert.equal(r.msPerWrite,null);
  assert.equal(r.failedCommands,3);
  assert.equal(r.verifiedReadbacks,1);
  assert.equal(r.rollbacks,1);
  assert.match(r.hints[0],/回滚/);
  assert.match(summarize([1,2,3].map(id=>row(id,{command:'status',kind:'pcb'}))).hints[0],/定位/);
});
test('gaps exclude overlapping children, long pauses and unrelated projects',()=>{
  const rows=[row('a'),row('b',{parent:'a',start:105,durationMs:5}),row('c',{project:'two',start:140}),
    row('d',{start:180}),row('e',{start:195,durationMs:10}),row('f',{start:220}),row('g',{start:2000000})];
  assert.deepEqual(summarize(rows).gaps,{count:2,medianMs:37.5,ms:75,breaks:1});
});
test('adjacency respects document, capture order and gaps in evidence',()=>{
  const c=(at,document,phase='before',fingerprint='same')=>({at,document,phase,fingerprint});
  const stats=captureStats([c(4,'a','before',null),c(1,'a','after'),c(2,'b'),c(3,'a'),c(5,'a'),c(6,'b','after','different')]);
  assert.deepEqual([stats.total,stats.comparable,stats.duplicates,stats.afterToBefore],[6,2,1,1]);
});
test('legacy captures stay local, in separate directories, outside measured time',t=>{
  const root=privateDir(t);
  const add=(folder,seconds,incomplete=false)=>{
    const dir=path.join(root,folder);
    mkdirSync(dir,{recursive:true});
    writeFileSync(path.join(dir,'judge_report.json'),JSON.stringify({capturedAt:new Date(seconds*1000)}));
    if(!incomplete)for(const f of ['complete_geometry.json','authoritative-netlist.json'])writeFileSync(path.join(dir,f),'{}');
  };
  add('a/gate_after_1',1);add('a/api_2_before',2);add('b/gate_before_3',3);add('b/broken',4,true);
  const r=historicalCaptures(root);
  assert.deepEqual([r.total,r.comparable,r.afterToBefore,r.skipped],[3,1,1,1]);
  const cli=spawnSync(process.execPath,['wf.mjs','efficiency','--history',root,'--json'],{encoding:'utf8',
    env:{...process.env,EASYEDA_CLI:'missing',EASYEDA_EFFICIENCY_DIR:path.join(root,'empty')}});
  assert.equal(cli.status,0,cli.stderr);
  const report=JSON.parse(cli.stdout);
  assert.equal(report.commands,0);
  assert.deepEqual(report.history,r);
  assert.ok(!cli.stdout.includes(root));
  assert.throws(()=>loadEvents({days:0}),/days/);
});
test('CLI tracking is private and optional, handles damaged logs, and never changes exit status',t=>{
  // Copy the standalone logger so a TMPDIR inside the checkout still exercises
  // the real repo guard with a sibling journal.
  const root=privateDir(t),dir=path.join(root,'logs'),repo=path.join(root,'repo');
  mkdirSync(path.join(repo,'engine'),{recursive:true});
  for(const file of ['efficiency.mjs','efficiency_report.mjs'])
    copyFileSync(new URL(file,import.meta.url),path.join(repo,'engine',file));
  const script=[
    "import * as e from './engine/efficiency.mjs';",
    "import {printProjectHint} from './engine/efficiency_report.mjs';",
    "e.startTracking('audit',['private-arg'],'private-dir',printProjectHint);",
    "e.trackDocument({uuid:'private-id',parentProjectUuid:'private-project',documentType:3});",
    "e.trackRules({tier2:{},results:[{pass:false,id:'PCB-X'},{pass:false,id:'private-rule'}]});",
    "e.trackCapture('pcb','private-source',()=> 'private-geometry');",
    "await e.timed('pcbRead',async()=>true);",
    "e.trackFailure(Error('private-error MCP_TIMEOUT'));process.exitCode=7;"
  ].join('\n');
  const run=(directory,enabled='1')=>spawnSync(process.execPath,['--input-type=module','-e',script],{
    cwd:repo,encoding:'utf8',env:{...process.env,EASYEDA_EFFICIENCY_DIR:directory,EASYEDA_EFFICIENCY:enabled,EASYEDA_WORKFLOW_PARENT:''}});
  assert.equal(run(dir,'0').status,7);
  assert.ok(!existsSync(dir));
  const blocked=path.join(root,'link');
  symlinkSync(repo,blocked,'dir');
  const failure=run(path.join(blocked,'forbidden'));
  assert.equal(failure.status,7);
  assert.match(failure.stderr,/unavailable/);
  assert.ok(!existsSync(path.join(repo,'forbidden')));
  assert.equal(run(dir).status,7);
  const file=path.join(dir,readdirSync(dir)[0]),raw=readFileSync(file,'utf8');
  assert.equal(statSync(file).mode&0o777,0o600);
  assert.ok(!raw.includes('private-')&&!raw.includes(root));
  appendFileSync(file,raw+'{\n{}\n'+JSON.stringify({...JSON.parse(raw),command:'unknown'})+'\n');
  const {rows,skipped}=loadEvents({dir});
  assert.equal(rows.length,1);
  assert.equal(skipped,3);
  assert.deepEqual(rows[0].rules,['PCB-X']);
  assert.equal(rows[0].outcome,'connection');
  assert.equal(rows[0].calls.pcbRead.count,1);
  const next=run(dir);
  assert.equal(next.stdout,'');
  assert.match(next.stderr,/本工程近 7 天/);
});

test('brief payload metrics count successful pages without turning them into live captures',()=>{
  const capture='b'.repeat(24);
  const rows=[100,200,300,400,900].map((bytes,i)=>row(String(i),{
    command:'brief',brief:{capture,bytes},exit:i===4?1:0}));
  const result=summarize(rows);
  assert.deepEqual(result.briefs,{queries:4,captures:1,medianBytes:250,maxQueriesPerCapture:4});
  assert.equal(result.checks.total,0);
  assert.ok(result.hints.some(h=>h.includes('--ref')));
});

test('an adjacent read is a batching hint, while unresolved native observations require inspection',()=>{
  const reads=[0,100,300,12000].map(start=>row('read'+start,{start,command:'folder-readback',kind:'pcb',workspace:'one'}));
  const r=summarize([...reads,row('route',{command:'api',exit:1,outcome:'route-timeout',
    calls:{routeStatus:{count:5,ms:130},routeWait:{count:4,ms:16400}}})]);
  assert.equal(r.closeReads,2);
  assert.deepEqual(r.routing,{observations:1,polls:5,waitMs:16400,unresolved:1});
  assert.match(r.hints.join(' '),/--bundle/);
  assert.match(r.hints.join(' '),/--wait/);
});
