import {componentBinding} from './source_binding_identity.mjs';
import {projectPinCaptions,nativePinCaptions} from './source_pin_captions.mjs';
import { readRecords } from './source_transaction.mjs';
import { localGeom, placeGeom } from './local_geom.mjs';
import { calibrateFont } from './source_labels.mjs';
import { recoverConnectivity } from './connectivity_recover.mjs';
import {isDeepStrictEqual} from 'node:util';

function indexSource(source) {
  const records=readRecords(source),byId=new Map(),attrs=new Map(),lines=new Map();
  for(const r of records){
    if(r.head.id)byId.set(r.head.id,r);
    if(r.head.type==='ATTR'&&r.atom.parentId){if(!attrs.has(r.atom.parentId))attrs.set(r.atom.parentId,[]);attrs.get(r.atom.parentId).push(r);}
    if(r.head.type==='LINE'&&r.atom.lineGroup){if(!lines.has(r.atom.lineGroup))lines.set(r.atom.lineGroup,[]);lines.get(r.atom.lineGroup).push(r);}
  }
  for(const [id,fields] of attrs)for(const {atom} of fields)
    if(atom.value==='')atom.value=componentBinding(byId.get(id)?.atom,atom);
  return{records,byId,attrs,lines};
}

const attrValue=(index,id,key)=>index.attrs.get(id)?.find(r=>r.atom.key===key)?.atom.value;
const visible=a=>a?.valueVisible===true||a?.keyVisible===true;
// The editor can bind a flag via a hidden electrical attribute and paint
// its caption with Name. Associate the measured box only with the actual
// rendered child, never the hidden binding.
function flagCaption(index,id){
  const labels=(index.attrs.get(id)||[]).map(r=>r.atom).filter(a=>
    (a.key==='Global Net Name'||a.key==='Name')&&a.valueVisible===true);
  if(labels.length>1)throw Error('Ambiguous visible net flag caption: '+id);
  return labels[0];
}
const donorKey=(index,record)=>JSON.stringify([record.atom.partId||'',attrValue(index,record.head.id,'Device')||'',
  attrValue(index,record.head.id,'Symbol')||'',attrValue(index,record.head.id,'Designator')?'part':attrValue(index,record.head.id,'Global Net Name')?'netflag':'unknown']);

function textBox(atom,font,donor,resolve=()=>undefined){
  if(!visible(atom)||!Number.isFinite(atom.x)||!Number.isFinite(atom.y))return null;
  const x=atom.x,y=-atom.y;
  const donorRendered=donor?.bbox&&donor.bbox.maxX>donor.bbox.minX&&donor.bbox.maxY>donor.bbox.minY;
  if(donorRendered&&donor.value===atom.value&&donor.x!=null&&donor.y!=null){
    if(donor.align!==undefined&&donor.align!==atom.align&&(atom.rotation??0)===0){
      const w=donor.bbox.maxX-donor.bbox.minX,h=donor.bbox.maxY-donor.bbox.minY,[hor,vert]=String(atom.align||'').split('_');
      const minX=['RIGHT','END'].includes(hor)?x-w:['CENTER','MIDDLE'].includes(hor)?x-w/2:x;
      const minY=vert==='BOTTOM'?y:vert==='TOP'?y-h:y-h/2;return {minX,minY,maxX:minX+w,maxY:minY+h};
    }
    const dx=x-donor.x,dy=y-donor.y;
    return{minX:donor.bbox.minX+dx,minY:donor.bbox.minY+dy,maxX:donor.bbox.maxX+dx,maxY:donor.bbox.maxY+dy};
  }
  const reference=/^=\{([^{}]+)\}$/.exec(String(atom.value??''));
  const resolved=reference?resolve(reference[1]):atom.value;
  const value=atom.valueVisible===true?(resolved??atom.value):atom.key;
  const w=Math.max(1,String(value??'').length)*font.charW,h=font.charH;
  const [hor='',vert='']=String(atom.align||'').toUpperCase().split('_');
  const minX=(hor==='RIGHT'||hor==='END')?x-w:(hor==='CENTER'||hor==='MIDDLE')?x-w/2:x;
  // Component-child Global Net Name follows the live EasyEDA Cartesian axis:
  // BOTTOM grows toward +Y (visually above), TOP toward -Y (visually below).
  // Wire NET text uses the ordinary text convention handled elsewhere.
  const minY=atom.key==='Global Net Name'
    ? (vert==='TOP'?y-h:vert==='BOTTOM'?y:y-h/2)
    : (vert==='TOP'?y-h:vert==='BOTTOM'?y:y-h/2);
  return{minX,minY,maxX:minX+w,maxY:minY+h};
}

const LIVE_ENRICHED_ATTR_KEYS=new Set(['LCSC Part Name','Supplier Footprint','Power(Watts)','Tolerance','Footprint','Name','Value','Manufacturer Part','Supplier Part','Voltage Rating']);

function candidateAttrs(index,id,donor,font,baselineIndex,resolvedAttrs={},captionSource=null,replacement=null){
  const donorByKey=new Map((donor?.attrs||[]).map(a=>[a.key,a]));
  const sourceAttrs=index.attrs.get(id)||[];
  const resolve=key=>sourceAttrs.find(r=>r.atom.key===key)?.atom.value??
    (Object.hasOwn(resolvedAttrs,key)?resolvedAttrs[key]:donorByKey.get(key)?.value);
  const originalAttrs=baselineIndex?.attrs.get(donor?.id||id)||[];
  const out=sourceAttrs.map(r=>{
    const a=r.atom;
    let d=donorByKey.get(a.key);
    let original=originalAttrs.find(s=>s.atom.key===a.key)?.atom;
    // A reference can change its rendered length while the expression stays
    // byte-identical. Never reuse a measured box after its dependency changes.
    const ref=a.valueVisible && /^=\{([^{}]+)\}$/.exec(original?.value??'')?.[1];
    if(ref && d?.value===original.value){
      const prior=donorByKey.get(ref)?.value;
      const fields=originalAttrs.filter(r=>r.atom.key===ref);
      const current=sourceAttrs.filter(r=>r.atom.key===ref);
      if(a.value===original.value && (resolve(ref)!==prior ||
          fields.length!==current.length || current.length>1 ||
          (fields[0]?.atom.value!=null && current[0]?.atom.value==null))){
        if(font.requireRendered)throw Error('VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN: '+JSON.stringify({id,key:a.key,ref,before:prior,after:resolve(ref)}));
        d=undefined;
      }
    }
    // A catalog replacement can change the literal specification on an
    // existing symbol. Use only the measured caption of the exact new part.
    if(replacement&&a.key==='Specification'&&a.valueVisible===true&&original?.value!==a.value){
      const sample=(baselineIndex.attrs.get(replacement.id)||[]).find(s=>s.atom.key===a.key)?.atom;
      const measurement=replacement.attrs.find(t=>t.key===a.key);
      if(sample?.value===a.value&&measurement?.value===a.value&&sample.valueVisible&&measurement.valueVisible&&
        typeof a.value==='string'&&a.value.trim()&&!a.value.startsWith('=')&&
        !a.rotation&&!sample.rotation&&!a.keyVisible&&!sample.keyVisible){
        original=sample;d={...measurement,align:sample.align};
      }
    }
    const x=Number.isFinite(a.x)?a.x:null,y=Number.isFinite(a.y)?-a.y:null;
    let bbox=textBox(a,font,d,resolve);
    if(font.requireRendered&&visible(a)){
      const old=captionSource?.key===a.key?captionSource:original;
      const style=['fontFamily','fontSize','fontWeight','italic','underline','rotation','keyVisible','valueVisible'];
      if(!old||!d?.bbox||!(d.bbox.maxX>d.bbox.minX&&d.bbox.maxY>d.bbox.minY)||
       old.value!==a.value||style.some(k=>{const fallback=['fontWeight','italic','underline'].includes(k)?false:null;return (old[k]??fallback)!==(a[k]??fallback)}))
       throw Error(`VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN: ${JSON.stringify({id:r.head.id,key:a.key,at:[x,y]})}`);
      if(old.align!==a.align){
       if((a.rotation??0)!==0)throw Error('VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN: rotated alignment change');
       const w=d.bbox.maxX-d.bbox.minX,h=d.bbox.maxY-d.bbox.minY,[hor,vert]=String(a.align||'').split('_');
       const minX=['RIGHT','END'].includes(hor)?x-w:['CENTER','MIDDLE'].includes(hor)?x-w/2:x;
       const minY=vert==='BOTTOM'?y:vert==='TOP'?y-h:y-h/2;bbox={minX,minY,maxX:minX+w,maxY:minY+h};
      }
    }
    return{key:a.key,value:a.value,keyVisible:a.keyVisible,valueVisible:a.valueVisible,x,y,rotation:a.rotation==null?0:Number(a.rotation),bbox};
  });
  // EasyEDA omits some resolved library metadata from the document source but
  // returns it in live component geometry. Preserve only an explicit allowlist,
  // and only while the Symbol/Device identity is unchanged. If the attribute
  // existed in the baseline source and the transform removed it, that removal
  // is intentional and must stay removed.
  const candidateRecord=index.byId.get(id),donorRecord=baselineIndex?.byId.get(donor?.id);
  const verifiedClone=!baselineIndex?.byId.has(id)&&candidateRecord&&donorRecord&&
    donorKey(index,candidateRecord)===donorKey(baselineIndex,donorRecord);
  const beforeId=verifiedClone?donor.id:id;
  const beforeAttrs=baselineIndex?.attrs.get(beforeId)||[];
  const sameLibraryIdentity=['Symbol','Device'].every(key=>attrValue(index,id,key)===attrValue(baselineIndex,beforeId,key));
  if(sameLibraryIdentity)for(const key of LIVE_ENRICHED_ATTR_KEYS){
    if(key==='LCSC Part Name'&&!['Device','Symbol','Supplier Part'].every(k=>{
      const value=attrValue(index,id,k);
      return Boolean(value)&&value===attrValue(baselineIndex,beforeId,k);
    }))continue;
    const sourceAttr=sourceAttrs.find(r=>r.atom.key===key),beforeAttr=beforeAttrs.find(r=>r.atom.key===key);
    const inherited=donorByKey.get(key);
    if(!inherited)continue;
    if(!sourceAttr&&!beforeAttr)out.push(structuredClone(inherited));
    else if(sourceAttr&&beforeAttr&&sourceAttr.atom.value==null&&beforeAttr.atom.value==null){
      const target=out.find(a=>a.key===key);if(target){
        target.value=inherited.value;
        target.bbox=textBox({...sourceAttr.atom,value:inherited.value},font,inherited,resolve);
      }
    }
  }
	for(const [key,value] of Object.entries(resolvedAttrs)){
		const sourceAttr=sourceAttrs.find(r=>r.atom.key===key),target=out.find(a=>a.key===key);
		if(target){
			if(sourceAttr?.atom.value==null)target.value=value;
			if(sourceAttr&&sourceAttr.atom.value==null)
				target.bbox=textBox({...sourceAttr.atom,value},font,donorByKey.get(key),resolve);
		}else out.push({key,value,keyVisible:false,valueVisible:false,x:null,y:null,rotation:0,bbox:null});
	}
  return out;
}

function transformBox(box,from,to){
  if(!box)return null;const dx=to.x-from.x,dy=to.y-from.y;
  return{minX:box.minX+dx,minY:box.minY+dy,maxX:box.maxX+dx,maxY:box.maxY+dy};
}

function baselineWireNets(model){
  const out=new Map();
  for(const w of model.wires||[]){const root=String(w.id||'').split('#')[0];if(w.net&&!out.has(root))out.set(root,w.net);}
  return out;
}

const ROOT_EPS=1e-6;
function pointOnSegment(x,y,line){
  const [x1,y1,x2,y2]=line;
  if(x<Math.min(x1,x2)-ROOT_EPS||x>Math.max(x1,x2)+ROOT_EPS||y<Math.min(y1,y2)-ROOT_EPS||y>Math.max(y1,y2)+ROOT_EPS)return false;
  return Math.abs((x-x1)*(y2-y1)-(y-y1)*(x2-x1))<=ROOT_EPS;
}

// EasyEDA V3 stores electrical connectivity by WIRE root. Two different roots
// that merely meet on the canvas do not inherit each other's NET/netflag. Keep
// this check source-aware; geometric recovery below cannot prove root naming.
function assertNamedPinsHaveNamedWireRoots({index,rootLines,components,netflags,baselineNets,oldWireNets,baselineRootIds}){
  const roots=[];
  for(const [id,lines] of rootLines){
    const segments=lines.map(r=>[r.atom.startX,-r.atom.startY,r.atom.endX,-r.atom.endY]);
    const names=new Set();
    const explicit=String(attrValue(index,id,'NET')||'').trim();
    if(explicit)names.add(explicit);
    for(const f of netflags||[])if(segments.some(line=>pointOnSegment(f.x,f.y,line)))names.add(f.net);
	// A current candidate label or built-in flag owns the root's identity. The
	// baseline name is only a fallback for a preserved, still-unlabelled root;
	// otherwise label→flag repairs become falsely dual-named in the twin.
	if(!names.size&&oldWireNets.get(id))names.add(oldWireNets.get(id));
    roots.push({id,segments,names:[...names]});
  }
  // A preserved root may be an intentionally unnamed local connection. Its
  // stable source identity plus one unambiguous authoritative baseline net is
  // sufficient evidence. Never apply this inheritance to a newly created root.
  for(const root of roots)if(!root.names.length&&baselineRootIds.has(root.id)){
    const names=new Set();
    for(const c of components||[])for(const p of c.pins||[])if(root.segments.some(line=>pointOnSegment(p.x,p.y,line))){
      const expected=String(baselineNets?.[c.designator]?.[p.num]||'').trim();
      if(expected&&!/^NC(?:$|[_-])/i.test(expected))names.add(expected);
    }
    if(names.size===1)root.names=[...names];
  }
  const findings=[],pinNets={};
  for(const c of components||[])for(const p of c.pins||[]){
    const expected=String(baselineNets?.[c.designator]?.[p.num]||'').trim();
    if(!expected||/^NC(?:$|[_-])/i.test(expected))continue;
    const touching=roots.filter(root=>root.segments.some(line=>pointOnSegment(p.x,p.y,line)));
    const directFlags=(netflags||[]).filter(f=>Math.abs(f.x-p.x)<=ROOT_EPS&&Math.abs(f.y-p.y)<=ROOT_EPS).map(f=>f.net);
    const named=[...new Set([...touching.flatMap(root=>root.names),...directFlags].filter(Boolean))];
    if(named.length===1)(pinNets[c.designator]??={})[p.num]=named[0];
    const hasExpected=touching.some(root=>root.names.includes(expected))||directFlags.includes(expected);
    if(hasExpected&&named.length===1)continue;
    if(hasExpected&&named.length>1){
      findings.push({kind:'candidate-pin-multiple-source-nets',ref:c.designator,pin:p.num,expected,names:named,
        roots:touching.map(root=>({id:root.id,names:root.names}))});
      continue;
    }
    // A pin with no source wire may still meet another component pin. A pin
    // attached to a source root must obtain its name from that exact root.
    if(touching.length)findings.push({kind:'candidate-wire-root-net-mismatch',ref:c.designator,pin:p.num,expected,
      roots:touching.map(root=>({id:root.id,names:root.names}))});
  }
  if(findings.length)throw Error(`Source candidate WIRE-root connectivity mismatch: ${JSON.stringify(findings)}`);
  return pinNets;
}

function logicalToPinMap(logical){
  const nets={};
  for(const n of logical.nets||[])for(const refpin of n.pins||[]){
    const dot=refpin.lastIndexOf('.');if(dot<1)continue;const ref=refpin.slice(0,dot),pin=refpin.slice(dot+1);
    (nets[ref]??={})[pin]=n.name;
  }
  return nets;
}

function reconcileNets(model,baselineNets,sourcePinNets={}){
  const recoveredLogical=recoverConnectivity(model,1);
  const componentConflicts=[];
  for(const net of recoveredLogical.nets||[]){
    const authoritative=new Set();
    for(const refpin of net.pins||[]){
      const dot=refpin.lastIndexOf('.');if(dot<1)continue;
      const ref=refpin.slice(0,dot),pin=refpin.slice(dot+1),name=baselineNets?.[ref]?.[pin];
      if(name&&!/^NC(?:$|[_-])/i.test(name))authoritative.add(name);
    }
    if(authoritative.size>1)componentConflicts.push({pins:net.pins,nets:[...authoritative]});
    else if(authoritative.size===1){
      const [name]=authoritative;
      if(net.class!=='local'&&net.name&&net.name!==name)componentConflicts.push({pins:net.pins,nets:[net.name,name]});
      else net.name=name;
    }
  }
  const recovered=logicalToPinMap(recoveredLogical);
  for(const [ref,pins] of Object.entries(sourcePinNets))for(const [pin,net] of Object.entries(pins)){
    const geometric=recovered[ref]?.[pin];
    if(geometric&&geometric!==net)componentConflicts.push({pins:[`${ref}.${pin}`],nets:[geometric,net]});
    else (recovered[ref]??={})[pin]=net;
  }
  const mismatches=componentConflicts.map(x=>({kind:'candidate-short',...x}));
  for(const [ref,pins] of Object.entries(baselineNets||{}))for(const [pin,net] of Object.entries(pins||{})){
    if(!net||/^NC(?:$|[_-])/i.test(net))continue;
    const actual=recovered[ref]?.[pin]||'';
    if(actual!==net){
      const component=(model.components||[]).find(item=>item.designator===ref);
      const terminal=(component?.pins||[]).find(item=>String(item.num)===String(pin));
      mismatches.push({ref,pin,expected:net,actual,sourceRootNet:sourcePinNets?.[ref]?.[pin]||'',at:terminal?[terminal.x,terminal.y]:null});
    }
  }
  const nets=structuredClone(baselineNets||{});
  const localPins=new Set(recoveredLogical.nets.filter(net=>net.class==='local').flatMap(net=>net.pins));
  // An explicit empty target may introduce a genuine unnamed, multi-pin local
  // connection. Carry its recovered identity, never a guessed named net.
  for(const [ref,pins]of Object.entries(nets))for(const[pin,net]of Object.entries(pins))
    if(!net&&localPins.has(`${ref}.${pin}`))pins[pin]=recovered[ref]?.[pin]||'';
  for(const c of model.components||[])if(!nets[c.designator]){
    nets[c.designator]={};
    for(const p of c.pins||[])nets[c.designator][p.num]=recovered[c.designator]?.[p.num]||'';
    for(const p of c.pins||[])if(!p.noConnected&&!nets[c.designator][p.num])mismatches.push({ref:c.designator,pin:p.num,expected:'connected',actual:''});
  }
  return{nets,mismatches,recovered};
}

export function predictSourceCandidate(candidateSource,{baselineSource,baselineGeometry,baselineNets,componentTypes={},resolvedAttributesByRef={},remoteDonors={},remoteParts={},measuredParts=new Map(),pinReadback}={}){
  if(!baselineSource||!baselineGeometry)throw Error('Source candidate twin needs baseline source and complete geometry');
  const before=indexSource(baselineSource),after=indexSource(candidateSource);
  const font={...calibrateFont(baselineGeometry.components||[]),requireRendered:baselineGeometry._requireRenderedText===true};
  const baseParts=new Map((baselineGeometry.components||[]).map(c=>[c.id,c]));
  const captions=pinReadback?nativePinCaptions(before,after,baseParts,pinReadback):projectPinCaptions(before,after,baseParts);
  const baseFlags=new Map((baselineGeometry.netflags||[]).filter(f=>f.id&&f.kind!=='sig').map(f=>[f.id,f]));
  const donorByIdentity=new Map(),flagDonors=new Map();
  for(const r of before.records.filter(r=>r.head.type==='COMPONENT')){
    const donor=baseParts.get(r.head.id)||baseFlags.get(r.head.id),key=donorKey(before,r);
    if(donor&&!donorByIdentity.has(key))donorByIdentity.set(key,donor);
    if(baseFlags.has(r.head.id)&&donor.nameBox){
      const label=flagCaption(before,r.head.id);
      if(label)flagDonors.set(JSON.stringify([key,label.key,label.value]),donor);
    }
  }
  const components=[],netflags=[],donorFailures=[];
  for(const r of after.records.filter(r=>r.head.type==='COMPONENT')){
    if(componentTypes[r.head.id]==='sheet')continue;
    const designator=attrValue(after,r.head.id,'Designator');
    const globalNet=attrValue(after,r.head.id,'Global Net Name');
    // Preserve a library-resolved flag or port only for the exact untouched
    // instance. An absent or changed source child invalidates the measurement.
    const liveFlag=baseFlags.get(r.head.id),original=before.byId.get(r.head.id);
    if(!designator&&(!globalNet||globalNet===liveFlag?.net)&&original&&liveFlag?.net&&liveFlag.bbox&&
       ['netport','netflag'].includes(liveFlag.type)&&componentTypes[r.head.id]===liveFlag.type&&
       (!liveFlag.nameVisible||liveFlag.nameBox)&&liveFlag.x===r.atom.x&&liveFlag.y===-r.atom.y&&
       isDeepStrictEqual(original.atom,r.atom)&&
       isDeepStrictEqual(before.attrs.get(r.head.id)?.map(a=>[a.head.id,a.atom]),after.attrs.get(r.head.id)?.map(a=>[a.head.id,a.atom]))){
      netflags.push(structuredClone(liveFlag));
      continue;
    }
    if(!designator&&!globalNet){donorFailures.push({id:r.head.id,kind:'component-role-unknown'});continue;}
    const key=donorKey(after,r),caption=globalNet&&flagCaption(after,r.head.id);
    const sameFlag=baseFlags.get(r.head.id);
    const donor=baseParts.get(r.head.id)||(sameFlag&&donorKey(before,before.byId.get(r.head.id))===key&&
      (!caption||sameFlag.nameBox)?sameFlag:null)||
      (caption&&flagDonors.get(JSON.stringify([key,caption.key,caption.value])))||donorByIdentity.get(key);
    if(!donor){donorFailures.push({id:r.head.id,kind:'geometry-donor-missing',partId:r.atom.partId});continue;}
    const pos={x:r.atom.x,y:-r.atom.y};
    if(designator){
      const placed=placeGeom(localGeom(donor),pos.x,pos.y,r.atom.rotation||0,!!r.atom.isMirror);
      for(const pin of placed.pins){
        const old=donor.pins.find(p=>String(p.num)===String(pin.num));
        if(old?.labels?.length&&((donor.rotation||0)!==(r.atom.rotation||0)||!!donor.mirror!==!!r.atom.isMirror))
          throw Error(`PIN_LABEL_GEOMETRY_UNKNOWN: orientation changed for ${designator}.${pin.num}`);
        if(old?.id)pin.id=old.id;
        const changed=captions.get(old?.id);
        pin.labels=(old?.labels||[]).map(a=>changed&&a.id===changed.id?changed:pinReadback?(captions.get(a.id)??a):a).map(a=>({...a,x:a.x+pos.x-donor.x,y:a.y+pos.y-donor.y,bbox:transformBox(a.bbox,donor,pos)}));
        pin.pinLabelsVerified=old?.pinLabelsVerified===true;
      }
      const witness=Object.hasOwn(remoteDonors,designator)&&remoteDonors[designator];
      let replacement=baseParts.has(r.head.id)&&donorByIdentity.get(key),measurementIndex=before;
      if(witness){
        replacement=witness.component;
        const sample=indexSource(witness.source),sid=replacement.id,sourcePart=sample.byId.get(sid);
        const fields=['Device','Symbol','Footprint','Supplier Part','Manufacturer Part','Value','Specification'];
        const props=remoteParts[replacement.designator];
        if(!props||!sourcePart||!baseParts.has(r.head.id)||before.byId.has(sid)||
          donorKey(sample,sourcePart)!==key||fields.some(k=>!props[k]||props[k]!==attrValue(sample,sid,k)||
            props[k]!==attrValue(after,r.head.id,k)||props[k]!==replacement.attrs.find(t=>t.key===k)?.value)||
          ['Designator','Unique ID'].some(k=>!props[k]||props[k]!==attrValue(sample,sid,k))||
          props.Designator!==replacement.designator)
          throw Error('Unverified remote replacement identity: '+designator);
        const measured=localGeom(replacement),existing=localGeom(donor);
        for(const field of ['localBody','localPins'])if(JSON.stringify(measured[field])!==JSON.stringify(existing[field]))
          throw Error('Remote replacement geometry mismatch: '+designator);
        measurementIndex={...before,attrs:new Map([...before.attrs,[sid,sample.attrs.get(sid)]])};
      }
      const measured=measuredParts.get(r.head.id);
      const attrs=measured?candidateAttrs(after,r.head.id,measured,font,after):
        candidateAttrs(after,r.head.id,donor,font,measurementIndex,resolvedAttributesByRef[String(designator)]||{},null,
        replacement&&replacement.id!==r.head.id&&['Device','Symbol','Footprint','Supplier Part','Manufacturer Part','Value']
          .every(k=>attrValue(after,r.head.id,k)&&attrValue(after,r.head.id,k)===attrValue(measurementIndex,replacement.id,k))
          ?replacement:null);
      const value=attrs.find(a=>a.key==='Value')?.value||attrs.find(a=>a.key==='Name')?.value||
        attrs.find(a=>a.key==='Comment'&&a.valueVisible)?.value||'';
      components.push({id:r.head.id,designator:String(designator),name:attrs.find(a=>a.key==='Name')?.value||null,value,
        x:pos.x,y:pos.y,rotation:r.atom.rotation||0,mirror:!!r.atom.isMirror,bbox:placed.bbox,pins:placed.pins,attrs});
    }else{
      const samePose=(donor.rotation||0)===(r.atom.rotation||0)&&!!donor.mirror===!!r.atom.isMirror;
      const bbox=samePose?transformBox(donor.bbox,donor,pos):placeGeom(localGeom({...donor,attrs:[],pins:[]}),pos.x,pos.y,r.atom.rotation||0,!!r.atom.isMirror).bbox;
      const oldGnn=flagCaption(before,donor.id);
      let measured=oldGnn&&donor.nameBox?{...oldGnn,y:-oldGnn.y,bbox:donor.nameBox}:null;
      let captionSource=null;
      // Native createNetFlag can inherit visibility from the symbol (null
      // in source). Only the same measured instance can prove that inheritance.
      // A quarter turn exchanges the two measured axes without rescaling.
      if(donor.id===r.head.id&&donor.nameVisible===true&&donor.nameBox&&
         caption?.key==='Name'&&caption.value===donor.net&&caption.value===globalNet&&
         !caption.keyVisible&&caption.rotation===0){
        const names=(before.attrs.get(donor.id)||[]).filter(a=>a.atom.key==='Name');
        const old=names.length===1?names[0].atom:null;
        if(old&&(!oldGnn||oldGnn===old)&&!old.keyVisible&&old.valueVisible!==false&&
           old.value===caption.value&&donor.nameRotation===old.rotation&&
           [0,90,180,270].includes(old.rotation)&&Number.isFinite(old.x)&&Number.isFinite(old.y)){
          const b=donor.nameBox,swap=old.rotation%180===90;
          const w=swap?b.maxY-b.minY:b.maxX-b.minX,h=swap?b.maxX-b.minX:b.maxY-b.minY;
          if(w>0&&h>0&&Number.isFinite(w+h)){
            captionSource={...old,rotation:0,align:'native-measured',keyVisible:caption.keyVisible,valueVisible:true};
            measured={...captionSource,y:-old.y,bbox:{minX:0,minY:0,maxX:w,maxY:h}};
          }
        }
      }
      // A converted, previously visible horizontal NET already has an exact
      // measured text box. Transfer its dimensions only for identical text,
      // rendering and a removed source label. Glyph identity is independent.
      if(caption&&(!measured||measured.value!==caption.value)&&caption.rotation===0&&
         !caption.keyVisible&&caption.valueVisible&&caption.value===globalNet){
        const metrics=(baselineGeometry._netLabelGeometry||[]).find(t=>{
          const a=before.byId.get(t.id)?.atom;
          return !after.byId.has(t.id)&&!t.error&&t.net===globalNet&&t.rotation===0&&
            a?.key==='NET'&&a.parentId===t.wireId&&a.value===globalNet&&a.valueVisible&&!a.keyVisible&&
            a.x===t.x&&a.y===-t.y&&(a.rotation??0)===0&&t.bbox&&
            ['fontSize','fontFamily','fontWeight','italic','underline','strikeout'].every(k=>
              (a[k]||null)===(caption[k]||null)&&(t.style?.[k]||null)===(a[k]||null));
        });
        if(metrics){
          const original={...before.byId.get(metrics.id).atom,key:caption.key};
          measured={...original,y:metrics.y,bbox:metrics.bbox};
          captionSource=original;
        }
      }
      const flagDonor={...donor,attrs:measured?[measured]:donor.attrs||[]};
      const attrs=candidateAttrs(after,r.head.id,flagDonor,font,before,{},captionSource);
      const gnn=attrs.find(a=>a.key===caption?.key&&a.valueVisible===true);
      netflags.push({id:r.head.id,type:'netflag',net:String(globalNet),x:pos.x,y:pos.y,rotation:r.atom.rotation||0,mirror:!!r.atom.isMirror,
        bbox,nameBox:gnn?.bbox||null,nameAlign:caption?.align||null,nameRotation:gnn?.rotation??0,
        nameVisible:!!gnn});
    }
  }
  if(donorFailures.length)throw Error(`Source candidate twin cannot prove geometry: ${JSON.stringify(donorFailures)}`);
  const oldWireNets=baselineWireNets(baselineGeometry),wires=[];
  // A removed flag or NET label also removes the name it supplied. Never
  // silently infer that name from the old pin map on a surviving local wire.
  const inheritedRoots=new Set(before.lines.keys());
  for(const [id,lines] of before.lines){
    const named=String(attrValue(before,id,'NET')||'').trim()||
      (baselineGeometry.netflags||[]).some(f=>f.net&&lines.some(({atom:a})=>
        pointOnSegment(f.x,f.y,[a.startX,-a.startY,a.endX,-a.endY])));
    if(named){inheritedRoots.delete(id);oldWireNets.delete(id);}
  }
  for(const [wireId,lines] of after.lines){
    const explicit=String(attrValue(after,wireId,'NET')||'').trim();
	const segments=lines.map(r=>[r.atom.startX,-r.atom.startY,r.atom.endX,-r.atom.endY]);
	const currentNames=new Set([explicit,...netflags.filter(f=>segments.some(line=>pointOnSegment(f.x,f.y,line))).map(f=>f.net)].filter(Boolean));
	const net=currentNames.size===1?[...currentNames][0]:currentNames.size?'':oldWireNets.get(wireId)||'';
    for(let i=0;i<lines.length;i++){const a=lines[i].atom;wires.push({id:`${wireId}#${i}`,net,line:[a.startX,-a.startY,a.endX,-a.endY]});}
  }
  const texts=(baselineGeometry.texts||[]).map(x=>structuredClone(x));
  const rectangles=(baselineGeometry.rectangles||[]).map(x=>structuredClone(x));
  const model={components,netflags,wires,texts,rectangles,sheetEvidence:structuredClone(baselineGeometry.sheetEvidence||null),
    _netLabelGeometry:structuredClone(baselineGeometry._netLabelGeometry||[]),_requireRenderedLabels:baselineGeometry._requireRenderedLabels===true,
    _requireRenderedText:baselineGeometry._requireRenderedText===true};
  const sourcePinNets=assertNamedPinsHaveNamedWireRoots({index:after,rootLines:after.lines,components,netflags,baselineNets,oldWireNets,
    baselineRootIds:inheritedRoots});
  const connectivity=reconcileNets(model,baselineNets,sourcePinNets);
  if(connectivity.mismatches.length){
    const diagnosed=connectivity.mismatches.map(finding=>{
      if(!finding.at)return finding;
      const [x,y]=finding.at,nearby=[];
      for(const [id,lines] of after.lines)for(const record of lines){
        const line=[record.atom.startX,-record.atom.startY,record.atom.endX,-record.atom.endY];
        if(pointOnSegment(x,y,line))
          nearby.push({id,net:String(attrValue(after,id,'NET')||''),line});
      }
      return {...finding,nearbyRoots:nearby};
    });
    throw Error(`Source candidate connectivity mismatch: ${JSON.stringify(diagnosed)}`);
  }
  // Recovered names complete newly added unnamed branches; existing source wire
  // identities retain their authoritative baseline names above.
  const pinToNet=connectivity.recovered;
  // A multi-bend unnamed root can have interior segments without any pins.
  // Keep the connected run intact for the cell and crossing judges. Never
  // propagate through a gap, a bare crossing, or into another WIRE root.
  const runs=new Map();
  for(const w of wires)if(!w.net){
    const root=w.id.split('#')[0];
    if(!runs.has(root))runs.set(root,new Set());
    runs.get(root).add(w);
  }
  const touches=(a,b)=>pointOnSegment(a[0],a[1],b)||pointOnSegment(a[2],a[3],b);
  for(const pending of runs.values())while(pending.size){
    const run=[pending.values().next().value],names=new Set();
    pending.delete(run[0]);
    for(const w of run){
      for(const c of components)for(const p of c.pins||[]){
        const name=pinToNet[c.designator]?.[p.num];
        if(name&&pointOnSegment(p.x,p.y,w.line))names.add(name);
      }
      for(const other of pending)if(touches(w.line,other.line)||touches(other.line,w.line)){
        pending.delete(other);run.push(other);
      }
    }
    if(names.size===1)for(const w of run)w.net=[...names][0];
  }
  return{model,nets:connectivity.nets,evidence:{sourceDerived:true,connectivity:{pass:true,mismatches:[]}}};
}
