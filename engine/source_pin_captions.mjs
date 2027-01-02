import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {readRecords} from './source_transaction.mjs';
import {markerTextFindings,markerRadius,pinEdgeFindings} from './pin_geometry.mjs';

// A page override inherits the anchor from the symbol, even when the saved
// ATTR provides x/y. Fit the number between horizontal pin rows using only
// native text alignment and size. Runtime alignMode codes here describe
// pin attributes, not the wire-label enumeration.
const key='Pin Number';
const mode={LEFT_TOP:1,LEFT_BOTTOM:3,CENTER_BOTTOM:6,RIGHT_TOP:7,RIGHT_BOTTOM:9};
const near=(a,b)=>Number.isFinite(a)&&Math.abs(a-b)<0.011;
function unique(items,role){
 if(items.length!==1)throw Error('Expected exactly one '+role);
 return items[0];
}
function fit(pin,label){
 const box=label.bbox,dy=label.y-pin.y;
 const side=pin.rot===180?'RIGHT':'LEFT',align=side+(dy<0?'_TOP':'_BOTTOM');
 if(!pin.id||!pin.pinLabelsVerified||![180,0].includes(pin.rot)||label.rotation!==0||
   !box||!near(label.x,side==='RIGHT'?box.maxX:box.minX)||!near(label.y,box.minY)||
   ![null,undefined,mode[side+'_BOTTOM']].includes(label.alignMode)||
   String(label.value)!==String(pin.num)||Math.abs(dy)<0.5||Math.abs(dy)>1.5)
   throw Error('Unverified pin caption pose: '+pin.num);
 const height=box.maxY-box.minY;
 if(height<7.99||!near(height,label.fontSize??8))throw Error('Uncalibrated pin font: '+pin.num);
 return {parentId:pin.id,key,value:label.value,keyVisible:false,valueVisible:true,
   x:label.x,y:-label.y,rotation:0,align,fontSize:8,fontFamily:null,color:null,fillColor:null,
   italic:false,fontWeight:false,underline:false,strikeout:false,locked:false};
}

export function planPinCaptions(records,{model,owner,pinOwners,cellRegions}){
 const c=unique(model.components.filter(c=>c.designator===owner),'pin bank owner');
 const cell=unique(cellRegions.filter(r=>r.members.includes(owner)),'pin bank cell');
 const pins=c.pins.filter(p=>p.rot===0||p.rot===180);
 const add=[],seen=new Set(records.map(r=>r.head.id));
 let ticket=Math.max(0,...records.map(r=>r.head.ticket||0));
 for(const p of pins){
  if(pinOwners[p.id]!==c.id||records.some(r=>r.atom.parentId===p.id&&r.atom.key===key))
   throw Error('Unverified or previously overridden pin: '+p.num);
  const a=unique(p.labels.filter(a=>a.key===key),'visible pin number');
  const atom={...fit(p,a),zIndex:ticket+1},id=createHash('sha256').update('number:'+p.id).digest('hex').slice(0,16);
  if(seen.has(id))throw Error('Pin caption id collision');
  seen.add(id);
  const adjacent=pins.filter(q=>q.rot===p.rot&&q.x===p.x&&q!==p&&(q.y-p.y)*(a.y-p.y)>0);
  if(adjacent.some(q=>Math.abs(q.y-a.y)<atom.fontSize+0.5))throw Error('Pin bank lacks typography clearance: '+p.num);
  add.push({head:{type:'ATTR',id,ticket:++ticket},atom});
 }
 if(add.length<2)throw Error('Expected a pin bank');
 return {add,stage:{name:cell.id,roots:[c.id]},note:'Fit visible pin numbers within their row pitch',
  validate:s=>{
   const actual=new Map(readRecords(s).map(r=>[r.head.id,r.atom]));
   return {pass:add.every(r=>isDeepStrictEqual(actual.get(r.head.id),r.atom)),pins:add.length};
  }};
}

// A caption scales about its native corner. For every intersecting X,
// derive the largest size separating the boxes along at least one axis.
function clearMarker(c,p,l,prior,zIndex){
 const hits=markerTextFindings({components:[c]}).filter(h=>h.captionId===l.id);
 if(!hits.length)throw Error('Unverified pin caption style without marker '+l.id);
 const b=l.bbox,vertical=l.rotation===90,align=Object.keys(mode).find(k=>mode[k]===l.alignMode);
 if(!p.pinLabelsVerified||!p.id||!l.id||String(l.value)!==String(p.num)||!align||
   ![0,90].includes(l.rotation)||(l.fontSize??8)!==8||
   !near(vertical?b.maxX-b.minX:b.maxY-b.minY,8)||
   ![b.minX,b.maxX].some(x=>near(x,l.x))||![b.minY,b.maxY].some(y=>near(y,l.y)))
  throw Error('Uncalibrated marker caption '+p.num);
 const reach=(anchor,lo,hi,center)=>{
  const span=hi-lo;
  const gap=(near(lo,anchor)?center-anchor:anchor-center)-markerRadius-0.04;
  return gap>0?8*gap/span:0;
 };
 const fontSize=Math.floor(Math.min(...hits.map(({at:[x,y]})=>Math.max(
  reach(l.x,b.minX,b.maxX,x),reach(l.y,b.minY,b.maxY,y)))));
 if(!(fontSize>=5&&fontSize<8))throw Error('Insufficient space for pin number '+p.num);
 const bbox=Object.fromEntries(['minX','minY','maxX','maxY'].map(k=>{
  const origin=k.endsWith('X')?l.x:l.y;
  return [k,origin+(b[k]-origin)*fontSize/8];
 }));
 const atom={parentId:p.id,key,value:l.value,keyVisible:false,valueVisible:true,
  x:l.x,y:-l.y,rotation:l.rotation,align,fontSize,fontFamily:null,color:null,fillColor:null,
  italic:false,fontWeight:false,underline:false,strikeout:false,locked:false,zIndex};
 if(prior){
  if(prior.head.id!==l.id||!near(prior.atom.x,l.x)||!near(prior.atom.y,-l.y)||
    !isDeepStrictEqual({...atom,fontSize:8,x:prior.atom.x,y:prior.atom.y},prior.atom))
   throw Error('Unexpected existing caption '+l.id);
  return {atom:{...prior.atom,fontSize},label:{...l,bbox,fontSize}};
 }
 return {atom,label:{...l,bbox,fontSize}};
}

// A vertical number above an in-body name can face inward only when
// its full rotated box fits between the two at the original anchor.
function inwardNumber(c,p,l,zIndex){
 const b=l.bbox;
 if(!p.pinLabelsVerified||!p.id||!l.id||String(l.value)!==String(p.num)||
    p.rot!==90||l.rotation!==90||l.alignMode!==3||!near(l.x,b.maxX)||!near(l.y,b.minY)||
    !near(b.maxX-b.minX,8)||(l.fontSize??8)!==8||!Number.isSafeInteger(zIndex)||zIndex<0||
    !pinEdgeFindings({components:[c]}).some(d=>d.captionId===l.id))
   throw Error('Uncalibrated edge caption '+p.num);
 const name=unique(p.labels.filter(t=>t.key==='Pin Name'),'adjacent pin name');
 const extent=b.maxY-b.minY;
 const room=l.y-name.bbox.maxY-0.5;
 const center=room*8/extent<5;
 const reach=center?2*Math.min(room,p.y-p.len-l.y-0.15):room;
 const fontSize=Math.min(8,Math.floor(reach*8/extent));
 if(!(fontSize>=5&&l.y<p.y-p.len-0.5))throw Error('Insufficient space at edge '+p.num);
 const maxY=l.y+(center?extent*fontSize/16:0);
 const bbox={maxX:l.x,maxY,minX:l.x-fontSize,minY:maxY-extent*fontSize/8};
 for(const q of c.pins)for(const t of q.labels??[]){
  const d=t.bbox;
  if(t!==l&&d.minX<bbox.maxX&&bbox.minX<d.maxX&&d.minY<bbox.maxY&&bbox.minY<d.maxY)
    throw Error('Adjacent caption collision '+q.num);
 }
 return {atom:{parentId:p.id,key,value:l.value,keyVisible:false,valueVisible:true,
  x:l.x,y:-l.y,rotation:90,align:center?'CENTER_BOTTOM':'RIGHT_BOTTOM',fontSize,fontFamily:null,color:null,fillColor:null,
  italic:false,fontWeight:false,underline:false,strikeout:false,locked:false,zIndex},
  label:{...l,bbox,fontSize,alignMode:center?6:9}};
}

export function planMarkerClearance(records,{model,owner,pinOwners,cellRegions,edge=false}){
 const c=unique(model.components.filter(c=>c.designator===owner),'marker owner');
 const cell=unique(cellRegions.filter(r=>r.members.includes(owner)),'marker cell');
 const hits=new Set((edge?pinEdgeFindings:markerTextFindings)({components:[c]}).map(h=>h.captionId));
 const add=[],edit=new Map(),seen=new Set(records.map(r=>r.head.id));
 let ticket=Math.max(0,...records.map(r=>r.head.ticket||0));
 for(const p of c.pins){
  if(!p.labels?.some(l=>hits.has(l.id)))continue;
  const l=unique(p.labels.filter(l=>l.key===key&&hits.has(l.id)),'obstructed pin number');
  const existing=records.filter(r=>r.atom.parentId===p.id&&r.atom.key===key);
  if(pinOwners[p.id]!==c.id||existing.length>1)throw Error('Ambiguous marker owner '+p.id);
  const prior=existing[0];
  if(edge&&prior)throw Error('Existing edge override '+l.id);
  const {atom}=edge?inwardNumber(c,p,l,ticket+1):clearMarker(c,p,l,prior,prior?prior.atom.zIndex:ticket+1);
  if(prior)edit.set(prior.head.id,atom);
  else{
   const id=createHash('sha256').update('number:'+p.id).digest('hex').slice(0,16);
   if(seen.has(id))throw Error('Pin caption id collision');
   seen.add(id);
   add.push({head:{type:'ATTR',id,ticket:++ticket},atom});
  }
 }
 if(!hits.size||hits.size!==add.length+edit.size)throw Error('Incomplete marker clearance');
 return {add,edit,stage:{name:cell.id,roots:[c.id]},note:edge?'Clear pin numbers from body edges':'Clear native markers without moving terminals',
  validate:s=>{
   const actual=new Map(readRecords(s).map(r=>[r.head.id,r.atom]));
   return {pass:add.every(r=>isDeepStrictEqual(actual.get(r.head.id),r.atom))&&
    [...edit].every(([id,a])=>isDeepStrictEqual(actual.get(id),a)),pins:hits.size};
  }};
}

// Do not let a new source ATTR silently inherit the old rendered box.
// Only the calibrated page format is eligible. The geometry donor retains
// its identity until the new page attribute is materialized on reload.
export function projectPinCaptions(before,after,parts){
 const index=new Map();
 // A newly marked pin and its caption can be repaired in one transaction.
 // Inspect the candidate marker against the measured, unmoved label donor.
 const states=new Map();
 for(const {head,atom:a} of after.records)if(head.type==='ATTR'&&a.key==='NO_CONNECT'){
  if(states.has(a.parentId))throw Error('Duplicate marker state: '+a.parentId);
  states.set(a.parentId,String(a.value).toLowerCase()==='yes');
 }
 for(const original of parts.values()){
  const c={...original,pins:original.pins.map(p=>states.has(p.id)?{...p,noConnected:states.get(p.id)}:p)};
  for(const p of c.pins)if(p.id)index.set(p.id,{c,p});
 }
 const changes=new Map();
 for(const row of after.records){
  if(row.head.type!=='ATTR'||row.atom.key!==key)continue;
  const a=row.atom,prior=before.byId.get(row.head.id);
  if(prior&&isDeepStrictEqual(prior.atom,a))continue;
  // The page API can omit the index inherited from the symbol, whereas
  // a portable archive requires an integer. Keep all styling and anchors.
  if(prior&&prior.atom.zIndex==null&&Number.isSafeInteger(a.zIndex)&&a.zIndex>=0&&
    isDeepStrictEqual({...prior.atom,zIndex:a.zIndex},a))continue;
  const item=index.get(a.parentId);
  if(prior&&item){
   const pose=after.byId.get(item.c.id)?.atom,old=before.byId.get(item.c.id)?.atom;
   if(pose&&old&&isDeepStrictEqual({...prior.atom,x:a.x,y:a.y},a)&&
      near(a.x-prior.atom.x,pose.x-old.x)&&near(a.y-prior.atom.y,pose.y-old.y))continue;
  }
  if(!item||changes.has(a.parentId))throw Error('Unsupported pin caption override: '+a.parentId);
  const {p,c}=item,label=unique(p.labels.filter(t=>t.key===key),'pin number donor');
  if(!prior&&p.rot===90&&a.rotation===90&&label.alignMode===3&&['RIGHT_BOTTOM','CENTER_BOTTOM'].includes(a.align)){
   const projected=inwardNumber(c,p,label,a.zIndex);
   if(!isDeepStrictEqual(a,projected.atom))throw Error('Unverified edge caption style: '+p.id);
   changes.set(p.id,projected.label);
   continue;
  }
  if(a.fontSize<8){
   if(!prior&&(!Number.isSafeInteger(a.zIndex)||a.zIndex<0))throw Error('Missing marker caption index');
   const projected=clearMarker(c,p,label,prior,a.zIndex);
   if(!isDeepStrictEqual(a,projected.atom))throw Error('Unverified pin caption style: '+p.id);
   changes.set(p.id,projected.label);
   continue;
  }
  if(prior)throw Error('Unsupported pin caption override: '+a.parentId);
  const fitted=fit(p,label);
  if(Number.isSafeInteger(a.zIndex)&&a.zIndex>=0)fitted.zIndex=a.zIndex;
  if(!isDeepStrictEqual(a,fitted))throw Error('Unverified pin caption style: '+c.designator+'.'+p.num);
  const height=label.bbox.maxY-label.bbox.minY;
  const width=(label.bbox.maxX-label.bbox.minX)*a.fontSize/height;
  const x=label.x-(p.rot===180?width:0),y=label.y-(a.align.endsWith('_TOP')?a.fontSize:0);
  changes.set(p.id,{...label,fontSize:a.fontSize,alignMode:mode[a.align],
    bbox:{minX:x,minY:y,maxX:x+width,maxY:y+a.fontSize}});
 }
 for(const r of before.records)if(r.head.type==='ATTR'&&r.atom.key===key&&
   after.byId.has(index.get(r.atom.parentId)?.c.id)&&after.byId.get(r.head.id)?.atom.key!==key)
  throw Error('Missing pin caption override: '+r.atom.parentId);
 return changes;
}

// A missing or hidden attribute could also remove the old collision.
// Check the full measured text on the persisted pin, independent of DRC.
export function verifyPinCaptionReadback(plan,model){
 const edited=plan.edit instanceof Map?[...plan.edit].filter(([,a])=>a.key===key&&a.fontSize<8)
  .map(([id,atom])=>({head:{type:'ATTR',id},atom})):[];
 for(const r of [...(plan.add??[]),...edited]){
  if(r.head.type!=='ATTR'||![key,'Pin Name'].includes(r.atom.key))continue;
  const a=r.atom;
  const pin=unique(model.components.flatMap(c=>c.pins).filter(p=>p.id===a.parentId),'reloaded pin '+a.parentId);
  const label=unique(pin.labels.filter(l=>l.key===a.key),'reloaded caption '+a.parentId);
  if(!pin.pinLabelsVerified||label.id!==r.head.id||label.value!==a.value||
    String(a.key===key?pin.num:pin.name)!==String(a.value)||label.alignMode!==mode[a.align]||
    label.fontSize!==a.fontSize||!near(label.x,a.x)||!near(label.y,-a.y)||
    label.rotation!==a.rotation||
    !(a.rotation===90?
      near(label.bbox.maxX-label.bbox.minX,a.fontSize)&&near(a.align.endsWith('_TOP')?label.bbox.minX:label.bbox.maxX,label.x):
      near(label.bbox.maxY-label.bbox.minY,a.fontSize)&&near(a.align.endsWith('_TOP')?label.bbox.maxY:label.bbox.minY,label.y)))
      throw Error('Pin number readback differs at '+a.parentId);
 }
}

// An inherited caption can take a new attribute id after a page override.
// Preserve its logical identity in the twin. The post-save audit checks
// the actual new id against the page, including the pin name.
export function nativePinCaptions(before,after,parts,readback){
 const {geometry,pageSource,doc}=readback?.value??{};
 if(!readback?.ok||doc?.documentType!==1||!geometry?.components||!pageSource||
   after.records.find(r=>r.head.type==='DOCHEAD')?.atom.uuid!==doc.uuid)throw Error('Native pin capture document mismatch');
 const native=new Map(readRecords(pageSource).map(r=>[r.head.id,r.atom]));
 const out=new Map(),pins=new Map();
 for(const c of parts.values())for(const p of c.pins)pins.set(p.id,{c,p});
 for(const {head,atom:a} of after.records){
  if(head.type!=='ATTR'||!['Pin Number','Pin Name'].includes(a.key)||isDeepStrictEqual(a,before.byId.get(head.id)?.atom))continue;
  const {c,p}=pins.get(a.parentId)??{};
  const fail=()=>{throw Error('Unverified native pin caption '+a.parentId+' '+a.key+' at '+a.x+','+a.y)};
  if(!p?.pinLabelsVerified||!c||a.keyVisible||!a.valueVisible||a.fontSize<5)fail();
  const clean=atom=>({...atom,zIndex:undefined});
  if(!isDeepStrictEqual(clean(native.get(head.id)),clean(a)))fail();
  const sample=unique(geometry.components.filter(t=>t.id===c.id&&t.designator===c.designator),'measured component');
  const q=unique(sample.pins.filter(t=>t.id===p.id&&t.num===p.num),'measured pin');
  const old=unique(p.labels.filter(t=>t.key===a.key),'original caption');
  const tag=unique(q.labels.filter(t=>t.key===a.key&&t.id===head.id),'measured caption');
  const b=tag.bbox;
  if(!q.pinLabelsVerified||!near(q.x,p.x)||!near(q.y,p.y)||p.rot!==q.rot||
    !near(tag.x,old.x)||!near(tag.y,old.y)||!near(a.x,tag.x)||!near(-a.y,tag.y)||
    tag.value!==old.value||tag.value!==a.value||tag.alignMode!==mode[a.align]||
    tag.fontSize!==a.fontSize||tag.rotation!==a.rotation||!b||!(b.maxX>b.minX&&b.maxY>b.minY)||
    !near(a.rotation===90?b.maxX-b.minX:b.maxY-b.minY,a.fontSize)||out.has(old.id))fail();
  out.set(old.id,{...tag,id:old.id});
 }
 for(const r of before.records)if(r.head.type==='ATTR'&&['Pin Number','Pin Name'].includes(r.atom.key)&&
   after.byId.get(r.head.id)?.atom.key!==r.atom.key)throw Error('Missing native caption '+r.head.id);
 return out;
}
