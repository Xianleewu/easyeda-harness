// Local clock for a single document. Command gaps include user decisions,
// native work, other tasks and model time. Never assign them to inference.
import {loadEvents} from './efficiency_report.mjs';
import {createHash} from 'node:crypto';

const minute=60000;
export function boardPace(rows,document,now=Date.now()){
  const key=createHash('sha256').update(JSON.stringify([document.parentProjectUuid,document.uuid])).digest('hex').slice(0,24);
  const visits=rows.filter(r=>r.document===key&&!r.parent&&r.start<=now).sort((a,b)=>a.start-b.start);
  // Retain only the latest contiguous work period. Merge overlapping
  // intervals so parallel offline compiles cannot inflate tool time.
  let start,end,commands=0,active=0,captures=0,writes=0,lastWrite,baseline,latest;
  for(const r of visits){
    if(end===undefined||r.start-end>30*minute){
      start=end=r.start;
      commands=active=captures=writes=0;
      lastWrite=baseline=latest=undefined;
    }
    const stop=Math.min(now,r.start+r.durationMs);
    active+=Math.max(0,stop-Math.max(end,r.start));
    end=Math.max(end,stop);
    commands++;
    if(r.outcome==='persisted'&&r.exit===0){writes++;lastWrite=stop;}
    if(r.captures.some(c=>c.phase==='pcb'))captures++;
    if(Number.isSafeInteger(r.openEdges)&&r.openEdges>=0){
      baseline??=r.openEdges;
      latest=r.openEdges;
    }
  }
  if(!commands||now-end>30*minute)return null;
  const elapsed=now-start;
  const minutes=v=>+(v/minute).toFixed(1);
  const result={observedMinutes:minutes(elapsed),workflowMinutes:minutes(active),outsideWorkflowMinutes:minutes(elapsed-active),
    commands,captures,writes,minutesSinceWrite:lastWrite==null?null:minutes(now-lastWrite),firstRatlines:baseline,lastRatlines:latest};
  if(elapsed>=60*minute)result.checkpoint='hour';
  else if(elapsed>=15*minute&&now-(lastWrite??start)>=15*minute&&captures>=3)result.checkpoint='stalled';
  return result;
}

export function captureHint(snapshot){
  const pace=recentBoardPace(snapshot.document);
  if(!pace?.checkpoint)return undefined;
  const trend=pace.firstRatlines==null||!snapshot.ratlines?'':', ratlines '+pace.firstRatlines+' -> '+snapshot.ratlines.length;
  return pace.observedMinutes+' min observed, '+pace.captures+' previous captures, '+pace.writes+
    ' verified writes'+trend+'. Review wf progress --pcb UUID --before DIR. Group shared endpoints and report blockers before another live cycle.';
}

export function recentBoardPace(document,env=process.env){
  if(env.EASYEDA_EFFICIENCY==='0'||env.NODE_TEST_CONTEXT&&!env.EASYEDA_EFFICIENCY_DIR)return null;
  try{
    const now=Date.now();
    return boardPace(loadEvents({days:1,now,dir:env.EASYEDA_EFFICIENCY_DIR}).rows,document,now);
  }catch{return null;}
}
