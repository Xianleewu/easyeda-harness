import {isDeepStrictEqual as equal} from 'node:util';
import {readRecords} from './source_transaction.mjs';

// A folder export may renumber hierarchical channels after sheet edits.
// This compiler is for a new archive only. Never infer an ID from page order,
// or silently treat a channel repair as an electrical change or a DRC pass.
export function reconcilePcbChannels(source,baseline,current){
 const records=readRecords(source),heads=records.filter(r=>r.head.type==='DOCHEAD');
 if(heads.length!==1||heads[0].atom.docType!=='PCB')throw Error('Expected a single PCB document');
 const attrs=new Map(),seen=new Set(),channels=new Set(),oldChannels=new Set(),refs=new Set(),changes=[];
 const prior=baseline.components,next=current.components;
 if(!prior||!next||!Object.keys(prior).length||!equal(new Set(Object.keys(prior)),new Set(Object.keys(next))))
  throw Error('Schematic UID inventory changed');
 for(const {head,atom} of records)if(head.type==='ATTR'){
  const fields=attrs.get(atom.parentId)||new Map();
  if(fields.has(atom.key))throw Error('Duplicate instance attribute '+atom.parentId+' '+atom.key);
  fields.set(atom.key,atom.value);attrs.set(atom.parentId,fields);
 }
 for(const {head,atom} of records)if(head.type==='COMPONENT'){
  const id=head.id,uid=atom.attrs?.['Unique ID'],before=prior[uid],after=next[uid];
  if(!uid||seen.has(uid)||!before||!after||before.props['Unique ID']!==uid||after.props['Unique ID']!==uid)
   throw Error('Unknown or duplicated PCB UID at '+id);
  seen.add(uid);
  const ref=after.props.Designator;
  if(!ref||refs.has(ref))throw Error('Invalid designator '+id);
  refs.add(ref);
  for(const key of ['Designator','Footprint','Device']){
   if(!after.props[key]||before.props[key]!==after.props[key]||attrs.get(id)?.get(key)!==after.props[key])
    throw Error('Channel update rejected binding drift '+ref+' '+key);
  }
  if(!after.pinInfoMap||!Object.keys(after.pinInfoMap).length||!equal(before.pinInfoMap,after.pinInfoMap))
   throw Error('Channel update rejected pin drift '+ref);
  const from=atom.attrs['Channel ID'],to=after.props['Channel ID'];
  if(!from||!to||from!==before.props['Channel ID']||channels.has(to)||oldChannels.has(from))
   throw Error('Stale or duplicate channel '+ref);
  oldChannels.add(from);channels.add(to);
  if(from!==to){
   changes.push({id,uid,ref,from,to,at:[atom.x,atom.y]});
   atom.attrs['Channel ID']=to;
  }
 }
 if(seen.size!==Object.keys(next).length)throw Error('Incomplete PCB component inventory');
 return {changes,source:records.map(({head,atom})=>JSON.stringify(head)+'||'+JSON.stringify(atom)+'|\n').join(''),
  requiresNativeReadback:true};
}
