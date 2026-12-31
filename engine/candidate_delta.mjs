// Exact differences of full, offline finding records. Coordinate or severity
// changes appear on both sides. This is a presentation layer, never a gate.
import {briefFinding} from './design_brief.mjs';

function canonical(value){
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}

function rows(report){
  const items=report.results??[report.tier1,...(report.tier2??[])].filter(Boolean);
  return new Map(items.map(r=>[r.token??r.id,{pass:r.conform??r.pass,items:r.deviations??[]}]));
}

function compareRule(rule,a,b){
  const old=new Map(),added=[];
  for(const item of a?.items??[]){
    const key=JSON.stringify(canonical(item));
    const entry=old.get(key)??{item,count:0};
    entry.count++;old.set(key,entry);
  }
  let retained=0;
  for(const item of b?.items??[]){
    const entry=old.get(JSON.stringify(canonical(item)));
    if(entry?.count){entry.count--;retained++;}
    else added.push(item);
  }
  const missing=[...old.values()].find(v=>v.count>0);
  return {rule,beforePass:a?.pass??null,afterPass:b?.pass??null,retained,
    beforeOnly:(a?.items.length??0)-retained,afterOnly:added.length,
    ...(added.length?{firstAfterOnly:briefFinding(added[0])}:{}),
    ...(missing?{firstBeforeOnly:briefFinding(missing.item)}:{})};
}

export function candidateDelta(baseline,candidate){
  const before=rows(baseline),after=rows(candidate),rules=[];
  for(const rule of new Set([...before.keys(),...after.keys()])){
    const a=before.get(rule),b=after.get(rule);
    if(a?.pass===true&&b?.pass===true&&!a.items.length&&!b.items.length)continue;
    rules.push(compareRule(rule,a,b));
  }
  rules.sort((a,b)=>Number(!!b.afterOnly)-Number(!!a.afterOnly)||b.afterOnly-a.afterOnly);
  return {scope:'offline-prediction',nativeDrc:'requires-live-verification',
    baselineDeviation:baseline.deviationCount??null,candidateDeviation:candidate.deviationCount??null,
    rules,totals:Object.fromEntries(['beforeOnly','afterOnly','retained'].map(k=>[k,rules.reduce((n,r)=>n+r[k],0)]))};
}
