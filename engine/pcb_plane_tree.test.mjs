import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyOpenTree,bindPlaneFillEnds,provePlaneTree} from './pcb_plane_tree.mjs';
import {checkSolidProgress,checkPlaneTargets} from './pcb_solid_transaction.mjs';
import {readRatlinePages} from './pcb_ratline_readback.mjs';
import {boardFromOutlineSource} from './pcb_placement_qc.mjs';
import {validateCopper,planeCoversCenter} from './pcb_copper_compile.mjs';
import {fillAtom,planeExtensionIssues} from './pcb_solid.mjs';
import {readRecords} from './source_transaction.mjs';
import {checkReviewAirwires} from './review_board.mjs';
const open=(obj1,obj1Type='SMD Pad')=>({obj1,obj1Type,errorType:'No Connection',ruleName:'Common'});
const edge=(startId,endId)=>({startId,endId,net:'r',primitiveId:startId+endId});
test('a via-free extension needs a continuous rounded joint to verified copper',()=>{
 const a={net:'r',layer:1,x:10,y:60,width:40,height:20,radius:8};
 assert.equal(planeCoversCenter({layer:1,x:11,y:59},[a]),false);
 assert.equal(planeCoversCenter({layer:1,x:18,y:60},[a]),true);
 const b={...a,x:44},c={...a,x:78};
 assert.deepEqual(planeExtensionIssues([a],[c,b]),[]);
 for(const patch of [{x:44.01},{layer:2},{net:'s'},{y:74},{radius:2}]){
  const issues=planeExtensionIssues([a],[c,{...b,...patch}]);
  assert.deepEqual(issues.map(i=>i.index),[0,1]);
  assert.equal(issues[1].x,patch.x??44);
 }
});
function sample(fill,shift=0){
  const outline=['R',0,300,500,300,0,50];
  const fills=[120,80].map((width,i)=>({id:'f'+i,...fillAtom({net:'r',layer:1,x:40+i*shift,y:170,width,height:60,radius:8})}));
  const pads=[60,105,260].map((x,i)=>({id:'p'+i,number:String(i),x,y:140,layer:1,net:'r',type:0,
   bbox:{minX:x-4,maxX:x+4,minY:136,maxY:144}}));
  const start={x:40+(fill==='f1'?shift:0),y:170},end={x:260,y:140};
  const e={...edge(fill,'p2'),start,end,length:Math.hypot(end.x-start.x,end.y-start.y),locked:false};
  const snapshot={document:{uuid:'board',parentProjectUuid:'project'},board:boardFromOutlineSource(outline),
   outlineCoverage:{complete:true},components:[{ref:'X',pads}],fills,ratlines:[e],
   viaDrills:[{id:'v',x:135,y:140,diameter:8,net:'r',outer:18}],
   drc:{verified:true,findings:[open('p2'),open(fill,'Fill Region')]}};
  const row=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom);
  const source=[row('POLY','b',{layerId:11,path:outline}),
   row('RULE','["RULE","RADIUS","d"]',{ruleState:'DEFAULT',ruleContext:{minInner:3,maxInner:20,minRadius:6,maxRadius:30}}),
   row('POUR','p',{layerId:15,netName:'r',path:[['R',14,286,472,272,0,36]],pourType:{pourType:'SOLID'},keepIsland:false}),
   row('POURED',JSON.stringify(['POURED','p']),{pourFill:[{fill:true,path:[[1,2,3,4,5,6]]}]}),
   ...fills.map(({id,...a})=>row('FILL',id,a)),
   row('VIA','v',{netName:'r',viaType:'NORMAL',centerX:135,centerY:140,viaDiameter:18,holeDiameter:8})].join('|\n');
  snapshot.drc.planeTree=provePlaneTree(snapshot,source,[e]);
  return [snapshot,source];
}
test('extensions reuse a verified island only with matching prior terminals and full candidate validation',()=>{
 const [s,source]=sample('f0'),base=readRecords(source);
 const prior=[120,80].map(width=>({net:'r',layer:1,x:40,y:170,width,height:60,radius:8}));
 const p={kind:'solidCopper',planes:[['r',15]],referencePlaneId:'p',planePadIds:['p2'],
  incremental:true,extendPlane:true,regions:[{...prior[0],x:150}],remove:[],stitches:[],
  policy:{planeTerminals:{net:'r',ids:['p0','p1']},solidCopper:prior}};
 assert.deepEqual(checkPlaneTargets(base,s,p,source),s.drc.planeTree);
 for(const edit of [p=>delete p.extendPlane,p=>delete p.policy.planeTerminals,
    p=>p.policy.planeTerminals.ids.pop(),p=>p.planePadIds.push('p0')]){
  const changed=structuredClone(p);edit(changed);
  assert.throws(()=>checkPlaneTargets(base,s,changed,source));
 }
 const verify=plan=>{
  const target=source+'|\n'+JSON.stringify({type:'FILL',id:'new'})+'||'+JSON.stringify(fillAtom(plan.regions[0]));
  return validateCopper(s,target,plan,null,true).map(i=>i.kind);
 };
 assert.deepEqual(verify(p),[]);
 assert.ok(verify({...p,regions:[{...p.regions[0],x:158}]}).includes('unsupported-plane-extension'));
 assert.ok(verify({...p,regions:[{...p.regions[0],width:90}]}).includes('unbound-extension-terminal'));
});
test('repour accepts only a proven change of fill owner at the identical rounded corner',()=>{
 const left=sample('f0'),right=sample('f1');
 const [board,source]=left;
 const extra={document:board.document,items:board.ratlines};
 const pending=[{pad:'p2',net:'r'},{planeEndpoint:'f0',net:'r'}];
 const context={document:board.document,report:{deterministicPass:true,deviationCount:0,results:[
  {id:'PCB-NATIVE-DRC',pass:true,detail:{stage:'placement',findings:2,unrouted:pending}}]}};
 assert.deepEqual(checkReviewAirwires(board,source,extra,context),pending);
 assert.throws(()=>checkReviewAirwires(board,source,{...extra,items:[]},context),/evidence/);
 const stale=structuredClone(board);
 stale.drc.planeTree.copperEnds.push('v');
 assert.throws(()=>checkReviewAirwires(stale,source,extra,context),/Stale plane/);
 const other=structuredClone(board);
 other.drc.findings[1].obj1='v';
 assert.throws(()=>checkReviewAirwires(other,source,extra,context),/Unexpected plane DRC/);
 const incomplete=structuredClone(context);
 incomplete.report.results[0].detail.unrouted.pop();
 assert.throws(()=>checkReviewAirwires(board,source,extra,incomplete),/differ from placement/);
 const e=right[0].ratlines[0];
 [e.startId,e.endId,e.start,e.end]=[e.endId,e.startId,e.end,e.start];
 assert.deepEqual(bindPlaneFillEnds(...left,...right),left[0].drc.findings);
 assert.equal(right[0].drc.findings[1].obj1,'f1');
 assert.throws(()=>bindPlaneFillEnds(...sample('f0',1),...sample('f1',1)),/Different plane marker/);
 for(const change of [s=>s.ratlines[0].start.x++,s=>s.ratlines[0].end.y--,s=>s.ratlines.length=0,
  s=>s.drc.planeTree.planePadIds.pop(),s=>s.drc.findings.push(open('extra','Fill Region')),
  s=>s.fills[1].path[0][3]++,s=>s.document.parentProjectUuid='other',s=>s.drc.verified=false]){
  const edited=structuredClone(right);change(edited[0]);
  assert.throws(()=>bindPlaneFillEnds(...left,...edited));
 }
});
test('an airwire may end on the plane but never connect two points already on it',()=>{
 const objects=['a','b','c','d','v'].map((id,i)=>({id,type:i===4?'Via':'SMD Pad',connected:i>=2}));
 const edges=[edge('v','a'),edge('a','b')],rows=[open('v','Via'),open('a'),open('b')];
 const proof=verifyOpenTree('r',objects,edges,rows);
 assert.deepEqual(proof,{net:'r',airwires:2,copperEnds:['v']});
 for(const corrupt of [[edges[0]],[...edges,edge('b','d')],[edges[0],edge('v','d')],
   [edges[0],edge('x','b')],[edges[0],{...edges[1],net:'other'}],[edges[0],edges[0]]])
  assert.throws(()=>verifyOpenTree('r',objects,corrupt,rows));
 for(const bad of [rows.slice(1),[...rows,open('c')],[...rows,rows[0]],[open('v'),...rows.slice(1)]])
  assert.throws(()=>verifyOpenTree('r',objects,edges,bad));
 const plan={open:['a','b','c','d'].map(i=>open(i)),regions:[{net:'r'}],planePadIds:['d','c']};
 const drc={findings:rows,planeTree:{...proof,planePadIds:['c','d']}};
 checkSolidProgress(plan,drc);
 for(const x of [{planeTree:null},{findings:[rows[0],open('x')]},{findings:rows.slice(0,2)},
    {findings:[...rows,open('c')]},{planeTree:{...proof,planePadIds:['c','a']}}])
  assert.throws(()=>checkSolidProgress(plan,{...drc,...x}));
});
test('ratline capture checks every cursor, count and document',async()=>{
 const d={documentType:3,parentProjectUuid:'p',uuid:'u',tabId:'t'};
 const page=c=>({state:'active',after:d,page:{items:[c?2:1],total:2,hasMore:!c,nextCursor:c?null:'next'}});
 assert.deepEqual(await readRatlinePages(d,page),[1,2]);
 for(const edit of [v=>v.page.total++,v=>v.state='inactive',v=>v.after={...d,uuid:'b'},
   v=>v.page.items=[],v=>v.page.hasMore=true,v=>v.page.nextCursor='next'])
  await assert.rejects(readRatlinePages(d,c=>{const v=page(c);if(c)edit(v);return v;}));
});
test('two isolated patches both need physical, non-pad stitches to the verified reference',()=>{
 const path=['R',0,300,500,300,0,50];
 const ref={head:{type:'POUR',id:'p'},atom:{layerId:15,netName:'r',path:[['R',14,286,472,272,0,36]],pourType:{pourType:'SOLID'},keepIsland:false}};
 const base=[{head:{type:'POLY'},atom:{layerId:11,path}},ref,
  {head:{type:'POURED',id:JSON.stringify(['POURED','p'])},atom:{pourFill:[{fill:true,path:[[1,2,3,4,5,6]]}]}}];
 const pads=[60,105,260,305].map((x,i)=>({id:'p'+i,number:String(i),x,y:140,layer:1,net:'r',type:0,bbox:{minX:x-4,maxX:x+4,minY:136,maxY:144}}));
 const s={board:boardFromOutlineSource(path),outlineCoverage:{complete:true},viaDrills:[],components:[{ref:'X',pads}],
   drc:{verified:true,findings:pads.map(p=>open(p.id))}};
 const regions=[40,240].map(x=>({net:'r',layer:1,x,y:170,width:120,height:60,radius:8}));
 const p={kind:'solidCopper',planes:[['r',15]],referencePlaneId:'p',planePadIds:pads.map(a=>a.id),
  incremental:true,regions,remove:[],policy:{},stitches:[['r',135,140,18,8],['r',335,140,18,8]]};
 checkPlaneTargets(base,s,p);
 for(const edit of [(b,s,p)=>p.planePadIds.pop()&&p.planePadIds.push('x'),(b,s)=>s.viaDrills.push({}),
  (b,s)=>s.components[0].pads[0].net='other',(b,s,p)=>p.stitches[0][0]='bad',(b,s,p)=>p.planePadIds=null,
  b=>b.pop(),(b,s,p)=>p.planePadIds.push('p0'),(b,s,p)=>p.regions[1].layer=16])
  {const args=structuredClone([base,s,p]);edit(...args);assert.throws(()=>checkPlaneTargets(...args));}
 function run(plan){
  const row=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom);
  const source=[row('RULE','["RULE","RADIUS","d"]',{ruleState:'DEFAULT',ruleContext:{minInner:3,maxInner:20,minRadius:6,maxRadius:30}}),
   row('POUR','p',ref.atom),...regions.map((f,i)=>row('FILL','f'+i,fillAtom(f))),
   ...plan.stitches.map(([netName,centerX,centerY,viaDiameter,holeDiameter],i)=>
    row('VIA','v'+i,{netName,centerX,centerY,viaDiameter,holeDiameter}))].join('|\n');
  return validateCopper(s,source,plan,null,true).map(t=>t.kind);
 }
 assert.deepEqual(run(p),[]);
 assert.ok(run({...p,stitches:p.stitches.slice(0,1)}).includes('unbridged-plane-island'));
 assert.ok(run({...p,planePadIds:p.planePadIds.slice(1)}).includes('unbound-plane-contact'));
 const original=pads[0];
 pads[0]={...original,x:38,bbox:{...original.bbox,minX:34,maxX:42}};
 assert.deepEqual(run(p),['plane-contact-off-center']);
 pads[0]=original;
 p.stitches[0][1]=155;
 assert.ok(run(p).includes('unsupported-stitch'));
 p.stitches[0][1]=105;
 assert.ok(run(p).includes('stitch-on-pad'));
});

import {checkPendingTerminals} from './pcb_copper_group.mjs';
import {pendingAfterAppend} from './pcb_copper_compile.mjs';
import {repourOpenKeys} from './folder_readback.mjs';
test('signal append preserves the entire plane endpoint set including native object type',()=>{
 const findings=[open('a'),open('b'),open('v','Via'),open('f','Fill Region')];
 const s={components:[{pads:[{id:'a',net:'a'},{id:'b',net:'r'}]}],drc:{verified:true,findings}};
 const rows=['VIA','FILL'].map((type,i)=>({head:{type,id:i?'f':'v'},atom:{netName:'r'}}));
 const tree={net:'r',copperEnds:['v','f']};
 const pending=pendingAfterAppend(rows,s,new Set(['a']),tree);
 assert.deepEqual(pending,findings.slice(1));
 checkPendingTerminals(pending,pending,tree);
 assert.throws(()=>pendingAfterAppend(rows.slice(1),s,new Set(['a']),tree));
 assert.throws(()=>checkPendingTerminals(pending,pending));
 for(const actual of [findings,pending.slice(1),pending.slice(0,2),[...pending,open('c')],
   [open('b'),open('v','Via'),open('f','Via')]])
   assert.throws(()=>checkPendingTerminals(pending,actual,tree));
});
test('stale filled-region via clearance is traceable only for an isolated rebuild',()=>{
 const finding={errorType:'Safe Spacing',obj1Type:'Copper Region(Filled)',obj1:'fill',obj2Type:'Hole',
   obj2:'v',layerIds:[15,12],position:{x:104,y:25}};
 const cache={ids:['fill'],layer:15};
 const s={components:[],viaDrills:[{id:'v',x:100,y:25,net:'a',outer:18}],drc:{findings:[finding]}};
 assert.equal(repourOpenKeys(s,'r',cache).length,1);
 assert.equal(repourOpenKeys(s,'r'),null);
 assert.equal(repourOpenKeys(s,'a',cache),null);
 for(const f of [{obj1:'x'},{obj2Type:'Track'},{obj2:'other'},{layerIds:[16]},{position:{x:115,y:25}}])
  assert.equal(repourOpenKeys({...s,drc:{findings:[{...finding,...f}]}},'r',cache),null);
});
test('a further plane batch must keep the earlier islands, remove exactly its pads and reduce native markers',()=>{
 const prior={net:'r',planePadIds:['a','b'],copperEnds:['old'],airwires:3};
 const plan={prior,open:[open('old','Via'),...['a','c','d','e','x'].map(id=>open(id))],
  regions:[{net:'r'}],planePadIds:['d','c']};
 const drc={findings:[open('new','Fill Region'),open('d'),open('e'),open('x')],
  planeTree:{net:'r',airwires:1,planePadIds:['a','b','c','d'],copperEnds:['new']}};
 checkSolidProgress(plan,drc);
 // The editor may exchange endpoints on the same already-proven plated plane.
 const prev={...plan,prior:{...prior,throughPadIds:['h','j']},open:[...plan.open,open('h','TH Pad')]};
 const next={planeTree:{...drc.planeTree,throughPadIds:['h','j']},findings:[...drc.findings,open('j','TH Pad')]};
 checkSolidProgress(prev,next);
 assert.throws(()=>checkSolidProgress(prev,{...next,planeTree:{...next.planeTree,throughPadIds:['j']}}));
 for(const bad of [open('j'),open('k','TH Pad'),{...open('j','TH Pad'),errorType:'Clearance'}])
  assert.throws(()=>checkSolidProgress(prev,{...next,findings:[...drc.findings,bad]}));
 const extra=open('residual','Via');
 assert.throws(()=>checkSolidProgress(plan,{...drc,findings:[...drc.findings,extra,open('b')]}),
  /markers did not decrease.*"before":6,"after":6.*residual/);
 for(const edit of [d=>d.planeTree.planePadIds.shift(),d=>d.planeTree.airwires++,
   d=>d.findings.pop(),d=>d.findings.push(open('y')),d=>d.findings.push(open('a'),open('b'))]){
  const bad=structuredClone(drc);edit(bad);assert.throws(()=>checkSolidProgress(plan,bad));
 }
});
