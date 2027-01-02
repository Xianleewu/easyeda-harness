import { readFileSync } from 'node:fs';
import { readRecords, stableSourceContent, checkSourceIdentity } from './source_transaction.mjs';
import { enrichNetLabels, assertNetLabelCoverage, parseNetLabels } from './source_labels.mjs';
import {isDeepStrictEqual} from 'node:util';
import { buildRegionEvidence } from './region_evidence.mjs';
import { judgeBoardTokens, applyLiveFootprintEvidence } from './commercial_judge.mjs';
import { evaluateDeliveryGate } from './delivery_gate.mjs';
import { predictSourceCandidate } from './source_candidate_twin.mjs';
import { auditSourceCatalogBindings } from './source_catalog_audit.mjs';
import {assertRenderedTextCoverage} from './bridge_windows.mjs';
import {localGeom} from './local_geom.mjs';

// Renamed labels have no matching glyphs in the original page. Accept only
// a complete native measurement of the exact candidate in a detached folder.
export function measuredCandidateLabels(source,path){
  const readback=JSON.parse(readFileSync(path,'utf8'));
  return checkCandidateLabels(source,readback);
}

function checkCandidateLabels(source,readback){
  const {pageSource,doc,geometry}=readback.value??{};
  if(!readback.ok||doc?.documentType!==1||geometry?._requireRenderedLabels!==true)
    throw Error('Missing native candidate label capture');
  checkSourceIdentity(source,doc.uuid);
  checkSourceIdentity(pageSource,doc.uuid);
  const normalize=s=>{
    const rows=readRecords(s);
    const wires=new Set(rows.filter(r=>r.head.type==='WIRE').map(r=>r.head.id));
    // Official folder import compacts increasing record tickets after deletions.
    // Preserve every identity, record order, type and coordinate.
    if(rows.every(({head:h},i)=>i===0?h.type==="DOCHEAD":Number.isSafeInteger(h.ticket)&&h.ticket>(rows[i-1].head.ticket??0)))
      rows.forEach(({head},i)=>{if(i)head.ticket=i;});
    return stableSourceContent(rows.map(({head,atom})=>{
      // Adding branches renumbers the invisible, empty wire cache only.
      if(head.type==='ATTR'&&atom.key==='Relevance'&&atom.value==='[]'&&
        atom.keyVisible===false&&atom.valueVisible===false&&wires.has(atom.parentId))delete atom.zIndex;
      return JSON.stringify(head)+'||'+JSON.stringify(atom);
    }).join('|\n'));
  };
  if(normalize(source)!==normalize(pageSource))throw Error('Candidate label capture source mismatch');
  const measured=geometry._netLabelGeometry;
  const labels=parseNetLabels(source);
  if(!Array.isArray(measured)||measured.length!==labels.length)throw Error('Candidate label capture incomplete');
  for(const {sourceAttrId:id,wireId,net,x,y,align,rotation,style} of labels){
    const row=measured.find(r=>r.id===id);
    if(!row||row.error||!isDeepStrictEqual({wireId,net,x,y,align,rotation,style},
      {wireId:row.wireId,net:row.net,x:row.x,y:row.y,align:row.align,rotation:row.rotation,style:row.style})||
      !['minX','minY','maxX','maxY'].every(k=>Number.isFinite(row.bbox?.[k]))||
      row.bbox.minX>=row.bbox.maxX||row.bbox.minY>=row.bbox.maxY)
      throw Error('Invalid measured candidate label: '+id);
  }
  return measured;
}

// Only use detached glyphs for audited stationary replacements or catalog clones.
// Preserve the original sheet geometry, wiring and pin recovery as independent checks.
export function measuredReplacements(source,path,repairs,baseline,expectedNets){
  const capture=JSON.parse(readFileSync(path,'utf8'));
  checkCandidateLabels(source,capture);
  const {geometry,doc,netlist,drc}=capture.value;
  if(!doc.parentProjectUuid||doc.parentProjectUuid!==netlist?.projectId||
    !Array.isArray(drc)||drc.length||!isDeepStrictEqual(netsFromEasyEdaNetlist(netlist),expectedNets))
    throw Error('Detached candidate project, DRC or connectivity mismatch');
  assertRenderedTextCoverage(geometry);
  const rows=readRecords(source),result=new Map();
  for(const {designator:ref,id,disposition,donor,conform} of repairs){
    const clone=disposition==='added-clone'&&conform===true;
    if(!clone&&disposition!=='verified-binding-repair')continue;
    const old=baseline.components.find(c=>clone?c.designator===donor:c.id===id&&c.designator===ref);
    const matches=geometry.components.filter(c=>c.id===id||c.designator===ref);
    const [part]=matches;
    if(!old||matches.length!==1||part.id!==id||part.designator!==ref||!old.pins?.length)
      throw Error('Detached replacement body or pin mismatch: '+ref);
    if(clone){
      const placed=rows.find(r=>r.head.id===id&&r.head.type==='COMPONENT')?.atom;
      const a=localGeom(old),b=localGeom(part);
      if(!placed||placed.x!==part.x||-placed.y!==part.y||(placed.rotation||0)!==(part.rotation||0)||
        !!placed.isMirror!==!!part.mirror||!a.localBody||!isDeepStrictEqual(a.localBody,b.localBody)||
        !isDeepStrictEqual(a.localPins,b.localPins))
        throw Error('Detached clone body or pin mismatch: '+ref);
    }else if(['x','y','rotation','mirror','bbox','pins'].some(k=>!isDeepStrictEqual(old[k],part[k])))
      throw Error('Detached replacement body or pin mismatch: '+ref);
    const attrs=rows.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===id).map(r=>r.atom);
    const props=Object.values(netlist.components).find(c=>c.props?.Designator===ref)?.props;
    for(const key of ['Designator','Unique ID','Device','Symbol','Footprint','Supplier Part','Manufacturer Part','Value','Specification']){
      const value=attrs.find(a=>a.key===key)?.value;
      if(!value||props?.[key]!==value||part.attrs.find(a=>a.key===key)?.value!==value)
        throw Error('Detached replacement binding mismatch: '+ref+'.'+key);
    }
    for(const a of attrs.filter(a=>a.valueVisible||a.keyVisible)){
      const glyph=part.attrs.find(t=>t.key===a.key);
      if(!glyph||a.value!==glyph.value||a.x!==glyph.x||-a.y!==glyph.y||
         !!a.valueVisible!==!!glyph.valueVisible||!!a.keyVisible!==!!glyph.keyVisible)
        throw Error('Detached replacement caption mismatch: '+ref+'.'+a.key);
    }
    result.set(id,part);
  }
  if(!result.size)throw Error('No audited replacement for detached measurement');
  return result;
}

export function netsFromEasyEdaNetlist(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Authoritative netlist is missing');
  const nets = {};
  for (const component of Object.values(raw.components || {})) {
    const ref = component?.props?.Designator;
    if (!ref) continue;
    if (Object.hasOwn(nets,ref)) throw new Error(`Duplicate authoritative designator: ${ref}`);
    nets[ref] = {};
    for (const [pin, info] of Object.entries(component.pinInfoMap || {})) nets[ref][pin] = info?.net ?? '';
  }
  if (!Object.keys(nets).length) throw new Error('Authoritative netlist has no component pin map');
  return nets;
}

// Native netlists span the project. The candidate can replay geometry only
// for the active sheet. Partition using the captured source BEFORE any edits,
// so deletion or renaming cannot turn a local pin into an off-sheet pin.
export function verifiedRemoteNets(raw, geometry, baselineSource, candidateSource, expected, symbols={}) {
  const count=Number(geometry?.sheetEvidence?.attrs?.find(a=>a.key==='@Page Count')?.value);
  if (!raw?.projectId || !Number.isInteger(count) || count<2) return {};
  const refs=new Map();
  for (const [id,c] of Object.entries(raw.components||{})) {
    const ref=c.props?.Designator;
    if (!ref || refs.has(ref) || c.props?.['Unique ID']!==id)
      throw Error(`Unverified project identity: ${ref||id}`);
    refs.set(ref,id);
  }
  const parts=source=>{
    const attrs=new Map();
    for(const {head,atom} of readRecords(source))if(head.type==='ATTR'&&['Designator','Unique ID'].includes(atom.key)){
      if(!attrs.has(atom.parentId))attrs.set(atom.parentId,{});
      const obj=attrs.get(atom.parentId);
      if(Object.hasOwn(obj,atom.key))throw Error(`Ambiguous source identity: ${atom.parentId}`);
      obj[atom.key]=atom.value;
    }
    return attrs;
  };
  const baseline=parts(baselineSource),local=new Set(),ids=new Set();
  for (const c of geometry.components||[]) {
    const ref=c.designator,id=refs.get(ref),src=baseline.get(c.id);
    if(local.has(ref)){
      if(!Object.hasOwn(symbols,ref))throw Error('Unverified sheet identity: '+ref);
      splitUnitPins({[ref]:symbols[ref]},raw,geometry,baselineSource,candidateSource,expected);
    }
    if(!id||ids.has(c.id)||src?.Designator!==ref||src['Unique ID']!==id||
      c.attrs?.find(a=>a.key==='Unique ID')?.value!==id)
      throw Error(`Unverified sheet identity: ${ref}`);
    ids.add(c.id);local.add(ref);
  }
  if(!local.size || [...baseline.values()].filter(a=>a.Designator).length!==ids.size)
    throw Error('Incomplete sheet designator coverage');
  const remote={},otherIds=new Set(),original=netsFromEasyEdaNetlist(raw);
  for(const [ref,id] of refs)if(!local.has(ref)){
    if(JSON.stringify(expected[ref])!==JSON.stringify(original[ref]))throw Error(`Off-sheet pin edit: ${ref}`);
    remote[ref]=original[ref];otherIds.add(id);
  }
  for(const a of parts(candidateSource).values())
    if(Object.hasOwn(remote,a.Designator)||otherIds.has(a['Unique ID']))throw Error(`Off-sheet identity collision: ${a.Designator}`);
  return remote;
}

// A project netlist combines the units of a split symbol. Only inherit pins
// proven to belong to different units, never a missing local pin.
export function splitUnitPins(symbols,raw,geometry,before,after,nets){
  const local=structuredClone(nets),remote={};
  for(const [ref,source] of Object.entries(symbols??{})){
    const reject=()=>{throw Error('Unverified split symbol pin coverage: '+ref);};
    const live=geometry.components.filter(c=>c.designator===ref);
    const props=Object.values(raw?.components??{}).find(c=>c.props?.Designator===ref)?.props;
    if(!raw?.projectId||!live.length||!props?.Symbol||!props.Device||!props['Unique ID']||
      !local[ref]||Number(geometry.sheetEvidence?.attrs?.find(a=>a.key==='@Page Count')?.value||0)<2)reject();
    const unit=(rows,id)=>{
      const placed=rows.filter(r=>r.head.type==='COMPONENT'&&r.head.id===id);
      if(placed.length!==1)reject();
      for(const key of ['Designator','Unique ID','Symbol','Device']){
        const found=rows.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===id&&r.atom.key===key);
        if(found.length!==1||found[0].atom.value!==props[key])reject();
      }
      return placed[0].atom.partId;
    };
    const initial=readRecords(before),candidate=readRecords(after),rows=readRecords(source);
    const owners=new Map();
    for(const c of live){
      const own=unit(initial,c.id);
      if(!own||owners.has(own)||unit(candidate,c.id)!==own)reject();
      owners.set(own,{component:c,numbers:new Set()});
    }
    for(const records of [initial,candidate]){
      for(const key of ['Unique ID','Designator']){
        const selected=records.filter(r=>r.head.type==='ATTR'&&r.atom.key===key&&r.atom.value===props[key]);
        if(selected.length!==live.length)reject();
      }
    }
    const docs=rows.filter(r=>r.head.type==='DOCHEAD'),parts=new Set(rows.filter(r=>r.head.type==='PART').map(r=>r.head.id));
    if(docs.length!==1||docs[0].atom.docType!=='SYMBOL'||
      docs[0].atom.uuid!==props.Symbol||parts.size<2||[...owners.keys()].some(id=>!parts.has(id)))reject();
    const numbers=rows.filter(r=>r.head.type==='ATTR'&&r.atom.key==='Pin Number');
    const pins=rows.filter(r=>r.head.type==='PIN'),seen=new Set();
    if(!pins.length||numbers.length!==pins.length||pins.length!==Object.keys(local[ref]).length)reject();
    remote[ref]={};
    for(const {head,atom} of pins){
      const match=numbers.filter(r=>r.atom.parentId===head.id),n=String(match[0]?.atom.value??'');
      if(!head.id||!parts.has(atom.partId)||match.length!==1||match[0].atom.partId!==atom.partId||
        !n||seen.has(n)||!Object.hasOwn(local[ref],n))reject();
      seen.add(n);
      if(owners.has(atom.partId)){owners.get(atom.partId).numbers.add(n);continue;}
      if(local[ref][n]!==netsFromRawPin(raw,props,n))reject();
      remote[ref][n]=local[ref][n];
      delete local[ref][n];
    }
    for(const {component,numbers} of owners.values()){
      if(!numbers.size||numbers.size!==component.pins.length||
        !isDeepStrictEqual(numbers,new Set(component.pins.map(p=>String(p.num)))))reject();
    }
  }
  return {local,remote};
}

function netsFromRawPin(raw,props,n){
  const info=raw.components[props['Unique ID']]?.pinInfoMap?.[n];
  if(!info)throw Error('Unknown remote symbol pin '+n);
  return info.net??'';
}

export function inheritedFlagNames(before,after,baseline,types){
  const owned=src=>{
    const rows=new Map();
    for(const {head,atom} of readRecords(src)){
      const id=head.type==='COMPONENT'?head.id:atom.parentId;
      if(!id||!['netflag','short_symbol'].includes(types[id]))continue;
      if(!rows.has(id))rows.set(id,new Map());
      rows.get(id).set(head.id,atom);
    }
    return rows;
  };
  const a=owned(before),b=owned(after),names=new Map();
  for(const flag of baseline.netflags||[]){
    const id=flag.id,rows=a.get(id);
    if(!rows?.has(id)||flag.type!=='netflag'||!flag.net||!isDeepStrictEqual(rows,b.get(id)))continue;
    const values=[...rows.values()];
    const name=values.find(v=>v.key==='Global Net Name')||values.find(v=>v.key==='Name');
    const uncaptioned=!name&&flag.nameVisible===false&&flag.bbox&&
       ['minX','maxX','minY','maxY'].every(k=>Number.isFinite(flag.bbox[k]));
    if((uncaptioned||name?.value===null||(name?.key==='Name'&&name.value===flag.net))&&types[id]==='netflag'&&
       ['Symbol','Device'].every(k=>values.some(v=>v.key===k&&v.value)))names.set(id,flag.net);
  }
  for(const s of baseline.shortSymbols||[]){
    if(types[s.id]==='short_symbol'&&s.type==='short_symbol'&&a.get(s.id)?.has(s.id)&&
       isDeepStrictEqual(a.get(s.id),b.get(s.id))&&s.bbox&&
       ['minX','maxX','minY','maxY'].every(k=>Number.isFinite(s.bbox[k])))names.set(s.id,s);
  }
  return names;
}
function sourceCoverage(source, model, componentTypes = {},inherited=new Map()) {
  const records = readRecords(source);
  const attrs = new Map();
  for (const r of records) if (r.head.type === 'ATTR' && r.atom.parentId) {
    if (!attrs.has(r.atom.parentId)) attrs.set(r.atom.parentId, []);
    attrs.get(r.atom.parentId).push(r.atom);
  }
  const expectedParts = [], expectedFlags = [], unknownComponents = [];
  for (const r of records.filter(r => r.head.type === 'COMPONENT')) {
    if (componentTypes[r.head.id] === 'sheet') continue;
    if(componentTypes[r.head.id]==='short_symbol'&&inherited.has(r.head.id)&&
       model.shortSymbols?.some(s=>s.id===r.head.id&&isDeepStrictEqual(s,inherited.get(r.head.id))))continue;
    const own = attrs.get(r.head.id) || [];
    const designator = own.find(a => a.key === 'Designator')?.value;
    const globalNet = own.find(a => a.key === 'Global Net Name')?.value??inherited.get(r.head.id);
    if (designator) expectedParts.push({ id:r.head.id, designator:String(designator) });
    else if (globalNet) expectedFlags.push({ id:r.head.id, net:String(globalNet) });
    else if(componentTypes[r.head.id]==='netport'&&own.find(a=>a.key==='Name')?.value)
      expectedFlags.push({id:r.head.id,net:String(own.find(a=>a.key==='Name').value),port:true});
    else unknownComponents.push(r.head.id);
  }
  const actualParts = new Map((model.components || []).map(c => [c.id, c]));
  const actualFlags = new Map((model.netflags || []).filter(f => f.id && f.kind !== 'sig').map(f => [f.id, f]));
  const findings = [];
  for (const p of expectedParts) {
    const actual = actualParts.get(p.id);
    if (!actual) findings.push({kind:'candidate-part-missing',...p});
    else if (actual.designator !== p.designator) findings.push({kind:'candidate-designator-mismatch',...p,actual:actual.designator});
  }
  for (const f of expectedFlags) {
    const actual = actualFlags.get(f.id);
    if (!actual) findings.push({kind:'candidate-netflag-missing',...f});
    else if(f.port&&actual.type!=='netport')findings.push({kind:'candidate-netport-type-mismatch',...f});
    else if (actual.net !== f.net) findings.push({kind:'candidate-netflag-name-mismatch',...f,actual:actual.net});
  }
  for (const id of actualParts.keys()) if (!expectedParts.some(p => p.id === id)) findings.push({kind:'candidate-part-unexpected',id});
  for (const id of actualFlags.keys()) if (!expectedFlags.some(f => f.id === id)) findings.push({kind:'candidate-netflag-unexpected',id});
  const expectedSegments = records.filter(r => r.head.type === 'LINE' && r.atom.lineGroup &&
    !(r.atom.startX === r.atom.endX && r.atom.startY === r.atom.endY)).length;
  let actualSegments=0;
  const anchors=records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup&&r.atom.startX===r.atom.endX&&r.atom.startY===r.atom.endY)
    .map(r=>[r.atom.startX,-r.atom.startY]);
  for(const w of model.wires||[]){
    const l=w.line||[];
    for(let j=0;j+3<l.length;j+=4){
      const anchor=l[j]===l[j+2]&&l[j+1]===l[j+3]?anchors.findIndex(([x,y])=>x===l[j]&&y===l[j+1]):-1;
      if(anchor<0)actualSegments++;
      else anchors.splice(anchor,1);
    }
  }
  if (expectedSegments !== actualSegments) findings.push({kind:'candidate-wire-segment-coverage',expected:expectedSegments,actual:actualSegments});
  for (const id of unknownComponents) findings.push({kind:'candidate-component-type-unknown',id});
  return {pass:findings.length===0,findings,expected:{parts:expectedParts.length,netflags:expectedFlags.length,segments:expectedSegments},
    actual:{parts:actualParts.size,netflags:actualFlags.size,segments:actualSegments}};
}

// setDocumentSource can move and edit an existing library primitive, but it
// cannot instantiate a new netflag from a bare COMPONENT + binding attributes.
// EasyEDA accepts that source transiently and drops the object on reopen. New
// flags must therefore exist in the transaction baseline after a wf api stage.
export function auditSourcePrimitiveInstantiation(baselineSource, candidateSource, componentTypes = {}) {
  const beforeIds = new Set(readRecords(baselineSource).filter(r => r.head.type === 'COMPONENT').map(r => r.head.id));
  const candidate = readRecords(candidateSource);
  const attrs = new Map();
  for (const r of candidate) if (r.head.type === 'ATTR' && r.atom.parentId) {
    if (!attrs.has(r.atom.parentId)) attrs.set(r.atom.parentId, []);
    attrs.get(r.atom.parentId).push(r.atom);
  }
  const findings = [];
  for (const r of candidate.filter(r => r.head.type === 'COMPONENT' && !beforeIds.has(r.head.id))) {
    const own = attrs.get(r.head.id) || [];
    const isNetflag = componentTypes[r.head.id] === 'netflag' || own.some(a => a.key === 'Global Net Name');
    if (isNetflag) findings.push({
      kind: 'source-instantiated-netflag', id: r.head.id,
      net: String(own.find(a => a.key === 'Global Net Name')?.value || ''),
      requiredWritePath: 'wf api',
    });
  }
  return { pass: findings.length === 0, findings };
}

export function applyVerifiedPinStateChanges(model,candidateSource,changes,{pinOwners={}}={}){
  if(!changes?.length)return model;
  const records=readRecords(candidateSource),states=new Map();
  for(const r of records)if(r.head.type==='ATTR'&&r.atom.key==='NO_CONNECT'&&r.atom.parentId){
    if(states.has(r.atom.parentId))throw new Error(`Duplicate NO_CONNECT state for ${r.atom.parentId}`);
    states.set(r.atom.parentId,String(r.atom.value||'').toLowerCase()==='yes');
  }
  for(const change of changes){
    if(!change?.componentId||!change.ref||change.pin==null||!change.parentId||typeof change.noConnected!=='boolean')
      throw new Error('Invalid candidate pin-state change');
    if(pinOwners[change.parentId]!==change.componentId)throw new Error(`Unverified pin owner for ${change.ref}.${change.pin}`);
    const actual=states.get(change.parentId)===true;
    if(actual!==change.noConnected)throw new Error(`Candidate source pin state mismatch for ${change.ref}.${change.pin}`);
    const component=(model.components||[]).find(c=>c.id===change.componentId&&c.designator===change.ref);
    const pin=component?.pins?.find(p=>String(p.num)===String(change.pin));
    if(!pin)throw new Error(`Candidate model pin is missing: ${change.ref}.${change.pin}`);
    pin.noConnected=change.noConnected;
  }
  return model;
}

export function applyVerifiedPinNetChanges(baselineNets,changes,{verifiedAddedRefs=[],verifiedRemovedRefs=[]}={}){
  const expected=structuredClone(baselineNets||{});
  const added=new Set(verifiedAddedRefs);
  for(const change of changes||[]){
    if(!change?.ref||change.pin==null||typeof change.before!=='string'||typeof change.after!=='string')
      throw new Error('Invalid candidate pin-net change');
    const pin=String(change.pin),actual=String(expected?.[change.ref]?.[pin]??'');
    if(actual!==change.before)throw new Error(`Candidate pin-net baseline mismatch for ${change.ref}.${pin}: ${actual} != ${change.before}`);
    if(!baselineNets?.[change.ref]&&(!added.has(change.ref)||change.before!==''||change.verified!==true||!String(change.source||'').trim()))
      throw new Error(`Candidate pin-net component is missing: ${change.ref}`);
    if(!expected[change.ref]){
      if(!added.has(change.ref)||change.before!==''||change.verified!==true||!String(change.source||'').trim())
        throw new Error(`Candidate pin-net component is missing: ${change.ref}`);
      expected[change.ref]={};
    }
    expected[change.ref][pin]=change.after;
  }
  for(const ref of verifiedRemovedRefs){
    if(!Object.hasOwn(expected,ref)||changes?.some(c=>c.ref===ref))throw Error('Invalid removal in candidate nets: '+ref);
    delete expected[ref];
  }
  return expected;
}

function validateExpectedNets(expectedNets) {
  if (!expectedNets || typeof expectedNets !== 'object' || Array.isArray(expectedNets) || !Object.keys(expectedNets).length)
    throw new Error('Initial-build candidate requires a nonempty expectedNets object');
  let named = 0;
  for (const [ref, pins] of Object.entries(expectedNets)) {
    if (!String(ref).trim() || !pins || typeof pins !== 'object' || Array.isArray(pins) || !Object.keys(pins).length)
      throw new Error(`Initial-build expectedNets entry is incomplete: ${ref || '?'}`);
    for (const [pin, net] of Object.entries(pins)) {
      if (!String(pin).trim() || typeof net !== 'string')
        throw new Error(`Initial-build expectedNets pin is invalid: ${ref}.${pin || '?'}`);
      if (net.trim()) named += 1;
    }
  }
  if (!named) throw new Error('Initial-build expectedNets has no named pin connectivity');
  return structuredClone(expectedNets);
}

export function resolveCandidateBaselineConnectivity({ baselineReport, plan }) {
  if (!baselineReport?.geometryArtifact)
    throw new Error('Baseline live geometry is incomplete; candidate preflight cannot run');
  if (plan?.initialBuild === true) {
    if (typeof plan.predictCandidate !== 'function')
      throw new Error('Initial-build candidate requires a source-derived custom predictor');
    if (plan.pinNetChanges?.length)
      throw new Error('Initial-build candidate declares final expectedNets directly; pinNetChanges are not allowed');
    // An API staging primitive can make a previously invalid page export a
    // netlist, but that netlist still describes the pre-build topology. It must
    // never override the explicitly declared final connectivity of initialBuild.
    return { authoritativeNetlist:null, baselineNets:validateExpectedNets(plan.expectedNets), mode:'declared-initial-build' };
  }
  if (!baselineReport.netlistArtifact)
    throw new Error('Baseline live netlist is incomplete; candidate preflight cannot run');
  const authoritativeNetlist = JSON.parse(readFileSync(baselineReport.netlistArtifact, 'utf8').replace(/^\uFEFF/, ''));
  return { authoritativeNetlist, baselineNets:netsFromEasyEdaNetlist(authoritativeNetlist), mode:'authoritative-live' };
}

export function applyBaselineLiveEvidence(tokenEvidence, baselineReport) {
	if (!tokenEvidence) return tokenEvidence;
	return {
		...tokenEvidence,
		...(Array.isArray(tokenEvidence.connectorFootprintProfiles) ? { connectorFootprintProfiles:applyLiveFootprintEvidence(
			tokenEvidence.connectorFootprintProfiles, baselineReport?.footprintEvidence || []) } : {}),
		passiveFootprintSources: (()=>{
			const baseline=baselineReport?.footprintEvidence||[],known=new Set(baseline.map(x=>String(x?.footprintUuid||'')));
			return [...baseline,...(tokenEvidence.passiveFootprintSources||[]).filter(x=>!known.has(String(x?.footprintUuid||'')))];
		})(),
	};
}

export function resolveCandidateDrcBaseline({ baselineReport, gateBaselineReport = baselineReport } = {}) {
	// API staging may temporarily contain both donor primitives and their final
	// replacements. Its geometry is authoritative for compiling the candidate,
	// but its transient native DRC is not a property of the not-yet-written
	// candidate. Carry forward the fresh DRC captured at transaction entry; the
	// post-write live judge remains the authority for the accepted result.
	const drc = gateBaselineReport?.drc;
	if (gateBaselineReport?.tier1 == null || drc?.evidence?.verified !== true)
		throw new Error('Gate baseline native DRC is not fresh enough for the repair ratchet');
	return drc;
}

export function authorizePendingNativeDrcRepair({gate,gateBaselineReport,plan}={}){
	const declaration=plan?.nativeDrcRepair;
	const deny=reason=>({allowed:false,reason});
	if(gate?.pass===true)return deny('candidate already satisfies the repair ratchet');
	if(!declaration||declaration.verified!==true||!String(declaration.source||'').trim())
		return deny('verified native DRC repair declaration is missing');
	const targets=[...new Set((declaration.targets||[]).map(String).filter(Boolean))];
	if(!targets.length)return deny('native DRC repair targets are missing');
	const problems=gate?.problems||[];
	if(problems.length!==1||!/^repair made no strict progress/.test(problems[0]))
		return deny('candidate has a deterministic regression or evidence failure');
	const rows=(gateBaselineReport?.drc?.diagnosticRows||[]).filter(row=>row.scope!=='other-page');
	if(!rows.length)return deny('baseline native DRC has no object-level diagnostics');
	const attributed=new Set(rows.flatMap(row=>[
		...(row.currentRefs||row.designators||[]),
		...(row.currentDesignatorPins||row.designatorPins||[]).map(item=>String(item).split('.')[0]),
	].map(String)));
	const missing=targets.filter(target=>!attributed.has(target));
	if(missing.length)return deny(`native DRC targets are not attributed by the baseline: ${missing.join(',')}`);
	return{allowed:true,reason:'pending post-write native DRC verification',targets,source:declaration.source};
}

export function verifiedCatalogResolvedAttributes(repairs={}){
	const out={};
	for(const [ref,repair] of Object.entries(repairs||{})){
		if(repair?.verified!==true||!String(repair.source||'').trim()||!repair.resolvedAttributes||typeof repair.resolvedAttributes!=='object'||Array.isArray(repair.resolvedAttributes))continue;
		out[ref]=structuredClone(repair.resolvedAttributes);
	}
	return out;
}

export async function runCandidatePreflight({ candidateSource, baselineSource, plan, baselineReport, gateBaselineReport = baselineReport, tokenEvidence, componentTypes = {}, pinOwners = {}, onCandidateModel = null }) {
  if (!baselineReport?.geometryArtifact)
    throw new Error('Baseline live geometry is incomplete; candidate preflight cannot run');
  const primitiveInstantiation = auditSourcePrimitiveInstantiation(baselineSource, candidateSource, componentTypes);
  if (!primitiveInstantiation.pass)
    throw new Error(`Candidate source adds primitives that must be instantiated through wf api: ${JSON.stringify(primitiveInstantiation.findings)}`);
  // A full rebuild is an explicit destructive initialization transaction. It
  // intentionally discards the baseline netlist, so the ordinary repair
  // ratchet (catalog continuity, pin-net carry-forward, and complete region
  // materialization against the old page) is not applicable. The transaction
  // still validates source syntax/identity before writing and the caller must
  // run a fresh lint on the rebuilt page before any further edit.
  if (plan?.fullRebuild === true) {
    const records = readRecords(candidateSource);
    const docheads = records.filter(r => r.head.type === 'DOCHEAD');
    if (docheads.length !== 1 || docheads[0].atom.docType !== 'SCH_PAGE')
      throw new Error('Full rebuild candidate must retain exactly one schematic DOCHEAD');
    return {
      rebuild: true,
      pass: true,
      coverage: { complete: true, expected: 0, checked: 0, missing: [], duplicate: [], unexpected: [] },
      sourceCoverage: { pass: true, findings: [] },
      catalogBindings: { pass: true, findings: [], mode: 'full-rebuild' },
      predictionEvidence: { mode: 'full-rebuild' },
      nativeDrcStatus: 'pending-post-write-lint',
      prewriteGate: { pass: true, accepted: false, problems: [], rebuild: true },
    };
  }
  const baselineGeometry = JSON.parse(readFileSync(baselineReport.geometryArtifact, 'utf8').replace(/^\uFEFF/, ''));
  const connectivity=resolveCandidateBaselineConnectivity({baselineReport,plan});
  const {authoritativeNetlist,baselineNets}=connectivity;
  const catalogBindings=auditSourceCatalogBindings(baselineSource,candidateSource,{bindingRepairs:plan?.catalogBindingRepairs,authorizedRemovals:plan?.authorizedRemovals});
  if(!catalogBindings.pass)throw new Error(`Candidate catalog binding audit failed: ${JSON.stringify(catalogBindings.findings)}`);
  const candidateExpectedNets=plan?.initialBuild === true
    ? structuredClone(baselineNets)
    : applyVerifiedPinNetChanges(baselineNets,plan?.pinNetChanges,{verifiedRemovedRefs:catalogBindings.rows.filter(r=>r.disposition==='authorized-removal'&&r.conform).map(r=>r.designator),verifiedAddedRefs:catalogBindings.rows.filter(r=>r.disposition==='added-clone'&&r.conform).map(r=>r.designator)});
  const remoteNets=verifiedRemoteNets(authoritativeNetlist,baselineGeometry,baselineSource,candidateSource,candidateExpectedNets,plan?.splitSymbolSources);
  const sheetNets=Object.fromEntries(Object.entries(candidateExpectedNets).filter(([ref])=>!Object.hasOwn(remoteNets,ref)));
  const units=splitUnitPins(plan?.splitSymbolSources,authoritativeNetlist,baselineGeometry,baselineSource,candidateSource,sheetNets);
  const remoteDonors=Object.fromEntries(catalogBindings.rows.filter(r=>r.repair?.remoteDonor)
    .map(r=>[r.designator,r.repair.remoteDonor]));
  const remoteParts=Object.fromEntries(Object.values(authoritativeNetlist?.components||{})
    .filter(c=>Object.hasOwn(remoteNets,c.props?.Designator)).map(c=>[c.props.Designator,c.props]));
  const measuredParts=plan?.candidateComponentReadback?
    measuredReplacements(candidateSource,plan.candidateComponentReadback,catalogBindings.rows,baselineGeometry,candidateExpectedNets):new Map();
  const prediction = typeof plan?.predictCandidate === 'function'
    ? await plan.predictCandidate(candidateSource,{baselineSource,baselineGeometry,authoritativeNetlist,baselineNets,candidateExpectedNets})
    : predictSourceCandidate(candidateSource,{baselineSource,baselineGeometry,baselineNets:units.local,componentTypes,remoteParts,remoteDonors,measuredParts,
		resolvedAttributesByRef:verifiedCatalogResolvedAttributes(plan?.catalogBindingRepairs)});
  if (!prediction?.model || !prediction?.nets) throw new Error('Candidate predictor must return complete {model,nets} evidence');
  for(const [ref,more] of Object.entries(units.remote)){
    const pins=prediction.model.components.filter(c=>c.designator===ref);
    const original=baselineGeometry.components.filter(c=>c.designator===ref);
    const identities=group=>group.map(c=>[c.id,c.pins.map(p=>String(p.num)).sort()]).sort(([a],[b])=>a.localeCompare(b));
    if(!isDeepStrictEqual(identities(pins),identities(original))||
      !isDeepStrictEqual(new Set(pins.flatMap(c=>c.pins.map(p=>String(p.num)))),new Set(Object.keys(units.local[ref])))||
      !prediction.nets[ref]||Object.keys(more).some(n=>Object.hasOwn(prediction.nets[ref],n)))throw Error('Candidate split symbol changed: '+ref);
    Object.assign(prediction.nets[ref],more);
  }
  for(const [ref,pins] of Object.entries(remoteNets)){
    if(Object.hasOwn(prediction.nets,ref)&&JSON.stringify(prediction.nets[ref])!==JSON.stringify(pins))
      throw Error(`Off-sheet prediction changed: ${ref}`);
    prediction.nets[ref]=pins;
  }
  applyVerifiedPinStateChanges(prediction.model,candidateSource,plan?.pinStateChanges,{pinOwners});
  // A predictor is allowed to start from a previously enriched live snapshot.
  // Rebuild source-owned signal labels exactly once from the candidate source.
  const baseModel = {...prediction.model,
    _netLabelGeometry:plan?.candidateLabelReadback?measuredCandidateLabels(candidateSource,plan.candidateLabelReadback):
      baselineGeometry._netLabelGeometry||[],_requireRenderedLabels:true,
    netflags:(prediction.model.netflags||[]).filter(f=>f.kind!=='sig'),
    _labelCount:undefined,_labelCoverage:undefined};
  const model = enrichNetLabels(baseModel, candidateSource);
  model._labelCoverage = assertNetLabelCoverage(model, candidateSource);
  if(baselineGeometry._requireRenderedText===true){
    assertRenderedTextCoverage(model);
    for(const old of baselineGeometry.components||[]){
      const part=model.components.find(c=>c.id===old.id);
      if(!part)continue; // Source coverage independently verifies removals.
      for(const pin of old.pins||[]){
        const actual=part.pins?.find(p=>String(p.num)===String(pin.num));
        for(const label of pin.labels||[])if(!actual?.labels?.some(a=>a.id===label.id))
          throw Error(`PIN_LABEL_GEOMETRY_UNKNOWN: candidate omitted ${old.designator}.${pin.num}.${label.key} (${label.id})`);
      }
    }
  }
  const coverage = sourceCoverage(candidateSource, model, {...componentTypes,...(plan.componentTypes||{})},
    inheritedFlagNames(baselineSource,candidateSource,baselineGeometry,componentTypes));
  if (!coverage.pass) throw new Error(`Candidate geometry coverage failed: ${JSON.stringify(coverage.findings)}`);
  const effectiveTokenEvidence=applyBaselineLiveEvidence(tokenEvidence,baselineReport);
  const materialize = regions => buildRegionEvidence(model, regions, {padding:10,requireComplete:true});
  const moduleRegions = materialize(effectiveTokenEvidence.moduleRegions);
  const cellRegions = materialize(effectiveTokenEvidence.cellRegions);
	const baselineDrc = resolveCandidateDrcBaseline({baselineReport,gateBaselineReport});
	const report = judgeBoardTokens(model, { ...effectiveTokenEvidence, nets:prediction.nets, drc:baselineDrc,
		moduleRegions,cellRegions,requirePageEvidence:true,requireConnectorSemanticEvidence:true,requireConnectorTopologyEvidence:true,requireFunctionalEvidence:true,requireLiveFootprintEvidence:true,requireHighSpeedEvidence:true,requirePassiveEvidence:true });
  const predicted = {...report,drc:baselineDrc,shots:[],regionEvidence:{moduleRegions,cellRegions},
    predictionEvidence:{connectivityMode:connectivity.mode,...(prediction.evidence||{}),offSheetRefs:Object.keys(remoteNets),offSheetUnitPins:units.remote},sourceCoverage:coverage,catalogBindings,
    nativeDrcStatus:'pending-post-write-verification'};
	const gate = evaluateDeliveryGate(predicted,{before:gateBaselineReport,repair:true});
	const nativeDrcTrial=authorizePendingNativeDrcRepair({gate,gateBaselineReport,plan});
	const prewriteGate=nativeDrcTrial.allowed?{...gate,pass:true,conditional:true,nativeDrcTrial}:gate;
	const result = {...predicted,primitiveInstantiation,nativeDrcTrial,prewriteGate,pass:prewriteGate.pass};
	if (typeof onCandidateModel === 'function') await onCandidateModel(model, {
		moduleRegions, cellRegions, preflight:result,
		sheetBounds:effectiveTokenEvidence.sheetBounds, titleBlockKeepout:effectiveTokenEvidence.titleBlockKeepout,
	});
	return result;
}
