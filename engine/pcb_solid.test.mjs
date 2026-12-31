import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCopper} from './pcb_copper_compile.mjs';
import {checkSolidCopper,fillAtom,fillGeometry} from './pcb_solid.mjs';
import {compareSolids} from './pcb_solid_transaction.mjs';
import {canonicalPcbSource} from './pcb_layout_compile.mjs';
const patch={layer:1,x:30,y:100,width:100,height:60,radius:15,net:'rail'};
const atom=fillAtom(patch);
const row=(type,id,a)=>JSON.stringify({type,id})+'||'+JSON.stringify(a);
const fill=row('FILL','f',atom);
const box=(net,x,y)=>({net,layer:1,bbox:{minX:x-3,maxX:x+3,minY:y-3,maxY:y+3}});
test('solid copper links same net terminals, checks the true corner and detects an alien pad or track',()=>{
 const pads=[box('rail',50,50),box('rail',110,70),box('return',24,106)];
 const snapshot={board:{bbox:{minX:0,minY:0,maxX:200,maxY:200}},components:[{ref:'X',pads}]};
 const base=row('POUR','p',{layerId:15,netName:'return'});
 const verify=(extra='')=>validateCopper(snapshot,base+'|\n'+fill+extra,{});
 assert.deepEqual(verify(),[]);
 assert.ok(validateCopper(snapshot,base,{}).some(d=>d.kind==='open-copper'));
 pads[2]=box('return',50,50);
 assert.ok(verify().some(d=>d.kind==='copper-clearance'));
 pads[2]=box('return',24,106);
 const line=row('LINE','t',{netName:'return',layerId:1,startX:24,startY:106,endX:140,endY:47,width:6});
 assert.ok(verify('|\n'+line).some(d=>d.kind==='copper-clearance'));
});
test('solid copper policy checks net, layer, corner radius and redundant tracks',()=>{
 const verify=(fills,routeLines=[])=>checkSolidCopper({fills,routeLines},[patch]);
 assert.deepEqual(verify([atom]),[]);
 for(const f of [{...atom,layerId:2},{...atom,netName:'wrong'},fillAtom({...patch,radius:10})])
  assert.equal(verify([f])[0].kind,'missing-solid-copper');
 assert.equal(verify([atom],[{net:'rail',id:'x',layer:1,x:50,y:60,X:100,Y:60}])[0].id,'x');
 assert.throws(()=>fillGeometry({...atom,fillStyle:'MESH'}));
 assert.throws(()=>fillAtom({...patch,radius:60}));
});
test('only the scheduled solids and line removals are permitted in an online power group',()=>{
 const old=row('DOCHEAD','p',{docType:'PCB'}),before=old+'|\n'+row('LINE','l',{});
 const verify=actual=>compareSolids(before,actual,{remove:['l'],regions:[patch]},['f'],canonicalPcbSource);
 assert.ok(verify(old+'|\n'+fill));
 assert.throws(()=>verify(before+'|\n'+fill));
 assert.throws(()=>verify(old+'|\n'+fill.replace('rail','return')));
});
test('the single empty reference slot round-trips for nonbridging solid copper only',()=>{
 const rec=(refs,props={})=>canonicalPcbSource(row('FILL','a',{...atom,isBridgingCopper:false,networkList:[],preNet:'',refs,...props}));
 assert.equal(rec(null),rec([null]));
 for(const props of [{isBridgingCopper:true},{networkList:['other']},{preNet:'other'},{fillStyle:'MESH'}])
  assert.notEqual(rec(null,props),rec([null],props));
 assert.notEqual(rec(null),rec(['reference']));
 assert.notEqual(rec(null),rec([null],{netName:'other'}));
});
