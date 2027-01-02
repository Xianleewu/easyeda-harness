// An additive in-project review board is a progress snapshot, never a release.
// Do not use the source-commit, delivery, or approved-copy paths to publish it.
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import path from 'node:path';
import {executeCode} from './bridge_client.mjs';
import {loadAndVerifyWorkflowReceipt} from './workflow_receipt.mjs';
import {openPadIndex} from './pcb_placement_qc.mjs';
import {provePlaneTree} from './pcb_plane_tree.mjs';

const digest=x=>createHash('sha256').update(x).digest('hex');
const json=file=>JSON.parse(readFileSync(file,'utf8'));
function unpack(bytes){
 const out=execFileSync('python3',['-c',`import io,sys,zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
 entries=[e for e in z.infolist() if not (e.filename=='IMAGE/' or (e.filename.startswith('IMAGE/') and e.filename.endswith('.webp')))]
 if len(entries)!=2 or sum(e.file_size for e in entries)>33554432:raise ValueError("Invalid archive")
 data=next(e for e in entries if e.filename.endswith('.epru'))
 sys.stdout.buffer.write(z.read('project2.json')+b'\\0'+z.read(data))`],{input:bytes,maxBuffer:34*1024*1024});
 const [meta,text,...rest]=out.toString().split('\0');
 if(rest.length||!text)throw Error('Invalid archive data');
 return {meta:JSON.parse(meta),text};
}
function documents(text){
 const result=new Map();
 for(const chunk of text.trim().split(/(?=^\{"type":"DOCHEAD")/m)){
  const rows=chunk.trim().split('\n');
  const value=line=>JSON.parse(line.slice(line.indexOf('||')+2).replace(/\|$/,''));
  const {uuid,docType}=value(rows[0]);
  if(!uuid||!docType||result.has(uuid))throw Error('Duplicate or missing document: '+uuid);
  const metadata=rows.find(s=>s.startsWith('{"type":"META"'));
  result.set(uuid,{uuid,type:docType,meta:metadata?value(metadata):{},source:chunk.trim()});
 }
 return result;
}
export function reviewBoardDestination(plan,context,existing,added){
 const {team,project,board}=plan;
 if(![team,project].every(s=>/^[0-9a-f]{32}$/.test(s))||!board||!/(审核|review)/iu.test(board)||
    context.document?.parentProjectUuid!==project||!context.state?.tokenCoverage?.complete||!context.state.drc?.verified)
  throw Error('Unbound review workspace');
 const byType=type=>[...added.values()].filter(d=>d.type===type);
 const [b]=byType('BOARD'),[sch]=byType('SCH'),[pcb]=byType('PCB');
 if(byType('BOARD').length!==1||byType('SCH').length!==1||byType('PCB').length!==1||
    !byType('SCH_PAGE').length||b.meta.title!==board||sch.meta.board!==b.uuid||pcb.meta.board!==b.uuid||
    byType('SCH_PAGE').some(d=>d.meta.schematic!==sch.uuid))throw Error('Expected a single isolated review board');
 for(const d of added.values()){
  if(['CONFIG','BLOB'].includes(d.type)&&d.uuid===d.type)continue;
  if(!['BOARD','SCH','SCH_PAGE','PCB','DEVICE','SYMBOL','FOOTPRINT'].includes(d.type)||
     !/^[0-9a-f]{16}$/.test(d.uuid)||existing.has(d.uuid))throw Error('Unsafe review identity '+d.uuid);
  if(['BOARD','SCH','SCH_PAGE','PCB'].includes(d.type)&&(!d.meta.title||
   [...existing.values()].some(o=>o.type===d.type&&o.meta.title===d.meta.title)))
   throw Error('Repeated document name '+d.meta.title);
 }
 return {operation:'Existing Project',existingProjectUuid:project};
}

export function checkAssemblyPair(sch,pcb,snapshot){
 if(!sch||!pcb||!Object.keys(sch).length||!equal(Object.keys(sch).sort(),Object.keys(pcb).sort()))
  throw Error('Inconsistent assembly identities');
 const placed=new Map(snapshot.components.map(c=>[c.ref,c]));
 if(placed.size!==snapshot.components.length||placed.size!==Object.keys(sch).length)throw Error('Invalid PCB coverage');
 for(const [uid,component] of Object.entries(sch)){
  const ref=component.props.Designator,c=placed.get(ref);
  if(!c?.pads?.length||c.footprint?.uuid!==component.props.Footprint)throw Error('Missing bound footprint '+ref);
  placed.delete(ref);
  for(const k of ['Designator','Add into BOM','Footprint','Device','Manufacturer Part','Supplier Part'])
   if(component.props[k]!==pcb[uid].props[k])throw Error('Assembly mismatch '+ref+' '+k);
  const pins=component.pinInfoMap;
  if(!equal(new Set(Object.keys(pins)),new Set(c.pads.map(p=>p.number)))||
     !equal(Object.keys(pins).sort(),Object.keys(pcb[uid].pinInfoMap).sort()))throw Error('Pin coverage '+ref);
  for(const p of c.pads)if(p.net!==pins[p.number].net||p.net!==pcb[uid].pinInfoMap[p.number].net)
   throw Error('Net mismatch '+ref+'.'+p.number+' at '+p.x+','+p.y);
 }
}
// A placement review may include the plane end of a native airwire. Require
// independent ratline readback, the placement judge's complete endpoint list
// and a fresh proof from the paired source. Keep every marker unresolved.
export function checkReviewAirwires(snapshot,source,ratlines,context){
 const {document,drc}=snapshot,report=context?.report;
 const check=report?.results?.find(r=>r.id==='PCB-NATIVE-DRC');
 if(!document?.uuid||!document.parentProjectUuid||!equal(context?.document,document)||
    !equal(ratlines?.document,document)||!snapshot.ratlines?.length||!equal(ratlines.items,snapshot.ratlines)||
    !drc.verified||!drc.planeTree?.copperEnds?.length||!report.deterministicPass||report.deviationCount!==0||
    !check?.pass||check.detail?.stage!=='placement'||check.detail.findings!==drc.findings.length)
  throw Error('Missing measured plane review evidence');
 const proof=provePlaneTree(snapshot,source,ratlines.items);
 if(!equal(proof,drc.planeTree))throw Error('Stale plane tree in review');
 const {openNet}=openPadIndex(snapshot);
 const pending=drc.findings.map(f=>{
  const net=openNet(f);
  if(net)return {pad:f.obj1,net};
  if(proof.copperEnds.includes(f.obj1))return {planeEndpoint:f.obj1,net:proof.net};
  throw Error('Unsupported review endpoint '+f.obj1+' '+f.errorType);
 });
 if(!equal(pending,check.detail.unrouted))throw Error('Review endpoints differ from placement report');
 return pending;
}

export function prepareBoardReview(plan,ctx){
 const {baseline,file,sha256,evidence,identityMap:map,folder}=plan;
 const previous=unpack(readFileSync(baseline)),bytes=readFileSync(file);
 if(previous.meta.uuid!==plan.project||digest(bytes)!==sha256||bytes.length>1048576)throw Error('Archive binding failed');
 const candidate=unpack(bytes),original=documents(previous.text),added=documents(candidate.text);
 const dest=reviewBoardDestination(plan,ctx,original,added);
 const local=new Map();
 for(const name of readdirSync(folder,{recursive:true}).filter(n=>/\.(esch2|epcb2|ecfg)$/.test(n))){
  for(const [id,d] of documents(readFileSync(path.join(folder,name),'utf8'))){
   if(local.has(id)&&local.get(id).source!==d.source)throw Error('Inconsistent folder library '+id);
   local.set(id,d);
  }
 }
 if(!Object.keys(map).length||Object.keys(map).some(k=>!/^[0-9a-f]{16}$/.test(k))||
    new Set(Object.values(map)).size!==Object.keys(map).length)throw Error('Invalid document mapping');
 const mapped=new RegExp(Object.keys(map).join('|'),'g');
 for(const id of local.keys())if(!added.has(map[id]||id))throw Error('Missing measured document '+id);
 for(const [id,d] of added){
  const prior=Object.keys(map).find(k=>map[k]===id)||id;
  const base=local.get(prior)||original.get(prior);
  if(!base||base.type!==d.type)throw Error('Unknown review record '+id);
  let expected=base.source;
  if(['SCH_PAGE','SCH','PCB','BOARD'].includes(d.type))expected=expected.replace(/^\{"type":"META".*$/m,line=>{
   const row={...base.meta,title:d.meta.title};
   if(d.type==='BOARD')row.zIndex=d.meta.zIndex;
   return line.split('||')[0]+'||'+JSON.stringify(row)+'|';
  });
  if(d.type!=='BLOB')expected=expected.replace(mapped,k=>map[k]);
  if(expected!==d.source)throw Error('Review source drift '+id);
 }
 const read=n=>json(path.join(evidence,n));
 const snapshot=read('pcb-snapshot.json'),pn=read('pcb-netlist.json');
 const context=read('pcb-context.json'),measured=context.report;
 const ref=read('pcb-readback.json');
 const sch=readdirSync(evidence).filter(f=>/^native-.*\.json$/.test(f)).map(n=>read(n).value);
 const project=snapshot.document.parentProjectUuid;
 if(!project||pn.doc.parentProjectUuid!==project||pn.doc.uuid!==snapshot.document.uuid||
    !local.has(pn.doc.uuid)||!snapshot.drc.verified||!sch.length||
    !sch.some(v=>v.doc.uuid===ctx.document.uuid)||!equal(ref.document,snapshot.document)||
    ref.source!==readFileSync(snapshot.sourceArtifact,'utf8'))throw Error('Missing paired native evidence');
 for(const v of sch){
  if(!local.has(v.doc.uuid)||v.doc.parentProjectUuid!==project||v.netlist.projectId!==project||v.drc?.length!==0)
   throw Error('Schematic readback mismatch');
  checkAssemblyPair(v.netlist.components,pn.netlist.components,snapshot);
 }
 const findings=snapshot.drc.findings;
 const {openNet}=openPadIndex(snapshot);
 if(findings.some(f=>f.errorType==='No Connection'&&['Fill Region','Via'].includes(f.obj1Type)))
  checkReviewAirwires(snapshot,ref.source,read('pcb-ratlines.json'),context);
 else if(findings.some(f=>!['Connection Error','Differential Pair Error'].includes(f.errorType)&&!openNet(f)))
  throw Error('Unsupported PCB conflict in review');
 for(const id of ['PCB-COVERAGE','PCB-BOARD','PCB-CONNECTORS','PCB-DESIGNATORS','PCB-PRESERVED-PLACEMENT'])
  if(!measured.results.some(r=>r.id===id&&r.pass))throw Error('Unverified '+id);
 return {dest,bytes,baselineHash:digest(previous.text),unresolved:findings.length,placementFindings:measured.deviationCount};
}

export async function syncReviewBoard(plan,{outDir,documentUuid,windowId,repo,receiptPath,contextPath}){
 const ctx=json(contextPath);
 if(!windowId||ctx.document.uuid!==documentUuid||!ctx.document.tabId)throw Error('Missing review document');
 const {dest,bytes,baselineHash,unresolved,placementFindings}=prepareBoardReview(plan,ctx);
 const guard=`const check=async()=>{
  const p=await eda.dmt_Project.getCurrentProjectInfo();
  const d=await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if(!eda.sys_Environment.isOnlineMode()||p?.uuid!==${JSON.stringify(plan.project)}||
     p.teamUuid!==${JSON.stringify(plan.team)}||d?.tabId!==${JSON.stringify(ctx.document.tabId)}||
     d.parentProjectUuid!==p.uuid)throw Error('Review destination changed');
 }; await check();`;
 const {result:{source,data}}=await executeCode(guard+`
   const source=await eda.sys_FileManager.getDocumentSource();
   const f=await eda.sys_FileManager.getProjectFile(undefined,undefined,'epro2');
   const a=new Uint8Array(await f.arrayBuffer());let s='';
   for(let i=0;i<a.length;i+=32768)s+=String.fromCharCode(...a.subarray(i,i+32768));
   await check();return {source,data:btoa(s)};`,{windowId,timeoutMs:25000});
 loadAndVerifyWorkflowReceipt({receiptPath,contextPath,repo,documentUuid,source,tokenEvidencePath:process.env.EASYEDA_TOKEN_EVIDENCE});
 const online=unpack(Buffer.from(data,'base64'));
 if(online.meta.uuid!==plan.project||digest(online.text)!==baselineHash)throw Error('Cloud baseline changed, re-export before review');
 const record=path.join(outDir,'review-board-'+plan.sha256);
 const persist=(suffix,obj)=>writeFileSync(record+suffix,JSON.stringify(obj),{flag:'wx',mode:0o600});
 persist('.pending.json',{dest,baselineHash,archive:plan.sha256,unresolved,placementFindings,production:false});
 const {result}=await executeCode(guard+`
  const bytes=Uint8Array.from(atob(${JSON.stringify(bytes.toString('base64'))}),c=>c.charCodeAt(0));
  const f=new File([bytes],'review.epro2',{type:'application/octet-stream'});
  const p=await eda.sys_FileManager.importProjectByProjectFile(f,'JLCEDA Pro',{importOption:'ImportDocument'},${JSON.stringify(dest)});
  return p?{uuid:p.uuid,team:p.teamUuid}:null;`,{windowId,timeoutMs:45000,writeContext:'api-transaction'});
 persist('.response.json',result);
 if(result?.uuid!==plan.project||result?.team!==plan.team)throw Error('Unconfirmed import, inspect cloud before any retry');
 console.log(JSON.stringify({result,unresolved,placementFindings,readbackRequired:true,deliveryVerified:false}));
}
