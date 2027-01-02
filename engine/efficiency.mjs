// Process-local counters only. No command arguments, error messages, design
// contents or identifiers are written. Diagnostics never authorize an edit.
import {createHash,randomUUID} from 'node:crypto';
import {appendFileSync,constants,existsSync,mkdirSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const repo=fileURLToPath(new URL('../',import.meta.url));
const tracked=new Set('brief batch progress plane-batch status check lint audit review inspect compile commit srccommit api seed readback pcb-sync pcb-check pcb-compile pcb-export quick fix catalog archive device-archive compare folder-readback'.split(' '));
export const knownCommand=command=>tracked.has(command);
export const ruleId=id=>typeof id==='string'&&/^(T|PCB)-[A-Z0-9-]{1,54}$/.test(id);
const digest=value=>createHash('sha256').update(value).digest('hex').slice(0,24);
const ms=start=>Math.round(performance.now()-start);
let active;

export function journalDirectory(env=process.env) {
  return path.resolve(env.EASYEDA_EFFICIENCY_DIR || path.join(homedir(),'.local/share/easyeda-harness/efficiency'));
}

export function appendEvent(event,dir=journalDirectory()) {
  // Check existing ancestors before mkdir, including links into the repository.
  dir=path.resolve(dir);
  let parent=dir;
  while(!existsSync(parent)){
    const next=path.dirname(parent);
    if(next===parent)throw Error('Efficiency directory unavailable');
    parent=next;
  }
  const root=realpathSync(repo);
  const guard=p=>{
    const real=realpathSync(p);
    if(real===root || real.startsWith(root+path.sep))throw Error('Efficiency storage must be outside the repository');
  };
  guard(parent);
  mkdirSync(dir,{recursive:true,mode:0o700});
  guard(dir);
  const day=new Date(event.start).toISOString().slice(0,10);
  const flag=constants.O_APPEND|constants.O_CREAT|constants.O_WRONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0);
  appendFileSync(path.join(dir,day+'.jsonl'),JSON.stringify(event)+'\n',{flag,mode:0o600});
}

export function startTracking(command,args=[],artifactDir='',onRecorded) {
  if(!knownCommand(command)||active||process.env.EASYEDA_EFFICIENCY==='0'||
    (process.env.NODE_TEST_CONTEXT&&!process.env.EASYEDA_EFFICIENCY_DIR))return;
  if(process.env.EASYEDA_EFFICIENCY_DIR)process.env.EASYEDA_EFFICIENCY_DIR=journalDirectory();
  const id=randomUUID(),parent=process.env.EASYEDA_WORKFLOW_PARENT;
  const row={v:1,id,start:Date.now(),command,
    kind:args.includes('--pcb')||command.startsWith('pcb-')?'pcb':'other',
    workspace:digest(path.resolve(artifactDir||'.')),calls:{},captures:[],rules:[]};
  if(/^[a-f0-9-]{36}$/.test(parent||''))row.parent=parent;
  process.env.EASYEDA_WORKFLOW_PARENT=id;
  active=row;
  const start=performance.now();
  process.once('exit',code=>{
    row.durationMs=ms(start);
    row.exit=code;
    row.outcome=row.outcome || (code===0?'ok':'error');
    try { appendEvent(row); }
    catch { console.error('Efficiency log unavailable. Check EASYEDA_EFFICIENCY_DIR outside the repository.'); return; }
    try { if(!row.parent&&row.project)onRecorded?.(row); }
    catch { /* Review hints cannot change a design command's result. */ }
  });
}

export function trackDocument(doc) {
  if(!active||!doc?.uuid)return;
  const project=doc.parentProjectUuid;
  if(project)active.project=digest(String(project));
  active.document=digest(JSON.stringify([project,doc.uuid]));
  if(doc.documentType===1)active.kind='schematic';
  if(doc.documentType===3)active.kind='pcb';
}

export function trackRatlines(edges){
  if(active&&Array.isArray(edges))active.openEdges=edges.length;
}

export function trackBrief(view,json){
  if(active?.command!=='brief')return;
  trackDocument(view.document);
  active.brief={capture:digest(active.document+'|'+view.capturedAt),bytes:Buffer.byteLength(json)};
}

export function trackOutcome(outcome) {
  if(active)active.outcome=outcome;
}

export function trackFailure(error) {
  if(!active)return;
  if(active.calls.routeStatus&&['failed','partial','cancelled','canceled','timeout','uncertain','error','aborted'].includes(error?.outcome)){
    active.outcome='route-'+error.outcome;
    return;
  }
  const text=String(error?.message||'');
  active.outcome=/receipt|回执|凭据|PCB preflight rejected/i.test(text)?'receipt':
    /identity|mismatch|drift|身份|漂移/i.test(text)?'identity':
    /MCP_|disconnected|timeout|timed out|窗口/i.test(text)?'connection':
    /preflight|candidate|门禁|候选/i.test(text)?'candidate':'error';
}

export function trackRollback(verified) {
  if(active)active.rollback=verified?'verified':'unverified';
}

export function trackRules(report) {
  if(!active)return;
  const failures=[];
  if(Array.isArray(report?.tier2))for(const r of report.tier2)if(r?.conform===false)failures.push(r.token);
  if(Array.isArray(report?.results))for(const r of report.results)if(r?.pass===false)failures.push(r.id);
  active.rules=[...new Set([...active.rules,...failures.filter(ruleId)])];
}

export function trackCapture(phase,geometry,netlist) {
  if(!active)return;
  let fingerprint=null;
  try{
    const data=typeof netlist==='function'?netlist():netlist;
    if(geometry&&data)fingerprint=digest(digest(geometry)+digest(data));
  }catch{ /* Missing evidence breaks the chain of comparable reads. */ }
  active.captures.push({phase,fingerprint,at:Date.now()});
}

export async function timed(stage,operation) {
  if(!active)return operation();
  const start=performance.now();
  try { return await operation(); }
  finally {
    const aggregate=active.calls[stage]??={count:0,ms:0};
    aggregate.count++;
    aggregate.ms+=ms(start);
  }
}
