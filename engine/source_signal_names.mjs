import {classOfNet} from './token_conformance.mjs';
import {compileSourcePlan,stableSourceContent} from './source_transaction.mjs';

// Local, single-ended signals only. Names are a bijection on whole nets.
// The independent pin table must include even pins without a visible name.
export function planLocalSignalRename(records,{model,nets,evidence,signals,componentTypes,pinOwners}){
  if(!signals?.length||!Array.isArray(evidence?.highSpeedProfiles))throw Error('Missing signal evidence');
  const protectedNames=new Set(evidence.highSpeedProfiles.flatMap(p=>p.pairs.flatMap(q=>[q.positive,q.negative])));
  const names=new Map(),edit=new Map(),pinNetChanges=[],roots=new Set();
  const refs=new Set(model.components.map(c=>c.designator));
  const pins=Object.entries(nets).flatMap(([ref,table])=>Object.entries(table).map(([pin,before])=>({ref,pin,before})));
  const used=new Set(pins.map(p=>String(p.before).toUpperCase()));
  for(const {before,after,endpoints,source} of signals){
    if(!before||!after||!source?.trim()||!/^[A-Z][A-Z0-9_]*$/i.test(after)||
       [before,after].some(n=>classOfNet(n)!=='sig'||protectedNames.has(n))||
       used.has(after.toUpperCase())||names.has(before))throw Error('Invalid, protected or colliding signal: '+before);
    const group=pins.filter(p=>p.before===before);
    if(!group.length||group.length!==endpoints?.length||group.some(p=>!refs.has(p.ref)||!endpoints.includes(p.ref+'.'+p.pin)))
      throw Error('Local endpoint set mismatch: '+before);
    const attrs=records.filter(r=>r.head.type==='ATTR'&&r.atom.key==='NET'&&r.atom.value===before);
    const flags=model.netflags.filter(f=>f.net===before);
    if(!attrs.length||flags.length!==attrs.length||attrs.some(r=>!r.atom.valueVisible||
        !flags.some(f=>f.sourceAttrId===r.head.id&&f.wireId===r.atom.parentId)))
      throw Error('Incomplete visible signal coverage: '+before);
    for(const r of attrs){
      roots.add(r.atom.parentId);
      edit.set(r.head.id,{...r.atom,value:after});
    }
    pinNetChanges.push(...group.map(p=>({...p,after,source})));
    names.set(before,after);
    used.add(after.toUpperCase());
  }
  const tokenEvidenceAfter=structuredClone(evidence);
  for(const profile of tokenEvidenceAfter.functionalTopologyProfiles??[])
    for(const c of profile.components??[])for(const [pin,row] of Object.entries(c.pins??{})){
      if(!Array.isArray(row.nets))continue;
      row.nets=row.nets.map(n=>{
        if(!names.has(n))return n;
        if(nets[c.ref]?.[pin]!==n)throw Error('Conflicting net evidence: '+c.ref+'.'+pin);
        return names.get(n);
      });
    }
  const plan={edit,pinNetChanges,tokenEvidenceAfter,stage:{name:'Local signal names',roots:[...roots]},
    note:'Name single-ended signals from the verified pin table'};
  const raw=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  const expected=stableSourceContent(compileSourcePlan(raw,plan,{componentTypes,pinOwners}).source);
  return {...plan,validate:s=>({pass:stableSourceContent(s)===expected})};
}
