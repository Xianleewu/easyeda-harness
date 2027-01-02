import {execFileSync} from 'node:child_process';
import {readRecords} from './source_transaction.mjs';

export function currentLibraryRecords(chunk){
  const active=new Map();
  for(const line of chunk.split('\n').filter(Boolean)){
    const h=JSON.parse(line.split('||',1)[0]),key=JSON.stringify([h.type,h.id]);
    if(line.endsWith('|||')){if(!h.id)throw Error('Unbound tombstone');active.delete(key);}
    else active.set(key,line);
  }
  return readRecords([...active.values()].join('\n'));
}

export function projectLibrary(file){
  const entries=execFileSync('unzip',['-Z1',file],{encoding:'utf8'}).split('\n').filter(e=>e.endsWith('.epru'));
  if(entries.length!==1||!/^[-\p{L}\p{N} ._]+\.epru$/u.test(entries[0]))throw Error('Expected one native library archive');
  const text=execFileSync('unzip',['-p',file,entries[0]],{encoding:'utf8',maxBuffer:64*1024*1024});
  const docs=new Map();
  for(const chunk of text.split(/(?=^\{"type":"DOCHEAD")/m)){
    if(!chunk.trim())continue;
    const header=JSON.parse(chunk.split('\n',1)[0].split('||')[1].replace(/\|$/,''));
    if(!['DEVICE','SYMBOL','FOOTPRINT'].includes(header.docType))continue;
    if(!header.uuid||docs.has(header.uuid))throw Error('Invalid project library identity');
    const records=currentLibraryRecords(chunk);
    docs.set(header.uuid,{type:header.docType,meta:records.find(r=>r.head.type==='META')?.atom,
      pads:records.filter(r=>r.head.type==='PAD').map(r=>r.atom.num)});
  }
  return docs;
}

// Online pages may inherit a null hidden attribute from a project device.
// Follow the actual library chain, including the origin of every UUID.
export function inheritedFootprint(docs,fields,catalog,part){
  if(!docs||!fields.has('Footprint')||fields.get('Footprint')!==null)return;
  const matches=(doc,type,uuid)=>uuid&&doc?.type===type&&doc.meta?.source===uuid+'|'+part.libraryUuid;
  const device=docs.get(fields.get('Device')),a=device?.meta?.attributes;
  if(!matches(device,'DEVICE',part.deviceUuid)||!a||a.Symbol!==fields.get('Symbol')||
     a['Manufacturer Part']!==part.mpn||a['Supplier Part']!==part.supplierId||
     !matches(docs.get(a.Symbol),'SYMBOL',catalog.association?.symbolUuid))return;
  const fp=docs.get(a.Footprint);
  if(matches(fp,'FOOTPRINT',catalog.association?.footprintUuid)&&fp.pads.some(p=>String(p??'').trim()))return a.Footprint;
}
