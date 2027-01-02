import test from 'node:test';
import assert from 'node:assert/strict';
import {localExtensions,planeBatch} from './pcb_plane_batch.mjs';
import {fillAtom,planeExtensionIssues} from './pcb_solid.mjs';
import {compilePcbLayout} from './pcb_layout_compile.mjs';

function fixture(){
  const net='r';
  const pad=(id,x,y)=>({id,number:id,x,y,layer:1,net,type:0,bbox:{minX:x-4,maxX:x+4,minY:y-4,maxY:y+4}});
  const a=pad('a',40,90),b=pad('b',85,90),c=pad('c',110,90);
  const solid={net,layer:1,x:20,y:100,width:40,height:20,radius:6};
  const planeTerminals={net,ids:[a.id]};
  const drc={verified:true,planeTree:{net,planePadIds:planeTerminals.ids,airwires:2},
    findings:[b,c].map(p=>({obj1:p.id,obj1Type:'SMD Pad',errorType:'No Connection'}))};
  const snapshot={drc,board:{bbox:{minX:0,minY:0,maxX:180,maxY:180}},
    components:[{ref:'one',pads:[a,b]},{ref:'two',pads:[c]}],routeLines:[],viaDrills:[],
    fills:[{id:'anchor',...fillAtom(solid)}]};
  return [snapshot,{solidCopper:[solid],planeTerminals}];
}

test('one local extension batch covers two measured centers and preserves an anchored rounded joint',()=>{
  const [s,p]=fixture(),before=structuredClone(s);
  const {regions,contacts,skipped}=localExtensions(s,p);
  assert.equal(contacts.length,2);
  assert.equal(regions.length,2);
  assert.ok(regions.every(r=>r.radius>0&&r.layer===1));
  assert.deepEqual(planeExtensionIssues(p.solidCopper,regions),[]);
  assert.deepEqual(skipped,[]);
  assert.deepEqual(s,before);
  assert.deepEqual(localExtensions(s,p,{refs:['one']}).contacts.map(c=>c.id),['b']);
  assert.equal(localExtensions(s,p,{refs:['two']}).contacts.length,0);
  assert.equal(localExtensions(s,p,{maxSpanMil:40}).contacts.length,1);
});

test('project entire copper against tracks, opposite side barrels, foreign pads and reserved windows',()=>{
  for(const block of [
    s=>s.routeLines.push({id:'t',layer:1,net:'x',x:69,y:0,X:69,Y:150,width:4}),
    s=>s.viaDrills.push({id:'v',net:'x',x:70,y:105,outer:12}),
    s=>s.components.push({ref:'three',pads:[{id:'d',net:'x',layer:1,bbox:{minX:64,minY:95,maxX:69,maxY:99}}]})
  ]){
    const [s,p]=fixture();block(s);
    assert.equal(localExtensions(s,p).contacts.length,0);
    assert.equal(localExtensions(s,p).skipped[0].reason,'clearance');
  }
  const [s,p]=fixture();
  s.routeLines.push({id:'other',layer:2,net:'x',x:69,y:0,X:69,Y:150,width:4});
  assert.equal(localExtensions(s,p).contacts.length,2);
  assert.equal(localExtensions(s,p,{reserved:[{minX:69,minY:85,maxX:80,maxY:100}]}).contacts.length,0);
});

test('reject stale, malformed or ambiguous evidence and refuse to expand the selected scope',()=>{
  const [s,p]=fixture();
  for(const options of [{reserved:[{}]},{gapMil:4},{radiusMil:0},{refs:['absent']}])
    assert.throws(()=>localExtensions(s,p,options));
  const other=s.components[1].pads[0];
  other.x=92;other.bbox.minX=88;other.bbox.maxX=96;
  assert.equal(localExtensions(s,p,{refs:['one']}).skipped[0].reason,'unselected-or-partial-contact');
  const together=localExtensions(s,p);
  assert.equal(together.contacts.length,2);
  assert.equal(together.regions.length,1);
  s.drc.findings.pop();
  assert.throws(()=>localExtensions(s,p),/Unconfirmed/);
  assert.throws(()=>localExtensions(s,{...p,planeTerminals:null}),/Missing bound/);
  assert.throws(()=>planeBatch('.', ['--pcb','a','--pcb','b'],'.'),/Invalid/);
  const plan={kind:'solidCopper',planeProject:'project',planeSourceHash:'stale'};
  assert.throws(()=>compilePcbLayout({plan,snapshot:{document:{uuid:'b',parentProjectUuid:'project'}},
    source:'{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"b"}|'}),/source changed/);
});

test('a second reference requires both refill proofs and its own bound return policy',async()=>{
  const {compilePlaneBatch}=await import('./pcb_plane_batch.mjs');
  const {verifyAppendPlane}=await import('./pcb_copper_compile.mjs');
  const {boardFromOutlineSource}=await import('./pcb_placement_qc.mjs');
  const outline=['R',0,300,500,300,0,50];
  const s={board:boardFromOutlineSource(outline),outlineCoverage:{complete:true},routeLines:[],fills:[],
    viaDrills:[80,160].map(x=>({x,y:140,net:'r',outer:18}))};
  const ref=(id,layerId,rect)=>({head:{type:'POUR',id},atom:{netName:'r',layerId,path:[rect],
    keepIsland:false,pourType:{pourType:'SOLID'}}});
  const cache=id=>({head:{type:'POURED',id:JSON.stringify(['POURED',id])},atom:{pourFill:[{fill:true,path:[[1,2,3,4,5,6]]}]}});
  const rows=[ref('q',16,['R',40,240,240,180,0,10]),ref('p',15,['R',14,286,472,272,0,36]),
    {head:{type:'POLY'},atom:{layerId:11,path:outline}},
    {head:{type:'LAYER'},atom:{layerId:16,layerType:'SIGNAL',use:true}},cache('p'),cache('q')];
  const plan={referencePlaneId:'p',planes:[['r',15]]};
  verifyAppendPlane(rows,s,plan);
  for(const missing of [4,5])assert.throws(()=>verifyAppendPlane(rows.filter((_,i)=>i!==missing),s,plan));
  const source=rows.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  assert.throws(()=>compilePlaneBatch({source,snapshot:s,policy:{}}),/referenceWindow policy/);
});
