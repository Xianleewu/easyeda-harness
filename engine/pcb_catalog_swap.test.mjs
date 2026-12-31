import test from 'node:test';
import assert from 'node:assert/strict';
import {bindNativeRows,projectSwap} from './pcb_catalog_swap.mjs';
function example(){
 const edit={moved:[],next:{components:[{ref:'X',id:'a',footprint:{uuid:'f'},pads:[{number:'2',net:'b'},{number:'1',net:'a'}]}],
  designators:[{parent:'a',visible:true,bbox:{minX:1,maxX:10,minY:1,maxY:10}}]},
  kept:[{head:{type:'COMPONENT',id:'a'},atom:{attrs:{'Unique ID':'u'}}}]};
 const parts=[['DOCHEAD',{docType:'FOOTPRINT',uuid:'g'}],...['1','2'].map((num,i)=>['PAD',{num,layerId:1,centerX:i?10:-10,centerY:2,padAngle:0,defaultPad:{padType:'RECT',width:5,height:5}}])];
 const source=parts.map(([type,a],i)=>JSON.stringify({type,id:String(i)})+'||'+JSON.stringify(a)).join('|\n');
 const spec={x:50,y:80,layer:2,rotation:0,label:{x:0,y:5},ref:'X',from:'f',device:{libraryUuid:'l',uuid:'b',name:'b',supplierId:'s'},footprint:{name:'g',uuid:'g'},body:[-16,-12,16,12],source};
 return {spec,edit};
}
test('opposite face substitutions mirror the pad coordinates and retain named nets regardless of row order',()=>{
 const {spec,edit}=example();
 assert.deepEqual(projectSwap(edit,spec).pads.map(p=>[p.number,p.net,p.x,p.y,p.layer]),[['1','a',60,82,2],['2','b',40,82,2]]);
});
test('ambiguous, mismatched, and omitted pins fail before placement',()=>{
 for(const nums of [['1','1'],['1','3'],['1','2','3']]){
  const {spec,edit}=example();
  edit.next.components[0].pads=nums.map(number=>({number}));
  assert.throws(()=>projectSwap(edit,spec),/pad/i);
 }
});
test('stale native identity cannot enter the copper comparison',()=>{
 const {spec,edit}=example(),s=projectSwap(edit,spec);
 assert.throws(()=>bindNativeRows([],spec.source,s,{id:s.old},{}),/identity/);
});
import {projectNetlistRepair} from './pcb_catalog_swap.mjs';
test('predict import repair from all actual nets and retain the native finding until live DRC',()=>{
 const before={document:{parentProjectUuid:'p'},components:[{ref:'X',footprint:{uuid:'old'}}],drc:{verified:true,findings:[{errorType:'Netlist Error',ruleName:'Import Changes'}]}};
 const next={...before,components:[{ref:'X',footprint:{uuid:'f'},pads:[{number:'1',net:'a'}]}]};
 const swap={ref:'X',uid:'a',device:{uuid:'d',supplierId:'s'}};
 const list={projectId:'p',components:{a:{props:{Designator:'X',Device:'d',Footprint:'f','Unique ID':'a','Supplier Part':'s'},pinInfoMap:{1:{net:'a'}}}}};
 const check=()=>projectNetlistRepair(before,next,swap,list);
 assert.equal(check().drc.findings.length,0);assert.equal(before.drc.findings.length,1);
 next.components[0].pads[0].net='';assert.throws(check,/Pad mismatch X.1/);
 before.drc.findings.push({errorType:'Connection Error'});assert.throws(check,/Expected one/);
});
test('top side half turn preserves the pin map and inverts both axes',()=>{
 const {spec,edit}=example();
 Object.assign(spec,{layer:1,rotation:180});
 assert.deepEqual(projectSwap(edit,spec).pads.map(p=>[p.number,p.net,p.x,p.y,p.layer]),[['1','a',60,78,1],['2','b',40,78,1]]);
});
