// Offline navigation of a completed capture. Never issue a receipt, infer
// connectivity from proximity, or give a filtered view an acceptance verdict.
import {createHash} from 'node:crypto';
import {readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {trackLength} from './pcb_arcs.mjs';

const hash=text=>createHash('sha256').update(text).digest('hex');
const marker=(dir,pcb)=>path.join(dir,pcb?'.easyeda-pcb-brief-v1.json':'.easyeda-schematic-brief-v1.json');
const guidance=pcb=>pcb?'wf check --pcb UUID':'wf lint';

export function invalidateBrief(dir,pcb){
  rmSync(marker(dir,pcb),{force:true});
}

function readEvidence(dir,pcb,expected){
  const root=realpathSync(dir);
  const hashes={};
  function read(key,file){
    const target=realpathSync(file);
    if(!target.startsWith(root+path.sep))throw Error('Brief evidence outside artifact directory');
    const text=readFileSync(target,'utf8');
    hashes[key]=hash(text);
    if(expected&&expected[key]!==hashes[key])throw Error('Changed brief evidence: '+key);
    return text;
  }
  const context=JSON.parse(read('context',path.join(root,pcb?'pcb-context.json':'workflow-context.json')));
  if(context.schema!==(pcb?'easyeda-harness-pcb-context/v1':'easyeda-harness-context/v2')||
    !Array.isArray(context.actionQueue)||!context.state||!Number.isFinite(Date.parse(context.capturedAt)))
    throw Error('Incomplete workflow context');
  const {document:doc,artifacts}=context;
  if(!doc?.uuid||!doc.parentProjectUuid||doc.documentType!==(pcb?3:1))throw Error('Incomplete brief identity');
  read('source',artifacts.source);
  const geometry=read('geometry',pcb?artifacts.snapshot:artifacts.geometry);
  const netlist=!pcb&&artifacts.netlist?read('netlist',artifacts.netlist):null;
  return {context,geometry,netlist,hashes};
}

// Publish only after all evidence was written. A failed capture leaves no
// usable marker. The digest set binds the files to one local observation.
export function publishBrief(dir,pcb){
  try{
    const {hashes}=readEvidence(dir,pcb);
    writeFileSync(marker(dir,pcb),JSON.stringify(hashes),{flag:'wx',mode:0o600});
  }catch{
    console.error('Offline brief unavailable. Use the complete capture for diagnosis.');
  }
}

function parseArgs(args){
  const filters={refs:new Set(),nets:new Set(),rules:new Set(),limit:8,offset:0};
  for(let i=0;i<args.length;i+=2){
    const flag=args[i],value=args[i+1];
    if(!value?.trim()||value.startsWith('--'))throw Error('Missing value for '+flag);
    if(flag==='--ref')filters.refs.add(value);
    else if(flag==='--net')filters.nets.add(value);
    else if(flag==='--rule')filters.rules.add(value);
    else if(flag==='--pcb'&&!filters.pcb)filters.pcb=value;
    else if(flag==='--limit'||flag==='--offset'){
      const n=Number(value);
      if(!Number.isSafeInteger(n)||n<0||flag==='--limit'&&(n<1||n>50))throw Error('Expected --limit 1..50 or nonnegative --offset');
      filters[flag.slice(2)]=n;
    }else throw Error('Usage: wf brief [--pcb UUID] [--ref REF] [--net NET] [--rule ID] [--limit N] [--offset N]');
  }
  return filters;
}

export function readBrief(dir,args,env=process.env){
  const filters=parseArgs(args),pcb=!!filters.pcb;
  try{
    const expected=JSON.parse(readFileSync(marker(dir,pcb),'utf8'));
    if(!expected?.context)throw Error('Missing capture binding');
    const {context,geometry,netlist}=readEvidence(dir,pcb,expected);
    const {uuid,parentProjectUuid}=context.document;
    if((pcb&&filters.pcb!==uuid)||(env.EASYEDA_DOCUMENT_UUID&&env.EASYEDA_DOCUMENT_UUID!==uuid)||
       (env.EASYEDA_PROJECT_UUID&&env.EASYEDA_PROJECT_UUID!==parentProjectUuid))throw Error('Brief target mismatch');
    return buildBrief(context,JSON.parse(geometry),netlist?JSON.parse(netlist):null,filters);
  }catch(e){
    throw Error('Offline brief unavailable ('+(e.code||e.message)+'). Check target and capture with '+guidance(pcb));
  }
}

function page(items,{limit,offset}){
  return {total:items.length,offset,nextOffset:offset+limit<items.length?offset+limit:null,items:items.slice(offset,offset+limit)};
}

const pick=(item,keys)=>Object.fromEntries(keys.filter(k=>item?.[k]!=null).map(k=>[k,item[k]]));
const location=['id','x','y','rotation','layer','bbox'];
const findingKeys=['kind','errorType','errorObjType','minimum','grid','clearanceMil','requiredMil','axis','value','obj1','obj2','objects','id','ref','designator','refs','a','b','pin','pins','net','nets','at','bbox','peerBox','segment','gap','minGap','actual','expected','message','severity','cell','module'];
export function briefFinding(d){
  if(JSON.stringify(d).length<=480)return d;
  const summary={truncated:true};
  for(const [key,value] of Object.entries(pick(d,findingKeys))){
    if(JSON.stringify({...summary,[key]:value}).length<=480)summary[key]=value;
  }
  if(Object.keys(summary).length===1)summary.excerpt=JSON.stringify(d).slice(0,190);
  return summary;
}

function matchesFinding(d,refs,nets){
  if(!refs.size&&!nets.size)return true;
  let refMatch=!refs.size,netMatch=!nets.size;
  function visit(item,key){
    if(Array.isArray(item))for(const x of item)visit(x,key);
    else if(item&&typeof item==='object')for(const [k,v] of Object.entries(item))visit(v,k);
    else if(typeof item==='string'){
      if(['ref','refs','a','b','component','designator','members','host','peer','part','obj1','obj2'].includes(key)&&refs.has(item))refMatch=true;
      if(['net','nets','netName'].includes(key)&&nets.has(item))netMatch=true;
    }
  }
  visit(d);
  return refMatch&&netMatch;
}

function pinMaps(netlist){
  const maps=new Map();
  for(const c of Object.values(netlist?.components??{})){
    const ref=c.props?.Designator;
    if(!ref)continue;
    if(maps.has(ref))throw Error('Ambiguous netlist designator: '+ref);
    maps.set(ref,c.pinInfoMap??{});
  }
  return maps;
}

function indexGeometry(model,netlist,pcb){
  const pins=pinMaps(netlist),parts=[],endpoints=[],routes=new Map();
  if(!Array.isArray(model.components))throw Error('Missing component inventory');
  for(const c of model.components){
    const ref=pcb?c.ref:c.designator;
    parts.push({ref,...pick(c,location)});
    const terminals=pcb?c.pads:c.pins;
    if(!Array.isArray(terminals))throw Error('Incomplete terminal inventory');
    for(const p of terminals){
      const number=pcb?p.number:p.num;
      const net=pcb?p.net:pins.get(ref)?.[number]?.net;
      endpoints.push({ref,number,net:net??null,...pick(p,[...location,'noConnected'])});
    }
  }
  if(pcb){
    for(const p of model.freePads??[])endpoints.push({freePad:true,net:p.netName??null,...pick(p,['id','centerX','centerY','layerId'])});
    for(const line of model.routeLines??[]){
      if(!line.net)continue;
      const info=routes.get(line.net)??{net:line.net,segments:0,layers:new Set(),mil:0};
      info.segments++;info.layers.add(line.layer);info.mil+=trackLength(line);
      routes.set(line.net,info);
    }
  }
  return {parts,endpoints,routes};
}

export function buildBrief(context,model,netlist,options={}){
  const {refs=new Set(),nets=new Set(),rules=new Set(),limit=8,offset=0}=options;
  const bounds={limit,offset},doc=context.document,pcb=doc.documentType===3;
  if(pcb&&(doc.uuid!==model.document?.uuid||doc.parentProjectUuid!==model.document.parentProjectUuid||
    model.capturedAt!==context.capturedAt))throw Error('PCB snapshot does not match capture');
  const {parts,endpoints,routes}=indexGeometry(model,netlist,pcb);
  if(!pcb&&nets.size&&!netlist)throw Error('Authoritative netlist unavailable');
  const allRefs=new Set(parts.map(c=>c.ref));
  const allNets=new Set([...endpoints.map(p=>p.net).filter(Boolean),...routes.keys()]);
  const selected=endpoints.filter(p=>(!refs.size||refs.has(p.ref))&&(!nets.size||nets.has(p.net)));
  const selectedRefs=refs.size?refs:new Set(selected.map(p=>p.ref).filter(Boolean));
  const selectedNets=nets.size?nets:new Set(selected.map(p=>p.net).filter(Boolean));
  const queue=context.actionQueue.map(q=>({rule:q.token??q.id,priority:q.priority,
    count:q.magnitude??q.deviations.length,rows:q.deviations}));
  const findings=[];
  for(const {rule,rows} of queue){
    if(rules.size&&!rules.has(rule))continue;
    for(const [index,d] of rows.entries())if(matchesFinding(d,refs,nets))findings.push({rule,index,d});
  }
  const scoped=refs.size||nets.size;
  const state=pick(context.state,['sourcePass','deviationCount','visualReview']);
  state.drc=pcb?{verified:model.drc?.verified===true,findings:model.drc?.findings?.length??null}:context.state.drc;
  if(context.state.tokenCoverage)state.coverage=pick(context.state.tokenCoverage,['checked','expected','complete']);
  const result={scope:'offline-capture-only',capturedAt:context.capturedAt,document:pick(doc,['uuid','parentProjectUuid','documentType']),
    units:pcb?'mil':'schematic coordinates',state,totals:{parts:parts.length,terminals:endpoints.length,
      nets:pcb||netlist?allNets.size:null,unknownNets:endpoints.filter(p=>p.net==null).length},
    rules:queue.map(({rule,count,priority})=>({rule,count,priority})),
    missing:{refs:[...refs].filter(k=>!allRefs.has(k)),nets:[...nets].filter(k=>!allNets.has(k)),
      rules:[...rules].filter(k=>!queue.some(q=>q.rule===k))},
    findings:page(findings,bounds)};
  result.findings.items=result.findings.items.map(({rule,index,d})=>({rule,index,evidence:briefFinding(d)}));
  if(pcb)result.board=model.board?pick(model.board,['widthMil','heightMil','bbox']):null;
  else if(context.nextBatch)result.nextBatch=pick(context.nextBatch,['priority','tokens','recipes']);
  if(scoped||!rules.size)result.parts=page(parts.filter(c=>!scoped||selectedRefs.has(c.ref)),bounds);
  if(scoped){
    result.terminals=page(selected,bounds);
    if(refs.size){
      const connected=new Set(selected.map(p=>p.net).filter(Boolean));
      result.peers=page(endpoints.filter(p=>!refs.has(p.ref)&&connected.has(p.net)),bounds);
    }
    if(pcb)result.tracks=page([...routes.values()].filter(r=>selectedNets.has(r.net)).map(r=>({
      net:r.net,segments:r.segments,layers:[...r.layers],lengthMm:Number((r.mil*.0254).toFixed(4))})),bounds);
  }
  return result;
}
