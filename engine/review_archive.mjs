// Bind a closed folder's exported schematic to its completed per-page audits.
// The online workspace has its own fresh preflight. Never switch or edit it here.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {stableSourceContent,verifyPersistedSource} from './source_transaction.mjs';

const hash=data=>createHash('sha256').update(data).digest('hex');
const json=file=>JSON.parse(readFileSync(file,'utf8'));

export function checkReviewPages(text,pages){
  const pending=new Map(pages.map(p=>[p.uuid,p.source]));
  if(!pending.size||pending.size!==pages.length)throw Error('Expected unique audited pages');
  for(const doc of text.trim().split(/(?=^\{"type":"DOCHEAD")/m)){
    const lines=doc.trim().split('\n');
    const header=JSON.parse(lines[0].split('||')[1].replace(/\|$/,''));
    if(!['SCH_PAGE','BOARD','SCH','BLOB','CONFIG','SYMBOL','DEVICE','FOOTPRINT'].includes(header.docType))
      throw Error('Unsupported review document: '+header.docType);
    if(header.docType!=='SCH_PAGE')continue;
    const original=pending.get(header.uuid);
    if(!original)throw Error('Unexpected or duplicate page: '+header.uuid);
    const normalized=lines.flatMap(line=>{
      const sep=line.indexOf('||'),head=JSON.parse(line.slice(0,sep));
      if(head.type==='META'&&head.id==='META')return [];
      if(head.type!=='RECT')return [line];
      const atom=JSON.parse(line.slice(sep+2).replace(/\|$/,''));
      if(atom.text?.value===''){
        if(atom.text.locked===false)atom.text.locked=null;
        if(atom.text.groupId==='')atom.text.groupId=null;
      }
      return [line.slice(0,sep+2)+JSON.stringify(atom)+'|'];
    }).join('\n');
    const result=verifyPersistedSource(original,normalized,header.uuid);
    if(!result.pass)throw Error('Export differs from audit '+header.uuid+' '+JSON.stringify(result.findings.slice(0,5)));
    pending.delete(header.uuid);
  }
  if(pending.size)throw Error('Missing audited pages: '+[...pending].join(','));
}

export function auditedArchive(plan){
  const {file,sha256,audits}=plan.archive;
  const bytes=readFileSync(file);
  if(bytes.length>1048576||bytes.readUInt32LE(0)!==0x04034b50||hash(bytes)!==sha256)
    throw Error('Review archive digest, size or format mismatch');
  const contexts=audits.map(dir=>json(path.join(dir,'workflow-context.json')));
  const pages=contexts.map(ctx=>{
    const {uuid,parentProjectUuid}=ctx.document;
    const audit=json(ctx.artifacts.report),source=readFileSync(ctx.artifacts.source,'utf8');
    if(parentProjectUuid!==plan.localProject||audit.document?.parentProjectUuid!==plan.localProject||
      !ctx.state?.commercialConform||!ctx.state.deterministicConform||!audit.deliveryVerified||
      audit.visualBinding?.documentUuid!==uuid||audit.visualBinding.sourceSha256!==hash(stableSourceContent(source)))
      throw Error('Missing accepted source for '+uuid);
    return {uuid,source};
  });
  const unzip=(...args)=>execFileSync('unzip',args,{encoding:'utf8',maxBuffer:32*1024*1024});
  const entries=unzip('-Z1',path.resolve(file)).trim().split('\n');
  const entry=entries.find(s=>/^[\p{L}\p{N} ._-]+\.epru$/u.test(s));
  if(!entry||entries.length!==2||!entries.includes('project2.json'))throw Error('Expected one native project archive');
  checkReviewPages(unzip('-p',path.resolve(file),entry),pages);
  if(hash(readFileSync(file))!==sha256)throw Error('Review archive changed during verification');
  return {bytes,context:contexts[0]};
}
