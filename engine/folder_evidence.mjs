import {createHash} from 'node:crypto';
import {existsSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {buildBrief,nativeRows,nativeOpens,parseArgs,publishBrief} from './design_brief.mjs';
import {judgePcbPlacement} from './pcb_placement_qc.mjs';
import {buildPcbSnapshot} from './pcb_live_snapshot.mjs';
import {captureHint} from './pcb_pace.mjs';
import {trackDocument,trackRules} from './efficiency.mjs';

// PCB exports can omit projectId. Require the live document guard AND a
// complete, unique footprint and pin/net match, even for a single export.
export function checkPadNets(snapshot,netlist){
  const parts=Object.values(netlist.components);
  const byRef=new Map(parts.map(p=>[p.props?.Designator,p]));
  const refs=snapshot.components.map(c=>c.ref);
  if(!parts.length||byRef.size!==parts.length||new Set(refs).size!==refs.length||parts.length!==refs.length)
    throw Error('PCB netlist component coverage mismatch');
  let pads=0;
  const nets=new Set();
  for(const c of snapshot.components){
    const p=byRef.get(c.ref),pins=p?.pinInfoMap;
    if(!c.ref||!c.footprint?.uuid||p?.props?.Footprint!==c.footprint.uuid||!pins||!c.pads?.length||
       Object.keys(pins).length!==new Set(c.pads.map(a=>String(a.number))).size)
      throw Error('PCB footprint or pin coverage mismatch at '+c.ref);
    for(const pad of c.pads){
      if(pad.number==null||!Object.hasOwn(pins,pad.number)||!Object.hasOwn(pad,'net')||
        !Object.hasOwn(pins[pad.number]??{},'net')||pins[pad.number].net!==pad.net)
        throw Error('PCB net mismatch at '+c.ref+'.'+pad.number);
      pads++;
      if(pad.net)nets.add(pad.net);
    }
  }
  return {matchedPads:pads,padNets:nets.size};
}

function folderContext(snapshot,report,origin,parity){
  const {document,capturedAt,drc}=snapshot;
  if(!document.parentProjectUuid||!document.uuid||!Number.isFinite(Date.parse(capturedAt))||
      !drc?.verified||!Array.isArray(drc.findings))throw Error('Incomplete folder evidence');
  const open=nativeOpens(nativeRows(snapshot));
  return {schema:'easyeda-harness-pcb-context/v1',origin,capturedAt,document,
    state:{deviationCount:report.deviationCount},actionQueue:report.results.filter(r=>!r.pass),
    connectivity:{...parity,nativeOpenFindings:open.length,unattributed:open.filter(f=>!f.net).length,openNets:new Set(open.map(f=>f.net).filter(Boolean)).size}};
}

export function publishFolder(dir,snapshot,{policy={},report=judgePcbPlacement(snapshot,policy),origin='folder',exported}={}){
  const file=name=>path.resolve(dir,name);
  if(origin==='route-sandbox'){
    const raw=JSON.parse(readFileSync(file('pcb-readback.json'),'utf8'));
    assertReconstructed(raw,snapshot,readFileSync(file('pcb-snapshot.source.txt'),'utf8'));
    if(raw.netlistHash){
      const text=readFileSync(file('pcb-netlist.json'),'utf8');
      if(createHash('sha256').update(text).digest('hex')!==raw.netlistHash)throw Error('Sandbox netlist changed');
      exported=JSON.parse(text);
    }
  }
  if(exported&&(exported.doc?.uuid!==snapshot.document.uuid||
     exported.doc.parentProjectUuid!==snapshot.document.parentProjectUuid||
     (exported.netlist.projectId&&exported.netlist.projectId!==snapshot.document.parentProjectUuid)))
    throw Error('Folder netlist identity mismatch');
  const parity=exported?checkPadNets(snapshot,exported.netlist):undefined;
  const context=folderContext(snapshot,report,origin,parity);
  context.artifacts={snapshot:file('pcb-snapshot.json'),source:file('pcb-snapshot.source.txt'),raw:file('pcb-readback.json')};
  if(exported){
    context.artifacts.netlist=file('pcb-netlist.json');
    if(origin!=='route-sandbox')writeFileSync(context.artifacts.netlist,JSON.stringify(exported),{mode:0o600});
  }
  writeFileSync(file('pcb-folder-context.json'),JSON.stringify(context),{mode:0o600});
  publishBrief(dir,true,true);
  trackDocument(snapshot.document);
  trackRules(report);
  return {briefDir:path.resolve(dir),paceHint:captureHint(snapshot),connectivity:context.connectivity,deviationCount:report.deviationCount,
    failedRules:context.actionQueue.map(q=>q.id)};
}

function assertReconstructed(raw,{sourceArtifact,...saved},source){
  if(!sourceArtifact||raw.source!==source)throw Error('Archive source mismatch');
  const snapshot=JSON.parse(JSON.stringify(buildPcbSnapshot(raw,{allowUnoutlined:true,now:saved.capturedAt})));
  if(!isDeepStrictEqual(snapshot,saved))throw Error('Archive snapshot differs from reconstructed evidence');
  return snapshot;
}

// Explicit navigation of historical raw evidence only. Never revive a
// failed/incomplete new capture or issue a binding for a transaction.
export function archiveBrief(dir,args,env=process.env){
  const filters=parseArgs(args);
  const root=realpathSync(dir);
  if(!filters.pcb||['pcb-folder-context.json','.easyeda-pcb-brief-v1.json','.folder-capture'].some(n=>existsSync(path.join(root,n))))
    throw Error('Expected an unbound historical PCB folder');
  const read=name=>{
    const file=realpathSync(path.join(root,name));
    if(path.dirname(file)!==root)throw Error('Archive evidence outside folder');
    return readFileSync(file,'utf8');
  };
  const raw=JSON.parse(read('pcb-readback.json'));
  const snapshot=assertReconstructed(raw,JSON.parse(read('pcb-snapshot.json')),read('pcb-snapshot.source.txt'));
  const doc=snapshot.document;
  if(doc.uuid!==filters.pcb||(env.EASYEDA_DOCUMENT_UUID&&doc.uuid!==env.EASYEDA_DOCUMENT_UUID)||
     (env.EASYEDA_PROJECT_UUID&&doc.parentProjectUuid!==env.EASYEDA_PROJECT_UUID))throw Error('Archive identity mismatch');
  const context=folderContext(snapshot,judgePcbPlacement(snapshot),'unbound-archive');
  return buildBrief(context,snapshot,null,filters);
}
