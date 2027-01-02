import test from 'node:test';
import assert from 'node:assert/strict';
import {checkWindowLayer,referenceWindowIssues,referenceWindows,verifySecondWindow} from './pcb_reference_window.mjs';
const p={net:'r',layer:16,path:['R',30,280,240,240,0,10],nets:['s'],marginMil:25};
const row=(type,id,atom)=>({head:{type,id},atom});
const plane=(id,layer)=>row('POUR',id,{netName:'r',layerId:layer,pourType:{pourType:'SOLID'},path:[p.path],keepIsland:false});
const cache=id=>row('POURED',JSON.stringify(['POURED',id]),{pourFill:[{id:'b',fill:true,path:[[30,280,'L',40,280]]}]});
const primary=plane('a',15),added=plane('b',16);
const rows=[primary,cache('a'),added,cache('b'),row('LAYER','l',{use:true,layerId:16,layerType:'SIGNAL'})];
const sample=()=>({board:{bbox:{minX:0,minY:0,maxX:320,maxY:320}},fills:[],referenceWindows:referenceWindows(rows),
 viaDrills:[80,180].map(x=>({net:'r',x,y:130,outer:18})),
 routeLines:[{net:'s',id:'k',x:90,y:80,X:200,Y:80,width:5,layer:2}]});
test('an empty inner plane, clipped strip or unverified native cache cannot establish a return window',()=>{
 const s=sample();
 assert.deepEqual(referenceWindowIssues(s,p),[]);
 s.referenceWindows[1].filled=false;
 assert.equal(referenceWindowIssues(s,p)[0].id,'k');
 assert.deepEqual(referenceWindowIssues(s,p,true),[]);
 s.routeLines[0].Y=65;
 assert.equal(referenceWindowIssues(s,p,true)[0].gap,22.5);
 s.routeLines=[];
 assert.equal(referenceWindowIssues(s,p)[0].kind,'missing-reference-tracks');
});
test('a secondary plane must preserve existing rail separation and have distinct ground returns',()=>{
 const s=sample();
 verifySecondWindow(rows,s,primary);
 assert.throws(()=>verifySecondWindow([...rows,added],s,primary));
 s.fills=[{layerId:16,id:'fp',path:[['R',274,150,20,20,0,3]]}];
 assert.throws(()=>checkWindowLayer(s,p),/fp/);
 s.fills=[];s.viaDrills[1].x=80;
 assert.throws(()=>checkWindowLayer(s,p),/returns/);
});
