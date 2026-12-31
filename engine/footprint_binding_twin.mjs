import {isDeepStrictEqual as same} from 'node:util';
import {readRecords} from './source_transaction.mjs';

// If the only change is an inherited footprint becoming explicit, the complete
// live geometry and native nets are invariant. Prove pad, schematic and wire
// identity before reusing any measurements. No diagram edits are supported.
export function predictFootprintBindings(candidate,{baselineSource,baselineGeometry,authoritativeNetlist,baselineNets,candidateExpectedNets},evidence){
 const before=readRecords(baselineSource),after=readRecords(candidate);
 if(before.length!==after.length||!same(baselineNets,candidateExpectedNets)||!authoritativeNetlist?.projectId)
  throw Error('Rebinding requires unchanged circuit and source inventory');
 const model=structuredClone(baselineGeometry);
 const lookup=id=>{
  const f=evidence.find(f=>f.footprintUuid===id);
  if(!f?.verified||f.resolvedLibraryUuid!==authoritativeNetlist.projectId)throw Error('Missing project footprint '+id);
  const rows=readRecords(f.sourceText.split(/(?=^\{"type":"DOCHEAD")/m).at(-1));
  if(rows[0].atom.uuid!==id||rows[0].atom.docType!=='FOOTPRINT')throw Error('Wrong footprint '+id);
  const pads=rows.filter(r=>r.head.type==='PAD').map(r=>r.atom).sort((a,b)=>String(a.num).localeCompare(String(b.num)));
  if(pads.length!==2||pads.some(p=>!p.num||!p.defaultPad)||pads[0].num===pads[1].num)throw Error('Expected two separate pads '+id);
  return pads;
 };
 const changed=[],cache=new Map();
 for(const [i,{head,atom:a}] of after.entries()){
  const {head:h,atom:b}=before[i];
  if(head.id!==h.id||head.type!==h.type)throw Error('Record identity changed at '+i);
  if(same(a,b))continue;
  if(head.type==='COMPONENT'&&b.attrs?.FootprintName===null&&typeof a.attrs?.FootprintName==='string'&&
     same(a,{...b,attrs:{...b.attrs,FootprintName:a.attrs.FootprintName}})){
   const binding=JSON.parse(a.attrs.FootprintName);
   if(!binding.name||!binding.uuid||!same(binding,{name:binding.name,uuid:binding.uuid,source:''}))
    throw Error('Invalid footprint cache '+head.id);
   cache.set(head.id,binding);
   continue;
  }
  if(head.type!=='ATTR'||b.key!=='Footprint'||b.value!==null||!a.value||a.keyVisible||a.valueVisible||
      !same(a,{...b,value:a.value,...(b.valueVisible?{valueVisible:false}:{})}))throw Error('Non-binding change '+head.id);
  const comp=model.components.find(c=>c.id===a.parentId);
  const field=comp?.attrs.find(f=>f.key==='Footprint');
  const props=Object.values(authoritativeNetlist.components).find(p=>p.props.Designator===comp?.designator)?.props;
  if(!field||!props||props.Footprint!==field.value||!same(lookup(field.value),lookup(a.value)))
   throw Error('Unproven land pattern '+head.id);
  if(comp.attrs.some(f=>f.valueVisible&&String(f.value).includes('{Footprint')))throw Error('Dependent label '+comp.designator);
  field.value=a.value;field.valueVisible=a.valueVisible;field.bbox=null;
  changed.push(comp.designator);
 }
 if(!changed.length)throw Error('No binding changes');
 for(const [id,binding] of cache){
  const c=model.components.find(c=>c.id===id);
  const lib=evidence.find(f=>f.footprintUuid===binding.uuid);
  if(!c||!changed.includes(c.designator)||c.attrs.find(f=>f.key==='Footprint')?.value!==binding.uuid||
     !lib?.sourceText.split('\n').some(row=>row.startsWith('{"type":"META"')&&
       JSON.parse(row.split('||')[1].replace(/\|$/,'')).title===binding.name))
    throw Error('Unverified footprint cache '+id);
 }
 const nets={};
 for(const c of model.components){
  const n=baselineNets[c.designator];
  if(!n||!same(new Set(c.pins.map(p=>String(p.num))),new Set(Object.keys(n))))throw Error('Missing pin evidence '+c.designator);
  nets[c.designator]=structuredClone(n);
 }
 // Zero-length lines can be native endpoint anchors. Prove and retain all
 // of them in the measured model, even though they add no routed length.
 const segments=xs=>xs.map(q=>JSON.stringify(q)).sort();
 const src=before.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup).map(({atom:a})=>[a.startX,-a.startY,a.endX,-a.endY]);
 if(!same(segments(src),segments(model.wires.map(w=>w.line))))throw Error('Measured wire inventory differs from source');
 return {model,nets,evidence:{changed,sourceDerived:true,connectivity:'identical terminals and wires'}};
}
