import {readFileSync,readdirSync,lstatSync} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {journalDirectory,knownCommand,ruleId} from './efficiency.mjs';

const day=86400000;
const count=(map,key)=>map.set(key,(map.get(key)||0)+1);
const ranked=map=>[...map].sort((a,b)=>b[1]-a[1]).map(([name,count])=>({name,count}));
const median=values=>{
  if(!values.length)return null;
  const s=values.slice().sort((a,b)=>a-b);
  return (s[Math.floor((s.length-1)/2)]+s[Math.floor(s.length/2)])/2;
};

export function loadEvents({dir=journalDirectory(),days=30,now=Date.now(),compare=false}={}) {
  if(!Number.isInteger(days)||days<1||days>365)throw Error('Expected --days 1..365');
  const rows=[],seen=new Set();
  const span=compare?days*2:days;
  let skipped=0;
  for(let i=0;i<=span;i++){
    const file=path.join(dir,new Date(now-day*i).toISOString().slice(0,10)+'.jsonl');
    let lines;
    try{
      if(!lstatSync(file).isFile()){skipped++;continue;}
      lines=readFileSync(file,'utf8').split('\n');
    }catch(e){if(e.code==='ENOENT')continue;throw e;}
    for(const line of lines){
      if(!line)continue;
      try{
        const row=JSON.parse(line);
        if(row.v!==1||!row.id||!Number.isFinite(row.start)||!Number.isFinite(row.durationMs)||
          !knownCommand(row.command)||!(/^[a-z-]{1,24}$/.test(row.outcome))||
          (row.project!=null&&!/^[a-f0-9]{24}$/.test(row.project))||
          !Array.isArray(row.captures)||row.captures.some(c=>!Number.isFinite(c?.at)||!['check','before','after','staged','pcb'].includes(c.phase))||
          !Array.isArray(row.rules)||row.rules.some(r=>!ruleId(r))||!row.calls||Object.keys(row.calls).some(k=>!/^[a-zA-Z]{1,32}$/.test(k))||
          Object.values(row.calls).some(s=>!Number.isFinite(s?.ms)||!Number.isFinite(s.count)))throw Error();
        if(row.start<now-span*day||row.start>now||seen.has(row.id))continue;
        rows.push(row);seen.add(row.id);
      }catch{skipped++;}
    }
  }
  return {rows:rows.sort((a,b)=>a.start-b.start),skipped};
}

export function captureStats(captures) {
  const previous=new Map(),phases=new Map();
  let comparable=0,duplicates=0,afterToBefore=0;
  for(const c of captures.slice().sort((a,b)=>a.at-b.at)){
    count(phases,c.phase);
    if(!c.document)continue;
    if(!c.fingerprint){previous.delete(c.document);continue;}
    const last=previous.get(c.document);
    if(last)comparable++;
    if(last?.fingerprint===c.fingerprint){
      duplicates++;
      if(last.phase==='after'&&c.phase==='before')afterToBefore++;
    }
    previous.set(c.document,c);
  }
  return {total:captures.length,comparable,duplicates,afterToBefore,phases:ranked(phases)};
}

// These gaps can include thinking, other tools and user pauses. Count them
// separately from process time, and never bridge long breaks or projects.
function intervals(top) {
  const ends=new Map(),gaps=[];
  let breaks=0;
  for(const r of top.slice().sort((a,b)=>a.start-b.start)){
    if(!r.project)continue;
    const last=ends.get(r.project);
    if(last!=null&&r.start>=last){
      const gap=r.start-last;
      if(gap>1800000)breaks++;
      else gaps.push(gap);
    }
    ends.set(r.project,Math.max(last??0,r.start+r.durationMs));
  }
  return {count:gaps.length,medianMs:median(gaps),ms:gaps.reduce((n,v)=>n+v,0),breaks};
}

function briefStats(rows){
  const counts=new Map(),sizes=[];
  for(const r of rows){
    if(r.command!=='brief'||r.exit!==0||!Number.isSafeInteger(r.brief?.bytes)||
       r.brief.bytes<0||!/^[a-f0-9]{24}$/.test(r.brief.capture))continue;
    count(counts,r.brief.capture);
    sizes.push(r.brief.bytes);
  }
  return {queries:sizes.length,captures:counts.size,medianBytes:median(sizes),
    maxQueriesPerCapture:[...counts.values()].reduce((max,n)=>Math.max(max,n),0)};
}

export function summarize(rows) {
  const ids=new Set(rows.map(r=>r.id));
  const top=rows.filter(r=>!ids.has(r.parent));
  const commands=new Map(),outcomes=new Map(),rules=new Map(),costs=new Map();
  const captures=[],projects=new Set(),docs=new Set(),ruleProjects=new Map();
  for(const r of top){
    const key=r.kind==='pcb'&&r.command!=='status'&&!r.command.startsWith('pcb-')?'pcb-'+r.command:r.command;
    if(!commands.has(key))commands.set(key,[]);
    commands.get(key).push(r.durationMs);
  }
  for(const r of rows){
    if(r.project)projects.add(r.project);
    if(r.document)docs.add(r.document);
    count(outcomes,r.outcome);
    for(const rule of new Set(r.rules)){
      count(rules,rule);
      if(!ruleProjects.has(rule))ruleProjects.set(rule,new Set());
      if(r.project)ruleProjects.get(rule).add(r.project);
    }
    for(const c of r.captures)captures.push({...c,document:r.document});
    for(const [name,v] of Object.entries(r.calls)){
      const total=costs.get(name)||{name,ms:0,count:0};
      total.ms+=v.ms;total.count+=v.count;costs.set(name,total);
    }
  }
  const checks=captureStats(captures);
  const breakdown=[...commands].map(([name,durations])=>({name,count:durations.length,
    ms:durations.reduce((a,b)=>a+b,0),medianMs:median(durations)})).sort((a,b)=>b.ms-a.ms);
  const verified=rows.filter(r=>r.outcome==='persisted'&&r.exit===0&&!r.rollback);
  const commandMs=top.reduce((n,r)=>n+r.durationMs,0);
  const recurring=ranked(rules).map(r=>({...r,projects:ruleProjects.get(r.name).size}));
  const gaps=intervals(top),briefs=briefStats(rows);
  const adjacent=new Map();
  let closeReads=0;
  for(const r of top.slice().sort((a,b)=>a.start-b.start)){
    if(r.kind!=='pcb'||!r.workspace)continue;
    const last=adjacent.get(r.workspace);
    if(r.command==='folder-readback'&&last?.command==='folder-readback'&&last.exit===0&&
       r.start>=last.start+last.durationMs&&r.start-last.start-last.durationMs<10000)closeReads++;
    adjacent.set(r.workspace,r);
  }
  const monitored=rows.filter(r=>r.calls.routeStatus);
  const routing={observations:monitored.length,polls:costs.get('routeStatus')?.count??0,
    waitMs:costs.get('routeWait')?.ms??0,unresolved:monitored.filter(r=>['route-timeout','route-uncertain'].includes(r.outcome)).length};
  const hints=[];
  const rollbacks=rows.filter(r=>r.rollback).length;
  if(rows.some(r=>r.rollback==='unverified'))hints.push('存在未确认的回滚记录，先核实文档和源差异，再考虑后续写入。');
  if(routing.unresolved)hints.push('存在未确认的原生任务记录，检查原目录和会话，用 wf inspect --route-sandbox SESSION --wait 继续观察，勿重复提交。');
  if(closeReads>=2)hints.push('同一 PCB 目录连续读取间隔小于 10 秒，若分别取快照和网表，改用 folder-readback SESSION UUID --pcb --bundle，随后用 brief。');
  if(rollbacks)hints.push(`发生 ${rollbacks} 次回滚，先复现失败条件并补离线预检，再提交同类操作。`);
  if(outcomes.get('receipt'))hints.push(`有 ${outcomes.get('receipt')} 次凭据问题，先离线准备候选，临近写入再刷新失效的预检。`);
  if(checks.afterToBefore)hints.push(`写后紧接下一次写前有 ${checks.afterToBefore} 对相同取证，检查是否能把同一功能单元的操作合成一份分步计划。`);
  if(checks.duplicates>=2&&!checks.afterToBefore)hints.push('多次相邻取证相同，候选迭代优先使用离线编译，保留写前预检和最终验收。');
  const hot=recurring.find(r=>r.projects>1)??recurring[0];
  if(hot?.count>=2)hints.push(`${hot.name} 在 ${hot.projects} 个工程的 ${hot.count} 次进程中出现，优先给对应原语补构造约束和回归测试。`);
  if((commands.get('status')?.length||0)>Math.max(2,verified.length))
    hints.push('多次单独定位，目标未变时复用已核对的会话，连接或目标变化后重新定位。');
  if(outcomes.get('connection'))hints.push('出现连接故障，先确认窗口和未决写入状态，避免盲目重试。');
  if(briefs.maxQueriesPerCapture>=4)hints.push('同一次取证多次局部查询，考虑一次传入多个 --ref 或 --net，并按需要调整 --limit。');
  if(gaps.count>=3&&gaps.ms>commandMs)hints.push('命令之间的间隔超过工具执行时间，检查是否反复读文件、手调坐标或等待反馈，优先复用结构化修复队列。');
  if(!hints.length&&breakdown.length)hints.push(`累计耗时最长的是 ${breakdown[0].name}，按相同任务和验收条件对照耗时再优化。`);
  return {commands:top.length,processes:rows.length,projects:projects.size,documents:docs.size,
    gaps,briefs,commandMs,closeReads,routing,verifiedWrites:verified.length,msPerWrite:verified.length?Math.round(commandMs/verified.length):null,
    failedCommands:top.filter(r=>r.exit!==0&&!['blocked','review-pending','placement'].includes(r.outcome)).length,
    verifiedReadbacks:rows.filter(r=>r.outcome==='readback'&&r.exit===0).length,rollbacks,
    unverifiedRollbacks:rows.filter(r=>r.rollback==='unverified').length,checks,breakdown,
    outcomes:ranked(outcomes),rules:recurring,stages:[...costs.values()].sort((a,b)=>b.ms-a.ms),hints};
}

// Legacy reports contain no reliable command interval. Keep them separate
// from measured runs. Group adjacent captures only within one evidence folder.
export function historicalCaptures(root) {
  const captures=[];
  let skipped=0;
  function visit(dir){
    for(const e of readdirSync(dir,{withFileTypes:true})){
      const file=path.join(dir,e.name);
      if(e.isDirectory()&&!e.name.startsWith('.')&&e.name!=='node_modules')visit(file);
      if(!e.isFile()||e.name!=='judge_report.json')continue;
      try{
        const {capturedAt}=JSON.parse(readFileSync(file,'utf8'));
        const at=Date.parse(capturedAt);
        if(!Number.isFinite(at))throw Error();
        const hash=createHash('sha256');
        for(const name of ['complete_geometry.json','authoritative-netlist.json']){
          const evidence=path.join(dir,name);
          if(!lstatSync(evidence).isFile())throw Error();
          const bytes=readFileSync(evidence);
          hash.update(createHash('sha256').update(bytes).digest());
        }
        const name=path.basename(dir);
        const phase=name.match(/^gate_(before|after)_/)?.[1]||name.match(/^api_.*_(before|staged|after)$/)?.[1]||'other';
        captures.push({at,phase,document:path.dirname(dir),fingerprint:hash.digest('hex')});
      }catch{skipped++;}
    }
  }
  visit(path.resolve(root));
  return {...captureStats(captures),skipped};
}

// Compare only the same project across equal windows. Idle time is excluded.
export function compareProjects(rows,cutoff) {
  const groups=new Map();
  for(const r of rows){
    if(!r.project)continue;
    if(!groups.has(r.project))groups.set(r.project,{current:[],previous:[]});
    groups.get(r.project)[r.start>=cutoff?'current':'previous'].push(r);
  }
  const projects=[];
  for(const [project,{current,previous}] of groups){
    if(!current.length)continue;
    const metrics=batch=>{
      const {commands,commandMs,gaps,briefs,msPerWrite,verifiedWrites,rollbacks,failedCommands,checks,rules,hints,breakdown}=summarize(batch);
      return {commands,commandMs,gaps,briefs,msPerWrite,verifiedWrites,rollbacks,failedCommands,checks,rules,hints,breakdown};
    };
    projects.push({project:project.slice(0,12),...metrics(current),previous:previous.length?metrics(previous):null});
  }
  return projects.sort((a,b)=>b.commandMs-a.commandMs);
}

export function printProjectHint({project}) {
  const recent=summarize(loadEvents({days:7}).rows.filter(r=>r.project===project));
  if(recent.commands>1&&recent.hints.length)console.error('本工程近 7 天 · '+recent.hints[0]);
}

export function efficiencyReport(args=[]) {
  let days=30,json=false,history;
  for(let i=0;i<args.length;i++){
    if(args[i]==='--json')json=true;
    else if(args[i]==='--days')days=Number(args[++i]);
    else if(args[i]==='--history'&&args[i+1])history=args[++i];
    else throw Error('Usage: wf efficiency [--days N] [--history private-directory] [--json]');
  }
  const now=Date.now(),cutoff=now-days*day;
  const {rows,skipped}=loadEvents({days,now,compare:true});
  const report={days,skipped,...summarize(rows.filter(r=>r.start>=cutoff)),byProject:compareProjects(rows,cutoff)};
  if(history)report.history=historicalCaptures(history);
  if(json)return JSON.stringify(report,null,2);
  const seconds=ms=>(ms/1000).toFixed(2)+'s';
  const lines=[`近 ${days} 天 · ${report.projects} 个工程 · ${report.commands} 次顶层命令 · 累计 ${seconds(report.commandMs)}（不含命令间的 AI 和人工时间）`,
    `已验证写入 ${report.verifiedWrites}，恢复复读 ${report.verifiedReadbacks}，回滚 ${report.rollbacks}，相邻取证重复 ${report.checks.duplicates}/${report.checks.comparable} 对`];
  if(report.closeReads)lines.push('PCB 同目录短间隔读取 '+report.closeReads+' 对（10 秒内）');
  if(report.routing.observations)lines.push('原生布线监控 '+report.routing.observations+' 次 · 轮询 '+report.routing.polls+' 次 · 轮询间等待 '+seconds(report.routing.waitMs)+' · 状态未确认记录 '+report.routing.unresolved);
  if(report.briefs.queries)lines.push('离线局部查询 '+report.briefs.queries+' 次 · '+report.briefs.captures+' 份取证 · 返回中位大小 '+report.briefs.medianBytes+' 字节');
  if(report.gaps.count)lines.push('同工程命令间隔（≤30 分钟） '+report.gaps.count+' 段 · 累计 '+seconds(report.gaps.ms)+' · 中位 '+seconds(report.gaps.medianMs)+' · 含等待及其它操作');
  for(const p of report.byProject.slice(0,5)){
    const cost=p.msPerWrite===null?'':(' · 每次已核验写入分摊 '+seconds(p.msPerWrite)+
      (p.previous?.msPerWrite!=null?'（前 '+days+' 天 '+seconds(p.previous.msPerWrite)+'）':''));
    lines.push('工程 '+p.project+' · '+p.commands+' 次命令 '+seconds(p.commandMs)+' · 写入 '+p.verifiedWrites+' · 异常 '+p.failedCommands+' · 回滚 '+p.rollbacks+cost);
  }
  for(const b of report.breakdown.slice(0,8))lines.push(`${b.name} × ${b.count} · 累计 ${seconds(b.ms)} · 中位 ${seconds(b.medianMs)}`);
  if(report.stages.length)lines.push('阶段（可重叠） '+report.stages.map(s=>s.name+' × '+s.count+' '+seconds(s.ms)).join(' / '));
  if(report.outcomes.length)lines.push('进程结果 '+report.outcomes.map(s=>s.name+' × '+s.count).join(' / '));
  if(skipped)lines.push(`忽略 ${skipped} 条损坏记录`);
  if(history)lines.push(`历史目录单独统计 · ${report.history.total} 份检查 · 相邻相同 ${report.history.duplicates} 对 · 写后至写前相同 ${report.history.afterToBefore} 对 · 不完整 ${report.history.skipped} 份`);
  if(report.history?.afterToBefore)lines.push('历史记录提示可合并同一功能单元的操作，仍须重新核验实时证据。');
  return [...lines,...report.hints].join('\n');
}
