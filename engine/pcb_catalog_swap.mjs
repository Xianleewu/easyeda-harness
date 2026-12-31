import {readRecords} from './source_transaction.mjs';

// A routed substitution preserves the schematic identity and every numbered pad.
// Coordinates of the new land pattern come from the official library object.
export function projectSwap(edit,spec) {
 const {ref,from,device,footprint,source,x,y,layer,rotation,body,label}=spec;
 const records=readRecords(source),head=records[0]?.atom;
 const c=edit.next.components.find(o=>o.ref===ref);
 const part=edit.kept.find(r=>r.head.type==='COMPONENT'&&r.head.id===c?.id)?.atom;
 if(!part||part.locked||c.footprint?.uuid!==from||edit.moved.some(m=>m.id===c.id)||
   !part.attrs?.['Unique ID']||head?.docType!=='FOOTPRINT'||head.uuid!==footprint.uuid||
   !device.libraryUuid||!device.uuid||!device.name||!footprint.name||!device.supplierId||
   ![x,y,label.x,label.y,...body].every(Number.isFinite)||body.length!==4||
   ![1,2].includes(layer)||![0,180].includes(rotation))throw Error('Unbound catalog substitution '+ref);
 const dx=layer===2?-1:1;
 const turn=rotation===180?-1:1;
 const box=(X,Y,w,h)=>({minX:X-w/2,maxX:X+w/2,minY:Y-h/2,maxY:Y+h/2});
 const prior=new Map(c.pads.map(p=>[p.number,p.net||'']));
 if(!prior.size||prior.size!==c.pads.length)throw Error('Ambiguous pad identity '+ref);
 const padRows=records.filter(r=>r.head.type==='PAD');
 const pads=padRows.map(({head:h,atom:a})=>{
  const n=a.num,d=a.defaultPad,X=x+turn*dx*a.centerX,Y=y+turn*a.centerY;
  if(!n||!prior.has(n)||![1,12].includes(a.layerId)||a.padAngle%180||
    ![X,Y,d?.width,d?.height].every(Number.isFinite)||Math.min(d.width,d.height)<=0||
    !!a.hole!==(a.layerId===12)||!['RECT','ELLIPSE'].includes(d.padType)||
    (a.hole&&(!a.plated||a.hole.holeType!=='ROUND')))throw Error('Unsupported or unmatched pad '+ref+'.'+n);
  const net=prior.get(n);prior.delete(n);
  const bbox=box(X,Y,d.width,d.height);
  if(bbox.minX<x+body[0]||bbox.maxX>x+body[2]||bbox.minY<y+body[1]||bbox.maxY>y+body[3])
    throw Error('Pad outside library bounds '+n);
  return {number:n,id:c.id+h.id,net,layer:a.hole?12:layer,type:0,hole:a.hole?['ROUND',a.hole.width,a.hole.height]:null,x:X,y:Y,bbox};
 });
 if(prior.size)throw Error('Missing replacement pads '+[...prior]);
 const labels=edit.next.designators.filter(l=>l.parent===c.id&&l.visible);
 if(labels.length!==1)throw Error('No unique designator '+ref);
 const a=labels[0],w=a.bbox.maxX-a.bbox.minX,h=a.bbox.maxY-a.bbox.minY;
 Object.assign(a,{...label,layer:layer+2,bbox:box(label.x+dx*w/2,label.y+h/2,w,h)});
 Object.assign(c,{pads,layer,rotation,x,y,footprint,bbox:{minX:x+body[0],minY:y+body[1],maxX:x+body[2],maxY:y+body[3]}});
 Object.assign(part,{layerId:layer,x,y,angle:rotation});
 part.attrs.DeviceName=JSON.stringify({name:device.name,uuid:device.uuid,source:''});
 const byNum=new Map(padRows.map(r=>[r.atom.num,r.head.id]));
 if(part.pinSwap||Object.values(part.pinSwapInfo||{}).some(x=>x.pinClass||x.differentialPairClass))throw Error('Preserve custom pin classes before replacement');
 part.pinSwapInfo=Object.fromEntries(pads.map(p=>[p.id,{pinClass:'',differentialPairClass:''}]));
 for(const r of edit.kept){
  if(r.head.type==='ATTR'&&r.atom.parentId===c.id){
   const b=r.atom;b.layerId=layer+2;b.mirror=layer===2;
   if(b.key==='Footprint')b.value=footprint.uuid;
   if(b.key==='Device')b.value=device.uuid;
   if(b.key==='Designator')Object.assign(b,label,{angle:0});
  }
  if(r.head.type==='PAD_NET'){
   const id=JSON.parse(r.head.id);
   if(id[1]!==c.id)continue;
   if(!byNum.has(id[2])||pads.find(p=>p.number===id[2]).net!==(r.atom.padNet||''))throw Error('Source pin mismatch '+id[2]);
   id[3]=byNum.get(id[2]);r.head.id=JSON.stringify(id);
  }
 }
 return {device,footprint,alreadyImported:from===footprint.uuid,old:c.id,ref,channel:part.attrs['Channel ID'],uid:part.attrs['Unique ID'],x,y,layer,rotation,
   pads:pads.map(({number,x,y,net,layer})=>({number,x,y,net,layer})),label:{...label,fontSize:a.fontSize,lineWidth:a.lineWidth}};
}

// Preserve the instance channel and netlist identity through the editor's
// schematic import. Validate the complete mirrored pin pattern before routing.
async function placeNative(s){
 if(!eda.sys_Environment.isOnlineMode())throw Error('Online project required');
 const api=eda.pcb_PrimitiveComponent,old=await api.get(s.old);
 if(old?.getState_UniqueId()!==s.uid||old.getState_Designator()!==s.ref)throw Error('Stale placement '+s.ref);
 if(!s.alreadyImported)throw Error('Synchronize the footprint before starting a copper transaction');
 const parts=(await api.getAll()).filter(c=>c.getState_Designator()===s.ref);
 if(parts.length!==1||parts[0].getState_UniqueId()!==s.uid||parts[0].getState_Footprint()?.uuid!==s.footprint.uuid)
  throw Error('Import identity mismatch '+JSON.stringify(parts.map(c=>[c.getState_UniqueId(),c.getState_Footprint()])));
 const id=parts[0].getState_PrimitiveId();
 if(!await eda.pcb_PrimitiveComponent.modify(id,{layer:s.layer,x:s.x,y:s.y,rotation:(s.rotation+(s.layer===2?180:0))%360}))throw Error('Mounting face change refused');
 const fresh=await api.get(id),pins=await fresh.getAllPins();
 if(pins.length!==s.pads.length||!s.pads.every(p=>pins.some(v=>v.getState_PadNumber()===p.number&&
    v.getState_Layer()===p.layer&&Math.hypot(v.getState_X()-p.x,v.getState_Y()-p.y)<.1)))throw Error('Import geometry mismatch '+JSON.stringify([fresh.getState_Rotation(),pins[0].getState_X(),pins[0].getState_Y()]));
 const fp=fresh.getState_Footprint(),raw=fresh.getState_Component(),device=raw?.uuid?.uuid?{...raw,...raw.uuid}:raw;
 if(fp?.uuid!==s.footprint.uuid||device?.uuid!==s.device.uuid||fp.name!==s.footprint.name||device?.name!==s.device.name||
   fresh.getState_Layer()!==s.layer)throw Error('Unexpected catalog identity '+JSON.stringify({device,fp}));
 return {id,fp,device,rotation:fresh.getState_Rotation(),box:await eda.pcb_Primitive.getPrimitivesBBox([id])};
}
async function connectNative(s,id){
 const api=eda.pcb_PrimitiveComponent;
 const lookup=new Map(s.pads.map(p=>[p.number,p.net]));
 const a=eda.pcb_PrimitiveAttribute;
 for(const t of await a.getAll(id)){
  if(t.getState_Key()==='Designator'){
   if(!await eda.pcb_PrimitiveAttribute.modify(t.getState_PrimitiveId(),{...s.label,layer:s.layer+2,alignMode:3,rotation:0,mirror:s.layer===2,valueVisible:true}))throw Error('Designator position rejected');
  }else if(t.getState_Key()==='Name'&&t.getState_ValueVisible()){
   if(!await eda.pcb_PrimitiveAttribute.modify(t.getState_PrimitiveId(),{valueVisible:false}))throw Error('Unexpected name visibility');
  }
 }
 const latest=await api.get(id);
 const pads=await latest.getAllPins();
 if(pads.length!==lookup.size||pads.some(p=>(p.getState_Net()||'')!==lookup.get(p.getState_PadNumber())))throw Error('Native net mismatch');
 return {id,uid:latest.getState_UniqueId(),ref:latest.getState_Designator(),fp:latest.getState_Footprint(),device:latest.getState_Component()};
}

export const nativePlacement=s=>'try{return await ('+placeNative.toString()+')('+JSON.stringify(s)+');}catch(e){return {issue:String(e.message||e).slice(0,640)}}';
export const nativeConnection=(s,id)=>'try{return await ('+connectNative.toString()+')('+JSON.stringify(s)+','+JSON.stringify(id)+');}catch(e){return {issue:String(e.message||e).slice(0,640)}}';
function belongs(r,id){
 return r.head.type==='COMPONENT'?r.head.id===id:r.head.type==='ATTR'?r.atom.parentId===id:
  r.head.type==='PAD_NET'&&JSON.parse(r.head.id)[1]===id;
}
export function bindNativeRows(planned,actual,s,placed,connected){
 const {id,fp,device,rotation}=placed;
 const rows=readRecords(actual);
 if(!id||!connected?.id||connected.id!==id||connected.uid!==s.uid||connected.ref!==s.ref||
   connected.fp.uuid!==fp.uuid||(connected.device.uuid.uuid??connected.device.uuid)!==device.uuid||
   (id!==s.old&&(rows.some(r=>belongs(r,s.old))||planned.some(r=>belongs(r,id)))))throw Error('Ambiguous replacement identity');
 const items=rows.filter(r=>belongs(r,id)),part=items.find(r=>r.head.type==='COMPONENT')?.atom;
 const attrs=new Map(items.filter(r=>r.head.type==='ATTR').map(r=>[r.atom.key,r.atom]));
 const label=attrs.get('Designator');
 if(!part||part.attrs["Channel ID"]!==s.channel||part.attrs['Unique ID']!==s.uid||part.x!==s.x||part.y!==s.y||part.layerId!==s.layer||
    (part.angle-rotation)%360||label?.value!==s.ref||!label.valueVisible||label.layerId!==s.layer+2||
    Math.hypot(label.x-s.label.x,label.y-s.label.y)>.1||
    attrs.get('Device')?.value!==device.uuid||attrs.get('Footprint')?.value!==fp.uuid)
  throw Error('Source binding mismatch '+JSON.stringify([part?.attrs,part?.angle,label,attrs.get('Device')?.value,attrs.get('Footprint')?.value]));
 const nets=new Map(s.pads.map(p=>[p.number,p.net]));
 for(const r of items.filter(r=>r.head.type==='PAD_NET')){
  const n=JSON.parse(r.head.id)[2];
  if(nets.get(n)!==(r.atom.padNet||''))throw Error('Unverified source pad '+n);
  nets.delete(n);
 }
 if([...nets.values()].some(Boolean))throw Error('Missing pad assignments');
 return [...planned.filter(r=>!belongs(r,s.old)),...items];
}

// Predict only the single "Import Changes" item proven to be the old
// footprint. Never change the original native DRC or any post-write check.
export function projectNetlistRepair(before,next,swap,netlist){
 const findings=before.drc?.findings;
 const stale=before.components.find(b=>b.ref===swap.ref);
 const linked=swap.alreadyImported&&stale?.footprint.uuid===swap.footprint.uuid&&
   stale.layer!==swap.layer&&stale.id===swap.old;
 const mismatch=findings?.length===1&&findings[0].errorType==='Netlist Error'&&findings[0].ruleName==='Import Changes';
 if(!before.drc?.verified||!Array.isArray(findings)||!(linked||mismatch)||!netlist?.projectId||netlist.projectId!==before.document.parentProjectUuid)
  throw Error('Expected one native import mismatch and the project netlist');
 const wanted=new Map(Object.values(netlist.components).map(c=>[c.props.Designator,c]));
 if(wanted.size!==Object.keys(netlist.components).length)throw Error('Duplicate netlist reference');
 for(const c of next.components){
  const n=wanted.get(c.ref);
  if(!n||c.footprint.uuid!==n.props.Footprint||!n.pinInfoMap)throw Error('Footprint disagrees with netlist '+c.ref);
  if(c.ref===swap.ref&&(n.props.Device!==swap.device.uuid||n.props['Supplier Part']!==swap.device.supplierId||
     n.props['Unique ID']!==swap.uid||(!linked&&stale?.footprint.uuid===n.props.Footprint)))
   throw Error('Replacement device mismatch '+c.ref);
  const unmapped=new Set(Object.keys(n.pinInfoMap));
  for(const p of c.pads){
   if(!Object.hasOwn(n.pinInfoMap,p.number)||(n.pinInfoMap[p.number].net||'')!==(p.net||''))
    throw Error('Pad mismatch '+c.ref+'.'+p.number);
   unmapped.delete(p.number);
  }
  if(unmapped.size)throw Error('Unmapped symbol pins '+c.ref+' '+[...unmapped]);
  wanted.delete(c.ref);
 }
 if(wanted.size)throw Error('Missing fitted parts '+[...wanted.keys()]);
 if(linked){
  // Only the displaced pads, their slots and the former tracks can be
  // projected. Other native errors must still block this batch.
  const actual=new Set(stale.pads.map(p=>swap.ref+'_'+p.number));
  actual.add(swap.ref);
  for(const issue of findings){
   if(issue.errorType==='Connection Error')continue;
   if(issue.errorType==='Clearance Error'&&[issue.obj1,issue.obj2].some(o=>{
    const name=o?.suffix?.split(': ').at(-1);
    return actual.has(name)||(o?.typeName==='Slot Region'&&swap.holes?.some(id=>name?.endsWith(id)));
   }))continue;
   throw Error('Unrelated import DRC '+JSON.stringify(issue).slice(0,280));
  }
 }
 return {...next,drc:{...next.drc,findings:[],projection:'validated replacement outline, all component pins, complete new copper and slot clearances'}};
}
