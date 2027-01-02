// Read-only handoff from full board captures. This is a measured comparison,
// never a receipt, a routing plan or a manufacturing sign-off.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {boundCapture,briefFinding} from './design_brief.mjs';
import {airwireRows} from './pcb_airwires.mjs';
import {recentBoardPace} from './pcb_pace.mjs';
import {trackDocument} from './efficiency.mjs';

function canonical(v){
  if(Array.isArray(v))return v.map(canonical);
  if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));
  return v;
}
const key=v=>JSON.stringify(canonical(v));
const tally=items=>{
  const map=new Map();
  for(const v of items)map.set(v,(map.get(v)??0)+1);
  return Object.fromEntries([...map].sort((a,b)=>b[1]-a[1]));
};

// Retain multiplicity, including stacked pads and overlapping copper.
// Only compare physical fields here. Identity and source checks run separately.
function geometry(model){
  const parts=[],pads=[],pinNets=[];
  for(const c of model.components){
    parts.push({ref:c.ref,footprint:c.footprint?.uuid,layer:c.layer,rotation:c.rotation,x:c.x,y:c.y,bbox:c.bbox});
    for(const {id,...pad} of c.pads){
      pads.push({ref:c.ref,...pad});
      pinNets.push({ref:c.ref,number:pad.number,net:pad.net});
    }
  }
  const withoutId=({id,...row})=>row;
  return {board:[model.board],parts,pads,pinNets,freePads:(model.freePads??[]).map(withoutId),
    tracks:model.routeLines.map(withoutId),vias:model.viaDrills.map(withoutId),
    fills:model.fills.map(withoutId),regions:model.regions.map(withoutId),
    designators:model.designators.map(({id,parent,...row})=>row)};
}
function difference(a,b,identity=key){
  const buckets=new Map(),added=[];
  for(const item of a){
    const k=identity(item);
    if(!buckets.has(k))buckets.set(k,[]);
    buckets.get(k).push(item);
  }
  for(const item of b){
    const bucket=buckets.get(identity(item));
    if(bucket?.length)bucket.pop();
    else added.push(item);
  }
  return {added,removed:[...buckets.values()].flat()};
}

export function compareBoards(before,after){
  const a=geometry(before),b=geometry(after);
  const changes={};
  for(const name of Object.keys(a)){
    const {added,removed}=difference(a[name],b[name]);
    if(added.length||removed.length)changes[name]={added:added.length,removed:removed.length,
      firstAdded:added.length?briefFinding(added[0]):undefined,firstRemoved:removed.length?briefFinding(removed[0]):undefined};
  }
  const drcA=before.drc.findings,drcB=after.drc.findings;
  // Native DRC assigns new display indices after a rerun. Compare
  // the full finding except for that counter. Keep original evidence
  // (including its index) for any real difference or duplicate.
  const identity=f=>{
    if(!/^err\d+$/.test(f.globalIndex))return key(f);
    const {globalIndex,...finding}=f;
    return key(finding);
  };
  const {added,removed}=difference(drcA,drcB,identity);
  const byNet=m=>tally(m.ratlines.map(e=>e.net));
  let wires=null;
  if(before.ratlines&&after.ratlines){
    const prev=byNet(before),now=byNet(after);
    const counts=[...new Set([...Object.keys(prev),...Object.keys(now)])].map(net=>({
      net,before:Object.hasOwn(prev,net)?prev[net]:0,after:Object.hasOwn(now,net)?now[net]:0}));
    wires={before:before.ratlines.length,after:after.ratlines.length,byNet:counts.filter(x=>x.before!==x.after)};
  }
  return {changes,ratlines:wires,drc:{added:tally(added.map(x=>x.errorType)),removed:tally(removed.map(x=>x.errorType)),
    firstAdded:added.length?briefFinding(added[0]):undefined,firstRemoved:removed.length?briefFinding(removed[0]):undefined}};
}

// A group describes work sharing measured endpoints. It does not imply
// all connections in the group may be committed together.
export function workGroups(edges,policy={}){
  const membership=new Map();
  for(const cell of policy.cells??[])for(const ref of cell.members){
    if(!cell.id||membership.has(ref))throw Error('Ambiguous cell membership at '+ref);
    membership.set(ref,cell.id);
  }
  const groups=new Map();
  for(const edge of edges){
    const endpoints=[edge.from,edge.to].map(p=>p.ref?
      membership.has(p.ref)?{cell:membership.get(p.ref)}:{ref:p.ref}:{kind:p.kind});
    endpoints.sort((a,b)=>key(a).localeCompare(key(b)));
    const id=key(endpoints);
    if(!groups.has(id))groups.set(id,{endpoints,edges:[],nets:new Set()});
    const group=groups.get(id);
    group.edges.push(edge);
    group.nets.add(edge.net);
  }
  return [...groups.values()].map(({endpoints,edges,nets})=>({endpoints,count:edges.length,nets:nets.size,
    locked:edges.filter(e=>e.locked).length,example:edges[0]})).sort((a,b)=>b.count-a.count);
}

export async function boardProgress(dir,args,env=process.env){
  const flags=new Map(),nets=new Set();
  for(let i=0;i<args.length;){
    const name=args[i++];
    if(flags.has(name)||!['--pcb','--policy','--before','--trial','--trial-project','--cam','--returns','--net','--limit','--offset'].includes(name))
      throw Error('Unknown or repeated progress option '+name);
    const value=name==='--cam'?true:args[i++];
    if(!value||String(value).startsWith('--'))throw Error('Missing '+name+' value');
    if(name==='--net')nets.add(value);
    else flags.set(name,value);
  }
  const pcb=flags.get('--pcb'),trial=flags.get('--trial'),project=flags.get('--trial-project');
  const limit=Number(flags.get('--limit')??5),offset=Number(flags.get('--offset')??0);
  if(nets.size&&!flags.has('--returns'))throw Error('Use --net with --returns');
  if(!pcb||!!trial!==!!project||(!trial&&flags.has('--cam'))||!Number.isSafeInteger(limit)||limit<1||limit>50||
     !Number.isSafeInteger(offset)||offset<0)throw Error('Expected progress --pcb UUID [--before DIR] [--trial DIR --trial-project UUID [--cam]] [--limit 1..50] [--offset N]');
  const current=boundCapture(dir,{pcb},env),m=current.model;
  const requireNative=s=>{
    if(s.drc?.verified!==true||!Array.isArray(s.drc.findings))throw Error('Missing native PCB DRC');
  };
  requireNative(m);
  trackDocument(m.document);
  const policy=flags.has('--policy')?JSON.parse(readFileSync(flags.get('--policy'),'utf8')):{};
  const edges=m.ratlines?airwireRows(m):null;
  const groups=edges?workGroups(edges,policy):[];
  const result={scope:'offline-diagnostics',pace:recentBoardPace(m.document,env),document:current.context.document,capturedAt:m.capturedAt,
    parts:m.components.length,pads:m.components.reduce((n,c)=>n+c.pads.length,0),
    tracks:m.routeLines.length,vias:m.viaDrills.length,fills:m.fills.length,
    drc:tally(m.drc.findings.map(f=>f.errorType)),planeError:m.drc.planeError,
    ratlines:edges?{count:edges.length,nets:new Set(edges.map(e=>e.net)).size,
      unresolved:edges.filter(e=>[e.from,e.to].some(p=>p.kind==='unresolved')).length,
      groups:groups.length,offset,items:groups.slice(offset,offset+limit),
      nextOffset:offset+limit<groups.length?offset+limit:null}:null};
  if(m.drc.planeTree?.airwires&&(m.referenceWindows?.length??1)===1)result.planeBatch='wf plane-batch --pcb UUID --policy FILE --out NEW_DIR';
  if(flags.has('--returns')){
    const {returnPaths}=await import('./pcb_return_paths.mjs');
    const {findings,transitions,...summary}=returnPaths(current.source,m,flags.get('--returns'),nets);
    const page=rows=>({count:rows.length,offset,items:rows.slice(offset,offset+limit),
      nextOffset:offset+limit<rows.length?offset+limit:null});
    result.returns={...summary,byKind:Object.fromEntries([...new Set(findings.map(f=>f.kind))].map(kind=>
      [kind,tally(findings.filter(f=>f.kind===kind).map(f=>f.net))])),
      edgeBand:tally(findings.filter(f=>f.edgeBand).map(f=>f.net)),
      findings:page(findings),transitions:page(transitions)};
  }
  if(flags.has('--before')){
    const before=boundCapture(flags.get('--before'),{pcb},{...env,EASYEDA_PROJECT_UUID:m.document.parentProjectUuid}).model;
    requireNative(before);
    if(Date.parse(before.capturedAt)>=Date.parse(m.capturedAt))throw Error('Expected an earlier capture for --before');
    result.delta={from:before.capturedAt,...compareBoards(before,m)};
  }
  if(trial){
    if(project===m.document.parentProjectUuid)throw Error('Expected a separate trial project');
    const other=boundCapture(trial,{pcb},{...env,EASYEDA_PROJECT_UUID:project});
    requireNative(other.model);
    result.trial={project,capturedAt:other.model.capturedAt,...compareBoards(other.model,m)};
    if(flags.has('--cam')){
      const {compareCam}=await import('./pcb_cam_compare.mjs');
      result.trial.cam=compareCam(join(trial,'fabrication.zip'),other,join(dir,'fabrication.zip'),current);
    }
  }
  return result;
}
