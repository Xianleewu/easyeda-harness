import {isDeepStrictEqual as equal} from 'node:util';
import {readRecords} from './source_transaction.mjs';
import {predictSourceCandidate} from './source_candidate_twin.mjs';

// A page capture has local geometry but the editor exports a project netlist.
// Carry only pins proven to belong to an unchanged, separately captured page.
// Never infer remote ownership from a missing terminal or from a ref prefix.
export function pageInventory(source){
 const records=readRecords(source);
 const head=records.filter(r=>r.head.type==='DOCHEAD');
 if(head.length!==1||head[0].atom.docType!=='SCH_PAGE'||!head[0].atom.uuid)
  throw Error('Expected one schematic page identity');
 const ids=new Map(),refs=new Map();
 for(const {head:h,atom:a} of records)if(h.type==='ATTR'){
  const map=a.key==='Designator'?refs:a.key==='Unique ID'?ids:null;
  if(!map)continue;
  if(map.has(a.parentId))throw Error('Duplicate component attribute '+a.parentId);
  map.set(a.parentId,a.value);
 }
 const parts=new Map();
 for(const {head:h} of records)if(h.type==='COMPONENT'&&refs.get(h.id)){
  const ref=refs.get(h.id),uid=ids.get(h.id);
  if(!uid||parts.has(ref))throw Error('Ambiguous page ownership '+ref);
  parts.set(ref,uid);
 }
 return {uuid:head[0].atom.uuid,parts};
}

export function verifyPagePartition({baselineSource,candidateSource,baselineGeometry,authoritativeNetlist,candidateExpectedNets,siblings}){
 const before=pageInventory(baselineSource),candidate=pageInventory(candidateSource);
 if(!equal(before,candidate))throw Error('Page-local repair changed component ownership');
 const project=authoritativeNetlist?.projectId;
 if(!project||!siblings?.length)throw Error('Missing project page evidence');
 const pages=new Set(),owners=new Map(),remote={};
 for(const {source,geometry,netlist,document} of [{source:baselineSource,geometry:baselineGeometry,netlist:authoritativeNetlist},...siblings]){
  const {uuid,parts}=pageInventory(source);
  if(pages.has(uuid)||netlist?.projectId!==project||
     (pages.size&&(document?.uuid!==uuid||document.parentProjectUuid!==project)))
    throw Error('Duplicate or mismatched page '+uuid);
  pages.add(uuid);
  const visible=geometry.components.map(c=>c.designator);
  if(visible.length!==parts.size||!equal(new Set(visible),new Set(parts.keys())))
   throw Error('Incomplete page component coverage '+uuid);
  for(const [ref,uid] of parts){
   const expected=authoritativeNetlist.components[uid],other=netlist.components[uid];
   if(owners.has(ref)||expected?.props?.Designator!==ref||other?.props?.Designator!==ref||
      !equal(other.pinInfoMap,expected.pinInfoMap))throw Error('Unverified cross-page identity or pins '+ref);
   owners.set(ref,uuid);
   if(uuid===before.uuid)continue;
   const pins=Object.fromEntries(Object.entries(other.pinInfoMap).map(([n,v])=>[n,v.net??'']));
   if(!equal(candidateExpectedNets[ref],pins))throw Error('Remote pin change '+ref);
   remote[ref]=pins;
  }
 }
 if(owners.size!==Object.keys(authoritativeNetlist.components).length||
    !equal(new Set(owners.keys()),new Set(Object.keys(candidateExpectedNets))))
  throw Error('Incomplete project page partition');
 return {local:Object.fromEntries([...before.parts.keys()].map(ref=>[ref,candidateExpectedNets[ref]])),remote};
}

export function predictPageCandidate(source,options){
 const {local,remote}=verifyPagePartition({...options,candidateSource:source});
 const baselineGeometry=withStagedCaptions(options);
 const prediction=predictSourceCandidate(source,{...options,baselineGeometry,baselineNets:local});
 return {...prediction,nets:{...remote,...prediction.nets},
  evidence:{...prediction.evidence,remotePageCount:options.siblings.length,remoteRefs:Object.keys(remote)}};
}

// Offline API staging can introduce a rail caption used only on another
// page. Transport an exact, same-pose measurement, never estimated font data.
function measuredRails(source){
 const records=readRecords(source),attrs=new Map();
 for(const r of records)if(r.head.type==='ATTR'){
  const id=r.atom.parentId;
  if(!attrs.has(id))attrs.set(id,[]);
  attrs.get(id).push(r.atom);
 }
 const matches=new Map();
 for(const {head:h,atom:a} of records)if(h.type==='COMPONENT'){
  const group=attrs.get(h.id)||[],value=key=>group.find(v=>v.key===key)?.value;
  const name=group.filter(t=>t.valueVisible||t.keyVisible);
  if(!value('Symbol')||!value('Device')||!value('Global Net Name')||name.length!==1||
     !name[0].valueVisible||name[0].value!==value('Global Net Name')||
     !['Name','Global Net Name'].includes(name[0].key))continue;
  const {parentId,zIndex,x,y,...caption}=name[0];
  if(![x,y,a.x,a.y].every(Number.isFinite))continue;
  matches.set(h.id,{x:a.x,y:-a.y,net:name[0].value,rotation:a.rotation,mirror:!!a.isMirror,
   identity:[a.partId,value('Symbol'),value('Device'),a.rotation,!!a.isMirror,x-a.x,y-a.y,caption]});
 }
 return matches;
}

export function withStagedCaptions({baselineSource,baselineGeometry,siblings}){
 const netflags=[...baselineGeometry.netflags];
 const missing=[...measuredRails(baselineSource)].filter(([id])=>!netflags.some(f=>f.id===id));
 if(!missing.length)return baselineGeometry;
 for(const {source,geometry} of siblings){
  const donors=measuredRails(source);
  for(const [id,r] of missing){
   if(netflags.some(f=>f.id===id))continue;
   const f=geometry.netflags?.find(v=>v.type==='netflag'&&v.nameVisible&&v.nameBox&&v.bbox&&
    v.net===r.net&&v.rotation===r.rotation&&!!v.mirror===r.mirror&&v.x===donors.get(v.id)?.x&&
    v.y===donors.get(v.id)?.y&&equal(donors.get(v.id)?.identity,r.identity));
   if(!f)continue;
   const shift=b=>({minX:b.minX+r.x-f.x,maxX:b.maxX+r.x-f.x,minY:b.minY+r.y-f.y,maxY:b.maxY+r.y-f.y});
   netflags.push({...f,id,x:r.x,y:r.y,bbox:shift(f.bbox),nameBox:shift(f.nameBox)});
  }
 }
 return {...baselineGeometry,netflags};
}
