import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewNativePairSection} from './pcb_native_section.mjs';

function fixture(){
 const board={components:[],drc:{verified:true,findings:[]}},lines=[],legs=[];
 for(const [i,net] of ['positive','negative'].entries()){
  const y=i*25;
  const pads=[0,100].map(x=>({id:net+x,layer:1,net,x,y}));
  board.components.push({ref:'body'+i,id:'id'+i,footprint:{uuid:'foot'},pads});
  const ids=[];
  for(const x of [0,50]){
   const id=net+'Line'+x;
   ids.push(id);
   const a={layerId:1,netName:net,width:8,startX:x,endX:x+50,startY:y,endY:y};
   lines.push(JSON.stringify({type:'LINE',id})+'||'+JSON.stringify(a));
  }
  legs.push({net,ids,pads:pads.map(p=>p.id)});
 }
 return {job:{jobId:'job',state:'completed'},source:lines.join('|\n'),
  origin:board,target:structuredClone(board),legs,maxSkewMil:1};
}
test('a verified native section preserves original records and still requires board DRC',()=>{
 const f=fixture(),r=reviewNativePairSection(f);
 assert.equal(r.skewMil,0);
 assert.equal(r.records.length,4);
 assert.equal(r.requiresBoardDrc,true);
 assert.deepEqual(r.records.map(r=>r.head.id),f.legs.flatMap(l=>l.ids));
});
test('matching aggregate lengths cannot conceal disconnected tracks or pad drift',()=>{
 const f=fixture();
 f.source=f.source.replaceAll('"startX":50','"startX":51');
 assert.throws(()=>reviewNativePairSection(f),/Disconnected/);
 const g=fixture();g.target.components[0].pads[0].x=1;
 assert.throws(()=>reviewNativePairSection(g),/geometry drift/);
});
test('do not carry an implicated or wrong-net segment, or a running job',()=>{
 const f=fixture();
 f.job.state='running';
 assert.throws(()=>reviewNativePairSection(f),/completed/);
 f.job.state='completed';
 f.origin.drc.findings.push({errorType:'Clearance Error',objs:[f.legs[0].ids[0]]});
 assert.throws(()=>reviewNativePairSection(f),/implicated/);
 f.legs[0].ids[0]=f.legs[1].ids[0];
 assert.throws(()=>reviewNativePairSection(f),/Unexpected/);
});
