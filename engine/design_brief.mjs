// Offline navigation of a completed capture. Never issue a receipt, infer
// connectivity from proximity, or give a filtered view an acceptance verdict.
import {createHash} from 'node:crypto';
import {readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {airwireRows} from './pcb_airwires.mjs';
import {trackLength} from './pcb_arcs.mjs';

const hash=text=>createHash('sha256').update(text).digest('hex');
const marker=(dir,pcb)=>path.join(dir,pcb?'.easyeda-pcb-brief-v1.json':'.easyeda-schematic-brief-v1.json');
const guidance=pcb=>pcb?'wf check --pcb UUID':'wf lint';

export function invalidateBrief(dir,pcb){
  rmSync(marker(dir,pcb),{force:true});
}

function readEvidence(dir,pcb,expected,folder=expected?.folder===true){
  const root=realpathSync(dir);
  const hashes=folder?{folder:true}:{};
  if(folder&&!pcb)throw Error('Wrong capture type');
  function read(key,file){
    const target=realpathSync(file);
    if(!target.startsWith(root+path.sep))throw Error('Brief evidence outside artifact directory');
    const text=readFileSync(target,'utf8');
    hashes[key]=hash(text);
    if(expected&&expected[key]!==hashes[key])throw Error('Changed brief evidence: '+key);
    return text;
  }
  const context=JSON.parse(read('context',path.join(root,folder?'pcb-folder-context.json':pcb?'pcb-context.json':'workflow-context.json')));
  if(context.schema!==(pcb?'easyeda-harness-pcb-context/v1':'easyeda-harness-context/v2')||
    !Array.isArray(context.actionQueue)||!context.state||!Number.isFinite(Date.parse(context.capturedAt)))
    throw Error('Incomplete workflow context');
  const {document:doc,artifacts}=context;
  if(!doc?.uuid||!doc.parentProjectUuid||doc.documentType!==(pcb?3:1))throw Error('Incomplete brief identity');
  const source=read('source',artifacts.source);
  if(folder)read('raw',artifacts.raw);
  const geometry=read('geometry',pcb?artifacts.snapshot:artifacts.geometry);
  const netlist=(!pcb||folder)&&artifacts.netlist?read('netlist',artifacts.netlist):null;
  return {context,geometry,netlist,hashes,source};
}

// Publish only after all evidence was written. A failed capture leaves no
// usable marker. The digest set binds the files to one local observation.
export function publishBrief(dir,pcb,folder=false){
  try{
    const {hashes}=readEvidence(dir,pcb,undefined,folder);
    writeFileSync(marker(dir,pcb),JSON.stringify(hashes),{flag:'wx',mode:0o600});
  }catch(error){
    if(folder)throw error;
    console.error('Offline brief unavailable. Use the complete capture for diagnosis.');
  }
}

export function parseArgs(args){
  const filters={pins:new Set(),views:new Set(),refs:new Set(),nets:new Set(),rules:new Set(),limit:8,offset:0};
  for(let i=0;i<args.length;i+=2){
    const flag=args[i],value=args[i+1];
    if(!value?.trim()||value.startsWith('--'))throw Error('Missing value for '+flag);
    if(flag==='--ref')filters.refs.add(value);
    else if(flag==='--pin'||flag==='--pad')filters.pins.add(value);
    else if(flag==='--view'&&['nets','pads','tracks','vias','drc','airwires'].includes(value))filters.views.add(value);
    else if(flag==='--stage'&&!filters.stage)filters.stage=value;
    else if(flag==='--net')filters.nets.add(value);
    else if(flag==='--rule')filters.rules.add(value);
    else if(flag==='--pcb'&&!filters.pcb)filters.pcb=value;
    else if(flag==='--limit'||flag==='--offset'){
      const n=Number(value);
      if(!Number.isSafeInteger(n)||n<0||flag==='--limit'&&(n<1||n>50))throw Error('Expected --limit 1..50 or nonnegative --offset');
      filters[flag.slice(2)]=n;
    }else throw Error('Usage: wf brief [--pcb UUID] [--ref REF] [--net NET] [--rule ID] [--limit N] [--offset N]');
  }
  if(!filters.pcb&&[...filters.views].some(v=>!['nets','pads'].includes(v)))throw Error('PCB view requires --pcb UUID');
  if(filters.pins.size&&!filters.refs.size)throw Error('Select --ref with each pin/pad query');
  return filters;
}

export function boundCapture(dir,filters,env=process.env){
  const pcb=!!filters.pcb;
  try{
    const expected=JSON.parse(readFileSync(marker(dir,pcb),'utf8'));
    if(!expected?.context)throw Error('Missing capture binding');
    const {context,geometry,netlist,source}=readEvidence(dir,pcb,expected);
    const {uuid,parentProjectUuid}=context.document;
    if((pcb&&filters.pcb!==uuid)||(env.EASYEDA_DOCUMENT_UUID&&env.EASYEDA_DOCUMENT_UUID!==uuid)||
       (env.EASYEDA_PROJECT_UUID&&env.EASYEDA_PROJECT_UUID!==parentProjectUuid))throw Error('Brief target mismatch');
    const model=JSON.parse(geometry);
    if(pcb)assertSnapshot(context,model);
    return {context,model,source,netlist:netlist?JSON.parse(netlist):null};
  }catch(e){
    throw Error('Offline brief unavailable ('+(e.code||e.message)+'). Check target and capture with '+guidance(pcb));
  }
}

export function readBrief(dir,args,env=process.env){
  const filters=parseArgs(args);
  const {context,model,netlist}=boundCapture(dir,filters,env);
  return buildBrief(context,model,netlist,filters);
}

function assertSnapshot(context,model){
  const doc=context.document;
  if(doc.uuid!==model.document?.uuid||doc.parentProjectUuid!==model.document.parentProjectUuid||
    model.capturedAt!==context.capturedAt)throw Error('PCB snapshot does not match capture');
}

function page(items,{limit,offset}){
  return {total:items.length,offset,nextOffset:offset+limit<items.length?offset+limit:null,items:items.slice(offset,offset+limit)};
}

const pick=(item,keys)=>Object.fromEntries(keys.filter(k=>item?.[k]!=null).map(k=>[k,item[k]]));
const location=['id','x','y','rotation','layer','bbox'];
const findingKeys=['kind','errorType','errorObjType','minimum','grid','clearanceMil','requiredMil','axis','value','obj1','obj2','links','objects','id','ref','designator','refs','a','b','pin','pins','net','nets','at','bbox','peerBox','segment','gap','minGap','actual','expected','message','severity','cell','module'];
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

// Keep native violations intact. Expose unambiguous source-object links
// separately from the net claimed by the editor.
export function nativeRows(model){
  const objects=new Map();
  const add=(item,ref,net=item.net)=>{
    if(item.id)objects.set(item.id,objects.has(item.id)?null:{id:item.id,ref,net,number:item.number});
  };
  for(const c of model.components??[]){
    add(c,c.ref);
    for(const pad of c.pads??[])add(pad,c.ref);
  }
  for(const item of [...(model.routeLines??[]),...(model.viaDrills??[])])add(item);
  for(const item of model.freePads??[])add(item,undefined,item.netName);
  return (model.drc?.findings??[]).map(row=>{
    const links=[row.obj1,row.obj2].map(o=>objects.get(o?.id??o)).filter(Boolean);
    return links.length?{...row,links}:row;
  });
}

export function nativeOpens(rows){
  return rows.filter(f=>['Connection Error','No Connection'].includes(f.errorType)).map(f=>{
    const linked=new Set((f.links??[]).map(p=>p.net).filter(Boolean));
    return {net:f.net||(linked.size===1?[...linked][0]:null)};
  });
}

export function buildBrief(context,model,netlist,options={}){
  const {refs=new Set(),nets=new Set(),rules=new Set(),pins=new Set(),limit=8,offset=0}=options;
  const views=new Set(options.views);
  const bounds={limit,offset},doc=context.document,pcb=doc.documentType===3;
  if(pcb)assertSnapshot(context,model);
  const {parts,endpoints,routes}=indexGeometry(model,netlist,pcb);
  if(!pcb&&(nets.size||views.has('nets'))&&!netlist)throw Error('Authoritative netlist unavailable');
  const allRefs=new Set(parts.map(c=>c.ref));
  const allNets=new Set([...endpoints.map(p=>p.net).filter(Boolean),...routes.keys(),...(model.viaDrills??[]).map(v=>v.net).filter(Boolean)]);
  const selected=endpoints.filter(p=>(!pins.size||pins.has(String(p.number)))&&(!refs.size||refs.has(p.ref))&&(!nets.size||nets.has(p.net)));
  const selectedRefs=refs.size?refs:new Set(selected.map(p=>p.ref).filter(Boolean));
  const selectedNets=refs.size?new Set(selected.map(p=>p.net).filter(Boolean)):nets.size?nets:allNets;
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
  if(pins.size)result.missing.pins=[...refs].flatMap(ref=>[...pins].filter(number=>
    !selected.some(p=>p.ref===ref&&String(p.number)===number)).map(number=>({ref,number})));
  if(context.origin)result.origin=context.origin;
  if(context.connectivity)result.connectivity=context.connectivity;
  const violations=pcb?nativeRows(model):[],open=nativeOpens(violations);
  if(pcb)result.state.drc.open=model.drc?.verified===true&&Array.isArray(model.drc.findings)?open.length:null;
  const stage=options.stage??(!pcb?'schematic':
    context.origin?.startsWith('route-')||model.routeLines?.length||nets.size&&open.length?'routing':'placement');
  result.stage=stage;
  result.next=stageAdvice(stage,pcb);
  // Preserve ordinary scoped queries. Stage defaults replace generic lists
  // only when the caller has not already requested a particular section.
  if(!views.size&&!rules.size){
    if(stage==='routing'&&(!scoped||options.stage)){
      views.add('nets');
      if(model.drc?.verified)views.add('drc');
      if(scoped){views.add('tracks');views.add('vias');views.add('pads');}
    }
    if(stage==='verify'){
      delete result.parts;
      if(pcb&&model.drc?.verified)views.add('drc');
    }
  }
  if(views.size){
    delete result.parts;delete result.peers;delete result.tracks;
    if(!rules.size&&stage!=='verify'&&options.views?.size)delete result.findings;
    if(views.has('pads'))result.terminals=page(selected,bounds);
    else delete result.terminals;
    const inScope=x=>!scoped||selectedNets.has(x.net);
    const vias=model.viaDrills??[];
    if(views.has('tracks'))result.segments=page((model.routeLines??[]).filter(inScope),bounds);
    if(views.has('airwires')){
      const match=p=>refs.has(p.ref)&&(!pins.size||pins.has(String(p.number)));
      result.airwires=page(airwireRows(model).filter(edge=>
        (!nets.size||nets.has(edge.net))&&(!refs.size||match(edge.from)||match(edge.to))),bounds);
    }
    if(views.has('vias'))result.vias=page(vias.filter(inScope),bounds);
    if(views.has('drc')){
      if(!model.drc?.verified||!Array.isArray(model.drc.findings))throw Error('Missing native DRC');
      const rows=violations.filter(d=>!scoped||inScope(d)||
        (refs.size&&!pins.size&&!nets.size&&matchesFinding(d,refs,new Set()))||
        (selectedNets.size&&matchesFinding(d,new Set(),selectedNets)));
      result.drc=page(rows,bounds);
      result.drc.items=result.drc.items.map(briefFinding);
    }
    if(views.has('nets')){
      const counts=new Map([...allNets].map(net=>[net,{net,terminals:0,...(pcb?{vias:0,segments:routes.get(net)?.segments??0,open:0}:{})}]));
      for(const p of endpoints)if(counts.has(p.net))counts.get(p.net).terminals++;
      for(const v of vias)if(counts.has(v.net))counts.get(v.net).vias++;
      for(const f of open)if(counts.has(f.net))counts.get(f.net).open++;
      result.nets=page([...counts.values()].filter(inScope),bounds);
    }
  }
  return result;
}

export function stageAdvice(stage,pcb){
  const stages={
    schematic:'Review pins and the repair queue. Compile one transform with --delta before refreshing lint.',
    placement:'Review anchors and pad nets. Run wf batch on the cell plan before binding a live plan.',
    routing:'Inspect --view nets --view drc, then scope --view tracks --view vias by net. Resolve any pending job before editing.',
    verify:pcb?'Check the full report, fresh native DRC, saved source, connectivity and visual matrix.':'Check coverage, native DRC, saved source and the fresh visual matrix.',
  };
  if(!Object.hasOwn(stages,stage)||(stage!=='verify'&&pcb===(stage==='schematic')))throw Error('Invalid stage for this document');
  return stages[stage];
}
