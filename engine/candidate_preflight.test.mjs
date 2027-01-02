import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { netsFromEasyEdaNetlist, runCandidatePreflight, applyVerifiedPinStateChanges, applyVerifiedPinNetChanges, applyBaselineLiveEvidence, resolveCandidateBaselineConnectivity, resolveCandidateDrcBaseline, auditSourcePrimitiveInstantiation, authorizePendingNativeDrcRepair, verifiedCatalogResolvedAttributes } from './candidate_preflight.mjs';
import {parseNetLabels} from './source_labels.mjs';
import {verifiedRemoteNets} from './candidate_preflight.mjs';
import {inheritedFlagNames} from './candidate_preflight.mjs';

const L=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom);

test('a null inherited rail caption needs the exact same instance, library identity and native measurement',()=>{
 const src=[L('COMPONENT','p',{x:0}),...['Symbol','Device','Global Net Name'].map((key,i)=>
   L('ATTR',String(i),{parentId:'p',key,value:i===2?null:'identity'}))].join('\n');
 const flag={id:'p',type:'netflag',net:'named'};
 const check=(after,netflags=[flag])=>inheritedFlagNames(src,after,{netflags},{p:'netflag'}).get('p');
 assert.equal(check(src),'named');
 for(const s of [src.replace('identity','changed'),src.replace('null','""'),src.replace('"x":0','"x":1'),src.split('\n').slice(0,3).join('\n')])
   assert.equal(check(s),undefined);
 assert.equal(check(src,[]),undefined);
 const bare=src.split('\n').slice(0,3).join('\n');
 const native={...flag,nameVisible:false,bbox:{minX:0,minY:0,maxX:1,maxY:2}};
 const inherit=(s,f)=>inheritedFlagNames(bare,s,{netflags:[f]},{p:'netflag'}).get('p');
 assert.equal(inherit(bare,native),'named');
 assert.equal(inherit(bare,flag),undefined);
 assert.equal(inherit(bare.replace('identity','changed'),native),undefined);
});

test('multi-sheet preflight keeps remote project pins immutable, identified by original source and geometry',()=>{
 const item=(ref,id)=>({props:{Designator:ref,'Unique ID':id},pinInfoMap:{1:{net:'LINK'}}});
 const raw={projectId:'prj',components:{a:item('A','a'),b:item('B','b')}};
 const geometry={sheetEvidence:{attrs:[{key:'@Page Count',value:'2'}]},components:[
  {id:'x',designator:'A',attrs:[{key:'Unique ID',value:'a'}]}]};
 const part=(id,ref,uid)=>[L('COMPONENT',id,{}),L('ATTR',id+'r',{parentId:id,key:'Designator',value:ref}),
  L('ATTR',id+'u',{parentId:id,key:'Unique ID',value:uid})].join('\n');
 const s=part('x','A','a'),nets=netsFromEasyEdaNetlist(raw);
 const check=(before=s,after=s,expected=nets)=>verifiedRemoteNets(raw,geometry,before,after,expected);
 assert.deepEqual(check(),{B:{1:'LINK'}});
 assert.deepEqual(check(s,L('CANVAS','c',{})),{B:{1:'LINK'}});
 assert.throws(()=>check(s+'\n'+part('y','B','b')),/coverage/);
 assert.throws(()=>check(part('x','A','c')),/sheet identity/);
 assert.throws(()=>check(s,part('x','B','c')),/collision/);
 assert.throws(()=>check(s,part('x','C','b')),/collision/);
 assert.throws(()=>check(s,s,{...nets,B:{1:'OTHER'}}),/Off-sheet pin edit/);
 assert.deepEqual(verifiedRemoteNets(raw,{},s,s,nets),{});
 raw.components.c=item('B','c');
 assert.throws(()=>check(),/project identity/);
 assert.throws(()=>netsFromEasyEdaNetlist(raw),/Duplicate/);
});

test('prewrite gate rejects the same measured label crossing as live, overrides predictor estimates and rejects unknown typography',async()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'candidate-rendered-label-')),geom=path.join(dir,'g.json'),netlist=path.join(dir,'n.json');
 const source=[L('WIRE','wire',{}),L('LINE','limb',{lineGroup:'wire',startX:100,startY:-50,endX:132,endY:-50}),
  L('LINE','spine',{lineGroup:'wire',startX:132,startY:-50,endX:132,endY:-70}),
  L('ATTR','name',{parentId:'wire',key:'NET',value:'WIDE_BUS',valueVisible:true,x:100,y:-50,align:'LEFT_BOTTOM',rotation:0})].join('\n');
 const label=parseNetLabels(source)[0],model={components:[],netflags:[],texts:[],rectangles:[],
  wires:[{id:'wire#0',net:'WIDE_BUS',line:[100,50,132,50]},{id:'wire#1',net:'WIDE_BUS',line:[132,50,132,70]}],
  _netLabelGeometry:[{id:label.sourceAttrId,net:label.net,x:label.x,y:label.y,align:label.align,rotation:0,style:label.style,
   bbox:{minX:100,minY:50,maxX:138,maxY:58}}],_requireRenderedLabels:true};
 writeFileSync(geom,JSON.stringify(model));writeFileSync(netlist,JSON.stringify({components:{x:{props:{Designator:'U9'},pinInfoMap:{1:{net:'WIDE_BUS'}}}}}));
 const baseline={geometryArtifact:geom,netlistArtifact:netlist,tier1:{token:'T-DRC',conform:true,detail:{error:0,warn:0,info:0}},
  drc:{error:0,warn:0,info:0,evidence:{verified:true}},tier2:[],coverage:{complete:true},deviationCount:0};
 const plan={predictCandidate:async()=>({model:{...model,_netLabelGeometry:[]},nets:{U9:{1:'WIDE_BUS'}}})};
 const args={baselineSource:source,plan,baselineReport:baseline,tokenEvidence:{moduleRegions:[],cellRegions:[],
  sheetBounds:{minX:0,minY:0,maxX:200,maxY:200},titleBlockKeepout:{minX:180,minY:0,maxX:200,maxY:20}},componentTypes:{}};
 const result=await runCandidatePreflight({...args,candidateSource:source});
 assert.equal(result.pass,false);const text=result.tier2.find(r=>r.token==='T-NOTHRU-TEXT');
 assert.equal(text.conform,false);assert.equal(text.deviations[0].textBox.maxX,138);
 await assert.rejects(runCandidatePreflight({...args,candidateSource:source.replace('WIDE_BUS','UNKNOWN_BUS')}),/RENDERED_GEOMETRY_UNKNOWN/);
});

test('raw EasyEDA netlist is normalized to designator/pin/net evidence',()=>{
  assert.deepEqual(netsFromEasyEdaNetlist({components:{x:{props:{Designator:'U1'},pinInfoMap:{'1':{net:'N'}}}}}),{U1:{'1':'N'}});
  assert.throws(()=>netsFromEasyEdaNetlist({components:{}}),/no component pin map/);
});

test('strict candidate coverage rejects a custom predictor that omits measured library pin text',async()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'candidate-pin-text-')),geom=path.join(dir,'g.json'),netlist=path.join(dir,'n.json');
 const source=[L('COMPONENT','part',{x:100,y:-100}),L('ATTR','ref',{parentId:'part',key:'Designator',value:'J9'})].join('\n');
 const model={_requireRenderedText:true,components:[{id:'part',designator:'J9',attrs:[],pins:[{num:'1',x:80,y:100,pinLabelsVerified:true,
  labels:[{id:'number',key:'Pin Number',value:'1',bbox:{minX:90,minY:90,maxX:94,maxY:98}}]}]}],netflags:[],wires:[]};
 writeFileSync(geom,JSON.stringify(model));writeFileSync(netlist,JSON.stringify({components:{x:{props:{Designator:'J9'},pinInfoMap:{1:{net:'BUS'}}}}}));
 const predicted=structuredClone(model);predicted.components[0].pins[0].labels=[];
 await assert.rejects(runCandidatePreflight({baselineSource:source,candidateSource:source,componentTypes:{part:'part'},
  plan:{predictCandidate:async()=>({model:predicted,nets:{J9:{1:'BUS'}}})},tokenEvidence:{},baselineReport:{geometryArtifact:geom,netlistArtifact:netlist}}),/candidate omitted J9.1.Pin Number/);
});

test('full prewrite gate requires complete baseline evidence before any write',async()=>{
  await assert.rejects(runCandidatePreflight({candidateSource:'x',baselineSource:'x',plan:{},baselineReport:{},tokenEvidence:{}}),/Baseline live geometry is incomplete/);
});

test('new netflags are rejected until wf api has materialized them in the transaction baseline',()=>{
  const doc=L('DOCHEAD','doc',{docType:'SCH_PAGE',uuid:'doc'});
  const flag=[L('COMPONENT','flag',{x:10,y:-20}),L('ATTR','gnn',{parentId:'flag',key:'Global Net Name',value:'VCC'})].join('|\n');
  const rejected=auditSourcePrimitiveInstantiation(doc,`${doc}|\n${flag}`,{flag:'netflag'});
  assert.equal(rejected.pass,false);
  assert.deepEqual(rejected.findings,[{kind:'source-instantiated-netflag',id:'flag',net:'VCC',requiredWritePath:'wf api'}]);
  assert.equal(auditSourcePrimitiveInstantiation(`${doc}|\n${flag}`,`${doc}|\n${flag}`,{flag:'netflag'}).pass,true);
});

test('initial build may replace a missing fatal-DRC netlist only with declared final connectivity and a custom predictor',()=>{
  const baselineReport={geometryArtifact:'/tmp/geometry.json',netlistArtifact:null};
  assert.throws(()=>resolveCandidateBaselineConnectivity({baselineReport,plan:{}}),/Baseline live netlist is incomplete/);
  assert.throws(()=>resolveCandidateBaselineConnectivity({baselineReport,plan:{initialBuild:true,expectedNets:{J1:{'1':'VIN'}}}}),/custom predictor/);
  const predictCandidate=()=>{};
  assert.throws(()=>resolveCandidateBaselineConnectivity({baselineReport,plan:{initialBuild:true,predictCandidate,expectedNets:{}}}),/nonempty expectedNets/);
  assert.throws(()=>resolveCandidateBaselineConnectivity({baselineReport,plan:{initialBuild:true,predictCandidate,
    expectedNets:{J1:{'1':'VIN'}},pinNetChanges:[{ref:'J1',pin:'1',before:'',after:'VIN'}]}}),/pinNetChanges are not allowed/);
  assert.deepEqual(resolveCandidateBaselineConnectivity({baselineReport,plan:{initialBuild:true,predictCandidate,
    expectedNets:{J1:{'1':'VIN','2':'GND'}}}}),{
      authoritativeNetlist:null,baselineNets:{J1:{'1':'VIN','2':'GND'}},mode:'declared-initial-build',
    });
});

test('initial build final connectivity outranks a temporary API-stage netlist',()=>{
  const expectedNets={J1:{'1':'FINAL','2':''}},predictCandidate=()=>{};
  assert.deepEqual(resolveCandidateBaselineConnectivity({
    baselineReport:{geometryArtifact:'/tmp/geometry.json',netlistArtifact:'/tmp/stale-stage-netlist.json'},
    plan:{initialBuild:true,predictCandidate,expectedNets},
  }),{authoritativeNetlist:null,baselineNets:expectedNets,mode:'declared-initial-build'});
});

test('candidate DRC uses the transaction-entry baseline, not the temporary API stage',()=>{
  const staged={tier1:{conform:false},drc:{error:0,warn:2,info:7,evidence:{verified:true}}};
  const entry={tier1:{conform:false},drc:{error:0,warn:1,info:0,evidence:{verified:true}}};
  assert.equal(resolveCandidateDrcBaseline({baselineReport:staged,gateBaselineReport:entry}),entry.drc);
  assert.throws(()=>resolveCandidateDrcBaseline({baselineReport:staged,gateBaselineReport:{tier1:null,drc:entry.drc}}),/Gate baseline native DRC/);
});

test('a fully attributed native-DRC repair may reach one post-write verification without weakening deterministic gates',()=>{
	const gate={pass:false,problems:['repair made no strict progress (14 -> 14)']};
	const gateBaselineReport={drc:{diagnosticRows:[{scope:'current-page',currentRefs:['U2','R2']}]}};
	const plan={nativeDrcRepair:{verified:true,source:'catalog detail readback',targets:['U2','R2']}};
	assert.equal(authorizePendingNativeDrcRepair({gate,gateBaselineReport,plan}).allowed,true);
	assert.equal(authorizePendingNativeDrcRepair({gate:{pass:false,problems:['T-NOCROSS regressed 0 -> 1']},gateBaselineReport,plan}).allowed,false);
	assert.equal(authorizePendingNativeDrcRepair({gate,gateBaselineReport,plan:{nativeDrcRepair:{...plan.nativeDrcRepair,targets:['U3']}}}).allowed,false);
	assert.equal(authorizePendingNativeDrcRepair({gate,gateBaselineReport,plan:{nativeDrcRepair:{...plan.nativeDrcRepair,verified:false}}}).allowed,false);
});

test('only sourced verified catalog repairs can enrich changed-library candidate attributes',()=>{
	assert.deepEqual(verifiedCatalogResolvedAttributes({R2:{verified:true,source:'catalog readback',resolvedAttributes:{Value:'100kΩ'}}}),{R2:{Value:'100kΩ'}});
	assert.deepEqual(verifiedCatalogResolvedAttributes({R2:{verified:false,source:'catalog readback',resolvedAttributes:{Value:'100kΩ'}}}),{});
	assert.deepEqual(verifiedCatalogResolvedAttributes({R2:{verified:true,source:'',resolvedAttributes:{Value:'100kΩ'}}}),{});
});

test('candidate pin-state changes require matching source state and verified ownership',()=>{
  const source=JSON.stringify({type:'ATTR',id:'nc'})+'||'+JSON.stringify({parentId:'virtual-pin',key:'NO_CONNECT',value:'yes'});
  const model={components:[{id:'part',designator:'J1',pins:[{num:'7',noConnected:false}]}]};
  applyVerifiedPinStateChanges(model,source,[{componentId:'part',ref:'J1',pin:'7',parentId:'virtual-pin',noConnected:true}],{pinOwners:{'virtual-pin':'part'}});
  assert.equal(model.components[0].pins[0].noConnected,true);
  assert.throws(()=>applyVerifiedPinStateChanges(model,source,[{componentId:'part',ref:'J1',pin:'7',parentId:'wrong',noConnected:true}],{pinOwners:{}}),/Unverified pin owner/);
});

test('candidate pin-net changes require an exact before value and produce the declared target netlist',()=>{
  const before={J1:{'1':'OLD','2':'GND'}};
  assert.deepEqual(applyVerifiedPinNetChanges(before,[{ref:'J1',pin:'1',before:'OLD',after:'NEW'}]),{J1:{'1':'NEW','2':'GND'}});
  assert.equal(before.J1['1'],'OLD');
  assert.throws(()=>applyVerifiedPinNetChanges(before,[{ref:'J1',pin:'1',before:'WRONG',after:'NEW'}]),/baseline mismatch/);
});

test('new pin-net contracts require a proven catalog clone and source-backed intent for every pin',()=>{
  const changes=[{ref:'R9',pin:'1',before:'',after:'A',verified:true,source:'series cell contract'},{ref:'R9',pin:'2',before:'',after:'B',verified:true,source:'series cell contract'}];
  assert.deepEqual(applyVerifiedPinNetChanges({},changes,{verifiedAddedRefs:['R9']}),{R9:{1:'A',2:'B'}});
  assert.throws(()=>applyVerifiedPinNetChanges({},changes),/missing/);
  assert.throws(()=>applyVerifiedPinNetChanges({},[changes[0],{...changes[1],verified:false}],{verifiedAddedRefs:['R9']}),/missing/);
});

test('candidate preflight reuses the exact live-resolved footprint source from its baseline report',()=>{
  const tokenEvidence={connectorFootprintProfiles:[{ref:'J1',footprintUuid:'fp',sourceText:'stale'}]};
  const source={footprintUuid:'fp',verified:true,sourceText:'resolved',artifact:'/tmp/fp.elibu',resolvedLibraryUuid:'project'};
  const effective=applyBaselineLiveEvidence(tokenEvidence,{footprintEvidence:[source]});
  assert.equal(effective.connectorFootprintProfiles[0].sourceText,'resolved');
  assert.equal(effective.connectorFootprintProfiles[0].liveSourceVerified,true);
	assert.equal(effective.connectorFootprintProfiles[0].liveSourceLibraryUuid,'project');
	assert.deepEqual(effective.passiveFootprintSources,[source]);
	assert.equal(tokenEvidence.connectorFootprintProfiles[0].sourceText,'stale');
});

test('candidate source/model coverage rejects a missing placed object',async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'candidate-preflight-'));
  const geom=path.join(dir,'g.json'),netlist=path.join(dir,'n.json');
  writeFileSync(geom,JSON.stringify({components:[],netflags:[],wires:[],texts:[],rectangles:[]}));
  writeFileSync(netlist,JSON.stringify({components:{x:{props:{Designator:'P1'},pinInfoMap:{'1':{net:'N'}}}}}));
  const source=[L('COMPONENT','p',{x:0,y:0}),L('ATTR','d',{parentId:'p',key:'Designator',value:'P1'})].join('|\n');
  const baseline={geometryArtifact:geom,netlistArtifact:netlist,tier1:{conform:true},drc:{error:0,warn:0,info:0,evidence:{verified:true}},tier2:[],coverage:{complete:true},deviationCount:0};
  const plan={predictCandidate:async()=>({model:{components:[],netflags:[],wires:[],texts:[],rectangles:[]},nets:{P1:{'1':'N'}}})};
  await assert.rejects(runCandidatePreflight({candidateSource:source,baselineSource:source,plan,baselineReport:baseline,
    tokenEvidence:{moduleRegions:[{id:'m',members:['P1']}],cellRegions:[{id:'c',members:['P1']}],sheetBounds:{minX:0,minY:0,maxX:100,maxY:100},titleBlockKeepout:{minX:90,minY:90,maxX:100,maxY:100}},componentTypes:{p:'part'}}),/coverage failed/);
});

import {measuredReplacements} from './candidate_preflight.mjs';
test('stationary replacement captions require matching native source, pins, nets, binding and boxes',()=>{
 const file=path.join(mkdtempSync(path.join(tmpdir(),'native-sub-')),'capture.json');
 const props=Object.fromEntries(['Designator','Unique ID','Device','Symbol','Footprint','Supplier Part','Manufacturer Part','Value','Specification'].map(k=>[k,k+'-sample']));
 const ref=props.Designator,id='part';
 const attrs=Object.entries(props).map(([key,value])=>({key,value,parentId:id,x:1,y:-1,valueVisible:key==='Specification'}));
 const source=[L('DOCHEAD','h',{docType:'SCH_PAGE',uuid:'sheet'}),L('COMPONENT',id,{partId:'test.1'}),...attrs.map((a,i)=>L('ATTR','a'+i,a))].join('|\n');
 const bbox={minX:1,minY:1,maxX:2,maxY:2};
 const c={id,designator:ref,x:0,y:0,bbox,pins:[{num:'1',x:3,y:2,pinLabelsVerified:true}],attrs:attrs.map(a=>({...a,bbox,y:1}))};
 const geometry={components:[c],_requireRenderedLabels:true,_netLabelGeometry:[]};
 const netlist={projectId:'p',components:{item:{props,pinInfoMap:{1:{net:'line'}}}}};
 const v={doc:{uuid:'sheet',documentType:1,parentProjectUuid:'p'},pageSource:source,geometry,netlist,drc:[]};
 const verify=edit=>{
  const value=structuredClone(v);
  edit(value,value.geometry.components[0]);
  writeFileSync(file,JSON.stringify({ok:true,value}));
  return measuredReplacements(source,file,[{designator:ref,id,disposition:'verified-binding-repair'}],geometry,{[ref]:{1:'line'}});
 };
 assert.deepEqual(verify(()=>{}).get(id),c);
 assert.throws(()=>verify(v=>v.pageSource=v.pageSource.replace('test.1','other')),/source mismatch/);
 assert.throws(()=>verify((v,p)=>delete p.attrs.at(-1).bbox),/RENDERED_GEOMETRY_UNKNOWN/);
 assert.throws(()=>verify((v,p)=>p.pins[0].x++),/pin mismatch/);
 assert.throws(()=>verify(v=>v.netlist.components.item.props.Symbol='old'),/binding mismatch/);
 assert.throws(()=>verify(v=>v.netlist.components.item.pinInfoMap[1].net='other'),/connectivity mismatch/);
 assert.throws(()=>verify((v,p)=>p.attrs.at(-1).x++),/caption mismatch/);
 const cache=zIndex=>[L('WIRE','bus',{}),L('ATTR','cache',{parentId:'bus',key:'Relevance',value:'[]',keyVisible:false,valueVisible:false,zIndex})];
 const cloneSource=n=>[source.replace('"partId":"test.1"','"partId":"test.1","x":0,"y":0'),...cache(n)].join('|\n');
 const clone=edit=>{
  const value=structuredClone(v);
  value.pageSource=cloneSource(7);
  edit(value,value.geometry.components[0]);
  writeFileSync(file,JSON.stringify({ok:true,value}));
  return measuredReplacements(cloneSource(4),file,[{designator:ref,id,disposition:'added-clone',donor:'prior',conform:true}],
   {components:[{...c,id:'old',designator:'prior'}]},{[ref]:{1:'line'}});
 };
 assert.deepEqual(clone(()=>{}).get(id),c);
 assert.throws(()=>clone((v,p)=>p.pins[0].x++),/clone body or pin/);
 assert.throws(()=>clone((v,p)=>p.x++),/clone body or pin/);
 assert.throws(()=>clone(v=>v.pageSource=v.pageSource.replace('"value":"[]"','"value":"[1]"')),/source mismatch/);
});

test('remove only local verified placements from expected connectivity',()=>{
 const before={A:{1:'n'},B:{2:'n'}};
 assert.deepEqual(applyVerifiedPinNetChanges(before,[],{verifiedRemovedRefs:['B']}),{A:{1:'n'}});
 assert.throws(()=>applyVerifiedPinNetChanges(before,[],{verifiedRemovedRefs:['Z']}),/Invalid removal/);
 assert.throws(()=>applyVerifiedPinNetChanges(before,[{ref:'B',pin:2,before:'n',after:''}],{verifiedRemovedRefs:['B']}),/Invalid removal/);
});

test('native label evidence accepts compact ordered tickets but rejects replaced primitives',async t=>{
 const {measuredCandidateLabels}=await import('./candidate_preflight.mjs');
 const {rmSync}=await import('node:fs');
 const dir=mkdtempSync(path.join(tmpdir(),'capture-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'capture.json');
 const source=(id,ticket)=>'{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"test"}|\n'+
  '{"type":"CANVAS","ticket":1,"id":"CANVAS"}||{}|\n'+JSON.stringify({type:'WIRE',ticket,id})+'||{}|';
 writeFileSync(file,JSON.stringify({ok:true,value:{pageSource:source('stable',2),doc:{documentType:1,uuid:'test'},geometry:{_requireRenderedLabels:true,_netLabelGeometry:[]}}}));
 assert.deepEqual(measuredCandidateLabels(source('stable',4),file),[]);
 assert.throws(()=>measuredCandidateLabels(source('different',4),file),/source mismatch/);
 assert.throws(()=>measuredCandidateLabels(source('stable',1),file),/source mismatch/);
});
