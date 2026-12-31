// Read the cloud project in memory only. Extract just the requested PCB.
export async function readCloudPcb(eda,project,uuid){
 const doc=await eda.dmt_SelectControl.getCurrentDocumentInfo();
 if(doc?.uuid!==uuid||doc.documentType!==3||doc.parentProjectUuid!==project)throw Error('Cloud PCB identity mismatch');
 const file=await eda.sys_FileManager.getProjectFileByProjectUuid(project,undefined,undefined,'epro2');
 if(!file)throw Error('No remote project');
 const buf=await file.arrayBuffer(),v=new DataView(buf);
 const u=i=>v.getUint16(i,true),l=i=>v.getUint32(i,true),decode=b=>new TextDecoder().decode(b);
 let end=buf.byteLength-22;
 while(end>=0&&l(end)!==0x06054b50)end--;
 if(end<0)throw Error('Missing project directory');
 for(let i=l(end+16);i<end&&l(i)===0x02014b50;i+=46+u(i+28)+u(i+30)+u(i+32)){
  if(!decode(buf.slice(i+46,i+46+u(i+28))).endsWith('.epru'))continue;
  const j=l(i+42),off=j+30+u(j+26)+u(j+28);
  let bytes=buf.slice(off,off+l(i+20));
  if(u(i+10)===8)bytes=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
  if(bytes.byteLength!==l(i+24))throw Error('Project entry size mismatch');
  const records=[];let active=false;
  for(const row of decode(bytes).split('\n')){
   if(!row.trim())continue;
   if(row.startsWith('{"type":"DOCHEAD"')){
    if(active)break;
    const atom=JSON.parse(row.slice(row.indexOf('||')+2).replace(/\|$/,''));
    active=atom.uuid===uuid&&atom.docType==='PCB';
   }
   if(active)records.push(row.trim().replace(/\|$/, ""));
  }
  if(records.length>1)return records.join('\n');
 }
 throw Error('PCB missing from cloud project');
}

// An online archive can retain tessellations of previously undone pours.
// The active board has no region for these keys. Count them separately.
export function activeCloudCopper(source){
 const records=source.split('\n').map(line=>({line,h:JSON.parse(line.split('||')[0])}));
 const pours=new Set(records.filter(r=>r.h.type==='POUR').map(r=>JSON.stringify(['POURED',r.h.id])));
 const active=records.filter(r=>r.h.type!=='POURED'||pours.has(r.h.id));
 return {source:active.map(r=>r.line).join('\n'),unbound:records.length-active.length};
}

// Cloud archives can retain pad and label children of a discarded instance.
// Isolate them only when neither document has a parent or a live child with
// the same ID. A lone label or a changed active net must remain a difference.
export function detachedChildren(live,archive){
 const rows=s=>s.split('\n').map(line=>{
  const [h,a]=line.split('||');
  const {type,id}=JSON.parse(h);
  let parent=null;
  if(type==='PAD_NET'){
   const key=JSON.parse(id);
   if(key[0]==='PAD_NET'&&key.length===4)parent=key[1];
  }else if(type==='ATTR')parent=JSON.parse(a.replace(/\|$/,'')).parentId;
  return {line,type,id,parent};
 });
 const original=rows(live),remote=rows(archive);
 const occupied=new Set([...original.flatMap(r=>[r.id,r.parent]),...remote.map(r=>r.id)]);
 const stale=new Set(remote.filter(r=>r.type==='PAD_NET'&&r.parent&&!occupied.has(r.parent)).map(r=>r.parent));
 const detached=[],active=[];
 for(const r of remote){
  if(stale.has(r.parent))detached.push({type:r.type,id:r.id,parent:r.parent});
  else active.push(r.line);
 }
 return {source:active.join('\n'),detached};
}
