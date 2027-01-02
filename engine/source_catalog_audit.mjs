import {componentBinding} from './source_binding_identity.mjs';
import {readRecords} from './source_transaction.mjs';

const BINDING_KEYS=Object.freeze(['Symbol','Device','Footprint','Supplier','Supplier Part','Manufacturer','Manufacturer Part',
  'LCSC Part Name','Supplier Footprint','JLCPCB Part Class','Datasheet','Value','Name','Tolerance','Voltage Rating',
  'Temperature Coefficient','Type','Operating Temperature','Frequency Stability','Normal temperature Frequency Tolerance',
  'Load Capacitance','Equivalent Series Resistance(ESR)','Add into BOM','Convert to PCB']);

function sourceComponents(source){
  if(typeof source!=='string'||!source.trim())return[];
  const records=readRecords(source),attrs=new Map(),parents=new Map(records.filter(r=>r.head.type==="COMPONENT").map(r=>[r.head.id,r.atom]));
  for(const r of records)if(r.head.type==='ATTR'&&r.atom.parentId){if(!attrs.has(r.atom.parentId))attrs.set(r.atom.parentId,new Map());attrs.get(r.atom.parentId).set(r.atom.key,componentBinding(parents.get(r.atom.parentId),r.atom)??null);}
  return records.filter(r=>r.head.type==='COMPONENT').map(r=>({id:r.head.id,partId:r.atom.partId||'',
    designator:String(attrs.get(r.head.id)?.get('Designator')||''),attrs:attrs.get(r.head.id)||new Map()}));
}

const parts=source=>sourceComponents(source).filter(p=>p.designator);
const RATINGS=new Set(['Tolerance','Voltage Rating','Temperature Coefficient','Operating Temperature','Frequency Stability',
  'Normal temperature Frequency Tolerance','Load Capacitance','Equivalent Series Resistance(ESR)']);

function sameBinding(a,b){return a.partId===b.partId&&BINDING_KEYS.every(k=>(a.attrs.get(k)??null)===(b.attrs.get(k)??null));}

function repairFor(table,designator){
  if(table instanceof Map)return table.get(designator);
  return table?.[designator];
}

// Project-local library IDs may differ from both public entries. Compare
// supplier records to each other for a claimed same-package substitution.
export function checkCatalogPackage(original,replacement){
  const fields=['footprintUuid','model3DUuid'];
  const differences=fields.filter(k=>!original?.[k]||original[k]!==replacement?.[k])
    .map(key=>({key,before:original?.[key]??null,current:replacement?.[key]??null}));
  if(differences.length)throw Error('CATALOG_PACKAGE_NOT_IDENTICAL: '+JSON.stringify({
    before:original?.otherProperty?.['Supplier Part'],current:replacement?.otherProperty?.['Supplier Part'],differences,
  }));
}

function verifiedRepair(changes,repair){
  if(!repair||repair.verified!==true||!String(repair.source||'').trim()||!repair.changes||typeof repair.changes!=='object')return false;
  const declared=Object.entries(repair.changes);
  if(declared.length!==changes.length)return false;
  return changes.every(change=>{
    const expected=repair.changes[change.key];
    return expected&&Object.hasOwn(expected,'before')&&Object.hasOwn(expected,'current')&&
      (expected.before??null)===(change.before??null)&&(expected.current??null)===(change.current??null);
  });
}

export function auditSourceCatalogBindings(beforeSource,candidateSource,{bindingRepairs={},authorizedRemovals=[]}={}){
  const before=parts(beforeSource),candidate=parts(candidateSource),priorById=new Map(sourceComponents(beforeSource).map(p=>[p.id,p]));
  const findings=[],rows=[];
  for(const placed of candidate){
    const prior=priorById.get(placed.id);
    if(prior){
      const changes=bindingChanges(prior,placed);
      // A reload can resolve deleted instance fields from the retained device
      // template. A supplier change must override an obsolete rating explicitly.
      const retained=prior.attrs.get('Device')&&prior.attrs.get('Device')===placed.attrs.get('Device');
      const missing=retained&&changes.some(c=>c.key==='Supplier Part')
        ?changes.filter(c=>RATINGS.has(c.key)&&String(c.before??'').trim()&&!String(c.current??'').trim()):[];
      const repair=repairFor(bindingRepairs,placed.designator),repaired=changes.length>0&&!missing.length&&verifiedRepair(changes,repair);
      if(missing.length)findings.push({kind:'catalog-rating-inheritance-risk',designator:placed.designator,id:placed.id,changes:missing});
      else if(changes.length&&!repaired)findings.push({kind:'existing-catalog-binding-changed',designator:placed.designator,id:placed.id,changes});
      rows.push({designator:placed.designator,id:placed.id,disposition:repaired?'verified-binding-repair':'existing',conform:changes.length===0||repaired,repair:repaired?repair:null});
      continue;
    }
    const donors=before.filter(p=>sameBinding(p,placed));
    // A verified catalog variant can use the same footprint as its
    // explicit template. Require an exhaustive binding delta as for edits.
    const variant=repairFor(bindingRepairs,placed.designator);
    const donor=before.find(p=>p.id===variant?.donorId);
    if(!donors.length&&donor&&donor.attrs.get('Footprint')&&
      donor.attrs.get('Footprint')===placed.attrs.get('Footprint')&&
      ['Device','Symbol','Manufacturer Part','Supplier Part'].every(k=>placed.attrs.get(k))&&
      placed.attrs.get('Device')!==donor.attrs.get('Device')&&
      placed.attrs.get('Supplier Part')!==donor.attrs.get('Supplier Part')&&
      verifiedRepair(bindingChanges(donor,placed),variant))donors.push(donor);
    if(!donors.length)findings.push({kind:'added-catalog-clone-unproven',designator:placed.designator,id:placed.id,donors:[]});
    rows.push({designator:placed.designator,id:placed.id,disposition:'added-clone',donor:donors[0]?.designator||null,conform:donors.length>0});
  }
  const candidateIds=new Set(candidate.map(p=>p.id));
  const removals=new Map((authorizedRemovals||[]).map(item=>[String(item?.id||''),item]));
  for(const prior of before)if(!candidateIds.has(prior.id)){
    const authorization=removals.get(prior.id);
    if(!authorization||authorization.designator!==prior.designator||!String(authorization.reason||'').trim())
      findings.push({kind:'catalog-part-removed',designator:prior.designator,id:prior.id});
    else rows.push({designator:prior.designator,id:prior.id,disposition:'authorized-removal',conform:true,reason:authorization.reason});
  }
  return{pass:findings.length===0,findings,rows,detail:{before:before.length,candidate:candidate.length,added:rows.filter(r=>r.disposition==='added-clone').length}};
}

function bindingChanges(prior,placed){
  const changes=[];
  if(prior.partId!==placed.partId)changes.push({key:'partId',before:prior.partId,current:placed.partId});
  for(const key of BINDING_KEYS)if((prior.attrs.get(key)??null)!==(placed.attrs.get(key)??null))changes.push({key,before:prior.attrs.get(key)??null,current:placed.attrs.get(key)??null});
  return changes;
}
