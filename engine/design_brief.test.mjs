import test from 'node:test';
import {workflowCli} from '../test/cli_fixture.mjs';
import assert from 'node:assert/strict';
import {appendFileSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {invalidateBrief,publishBrief,readBrief,buildBrief} from './design_brief.mjs';

const privateDir=t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'brief-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  return dir;
};
function evidence(t,pcb=false){
  const dir=privateDir(t);
  const write=(name,data)=>{
    const file=path.join(dir,name);writeFileSync(file,JSON.stringify(data));return file;
  };
  const document={uuid:'doc',parentProjectUuid:'project',documentType:pcb?3:1};
  const capturedAt=new Date().toISOString();
  const groups=Array.from({length:4},(_,i)=>({ref:'part'+i,id:'id'+i,x:i*20,y:10,
    pads:[{number:'1',net:'shared',x:i*20,y:5},{number:'2',net:null,x:i*20,y:15}]}));
  const snapshot={document,capturedAt,components:groups,board:{widthMil:500,heightMil:300},
    freePads:[{netName:'shared',centerX:5,centerY:3}],drc:{verified:true,findings:[{}]},
    routeLines:[{net:'shared',layer:1,x:0,y:0,X:100,Y:0},{net:'shared',layer:2,x:100,y:0,X:200,Y:0,angle:180}]};
  const model={components:groups.map(c=>({id:c.id,designator:c.ref,x:c.x,y:c.y,pins:c.pads.map(p=>({num:p.number,x:p.x,y:p.y}))}))};
  const netlist={components:Object.fromEntries(groups.map(c=>[c.id,{props:{Designator:c.ref},pinInfoMap:{1:{net:'shared'}}}]))};
  const artifacts={source:write('source','baseline'),...(pcb?{snapshot:write('snapshot',snapshot)}:
    {geometry:write('geometry',model),netlist:write('netlist',netlist)})};
  const deviations=groups.map(c=>({ref:c.ref,net:'shared',at:[c.x,c.y],kind:'issue'}));
  const context={schema:pcb?'easyeda-harness-pcb-context/v1':'easyeda-harness-context/v2',document,capturedAt,
    state:{deviationCount:4,sourcePass:false},actionQueue:[{...(pcb?{id:'PCB-X'}:{token:'T-X'}),deviations}],artifacts};
  const file=write(pcb?'pcb-context.json':'workflow-context.json',context);
  publishBrief(dir,pcb);
  return {dir,context,file,model,snapshot,netlist};
}

test('schematic queries join real pin numbers, omit off-sheet geometry, preserve unknown nets and full counts',t=>{
  const {dir,context,model,netlist}=evidence(t);
  const before=JSON.stringify(context);
  const view=readBrief(dir,['--ref','part0','--ref','part2','--limit','2'],{});
  assert.equal(view.scope,'offline-capture-only');
  assert.equal(view.parts.total,2);
  assert.equal(view.terminals.total,4);
  assert.deepEqual(view.terminals.items.map(p=>p.net),['shared',null]);
  assert.equal(view.terminals.nextOffset,2);
  assert.deepEqual(view.peers.items.map(p=>p.ref),['part1','part3']);
  assert.equal(view.state.deviationCount,4);
  assert.equal(view.findings.total,2);
  assert.equal(view.rules[0].count,4);
  const more=readBrief(dir,['--ref','part0','--ref','part2','--limit','2','--offset','2'],{});
  assert.equal(more.terminals.items[0].ref,'part2');
  assert.equal(more.terminals.nextOffset,null);
  const net=readBrief(dir,['--net','shared','--rule','T-X'],{});
  assert.equal(net.terminals.total,4);
  assert.equal(net.findings.total,4);
  assert.deepEqual(net.findings.items[2].evidence.at,[40,10]);
  const absent=readBrief(dir,['--ref','absent','--net','shared'],{});
  assert.equal(absent.terminals.total,0);
  assert.equal(absent.peers.total,0);
  assert.deepEqual(absent.missing.refs,['absent']);
  netlist.components.extra={props:{Designator:'remote'},pinInfoMap:{1:{net:'shared'}}};
  assert.equal(buildBrief(context,model,netlist,{nets:new Set(['shared'])}).terminals.total,4);
  netlist.components.extra.props.Designator='part0';
  assert.throws(()=>buildBrief(context,model,netlist),/Ambiguous/);
  assert.throws(()=>buildBrief(context,model,null,{nets:new Set(['shared'])}),/unavailable/);
  assert.equal(JSON.stringify(context),before);
});

test('PCB queries include pad coordinates, standalone pads, copper arc length and native findings',t=>{
  const {dir,context,snapshot}=evidence(t,true);
  const view=readBrief(dir,['--pcb','doc','--net','shared'],{});
  assert.equal(view.state.drc.findings,1);
  assert.equal(view.terminals.total,5);
  assert.equal(view.terminals.items[4].centerX,5);
  assert.equal(view.terminals.items[1].x,20);
  assert.deepEqual(view.tracks.items,[{net:'shared',segments:2,layers:[1,2],lengthMm:6.5298}]);
  assert.equal(view.rules[0].rule,'PCB-X');
  assert.throws(()=>readBrief(dir,['--pcb','other'],{}),/target mismatch/);
  assert.throws(()=>buildBrief(context,{...snapshot,capturedAt:'stale'},null),/does not match/);
  assert.throws(()=>buildBrief(context,{...snapshot,document:{...snapshot.document,parentProjectUuid:'copy'}},null),/does not match/);
});

test('querying without MCP is read-only and checks exact document, project, filter syntax and evidence binding',t=>{
  const {dir,file,context}=evidence(t);
  const files=()=>readdirSync(dir).map(f=>[f,readFileSync(path.join(dir,f),'utf8')]);
  const before=files();
  const cli=spawnSync(process.execPath,['wf.mjs','brief','--ref','part1'],{encoding:'utf8',env:{...process.env,
    EASYEDA_CLI:'missing',EASYEDA_ARTIFACT_DIR:dir,EASYEDA_DOCUMENT_UUID:'doc',EASYEDA_PROJECT_UUID:'project'}});
  assert.equal(cli.status,0,cli.stderr);
  assert.equal(JSON.parse(cli.stdout).findings.total,1);
  assert.deepEqual(files(),before);
  for(const args of [['--ref'],['--all','x'],['--limit','0'],['--limit','51'],['--offset','-1']])
    assert.throws(()=>readBrief(dir,args,{}));
  for(const key of ['EASYEDA_PROJECT_UUID','EASYEDA_DOCUMENT_UUID'])
    assert.throws(()=>readBrief(dir,[],{[key]:'other'}),/target mismatch/);
  for(const f of [file,...Object.values(context.artifacts)]){
    const orig=readFileSync(f);
    appendFileSync(f,' ');
    assert.throws(()=>readBrief(dir,[],{}),/Changed brief evidence/);
    writeFileSync(f,orig);
  }
  invalidateBrief(dir,false);
  assert.throws(()=>readBrief(dir,[],{}),/wf lint/);
});

test('an unsuccessful new capture invalidates a prior brief before any editor request',t=>{
  const {dir}=evidence(t,true);
  const cli=spawnSync(process.execPath,[workflowCli(dir),'pcb-check'],{encoding:'utf8',env:{...process.env,
    EASYEDA_CLI:'missing',EASYEDA_ARTIFACT_DIR:dir}});
  assert.equal(cli.status,1);
  assert.match(cli.stderr,/requires --pcb/);
  assert.throws(()=>readBrief(dir,['--pcb','doc'],{}),/wf check/);
});

test('the brief rejects missing metadata and a changed snapshot while retaining useful native evidence',t=>{
  const {dir,file,context}=evidence(t,true);
  const args=['--pcb','doc'];
  appendFileSync(context.artifacts.snapshot,' ');
  assert.throws(()=>readBrief(dir,args,{}),/Changed/);
  invalidateBrief(dir,true);
  const large={kind:'native-drc',errorType:'clearance',obj1:{ref:'part0'},objects:Array(1000).fill('detail')};
  context.actionQueue[0].deviations=[large];
  writeFileSync(file,JSON.stringify(context));
  publishBrief(dir,true);
  const result=readBrief(dir,[...args,'--ref','part0'],{});
  assert.equal(result.findings.items[0].evidence.truncated,true);
  assert.match(JSON.stringify(result.findings),/clearance/);
  assert.ok(JSON.stringify(result.findings).length<650);
  invalidateBrief(dir,true);
  delete context.schema;
  writeFileSync(file,JSON.stringify(context));
  publishBrief(dir,true);
  assert.throws(()=>readBrief(dir,args,{}),/unavailable/);
});

test('stage navigation keeps global counts, joins pin numbers and paginates native route evidence',t=>{
  const schematic=evidence(t);
  const pins=readBrief(schematic.dir,['--stage','schematic','--ref','part1','--pin','1','--pin','absent','--view','pads'],{});
  assert.equal(pins.terminals.total,1);
  assert.deepEqual(pins.missing.pins,[{ref:'part1',number:'absent'}]);
  const {dir}=evidence(t,true);
  const base=['--pcb','doc'];
  const routing=readBrief(dir,[...base,'--stage','routing','--net','shared','--limit','1'],{});
  assert.equal(routing.segments.nextOffset,1);
  assert.equal(routing.state.drc.findings,1);
  assert.equal(routing.drc.total,0);
  const verify=readBrief(dir,[...base,'--stage','verify'],{});
  assert.equal(verify.drc.total,1);
  assert.equal(verify.findings.total,4);
  assert.throws(()=>readBrief(dir,[...base,'--stage','schematic'],{}),/stage/);
  assert.throws(()=>readBrief(dir,[...base,'--pad','1'],{}),/--ref/);
});

test('per-pad DRC links use unique object identities and never guess an ambiguous net',t=>{
  const {context,snapshot}=evidence(t,true);
  snapshot.components[0].pads[0].id='first';
  snapshot.drc.findings=[{errorType:'No Connection',obj1:'first'}];
  const opts={nets:new Set(['shared']),views:new Set(['nets','drc'])};
  const found=buildBrief(context,snapshot,null,opts);
  assert.equal(found.nets.items[0].open,1);
  assert.equal(found.drc.items[0].links[0].ref,'part0');
  snapshot.components[1].pads[1].id='first';
  const uncertain=buildBrief(context,snapshot,null,opts);
  assert.equal(uncertain.state.drc.open,1);
  assert.equal(uncertain.drc.total,0);
  assert.equal(uncertain.nets.items[0].open,0);
});
