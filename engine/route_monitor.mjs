import {renameSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {timed} from './efficiency.mjs';

export function waitBudget(args){
  const seconds=args.includes('--timeout')?Number(args[args.indexOf('--timeout')+1]):1800;
  if(!Number.isInteger(seconds)||seconds<1||seconds>86400)throw Error('Expected --timeout 1..86400 seconds');
  return seconds*1000;
}

export function writeStatus(dir,name,data){
  const target=path.join(dir,name),file=target+'.'+process.pid;
  writeFileSync(file,JSON.stringify(data),{mode:0o600});
  renameSync(file,target);
}

// Only status and log readers are injected. Losing the polling process or
// reaching its deadline says nothing about whether a worker is still alive.
export async function monitorRoute({jobId,status,diagnose,record,timeoutMs,
  now=()=>performance.now(),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}){
  const start=now();
  let polls=0,delay=1500,latest;
  const finish=(outcome,detail={})=>{
    const observation={jobId,outcome,polls,elapsedMs:Math.round(now()-start),...detail};
    record(observation,latest);
    if(outcome!=='completed'){
      const error=new Error('Native routing '+outcome+' ('+jobId+'). '+(detail.reason??'')+
        ' See routing-experiment/monitor.json. Inspect the same job with wf inspect --route-sandbox SESSION --wait. Do not restart.');
      error.outcome=outcome;
      throw error;
    }
    return observation;
  };
  while(now()-start<timeoutMs){
    polls++;
    try{
      const next=await timed('routeStatus',status);
      if(!jobId||next?.jobId!==jobId||!next.state)throw Error('Native job identity or status lost');
      latest=next;
    }catch(error){return finish('uncertain',{reason:error.message.slice(0,400)});}
    if(['completed','failed','canceled','cancelled','partial','error','aborted'].includes(latest.state)){
      let report;
      try{
        report=await timed('routeLog',diagnose);
        if(report.jobId!==jobId||report.state!==latest.state)throw Error('Native status changed during diagnosis');
      }catch(error){return finish('uncertain',{reason:error.message.slice(0,400)});}
      const outcome=latest.state==='completed'&&(latest.partial===true||!report.canReadResult)?'partial':latest.state;
      return finish(outcome,{pairFailures:report.pairFailures.length,tail:report.tail,
        reason:latest.error?JSON.stringify(latest.error).slice(0,400):undefined});
    }
    record({jobId,outcome:'waiting',polls,elapsedMs:Math.round(now()-start)},latest);
    const remaining=timeoutMs-(now()-start);
    if(remaining>0)await timed('routeWait',()=>sleep(Math.min(delay,remaining)));
    delay=Math.min(10000,delay*1.5);
  }
  return finish('timeout');
}
