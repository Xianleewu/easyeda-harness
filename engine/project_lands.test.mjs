import test from 'node:test';
import assert from 'node:assert/strict';
import {projectLandSource,verifyPasteTrial,landKey} from './project_lands.mjs';
import {readRecords} from './source_transaction.mjs';
const spec={uuid:'f',name:'part',restorePaste:[]};
test('silk projection follows decimal paste rounding and preserves the mechanical boundary',()=>{
 const fill=(x,y)=>landKey('FILL','a',{layerId:7,path:[[x,y,'L',3,2,4,7,x,y]]},true);
 assert.deepEqual(fill(1.00205,-1.00205),fill(1.0021,-1.002));
 assert.notDeepEqual(fill(1.00205,-1.00205),fill(1.002,-1.0021));
 const mech=(path,layerId=48)=>landKey('POLY','i',{layerId,path},true);
 const p=[1,1,'L',2,1,2,3,1,1],q=[1,1,'L',2,3,2,1,1,1];
 assert.deepEqual(mech(p),mech(q));
 assert.notDeepEqual(mech(p,3),mech(q,3));
 assert.notDeepEqual(mech(p),mech([1,1,'L',2,4,2,1,1,1]));
});
test('library and editor agree on square corners and a single implicit contour',()=>{
 const pad={layerId:1,defaultPad:{padType:'RECT',width:21,height:11}};
 const corner=radius=>({...pad,defaultPad:{...pad.defaultPad,radius}});
 for(const project of [projectedSurfacePad,p=>landKey('PAD','p',p)]){
  assert.deepEqual(project(pad),project(corner(0)));
  assert.notDeepEqual(project(pad),project(corner(1)));
 }
 const p=[1,2,'L',4,2,4,9,1,2],key=path=>landKey('FILL','i',{path,layerId:7});
 assert.deepEqual(key(p),key([p]));
 assert.notDeepEqual(key(p),key([p,p]));
 assert.notDeepEqual(key(p),key([1,2,'L',4,2,4,8,1,2]));
});
function source(change={},extra=[]){
 const pad={padType:'NORMAL',layerId:1,defaultPad:{padType:'RECT',width:20,height:20},topPasteExpansion:-4000,bottomPasteExpansion:-4000};
 return [['DOCHEAD',{uuid:'f',docType:'FOOTPRINT'}],['META',{title:'part'}],['POLY',{layerId:3}],
 ...['1','2'].map(num=>['PAD',{...pad,num,...change}]),...extra].map(([type,a],i)=>JSON.stringify({type,id:'x'+i})+'||'+JSON.stringify(a)+'|').join('\n');
}
test('paste recovery keeps pad identities, silk and all other properties',()=>{
 const rows=readRecords(source());
 for(const r of rows)if(r.head.type==='PAD')Object.assign(r.atom,{topPasteExpansion:0,bottomPasteExpansion:0});
 assert.deepEqual(readRecords(projectLandSource(source(),spec)).map(r=>[r.head,r.atom]),rows.map(r=>[r.head,r.atom]));
 for(const layerId of [7,8])assert.throws(()=>projectLandSource(source({},[['FILL',{layerId}]]),spec),/Custom paste/);
 for(const c of [{hole:{}},{locked:true},{topPasteExpansion:0},{bottomPasteExpansion:null},{layerId:2}])
  assert.throws(()=>projectLandSource(source(c),spec));
});
test('trial evidence binds both windows and fitted status to netlist',()=>{
 const props={Designator:'C1',FootprintName:'part','Convert to PCB':'yes','Add into BOM':'yes'};
 const members=[{props,pinInfoMap:{1:{net:'a'},2:{net:'b'}}}];
 const proof=['a','b'].map((net,i)=>({net,ref:'C1',pad:String(i+1),before:0,after:1,side:2,rect:[0,0,1,1]}));
 verifyPasteTrial(members,'part',proof);
 assert.throws(()=>verifyPasteTrial(members,'part',[proof[0],proof[0]]),/C1.1/);
 props.DNP='yes';
 assert.throws(()=>verifyPasteTrial(members,'part',proof),/assembly/);
});
import {projectedSurfacePad} from './project_lands.mjs';
test('surface normalization keeps real offsets, paste values and centers',()=>{
 const pad={layerId:1,hole:null,padOffsetX:-0.001,centerX:1,bottomPasteExpansion:-4000};
 const projected=projectedSurfacePad(pad);
 assert.deepEqual(projected,{...pad,padOffsetX:0});
 for(const delta of [{hole:{width:1}},{padOffsetX:-0.01}])
  assert.deepEqual(projectedSurfacePad({...pad,...delta}),{...pad,...delta});
});
