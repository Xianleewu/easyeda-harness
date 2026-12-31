import {auditSourceCatalogBindings} from './source_catalog_audit.mjs';
import {isDeepStrictEqual as equal} from 'node:util';
import {localGeom} from './local_geom.mjs';
import {sourceRegionRoots} from './source_layout_ops.mjs';
import {compileSourcePlan,stableSourceContent,readRecords,verifyPersistedSource} from './source_transaction.mjs';

function measuredPart(records,model,ref){
  const matches=model.components.filter(c=>c.designator===ref);
  const c=matches[0];
  if(matches.length!==1||!c.bbox||c.pins.length!==2||c.pins.some(p=>p.labels?.length||p.noConnected||!p.pinLabelsVerified))
    throw Error('Expected a measured two-terminal passive: '+ref);
  const {localBody,localPins}=localGeom(c);
  const src=records.find(r=>r.head.id===c.id&&r.head.type==='COMPONENT');
  const attrs=records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===c.id);
  const fields=new Map(attrs.map(r=>[r.atom.key,r]));
  if(!src||fields.size!==attrs.length)throw Error('Ambiguous passive source: '+ref);
  const value=k=>fields.get(k)?.atom.value;
  const live=Object.fromEntries(c.attrs.map(a=>[a.key,a.value]));
  for(const k of ['Designator','Device','Symbol','Footprint','Supplier Part','Manufacturer Part','Value','Specification','Unique ID'])
    if(!value(k)||value(k)!==live[k])throw Error('Stale '+ref+' '+k);
  const cached=JSON.parse(src.atom.attrs?.DeviceName||'{}');
  if(cached.uuid!==value('Device')||cached.name!==value('Manufacturer Part')||!fields.get('Specification').atom.valueVisible)
    throw Error('Incomplete measured device binding: '+ref);
  return {c,src,fields,value,live,shape:{localBody,localPins}};
}

// A remote donor must also be present in the authoritative project netlist.
// Retain the local instance, terminals and styling, copying the complete binding.
export function planPassiveSubstitution(records,{model,cell,ref,donor,source,componentTypes,pinOwners,remote}){
  if(!cell?.members.includes(ref)||!source?.trim()||ref===donor)throw Error('Missing substitution scope or source');
  const a=measuredPart(records,model,ref),b=remote?measuredPart(remote.records,remote.model,donor):measuredPart(records,model,donor);
  if(!equal(a.shape,b.shape)||(!remote&&a.value('Footprint')!==b.value('Footprint'))||
    !equal([...a.fields.keys()].sort(),[...b.fields.keys()].sort()))throw Error('Incompatible passive geometry or fields');
  if(remote){
    const raw=remote.netlist,uid=b.value('Unique ID'),props=raw?.components?.[uid]?.props;
    const fp=JSON.parse(b.src.atom.attrs?.FootprintName||'{}');
    if(!raw?.projectId||remote.projectId!==raw.projectId||remote.model._requireRenderedText!==true||
        model.components.some(c=>c.designator===donor)||fp.uuid!==b.value('Footprint')||!fp.name||
        [...b.fields.keys()].filter(k=>['Unique ID','Designator','Symbol','Device','Footprint','Supplier Part','Manufacturer Part','Value','Specification'].includes(k))
          .some(k=>props?.[k]!==b.value(k))||
        !remote.footprintEvidence?.some(e=>e.verified===true&&e.footprintUuid===fp.uuid&&e.resolvedLibraryUuid===raw.projectId))
      throw Error('Unverified remote passive donor: '+donor);
  }
  if(a.value('Value')===b.value('Value')||a.value('Device')===b.value('Device'))
    throw Error('Expected distinct catalog values');
  const changes={},edit=new Map(),fields=['Device','Symbol','Supplier Part','Manufacturer Part','Value','Specification'];
  if(remote)fields.push('Footprint');
  const change=(key,before,current)=>{if(key!=='Specification'&&before!==current)changes[key]={before,current};};
  for(const [key,r] of a.fields){
    if(['Designator','Unique ID'].includes(key))continue;
    if(a.value(key)===b.value(key))continue;
    if(!fields.includes(key))throw Error('Unhandled differing attribute: '+key);
    change(key,a.value(key),b.value(key));
    edit.set(r.head.id,{...r.atom,value:b.value(key)});
  }
  change('partId',a.src.atom.partId,b.src.atom.partId);
  edit.set(a.c.id,{...a.src.atom,partId:b.src.atom.partId,
    attrs:{...a.src.atom.attrs,DeviceName:b.src.atom.attrs.DeviceName,
      ...(remote?{FootprintName:b.src.atom.attrs.FootprintName}:{})}});
  const resolvedAttributes=Object.fromEntries(Object.entries(b.live).filter(([k])=>!b.fields.has(k)));
  const plan={edit,stage:{name:cell.id,roots:sourceRegionRoots(records,model,cell.members)},
    catalogBindingRepairs:{[ref]:{verified:true,source,changes,resolvedAttributes}},
    note:'Substitute measured same-package passive in '+cell.id+' ('+ref+')'};
  if(remote){
    plan.note='Substitute measured project passive in '+cell.id+' ('+ref+')';
    plan.catalogBindingRepairs[ref].remoteDonor={component:b.c,source:remote.records
      .filter(r=>r.head.id===b.c.id||r.atom.parentId===b.c.id)
      .map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n')};
  }
  const before=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  const expected=stableSourceContent(compileSourcePlan(before,plan,{componentTypes,pinOwners}).source);
  return {...plan,validate:s=>({pass:stableSourceContent(s)===expected})};
}

// A device change may materialize inherited attributes and blank the two
// hidden binding fields. Require the approved source and an independent,
// fully bound instance of the replacement. Never ignore a persistence diff.
export function restorePassiveBinding(records,{model,ref,donor,cell,expectedSource,source,componentTypes,pinOwners}){
  const c=model.components.find(p=>p.designator===ref);
  const b=measuredPart(records,model,donor);
  if(!c||!cell.members.includes(ref)||!source?.trim()||c.id===b.c.id)throw Error('Missing replacement scope');
  const target=readRecords(expectedSource);
  const a=measuredPart(target,model,ref);
  if(!equal(a.shape,b.shape)||!equal(a.src.atom.partId,b.src.atom.partId))throw Error('Unmatched replacement geometry');
  const inherited={};
  for(const [k,v] of Object.entries(b.live)){
    if(k==='Designator'||k==='Unique ID')continue;
    if(v!==a.live[k])throw Error('Replacement metadata mismatch: '+k);
    if(!b.fields.has(k))inherited[k]=v;
  }
  const byId=new Map(target.map(r=>[r.head.id,r]));
  const drop=new Set(),edit=new Map();
  for(const r of records){
    const id=r.head.id,attr=r.atom,old=byId.get(id);
    if(id===c.id){
      const restored={...attr,attrs:{...attr.attrs,isSwitchClose:false}};
      if(!equal(restored,old.atom))throw Error('Unexpected changed passive instance');
      edit.set(id,old.atom);
    }else if(attr.parentId===c.id){
      if(!old){
        if(r.head.type!=='ATTR'||attr.valueVisible||attr.keyVisible||!Object.hasOwn(inherited,attr.key)||inherited[attr.key]!==attr.value)
          throw Error('Unverified extra field: '+attr.key);
        drop.add(id);
      }else if(['Device','Footprint'].includes(attr.key)){
        if(attr.value!==''||attr.valueVisible||attr.keyVisible||attr.key!==old.atom.key||old.atom.value!==b.value(attr.key))
          throw Error('Not an empty binding: '+attr.key);
        edit.set(id,old.atom);
      }
    }
  }
  const before=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  const plan={edit,drop,stage:{name:cell.id,roots:sourceRegionRoots(records,model,cell.members)},
    note:'Restore explicit catalog fields from verified passive binding'};
  const candidate=compileSourcePlan(before,plan,{componentTypes,pinOwners}).source;
  if(edit.size!==3||!verifyPersistedSource(expectedSource,candidate,target[0].atom.uuid).pass)
    throw Error('Residual outside catalog restoration');
  const audit=auditSourceCatalogBindings(before,candidate);
  const issue=audit.findings[0];
  if(audit.findings.length!==1||issue.designator!==ref||issue.kind!=='existing-catalog-binding-changed')
    throw Error('Unverified restoration scope');
  const changes=Object.fromEntries(issue.changes.map(({key,before,current})=>[key,{before,current}]));
  return {...plan,catalogBindingRepairs:{[ref]:{verified:true,source,changes,resolvedAttributes:inherited}},
    validate:s=>verifyPersistedSource(expectedSource,s,target[0].atom.uuid)};
}
