import {execFileSync} from 'node:child_process';
import {readFileSync,realpathSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {canonicalPcbSource,pcbHash} from './pcb_layout_compile.mjs';

// Compare native exports as files, without extracting anything into the
// checkout. Preserve aperture, operation, order and drill differences.
export function camLayers(file,{model,source},unzip=execFileSync){
  file=resolve(file);
  const root=realpathSync(dirname(file));
  for(const name of [file,file+'.json'])if(dirname(realpathSync(name))!==root)throw Error('External CAM evidence');
  const proof=JSON.parse(readFileSync(file+'.json','utf8'));
  const data=readFileSync(file);
  if(proof.schema!=='easyeda-harness-pcb-cam-export/v1'||proof.format!=='gerber'||proof.sourceUnchanged!==true||
     ['uuid','documentType','parentProjectUuid','tabId'].some(k=>proof.document?.[k]!==model.document[k])||
     data.length!==proof.bytes||pcbHash(data)!==proof.fileSha256||pcbHash(canonicalPcbSource(source))!==proof.sourceSha256)
    throw Error('Unbound CAM export');
  const read=(...args)=>unzip('unzip',args,{maxBuffer:32*1024*1024,timeout:15000,stdio:['ignore','pipe','pipe']});
  const names=read('-Z1',file).toString().trimEnd().split(/\r?\n/).filter(n=>/\.(G[A-Z0-9]+|DRL)$/i.test(n));
  if(!names.length||names.length>128||new Set(names).size!==names.length||
     !names.some(n=>/\.GTL$/i.test(n))||!names.some(n=>/\.DRL$/i.test(n)))throw Error('Missing or ambiguous CAM layer set');
  const layers=new Map();
  for(const name of names){
    if(!/^[a-z0-9_][a-z0-9_. /()+-]*$/i.test(name)||name.includes('..'))throw Error('Unsupported CAM entry');
    const bytes=read('-p',file,name);
    if(!bytes.length)throw Error('Empty CAM layer');
    const lines=bytes.toString('latin1').split('\n');
    // Normalize only the timestamp of an exact EasyEDA comment.
    const normalized=lines.map(line=>line.replace(/^((?:G04 |;)EasyEDA Pro v[\d.]+, )\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\*?\r?)$/,'$1<time>$2'));
    layers.set(name,{hash:pcbHash(bytes),normalized});
  }
  if(pcbHash(readFileSync(file))!==proof.fileSha256)throw Error('CAM export changed during comparison');
  return layers;
}

// Some native exports renumber apertures when an unused tool changes.
// Keep the file difference and separately compare the selected operations.
// Unknown selection syntax, redefinitions and extended aperture state are
// deliberately outside this diagnostic.
function selectedOperations(lines){
  const tools=new Map(),ops=[];
  let selections=0;
  for(const line of lines){
    const def=/^%ADD([1-9]\d+)([A-Za-z][^*%]*)\*%\r?$/.exec(line);
    if(def){
      if(tools.has(def[1]))return null;
      tools.set(def[1],def[2]);
      continue;
    }
    const select=/^G54D([1-9]\d+)\*\r?$/.exec(line);
    if(select){
      if(!tools.has(select[1]))return null;
      ops.push([tools.get(select[1])]);
      selections++;
      continue;
    }
    if(/%ADD|D0*[1-9]\d+|%(?:TA|TO|TD|AB)/.test(line))return null;
    ops.push(line);
  }
  return selections?JSON.stringify(ops):null;
}

export function compareLayers(a,b){
  const identical=[],timestampOnly=[],different=[];
  for(const name of new Set([...a.keys(),...b.keys()])){
    const left=a.get(name),right=b.get(name);
    if(!left||!right){different.push({name,missing:left?'current':'trial'});continue;}
    if(left.hash===right.hash){identical.push(name);continue;}
    let changes=0,first;
    for(let i=0;i<Math.max(left.normalized.length,right.normalized.length);i++){
      const x=left.normalized[i],y=right.normalized[i];
      if(x!==y){changes++;first??={line:i+1,trial:x?.slice(0,120),current:y?.slice(0,120)};}
    }
    if(changes){
      const ops=/\.G[A-Z0-9]+$/i.test(name)?selectedOperations(left.normalized):null;
      different.push({name,changes,first,sameSelectedOperations:ops!==null&&ops===selectedOperations(right.normalized)});
    }
    else timestampOnly.push(name);
  }
  return {identical,timestampOnly,different,manufacturingAccepted:false};
}

export function compareCam(leftFile,left,rightFile,right){
  return compareLayers(camLayers(leftFile,left),camLayers(rightFile,right));
}
