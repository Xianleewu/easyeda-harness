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
test('inner rail replacement requires the matching active signal layer and respects plane cutouts',()=>{
 const inner={...patch,layer:16},f=row('FILL','inner',fillAtom(inner));
 const old=row('DOCHEAD','b',{docType:'PCB'});
 assert.ok(compareSolids(old,old+'|\n'+f,{remove:[],regions:[inner]},['inner'],canonicalPcbSource));
 assert.throws(()=>compareSolids(old,old+'|\n'+fill,{remove:[],regions:[inner]},['f'],canonicalPcbSource));
 const plan={planeCorner:{side:'SE',cutX:105,cutY:80}};
 const s={board:{bbox:{minX:0,minY:0,maxX:200,maxY:200}},components:[{ref:'X',pads:[box('rail',50,50),box('return',145,145)]}]};
 const pour=row('POUR','p',{layerId:15,netName:'return',path:[[14,186,'L',186,186,186,80,105,80,105,14,14,14,14,186]]});
 const check=(props,extra=[])=>validateCopper(s,[f,pour,row('LAYER','l',{layerId:16,layerType:'SIGNAL',use:true,...props}),...extra].join('|\n'),plan);
 for(const a of [{layerId:15},{layerType:'PLANE'},{use:false},{locked:true}])
  assert.throws(()=>check(a),/enabled signal/);
 assert.throws(()=>check({},[row('POUR','overlap',{layerId:16})]),/enabled signal/);
 const hits=check({});
 assert.ok(hits.some(t=>t.kind==='inner-solid-in-excluded-corner'&&t.id==='inner'));
 assert.ok(hits.some(t=>t.kind==='open-copper'));
});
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
import {checkOpenReduction} from './pcb_solid_transaction.mjs';
import {checkPendingTerminals} from './pcb_copper_group.mjs';
test('partial power island names the affected region and identifies an external pad on its net',()=>{
 const pads=[box('rail',50,50),box('rail',110,70),{...box('rail',170,70),number:'3'}];
 const s={board:{bbox:{minX:0,minY:0,maxX:200,maxY:200}},components:[{ref:'X',pads}]};
 const diagnostics=[];
 assert.deepEqual(validateCopper(s,fill,{kind:'solidCopper',incremental:true},null,true,diagnostics),[]);
 assert.equal(diagnostics[0].id,'f');
 assert.equal(diagnostics[0].joinedPads,2);
 assert.equal(diagnostics[0].firstOutside.id,'X.3');
 assert.deepEqual(diagnostics[0].firstOutside.box,pads[2].bbox);
 pads[2].net='other';diagnostics.length=0;
 validateCopper(s,fill,{kind:'solidCopper',incremental:true},null,true,diagnostics);
 assert.deepEqual(diagnostics,[]);
});
test('placement-stage power regions bridge two terminals, with no isolated islands or new native defects',()=>{
 const s={board:{bbox:{minX:0,minY:0,maxX:200,maxY:200}},components:[{ref:'X',pads:[box('rail',50,50),box('rail',110,70)]}]};
 const plan={kind:'solidCopper',incremental:true};
 assert.deepEqual(validateCopper(s,fill,plan,null,true),[]);
 s.components[0].pads.pop();
 assert.equal(validateCopper(s,fill,plan,null,true)[0].kind,'unbridged-power-region');
 assert.throws(()=>validateCopper(s,fill,plan),/reference plane/);
 const open=obj1=>({obj1,errorType:'No Connection',ruleName:'Common',obj1Type:'SMD Pad'});
 const initial=[open('a'),open('b')];
 assert.throws(()=>checkOpenReduction(initial,initial));
 assert.throws(()=>checkOpenReduction(initial,[open('c')]));
 assert.throws(()=>checkOpenReduction(initial,[{...open('a'),errorType:'Clearance'}]));
 checkOpenReduction(initial,[open('b')]);
 checkPendingTerminals([open('b')],[open('b')]);
 assert.throws(()=>checkPendingTerminals([open('b')],[open('a')]));
});

import {preservedSolidIssues} from './pcb_layout_compile.mjs';
test('placement over an existing solid never detaches a terminal or covers an unrelated pad',()=>{
 const pads=[box('rail',50,50),box('rail',110,70),box('return',24,106)].map((p,i)=>({...p,id:String(i),number:String(i)}));
 const s={board:{bbox:{minX:0,minY:0,maxX:200,maxY:200}},components:[{ref:'X',pads}],fills:[{...atom,id:'f'}]};
 const a=structuredClone(s);
 assert.deepEqual(preservedSolidIssues(s,a,fill),[]);
 a.components[0].pads[2].bbox=box('return',50,50).bbox;
 assert.ok(preservedSolidIssues(s,a,fill).some(d=>d.kind==='copper-clearance'));
 a.components[0].pads[0].bbox=box('rail',160,50).bbox;
 assert.ok(preservedSolidIssues(s,a,fill).some(d=>d.kind==='displaced-copper-anchor'&&d.pad==='0'));
});
test('stitch barrels must be supported by both faces, never substitute for a terminal or drill a land',()=>{
 const pads=[box('rail',50,50),{...box('rail',110,70),layer:2}];
 const snap={board:{bbox:{minX:0,minY:0,maxX:200,maxY:200}},components:[{ref:'X',pads}]};
 const rule=row('RULE','["RULE","RADIUS","viaSize"]',{ruleState:'DEFAULT',ruleContext:{minInner:5,maxInner:9,minRadius:10,maxRadius:15}});
 const check=(xs,bottom=true)=>{
  const stitches=xs.map(x=>['rail',x,70,22,12]);
  const via=xs.map((centerX,i)=>row('VIA','v'+i,{netName:'rail',centerX,centerY:70,viaDiameter:22,holeDiameter:12}));
  const src=[fill,rule,...(bottom?[row('FILL','b',{...atom,layerId:2})]:[]),...via].join('|\n');
  return validateCopper(snap,src,{kind:'solidCopper',incremental:true,stitches},null,true).map(d=>d.kind);
 };
 assert.deepEqual(check([78]),[]);
 assert.ok(check([78],false).includes('unsupported-stitch'));
 assert.ok(check([110]).includes('stitch-on-pad'));
 assert.ok(check([72,74]).includes('stitch-clearance'));
 pads.pop();
 assert.ok(check([78]).includes('unbridged-power-region'));
 const f={errorType:'No Connection',ruleName:'Common',obj1Type:'Fill Region',obj1:'f'};
 assert.throws(()=>checkOpenReduction([f],[],['other']));
 checkOpenReduction([f],[],['f']);
 assert.throws(()=>checkOpenReduction([f,{...f,obj1:'g'}],[f],['f','g']));
});
import {verifySolidResidue,verifyPcbReadback} from './pcb_layout_transaction.mjs';
test('recovery binds added copper and stitches, refusing foreign geometry or a changed baseline',()=>{
 const old=row('DOCHEAD','b',{docType:'PCB',uuid:'board'});
 const via={netName:'rail',centerX:50,centerY:80,viaType:'NORMAL',viaDiameter:18,holeDiameter:8,locked:false,groupId:0};
 const plan={kind:'solidCopper',incremental:true,regions:[patch],remove:[],planePadIds:['p','q'],stitches:[['rail',50,80,18,8]]};
 const live=[old,fill,row('VIA','v',via)].join('|\n');
 const check=s=>verifySolidResidue(old,s,plan,verifyPcbReadback(old,s));
 check(live);
 assert.throws(()=>check(live+'|\n'+row('VIA','other',via)));
 assert.throws(()=>check(live.replace('"centerX":50','"centerX":51')));
 assert.throws(()=>check(live.replace('"locked":false','"locked":true')));
 assert.throws(()=>verifySolidResidue(old,live,plan,verifyPcbReadback(old,old)));
});
import {verifyRebuiltPlane} from './pcb_layout_transaction.mjs';
test('rebuilt reference plane may only regenerate fill child IDs',()=>{
 const make=(id,x=2)=>row('POURED','p',{pourFill:[{id,fill:true,path:[[x,3,'L',5,7]]}]});
 verifyRebuiltPlane(make('a'),make('b'));
 assert.throws(()=>verifyRebuiltPlane(make('a'),make('b',2.001)));
 assert.throws(()=>verifyRebuiltPlane(make('a'),make('b').replace('"p"','"q"')));
});
