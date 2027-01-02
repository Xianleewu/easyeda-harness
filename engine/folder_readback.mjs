// Folder readback never writes. Native engine trials below require a distinct,
// disposable CLI session and a single-use receipt.
import {invalidateBrief} from './design_brief.mjs';
import {publishFolder} from './folder_evidence.mjs';
import {timed,trackDocument} from './efficiency.mjs';
import {createHash} from 'node:crypto';
import {waitBudget,monitorRoute,writeStatus} from './route_monitor.mjs';
import {spawnSync} from 'node:child_process';
import {openPadIndex} from './pcb_placement_qc.mjs';
import {bindPlaneFillEnds} from './pcb_plane_tree.mjs';
import {existsSync,mkdtempSync,realpathSync,writeFileSync,readFileSync} from 'node:fs';
import path from 'node:path';
import {SNAPSHOT_CODE,assertRenderedTextCoverage} from './bridge_windows.mjs';
import {parseNetLabels,assertNetLabelCoverage,enrichNetLabels} from './source_labels.mjs';
import {buildLiveFootprintReadCode,extractFootprintEvidence} from './commercial_judge.mjs';
import {readRecords} from './source_transaction.mjs';

export function boundFolderFootprints(value,refs){
  const project=value.doc?.parentProjectUuid;
  if(!project||project!==value.netlist?.projectId||!refs.length||refs.some(ref=>!ref))
    throw Error('Missing folder project or footprint references');
  const selected=new Map();
  for(const ref of refs){
    const matches=Object.values(value.netlist.components).filter(c=>c.props?.Designator===ref);
    const id=matches[0]?.props?.Footprint;
    if(matches.length!==1||!(/^[a-f0-9]{16,32}$/i.test(id||'')))throw Error('Missing or ambiguous folder footprint: '+ref);
    selected.set(id,{footprintUuid:id,libraryUuid:project});
  }
  return [...selected.values()];
}

export function verifyFolderFootprints(requests,rows){
  if(!Array.isArray(rows)||!requests.length||rows.length!==requests.length)throw Error('Incomplete folder footprints');
  for(const {footprintUuid,libraryUuid} of requests){
    const matches=rows.filter(r=>r.footprintUuid===footprintUuid);
    if(matches.length!==1||!matches[0].verified||matches[0].resolvedLibraryUuid!==libraryUuid)
      throw Error('Unverified project footprint: '+footprintUuid);
  }
  return rows;
}

function cli(...argv) {
    const options=process.env.EASYEDA_CLI_NO_SANDBOX==='1'?['--no-sandbox']:[];
    const proc=spawnSync(process.env.EASYEDA_CLI||'lceda-pro',[...argv,...options],{
      encoding:'utf8',maxBuffer:64*1024*1024,timeout:100000,stdio:['ignore','pipe','ignore']
    });
    if(proc.error)throw proc.error;
    const data=JSON.parse(proc.stdout);
    if(proc.status!==0||!data.ok)throw Error(JSON.stringify(data.error||data).slice(0,500));
    return data;
}
export function validateBoardNetlist(doc,after,text,uuid,snapshot){
  if(!doc?.parentProjectUuid||doc.uuid!==uuid||doc.documentType!==3||
     after?.parentProjectUuid!==doc.parentProjectUuid||after?.uuid!==uuid||after?.documentType!==3)
    throw Error('Board changed during netlist read');
  // With several PCB tabs the desktop API can return one JSON string per
  // tab without document IDs. Never select a tab by order or component count.
  if(Array.isArray(text)){
    if(!snapshot?.components?.length||snapshot.document?.uuid!==uuid||
       snapshot.document.parentProjectUuid!==doc.parentProjectUuid)
      throw Error('Multiple PCB netlists require a matching measured snapshot');
    const candidates=text.map(t=>validateBoardNetlist(doc,after,t,uuid).netlist);
    const matches=candidates.filter(n=>{
      const parts=Object.values(n.components);
      const refs=new Map(parts.map(p=>[p.props?.Designator,p]));
      if(refs.size!==parts.length||parts.length!==snapshot.components.length)return false;
      return snapshot.components.every(c=>{
        const p=refs.get(c.ref);
        if(!p?.pinInfoMap||!c.footprint?.uuid||p.props.Footprint!==c.footprint.uuid||!c.pads?.length)return false;
        const pins=Object.entries(p.pinInfoMap);
        return pins.length===new Set(c.pads.map(a=>a.number)).size&&
          c.pads.every(a=>Object.hasOwn(p.pinInfoMap,a.number)&&p.pinInfoMap[a.number].net===a.net);
      });
    });
    if(matches.length!==1)throw Error('Ambiguous PCB netlists: '+matches.length+' of '+text.length+' match footprints and pad nets');
    return {doc,netlist:matches[0],matchedBy:'footprints-and-pad-nets',candidateCount:text.length};
  }
  const netlist=JSON.parse(text);
  if(!netlist?.components||Array.isArray(netlist.components)||typeof netlist.components!=='object'||
     !Object.keys(netlist.components).length)throw Error('Missing PCB components');
  if(netlist.projectId&&netlist.projectId!==doc.parentProjectUuid)throw Error('PCB netlist project mismatch');
  return {doc,netlist};
}

export async function readFolderPcb(session,uuid,outDir,options={}){
  const {netlistOnly,gerberOnly,ratlinesOnly}=options;
  if(!session||!/^[0-9a-f]{16,32}$/i.test(uuid))throw Error('Expected session and PCB UUID');
  const full=!netlistOnly&&!gerberOnly&&!ratlinesOnly;
  if(full){
    invalidateBrief(outDir,true);
    writeFileSync(path.join(outDir,'.folder-capture'),'managed',{mode:0o600});
  }
  const read=async (code,stage='open')=>timed('folder'+stage.split('-')[0],()=>cli('invoke','--session',session,'--code',code).value);
  const {document,initialSource}=await read(`
    const uuid=${JSON.stringify(uuid)};
    const active=()=>eda.dmt_SelectControl.getCurrentDocumentInfo();
    if((await active())?.uuid!==uuid){
      ${options.project?'throw Error("Sandbox PCB no longer active");':'await eda.dmt_EditorControl.openDocument(uuid);'}
    }
    for(let i=0;i<60;i++){
      const doc=await active();
      if(doc?.documentType===3&&doc.uuid===uuid){
        const source=await eda.sys_FileManager.getDocumentSource();
        if(source?.split('\\n')[0].includes(uuid)){
          const after=await active();
          if(!doc.parentProjectUuid||after?.uuid!==uuid||after.documentType!==3||after.parentProjectUuid!==doc.parentProjectUuid||after.tabId!==doc.tabId)throw Error('PCB changed during open');
          return {document:doc,initialSource:${full?'source':'null'}};
        }
      }
      await new Promise(r=>setTimeout(r,250));
    }
    throw Error('PCB source not ready');
  `);
  if((options.project&&document.parentProjectUuid!==options.project)||
     (process.env.EASYEDA_PROJECT_UUID&&document.parentProjectUuid!==process.env.EASYEDA_PROJECT_UUID)||
     (process.env.EASYEDA_DOCUMENT_UUID&&uuid!==process.env.EASYEDA_DOCUMENT_UUID))throw Error('Folder target mismatch');
  trackDocument(document);
  if(gerberOnly){
    const {exportFolderGerber}=await import('./pcb_route_export.mjs');
    return exportFolderGerber({document,read,outDir,session});
  }
  if(ratlinesOnly){
    const {captureRatlines}=await import('./pcb_ratline_readback.mjs');
    const items=await captureRatlines(document,read);
    const target=path.join(outDir,'pcb-ratlines.json');
    writeFileSync(target,JSON.stringify({document,items}),{mode:0o600,flag:'wx'});
    return {target,ratlines:items.length};
  }
  if(netlistOnly){
    const {after,text}=await read(`const text=await eda.pcb_Net.getNetlist('JLCEDA');
      return {text,after:await eda.dmt_SelectControl.getCurrentDocumentInfo()};`);
    const result=validateBoardNetlist(document,after,text,uuid);
    const target=path.join(outDir,'pcb-netlist.json');
    writeFileSync(target,JSON.stringify(result),{mode:0o600,flag:'wx'});
    return {target,components:Object.keys(result.netlist.components).length};
  }
  const {readPcbBatches,buildPcbSnapshot}=await import('./pcb_live_snapshot.mjs');
  const {netlists,...data}=await readPcbBatches(document,read,64,{initialSource,includeNetlist:options.bundle});
  const snapshot=buildPcbSnapshot(data,{allowUnoutlined:true});
  snapshot.sourceArtifact=path.join(outDir,'pcb-snapshot.source.txt');
  writeFileSync(snapshot.sourceArtifact,data.source);
  writeFileSync(path.join(outDir,'pcb-snapshot.json'),JSON.stringify(snapshot));
  const exported=options.bundle?validateBoardNetlist(document,document,netlists,uuid,snapshot):undefined;
  if(exported)data.netlistHash=digest(JSON.stringify(exported));
  writeFileSync(path.join(outDir,'pcb-readback.json'),JSON.stringify(data),{mode:0o600});
  let fabrication;
  if(options.gerber){
    const {exportFolderGerber}=await import('./pcb_route_export.mjs');
    fabrication=await exportFolderGerber({document,read:(code)=>read(code,'gerber'),outDir,session,capturedSource:data.source});
  }
  const summary=publishFolder(outDir,snapshot,{policy:options.policy,exported,origin:options.origin});
  return {document,components:snapshot.components.length,drc:snapshot.drc.findings.length,ratlines:snapshot.ratlines?.length??null,fabrication,...summary};
}

export function folderCommand(cmd,args,outDir) {
  if(cmd==='open-folder'){
    const file=realpathSync(args[0]);
    if(!file.endsWith('.eprj3')||JSON.parse(readFileSync(file,'utf8')).format!=='folder')
      throw Error('Expected a local folder project manifest');
    return cli('open','--path',file,args.includes('--visible')?'--no-headless':'--headless',
      ...(args.includes('--half-offline')?['--mode','half_offline']:[]));
  }
  const [session,uuid]=args;
  if(cmd!=='folder-readback'||!session||!/^[0-9a-f]{16,32}$/i.test(uuid))throw Error('Expected an editor session and a page UUID');
  if(args.includes('--labels')&&!args.includes('--geometry'))throw Error('Label capture requires geometry');
  const manifestIndex=args.indexOf('--packages');
  const packages=manifestIndex<0?undefined:JSON.parse(readFileSync(args[manifestIndex+1],'utf8'));
  const source=`
    const target=${JSON.stringify(uuid)};
    const current=()=>eda.dmt_SelectControl.getCurrentDocumentInfo();
    for(let i=0;i<5&&(await current())?.uuid!==target;i++){
      await eda.dmt_EditorControl.openDocument(target);
      for(let j=0;j<15&&(await current())?.uuid!==target;j++)await new Promise(r=>setTimeout(r,200));
    }
    const doc=await current();
    if(doc?.uuid!==target)throw Error("Page identity mismatch");
    let file,reason='';
    for(let i=0;i<6&&!file;i++){
      if((await current())?.uuid!==target)throw Error('Page changed during netlist read');
      try{file=await eda.sch_ManufactureData.getNetlistFile();}
      catch(e){reason=String(e);}
      if(!file)await new Promise(r=>setTimeout(r,500));
    }
    if(!file)throw Error("Netlist unavailable: "+reason);
    const netlist=JSON.parse(await file.text());
    const drc=await eda.sch_Drc.check(true,true,true);
    if((await current())?.uuid!==target||!netlist.components||!Array.isArray(drc))throw Error("Invalid readback");
    let pdf;
    if(${args.includes('--pdf')} && drc.length===0){
      const f=await eda.sch_ManufactureData.getExportDocumentFile('schematic','PDF',undefined,'Current Schematic');
      if(!f)throw Error('PDF export unavailable');
      const bytes=new Uint8Array(await f.arrayBuffer());
      let str='';
      for(let i=0;i<bytes.length;i+=32768)str+=String.fromCharCode(...bytes.subarray(i,i+32768));
      pdf=btoa(str);
    }
    ${args.includes('--geometry')?`
    const geometry=await (async()=>{${SNAPSHOT_CODE}})();
    const pageSource=await eda.sys_FileManager.getDocumentSource();
    if((await current())?.uuid!==target||JSON.parse(pageSource.split(String.fromCharCode(10))[0].split('||')[1].split('|')[0]).uuid!==target)
      throw Error('Page changed during geometry read');
    if(${args.includes('--labels')}){
      const rows=[];
      for(const line of pageSource.split(String.fromCharCode(10))){
        const i=line.indexOf('||');
        if(i<0)continue;
        const head=JSON.parse(line.slice(0,i));
        if(head.type!=='ATTR')continue;
        const a=JSON.parse(line.slice(i+2).replace(/\\|$/,''));
        if(a.key!=='NET'||!a.valueVisible||!a.value)continue;
        const b=await eda.sch_Primitive.getPrimitivesBBox([head.id]);
        if(!b)throw Error('Unmeasured label: '+head.id);
        rows.push({id:head.id,bbox:{minX:b.minX??b.x,minY:b.minY??b.y,maxX:b.maxX??(b.x+b.width),maxY:b.maxY??(b.y+b.height)}});
      }
      const after=await eda.sys_FileManager.getDocumentSource();
      const body=s=>s.slice(s.indexOf(String.fromCharCode(10))+1);
      if((await current())?.uuid!==target||body(after)!==body(pageSource))throw Error('Page drift during label capture');
      geometry.labelRows=rows;
    }
    return {doc,netlist,drc,pdf,geometry,pageSource};`:'return {doc,netlist,drc,pdf};'}
  `;
  const data=readAfterPageOpen(()=>cli('invoke','--session',session,'--code',source));
  const target=path.join(outDir,'native-'+uuid+'.json');
  assertNativeReadback(data.value,uuid);
  if(args.includes('--geometry'))assertRenderedTextCoverage(data.value.geometry);
  if(args.includes('--labels')){
    const rows=data.value.geometry.labelRows;
    const labels=parseNetLabels(data.value.pageSource).map(({sourceAttrId:id,wireId,net,x,y,align,rotation,style})=>
      ({id,wireId,net,x,y,align,rotation,style,bbox:rows.find(r=>r.id===id)?.bbox}));
    if(labels.length!==rows.length)throw Error('Detached label count mismatch');
    delete data.value.geometry.labelRows;
    data.value.geometry._netLabelGeometry=labels;
    data.value.geometry._requireRenderedLabels=true;
    assertNetLabelCoverage(enrichNetLabels(data.value.geometry,data.value.pageSource),data.value.pageSource);
  }
  if(manifestIndex>=0)assertNativePackages(data.value.netlist.components,packages);
  if(args.includes('--footprints')){
    const refs=(args[args.indexOf('--footprints')+1]||'').split(',');
    const requests=boundFolderFootprints(data.value,refs);
    const query=buildLiveFootprintReadCode(requests);
    const code=`const same=async()=>{const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
      if(d?.uuid!==${JSON.stringify(uuid)}||d.parentProjectUuid!==${JSON.stringify(data.value.doc.parentProjectUuid)})
        throw Error('Folder document changed during footprint capture')};
      await same();const rows=await (async()=>{${query}})();await same();return rows;`;
    const raw=cli('invoke','--session',session,'--code',code).value;
    data.value.footprintEvidence=verifyFolderFootprints(requests,extractFootprintEvidence(requests,raw,outDir));
  }
  if(data.value.pdf){
    const bytes=Buffer.from(data.value.pdf,'base64');
    if(bytes.subarray(0,5).toString()!=='%PDF-')throw Error('Invalid PDF signature');
    writeFileSync(path.join(outDir,'schematic.pdf'),bytes,{mode:0o600,flag:'wx'});
    delete data.value.pdf;
  }
  writeFileSync(target,JSON.stringify(data),{mode:0o600,flag:'wx'});
  return {target,components:Object.keys(data.value.netlist.components).length,drcGroups:data.value.drc.length};
}

// Some cold CLI windows finish loading the netlist only after the navigation
// invocation returns. Use a new read-only invocation with the same page guards.
export function readAfterPageOpen(read){
  try{return read();}
  catch(error){
    if(!String(error.message).includes("Netlist unavailable: Error: TypeError: Cannot read properties of undefined (reading 'text')"))throw error;
    return read();
  }
}

export function assertNativeReadback(result,uuid){
  if(!uuid||result?.doc?.uuid!==uuid)throw Error('Native page identity mismatch');
  const parts=result.netlist?.components;
  if(!parts||Array.isArray(parts)||typeof parts!=='object'||!Object.keys(parts).length)
    throw Error('Missing native component map');
  if(!Array.isArray(result.drc))throw Error('Missing native DRC evidence');
  // A failed library import can leave the designator visible while the
  // native netlist silently drops that component. Do not accept a nonempty
  // netlist as proof that these fatal symbol failures were resolved.
  const fatal=new Set(result.drc.filter(r=>r?.type==='fatalError')
    .flatMap(r=>r.primitives||[]).filter(p=>p.sheet===uuid).map(p=>p.primitiveId));
  const refs=new Set(Object.values(parts).map(p=>p?.props?.Designator));
  for(const c of result.geometry?.components||[]){
    if(c.designator&&fatal.has(c.id)&&!c.pins?.length&&!refs.has(c.designator))
      throw Error(`Unresolved symbol ${c.designator} (${c.id}) at ${c.x},${c.y} has no pins or netlist entry. Check library META and PART records.`);
  }
}

// A catalog name alone cannot distinguish footprint variants. Check every
// requested reference against the resolved editor netlist before exporting.
export function assertNativePackages(components,expected){
  if(!expected||typeof expected!=='object'||Array.isArray(expected)||!Object.keys(expected).length)
    throw Error('Missing package expectations');
  const refs=new Map(),issues=[];
  for(const item of Object.values(components)){
    const ref=item?.props?.Designator;
    if(!ref||refs.has(ref))throw Error('Missing or duplicate designator: '+ref);
    refs.set(ref,item.props);
  }
  for(const [ref,spec] of Object.entries(expected)){
    const props=refs.get(ref);
    if(!props){issues.push(ref+' missing');continue;}
    for(const key of ['Supplier Part','Footprint','FootprintName']){
      if(typeof spec?.[key]!=='string'||!spec[key].trim()||props[key]!==spec[key])
        issues.push(ref+' '+key+' expected '+String(spec?.[key])+' got '+String(props[key]));
    }
  }
  if(issues.length)throw Error('Native package mismatch: '+issues.join(', '));
}

// Native engine experiments are confined to a disposable headless folder.
// Never save or import the result here. A job may only run once per receipt.
export function requireRouteSession(info,session,manifest) {
  if(!info||info.sessionId!==session||!info.headless||info.status!=='alive'||info.mode!=='HALF_OFFLINE'||
     info.origin!=='cli'||!manifest||info.path!==manifest||!/^RouteSandbox-[\w-]+$/.test(path.basename(path.dirname(manifest))))
    throw Error('Expected an isolated RouteSandbox-* CLI folder session');
}

// Preserve pair attribution even when the last few log lines only describe
// worker completion. A bare ".pin" identifies no component.
export function nativePairFailures(log) {
  const failures=[];
  for(const [index,entry] of (Array.isArray(log?.logs)?log.logs:[]).entries()){
    const m=/\bPAIR FAIL\s+(\S+)\s+(\S+)\s+>\s+(\S+)\s+same part(?:\s|$)/.exec(entry?.message);
    if(!m)continue;
    const [,pair,from,to]=m;
    const missingRefs=[from,to].flatMap((side,i)=>side.split('/').flatMap((pin,j)=>
      pin.startsWith('.')?[{side:i?'to':'from',index:j,pin:pin.slice(1)}]:[]));
    failures.push({index,pair,from,to,missingRefs,
      kind:missingRefs.length?'missing-native-pair-reference':'native-same-component'});
  }
  return failures;
}

// The grid pitch is a request. The editor may coarsen it for the node
// budget. Attribute a bare pin only when the measured net and ball are unique.
export function nativeGridEvidence(log,requested,snapshot){
  const grids=[],sealed=[];
  for(const {message} of Array.isArray(log?.logs)?log.logs:[]){
    const grid=/\bgrid (\d+) x (\d+) pitch ([\d.]+) routing layers\b/.exec(message);
    if(grid&&+grid[1]>0&&+grid[2]>0&&+grid[3]>0){
      const [,cols,rows,pitch]=grid;
      grids.push({cols:+cols,rows:+rows,pitchMil:+pitch});
    }
    if(!message?.includes('sealed precheck:'))continue;
    for(const [,ref,number,net] of message.matchAll(/(?:^|\s)([^\s.]*)\.([^\s(]+)\(([^()]+)\)/g)){
      const hits=(snapshot?.components??[]).flatMap(c=>ref&&c.ref!==ref?[]:
        c.pads.filter(p=>p.net===net&&String(p.number)===number)
          .map(p=>({ref:c.ref,id:p.id,x:p.x,y:p.y,layer:p.layer})));
      sealed.push({number,net,match:hits.length===1?hits[0]:null,candidates:hits.length});
    }
  }
  const pitch=requested?.pitch;
  const mismatch=Number.isFinite(pitch)&&grids.length>0?
    grids.some(g=>Math.abs(g.pitchMil-pitch)>.000051):null;
  return {requested:requested??null,grids,mismatch,sealed};
}

// The polling process can exit while the native worker keeps running.
// Explain blank component names without repairing the native log or counting
// a failed pair as routed. Only point-to-point pairs can identify both ends.
export function pairEndpointEvidence(failures,snapshot,source,before) {
  const stable=text=>readRecords(text).map(({head,atom,raw})=>{
    if(head.type!=='DOCHEAD')return raw;
    const {client,updateTime,version,...identity}=atom;
    return JSON.stringify({head,identity});
  }).join('\n');
  if(stable(source)!==stable(before))throw Error('Changed sandbox source for pair evidence');
  const pairs=new Map();
  for(const {head,atom} of readRecords(source)){
    if(head.type!=='NET'||!atom?.differentialName)continue;
    const [type,net]=JSON.parse(head.id);
    if(type!=='NET'||!net||typeof atom.isPositiveNet!=='boolean')continue;
    const key=atom.differentialName;
    if(!pairs.has(key))pairs.set(key,[]);
    pairs.get(key).push({net,positive:atom.isPositiveNet});
  }
  return failures.map(({index,pair,from,to})=>{
    const legs=pairs.get(pair)??[];
    const result={index,pair,status:'unresolved'};
    if(legs.length!==2||legs[0].positive===legs[1].positive||legs[0].net===legs[1].net)return result;
    const nets=[true,false].map(sign=>legs.find(l=>l.positive===sign).net);
    const endpoints=nets.map(net=>snapshot.components.flatMap(c=>c.pads.filter(p=>p.net===net)
      .map(p=>({component:c.id,ref:c.ref,pad:p.id,number:p.number,net,x:p.x,y:p.y}))));
    if(endpoints.some(side=>side.length!==2)||snapshot.freePads?.some(p=>nets.includes(p.net)))return result;
    const matches=[];
    for(const positive of endpoints[0])for(const negative of endpoints[1]){
      const first=[positive,negative];
      const second=endpoints.map((pads,i)=>pads.find(p=>p!==first[i]));
      const sides=[first,second];
      if(!sides.every(([p,n])=>p.component&&p.component===n.component&&p.ref&&p.ref===n.ref))continue;
      if(first[0].component===second[0].component||first[0].ref===second[0].ref)continue;
      if([from,to].every((text,i)=>{
        const tokens=text.split('/');
        return tokens.length===2&&sides[i].every(({ref,number},j)=>
          tokens[j]==='.'+number||tokens[j]===ref+'.'+number);
      }))matches.push({from:first,to:second});
    }
    return matches.length===1?{index,pair,status:'distinct-components',...matches[0]}:result;
  });
}

// A log's last progress event is not proof that the job completed.
export function routeJobEvidence(jobId,status,log) {
  if(typeof jobId!=='string'||!jobId||status?.jobId!==jobId||!status.state)
    throw Error('Native job identity or status lost');
  const tail=log?.logs?.slice(-3)??[];
  return {jobId,state:status.state,progress:status.progress,logProgress:log?.progress,
    canReadResult:status.state==='completed'&&status.partial!==true,tail,
    pairFailures:nativePairFailures(log)};
}
export function inspectRouteSandbox(outDir,requestedSession,expectedJob) {
  const folder=path.join(outDir,'routing-experiment');
  const {jobId}=JSON.parse(readFileSync(path.join(folder,'job.json'),'utf8'));
  const {session,manifest,document}=JSON.parse(readFileSync(path.join(outDir,'pcb-context.json'),'utf8'));
  if(typeof jobId!=='string'||!jobId||(expectedJob&&expectedJob!==jobId))throw Error('Sandbox job mismatch');
  checkSandboxTarget(document);
  if(!requestedSession||session!==requestedSession)throw Error('Sandbox session mismatch');
  requireRouteSession(cli('session','list').value.find(s=>s.sessionId===session),session,manifest);
  const result=cli('invoke','--session',session,'--code',
    'const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();if(d?.uuid!=='+JSON.stringify(document.uuid)+
    '||d?.parentProjectUuid!=='+JSON.stringify(document.parentProjectUuid)+'||d?.documentType!==3)throw Error("Wrong PCB");'+
    'const id='+JSON.stringify(jobId)+';return {log:await eda.pcb_Document.getAutoJobLog(id),status:await eda.pcb_Document.getAutoJobStatus(id)};').value;
  const report=routeJobEvidence(jobId,result.status,result.log);
  writeStatus(folder,'native-log.json',result.log??{});
  writeStatus(folder,'observed-status.json',result.status);
  writeStatus(folder,'pair-failures.json',report.pairFailures);
  if(report.pairFailures.length){
    const snapshot=JSON.parse(readFileSync(path.join(outDir,'pcb-snapshot.json'),'utf8'));
    const before=readFileSync(path.join(folder,'before.txt'),'utf8');
    if(snapshot.document.uuid!==document.uuid||snapshot.document.parentProjectUuid!==document.parentProjectUuid)
      throw Error('Pair evidence requires the original sandbox snapshot');
    report.pairEndpoints=pairEndpointEvidence(report.pairFailures,snapshot,
      readFileSync(path.join(outDir,'pcb-snapshot.source.txt'),'utf8'),before);
    writeFileSync(path.join(folder,'pair-endpoints.json'),JSON.stringify(report.pairEndpoints));
  }
  const request=path.join(folder,'grid-request.json');
  if(existsSync(request)){
    const {grid,id}=JSON.parse(readFileSync(request,'utf8'));
    if(id!==jobId)throw Error('Grid evidence belongs to a different job');
    const snapshot=JSON.parse(readFileSync(path.join(outDir,'pcb-snapshot.json'),'utf8'));
    report.grid=nativeGridEvidence(result.log,grid,snapshot);
    writeFileSync(path.join(folder,'grid-evidence.json'),JSON.stringify(report.grid));
  }
  return report;
}

export function onlyPourConflicts(report,snapshot){
  const issues=snapshot.drc?.findings?.filter(x=>x.errorType!=='Connection Error');
  return snapshot.drc?.verified===true&&issues?.length>0&&
    report.results.every(r=>r.pass||r.id==='PCB-NATIVE-DRC')&&
    issues.every(r=>r.errorType==='Clearance Error'&&[r.obj1,r.obj2].some(o=>o?.typeName==='Copper Region(Filled)'));
}

// In the editor job API only ULTRA_FAST consumes engineConfig. Conversely
// ULTRA_FAST ignores the outer RoutingNets whitelist, layers and ignoreNets.
export function validateRoutingScope(options,snapshot){
  const config=options?.engineConfig;
  if(options?.optimization!==2){
    if(config!==undefined)throw Error('Native router ignores engineConfig without optimization: 2');
    return;
  }
  if(options.layers||options.ignoreNets)
    throw Error('Use engineConfig.layers and engineConfig.skipNets with optimization: 2');
  if(options.RoutingNets===undefined)return;
  const wanted=options.RoutingNets;
  if(!Array.isArray(wanted)||!wanted.length||!Array.isArray(config?.skipNets))
    throw Error('Scoped fast routing requires a net list and explicit skipNets');
  const allowed=new Set(wanted),skipped=new Set(config.skipNets);
  const endpoints=new Map();
  for(const c of snapshot.components)for(const p of c.pads||[]){
    if(p.net&&!endpoints.has(p.net))endpoints.set(p.net,[c.ref,p.number,p.x,p.y]);
  }
  for(const [net,at] of endpoints)if(allowed.has(net)===skipped.has(net))
    throw Error('Routing scope mismatch at '+JSON.stringify({net,at}));
  for(const net of wanted)if(!endpoints.has(net))throw Error('Unmeasured routing net '+net);
  for(const pair of config.extraPairs||[])if(!allowed.has(pair.p)||!allowed.has(pair.n))
    throw Error('Pair outside routing scope '+pair.name);
}

// An explicitly authorized diagnostic on a disposable, headless project only.
// No existing placement or manufacturing findings are removed from the report.
export function canTrialFrozenBoard(plan,report,snapshot){
  const {options,policy}=plan;
  const nets=options?.RoutingNets,rows=snapshot.drc?.findings;
  const locked=policy?.preservedPositions,parts=snapshot.components;
  if(plan.action!=='isolated-local-repair'||plan.deferPlacementForTrial!==true||
     !parts?.length||!locked||Object.keys(locked).length!==parts.length||
     parts.some(p=>!Object.hasOwn(locked,p.ref))||
     !report.results.some(r=>r.id==='PCB-PRESERVED-PLACEMENT'&&r.pass)||
     snapshot.drc?.verified!==true||!Array.isArray(rows)||!Array.isArray(nets)||!nets.length||
     plan.rebuildAfter!==true||options.existingPrimitiveMode!=='keep'||options.engineConfig?.keepExisting!==true)
    return false;
  const {openNet}=openPadIndex(snapshot);
  const open=new Set(rows.map(r=>r.errorType==='Connection Error'?r.net:openNet(r)));
  if(nets.some(n=>typeof n!=='string'||!n.trim()||!open.has(n)))return false;
  return rows.every(f=>f.errorType==='Connection Error'||openNet(f)||(f.errorType==='Differential Pair Error'&&
    f.explanation?.param?.type==='DifferentPairLengthError'&&Array.isArray(f.objs)&&f.objs.length===2&&
    f.objs.every(n=>!nets.includes(n))))&&report.results.every(r=>r.pass||r.id==='PCB-NATIVE-DRC'||
    (r.id==='PCB-PLACEMENT'&&r.deviations.every(d=>['off-grid-origin','component-clearance'].includes(d.kind))));
}

// Native per-object findings in a newly opened scratch project can name
// an unfilled reference plane's stitches. Bind every such ID to its source
// object and compare the multisets again after the isolated refill.
export function repourOpenKeys(snapshot,reference,cache){
  const {openNet,nets}=openPadIndex(snapshot);
  const keys=[];
  for(const f of snapshot.drc.findings){
    if(cache&&reference&&f.errorType==='Safe Spacing'&&f.obj1Type==='Copper Region(Filled)'&&
       cache.ids.includes(f.obj1)&&f.layerIds?.includes(cache.layer)&&
       ['Via','Hole'].includes(f.obj2Type)&&snapshot.viaDrills?.some(v=>
         v.id===f.obj2&&v.net&&v.net!==reference&&Math.hypot(v.x-f.position?.x,v.y-f.position?.y)<=v.outer/2+.001)){
      keys.push(JSON.stringify(['stale-fill',f.obj1,f.obj2,f.obj2Type]));continue;
    }
    if(f.errorType==='Connection Error'&&typeof f.net==='string'&&f.net.trim()){
      keys.push(JSON.stringify(['net',f.net]));continue;
    }
    if(!reference||f.errorType!=='No Connection'||f.ruleName!=='Common'||!f.obj1||f.obj2)return null;
    let net=openNet(f);
    if(!net){
      const list=f.obj1Type==='Via'?snapshot.viaDrills:f.obj1Type==='Fill Region'?snapshot.fills:null;
      const hits=list?.filter(o=>o.id===f.obj1);
      if(hits?.length!==1||!(nets.get(reference)?.size>1))return null;
      net=f.obj1Type==='Via'?hits[0].net:hits[0].netName;
      if(net!==reference||(f.net&&f.net!==net))return null;
    }
    keys.push(JSON.stringify([f.obj1Type,f.obj1,net]));
  }
  return keys;
}

// A repour trial cannot invoke the router or accept a board for manufacture.
// Require complete placement locks and open connections as the only native issue.
export function frozenRepourTrial(plan,report,snapshot,cache){
  const parts=snapshot.components,locked=plan.policy?.preservedPositions;
  const rows=snapshot.drc?.findings;
  return plan.action==='rebuild-copper'&&plan.deferPlacementForTrial===true&&
    !plan.options&&!!parts?.length&&!!locked&&Object.keys(locked).length===parts.length&&
    parts.every(p=>Object.hasOwn(locked,p.ref))&&
    report.results.some(r=>r.id==='PCB-PRESERVED-PLACEMENT'&&r.pass)&&
    report.results.every(r=>r.pass||(plan.refillReference&&r.id==='PCB-NATIVE-DRC'&&
      r.deviations.every(d=>d.errorType==='No Connection'||cache&&d.errorType==='Safe Spacing'))||(r.id==='PCB-PLACEMENT'&&r.deviations.every(d=>
      ['off-grid-origin','component-clearance'].includes(d.kind))))&&
    snapshot.drc?.verified===true&&Array.isArray(rows)&&
    repourOpenKeys(snapshot,plan.refillReference,cache)!==null;
}

// Inspect native property differences in a disposable project. Never save or
// promote the result of this diagnostic, even if its DRC becomes clean.
export function importDiagnosticTarget(profile,snapshot,page){
  const doc=snapshot.document,pcb=profile.pcbs?.[doc.uuid];
  const sch=profile.schematics?.[profile.sheets?.[page?.doc?.uuid]?.schematic];
  const {openNet}=openPadIndex(snapshot);
  const conflicts=snapshot.drc?.findings?.filter(f=>!openNet(f)&&f.errorType!=='Connection Error');
  if(!pcb?.board||pcb.uuid!==doc.uuid||!sch?.uuid||sch.board!==pcb.board||
     !doc.parentProjectUuid||page?.doc?.parentProjectUuid!==doc.parentProjectUuid||
     page?.netlist?.projectId!==doc.parentProjectUuid||page.drc?.length!==0||
     snapshot.drc?.verified!==true||conflicts?.length!==1||conflicts[0].errorType!=='Netlist Error'||
     conflicts[0].ruleName!=='Import Changes'||conflicts[0].obj1Type!=='Schematic Netlist'||
     conflicts[0].obj2Type!=='PCB Netlist')throw Error('Unbound native import diagnostic');
  return sch.uuid;
}

function checkSandboxTarget(doc){
  if((process.env.EASYEDA_DOCUMENT_UUID&&process.env.EASYEDA_DOCUMENT_UUID!==doc.uuid)||
    (process.env.EASYEDA_PROJECT_UUID&&process.env.EASYEDA_PROJECT_UUID!==doc.parentProjectUuid))
    throw Error('Sandbox target mismatch');
  trackDocument(doc);
}
const sandboxGuard=doc=>'const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();if(d?.uuid!=='+JSON.stringify(doc.uuid)+'||d?.parentProjectUuid!=='+JSON.stringify(doc.parentProjectUuid)+'||d?.documentType!==3)throw Error("Wrong PCB");';

export async function nativeRouteSandbox({cmd,args,repo,outDir}){
  const budget=waitBudget(args);
  const {createPcbReceipt,verifyPcbReceipt}=await import('./pcb_layout_transaction.mjs');
  const {judgePcbPlacement}=await import('./pcb_placement_qc.mjs');
  const {canonicalPcbSource}=await import('./pcb_layout_compile.mjs');
  const {mkdirSync}=await import('node:fs');
  const arg=k=>args.includes(k)?args[args.indexOf(k)+1]:'';
  const session=arg('--route-sandbox'),documentUuid=arg('--pcb');
  const file=name=>path.join(outDir,name),load=f=>readFileSync(f,'utf8');
  const planPath=realpathSync(cmd==='check'?arg('--plan'):args[0]),planText=load(planPath),plan=JSON.parse(planText);
  const active=cli('session','list').value.find(s=>s.sessionId===session);
  requireRouteSession(active,session,realpathSync(plan.manifest));
  const snapshotText=load(file('pcb-snapshot.json')),snapshot=JSON.parse(snapshotText);
  const doc=snapshot.document;
  if(doc.uuid!==documentUuid||doc.documentType!==3||!doc.parentProjectUuid)throw Error('Sandbox document mismatch');
  checkSandboxTarget(doc);
  const invoke=code=>cli('invoke','--session',session,'--code',code).value;
  const guard=sandboxGuard(doc);
  const source=invoke(guard+'return await eda.sys_FileManager.getDocumentSource();');
  if(canonicalPcbSource(source)!==canonicalPcbSource(load(snapshot.sourceArtifact)))throw Error('Sandbox changed after measurement');
  const report=judgePcbPlacement(snapshot,{...plan.policy,stage:'placement'});
  const repour=plan.action==='rebuild-copper';
  const frozen=canTrialFrozenBoard(plan,report,snapshot);
  let cache;
  if(repour&&plan.refillReference&&snapshot.drc.planeTree?.net===plan.refillReference){
    const rows=readRecords(source);
    const plane=rows.find(r=>r.head.type==='POUR'&&r.atom.netName===plan.refillReference);
    const cached=plane&&rows.find(r=>r.head.type==='POURED'&&r.head.id===JSON.stringify(['POURED',plane.head.id]));
    if(cached)cache={layer:plane.atom.layerId,ids:cached.atom.pourFill.filter(f=>f.fill&&f.id).map(f=>f.id)};
  }
  const trial=frozenRepourTrial(plan,report,snapshot,cache)&&snapshot.drc.findings.length>0;
  const ready=plan.action==='isolated-local-repair'?frozen:report.deterministicPass||trial||(repour&&onlyPourConflicts(report,snapshot));
  const context=file('pcb-context.json'),receipt=file('pcb-preflight-receipt.json');
  let diagnostic;
  if(plan.action==='diagnose-import'){
    if(!/^[a-f0-9]{16}$/.test(plan.page)||plan.options)throw Error('Expected one measured page');
    const page=JSON.parse(load(file('native-'+plan.page+'.json'))).value;
    const pn=JSON.parse(load(file('pcb-netlist.json')));
    if(page.doc.uuid!==plan.page||pn.doc.uuid!==doc.uuid||pn.doc.parentProjectUuid!==doc.parentProjectUuid)
      throw Error('Unbound native netlists');
    diagnostic=importDiagnosticTarget(JSON.parse(load(active.path)).profile,snapshot,page);
    const {checkAssemblyPair}=await import('./review_board.mjs');
    checkAssemblyPair(page.netlist.components,pn.netlist.components,snapshot);
  }
  if(!repour&&!diagnostic)validateRoutingScope(plan.options,snapshot);
  if(cmd==='check'){
    const contextText=JSON.stringify({document:doc,session,manifest:active.path,report,actionQueue:report.results.filter(r=>!r.pass)});
    writeFileSync(context,contextText);
    publishFolder(outDir,snapshot,{report,origin:'route-sandbox'});
    if(!ready&&!diagnostic)throw Error('Placement checks failed, see pcb-context.json');
    writeFileSync(receipt,JSON.stringify(createPcbReceipt({repo,source,contextText,planText,planPath,snapshotText,documentUuid})));
    return {session,documentUuid,deviation:report.deviationCount,unrouted:snapshot.drc.findings.length};
  }
  const contextText=load(context);
  if((!ready&&!diagnostic)||cmd!=='api'||JSON.parse(contextText).session!==session)throw Error('Missing placement preflight');
  const verdict=verifyPcbReceipt(JSON.parse(load(receipt)),{repo,source,contextText,planText,snapshotText,documentUuid});
  if(!verdict.pass)throw Error(verdict.problems.join(', '));
  const resultDir=file('routing-experiment');
  mkdirSync(resultDir,{mode:0o700});
  writeFileSync(path.join(resultDir,'before.txt'),source);
  writeFileSync(receipt,JSON.stringify({invalidated:'native scratch job started'}));
  if(diagnostic){
    const imported=invoke(guard+'return await eda.pcb_Document.importChanges('+JSON.stringify(diagnostic)+',true);');
    if(imported!==true)throw Error('Native import declined in sandbox');
    const after=await readFolderPcb(session,doc.uuid,resultDir,{origin:'route-result',project:doc.parentProjectUuid,policy:plan.policy});
    return {...after,diagnostic:true,saved:false,manufacturingAccepted:false};
  }
  if(repour){
    invoke(guard+'const a=await eda.pcb_PrimitivePour.rebuildAllCopperRegions();return a.length;');
    const after=await readFolderPcb(session,doc.uuid,resultDir,{origin:'route-result',project:doc.parentProjectUuid,policy:plan.policy});
    const updated=JSON.parse(load(path.join(resultDir,'pcb-snapshot.json')));
    const post=judgePcbPlacement(updated,{...plan.policy,stage:'placement'});
    if(trial){
      const fixed=s=>canonicalPcbSource(s.split('\n').filter(l=>!l.startsWith('{"type":"POURED"')).join('\n'));
      if(fixed(source)!==fixed(load(updated.sourceArtifact))||!frozenRepourTrial(plan,post,updated))
        throw Error('Repour changed authored geometry or introduced a non-connection failure');
      const remaining=repourOpenKeys(snapshot,plan.refillReference,cache);
      const findings=cache?bindPlaneFillEnds(snapshot,source,updated,load(updated.sourceArtifact)):updated.drc.findings;
      for(const key of repourOpenKeys({...updated,drc:{...updated.drc,findings}},plan.refillReference)){
        const i=remaining.indexOf(key);
        if(i<0)throw Error('New connection finding on '+key);
        remaining.splice(i,1);
      }
    }
    if((!trial&&!post.deterministicPass)||(plan.refillReference&&!post.deterministicPass)||
      updated.drc.findings.length>=snapshot.drc.findings.length)throw Error('Native pour rebuild did not converge');
    return {...after,saved:false,manufacturingAccepted:false};
  }
  const {jobId}=invoke(guard+'return await eda.pcb_Document.startAutoRouting('+JSON.stringify(plan.options)+');');
  if(typeof jobId!=='string'||!jobId)throw Error('Native routing job unavailable. Inspect the sandbox before any further action.');
  writeStatus(resultDir,'job.json',{jobId,session});
  const binding={jobId,session,document:doc,contextHash:digest(contextText),snapshotHash:digest(snapshotText),planHash:digest(planText)};
  writeFileSync(path.join(resultDir,'routing-plan.json'),planText,{flag:'wx',mode:0o600});
  writeFileSync(path.join(resultDir,'binding.json'),JSON.stringify(binding),{flag:'wx',mode:0o600});
  const grid=plan.options?.engineConfig?.grid;
  if(grid)writeFileSync(path.join(resultDir,'grid-request.json'),JSON.stringify({id:jobId,grid}));
  const monitor=await waitForSandbox(outDir,session,jobId,guard,invoke,budget);
  if(plan.rebuildAfter===true){
    invoke(guard+'const a=await eda.pcb_PrimitivePour.rebuildAllCopperRegions();return a.length;');
    writeStatus(resultDir,'rebuilt.json',{jobId});
  }
  return collectRoute({session,doc,resultDir,plan,monitor});
}

const digest=text=>createHash('sha256').update(text).digest('hex');

async function waitForSandbox(outDir,session,jobId,guard,invoke,timeoutMs){
  const dir=path.join(outDir,'routing-experiment');
  return monitorRoute({jobId,timeoutMs,
    status:()=>invoke(guard+'return await eda.pcb_Document.getAutoJobStatus('+JSON.stringify(jobId)+');'),
    diagnose:()=>inspectRouteSandbox(outDir,session,jobId),
    record:(observation,status)=>{
      if(status)writeStatus(dir,'job.json',status);
      writeStatus(dir,'monitor.json',{...observation,observedAt:new Date().toISOString()});
    }});
}

// Recovery never calls startAutoRouting, save, or rebuildAllCopperRegions.
// Use a separate directory so another observer cannot overwrite original QC.
export async function resumeRouteSandbox(outDir,session,args){
  const dir=path.join(outDir,'routing-experiment');
  const load=name=>readFileSync(path.join(dir,name),'utf8');
  const {jobId}=JSON.parse(load('job.json'));
  const contextText=readFileSync(path.join(outDir,'pcb-context.json'),'utf8');
  const {document:doc,session:original,manifest}=JSON.parse(contextText);
  if(!session||original!==session||typeof jobId!=='string'||!jobId||doc?.documentType!==3||!doc.uuid||!doc.parentProjectUuid)
    throw Error('Missing sandbox identity');
  checkSandboxTarget(doc);
  const snapshotText=readFileSync(path.join(outDir,'pcb-snapshot.json'),'utf8');
  const snapshot=JSON.parse(snapshotText);
  const {canonicalPcbSource}=await import('./pcb_layout_compile.mjs');
  if(snapshot.document.uuid!==doc.uuid||snapshot.document.parentProjectUuid!==doc.parentProjectUuid||
     canonicalPcbSource(load('before.txt'))!==canonicalPcbSource(readFileSync(path.join(outDir,'pcb-snapshot.source.txt'),'utf8')))
    throw Error('Sandbox baseline mismatch');
  let plan;
  if(existsSync(path.join(dir,'binding.json'))||existsSync(path.join(dir,'routing-plan.json'))){
    const b=JSON.parse(load('binding.json')),planText=load('routing-plan.json');
    if(b.jobId!==jobId||b.session!==session||b.document.uuid!==doc.uuid||b.document.parentProjectUuid!==doc.parentProjectUuid||
      b.contextHash!==digest(contextText)||b.snapshotHash!==digest(snapshotText)||b.planHash!==digest(planText))
      throw Error('Routing job binding mismatch');
    plan=JSON.parse(planText);
  }
  requireRouteSession(cli('session','list').value.find(s=>s.sessionId===session),session,manifest);
  const invoke=code=>cli('invoke','--session',session,'--code',code).value;
  const monitor=await waitForSandbox(outDir,session,jobId,sandboxGuard(doc),invoke,waitBudget(args));
  const resultDir=mkdtempSync(path.join(dir,'observation-'));
  const rebuildVerified=plan?.rebuildAfter===true&&existsSync(path.join(dir,'rebuilt.json'))&&JSON.parse(load('rebuilt.json')).jobId===jobId;
  const result=await collectRoute({session,doc,resultDir,plan:plan??{},monitor});
  return {...result,readOnly:true,planBound:!!plan,rebuildVerified};
}

async function collectRoute({session,doc,resultDir,plan,monitor}){
  const {judgePcbPlacement}=await import('./pcb_placement_qc.mjs');
  const load=f=>readFileSync(f,'utf8');
  const after=await readFolderPcb(session,doc.uuid,resultDir,
    {origin:'route-result',project:doc.parentProjectUuid,policy:{...plan.policy,stage:'routed'}});
  const fresh=JSON.parse(load(path.join(resultDir,'pcb-snapshot.json')));
  const {reviewPcbCopper,inspectRetracedCopper,inspectPairContinuity}=await import('./pcb_route_review.mjs');
  const sourceText=load(fresh.sourceArtifact);
  const copper=reviewPcbCopper(sourceText,plan.reviewPairs??plan.options?.engineConfig?.extraPairs);
  copper.continuity=inspectPairContinuity(copper.pairs,fresh);
  copper.deviations.push(...inspectRetracedCopper(sourceText));
  writeFileSync(path.join(resultDir,'copper-audit.json'),JSON.stringify(copper));
  const routed=judgePcbPlacement(fresh,{...plan.policy,stage:'routed'});
  writeFileSync(path.join(resultDir,'route-report.json'),JSON.stringify(routed));
  return {...after,monitor,jobId:monitor.jobId,saved:false,manufacturingAccepted:false,deviationCount:routed.deviationCount,copperFindings:copper.deviations.length};
}
