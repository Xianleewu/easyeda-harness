import test from 'node:test';
import assert from 'node:assert/strict';
import {arcGeometry,arcPieces,checkRoundedRoutes} from './pcb_arcs.mjs';
import {checkLengthGroups,routeLines} from './pcb_route_limits.mjs';
const arc={net:'x',layer:1,id:'a',width:6,x:0,y:0,X:40,Y:-40,angle:90,r:3};
test('two point copper arcs have signed curvature, bounded chord error and true length',()=>{
 const g=arcGeometry(arc);
 assert.ok(Math.abs(g.length-20*Math.PI)<1e-8&&Math.abs(g.cx-40)<1e-8);
 assert.ok(Math.abs(arcGeometry({...arc,angle:-90}).cy+40)<1e-8);
 for(const p of arcPieces(arc))assert.ok(Math.hypot((p.x+p.X)/2-g.cx,(p.y+p.Y)/2-g.cy)>=g.r-.12001);
 for(const angle of [0,-360,361,NaN])assert.throws(()=>arcGeometry({...arc,angle}));
 const lines=routeLines([{head:{type:'ARC',id:'a'},atom:{startX:0,startY:0,endX:40,endY:-40,angle:90,netName:'x',layerId:1,width:6}}]);
 assert.deepEqual(checkLengthGroups([...lines,{net:'y',id:'b',x:0,y:0,X:20*Math.PI,Y:0}],[{name:'g',nets:['x','y'],maxSpreadMil:.01}]),[]);
});
test('rounded corridor rejects reversed sweeps, discontinuities and tight bends',()=>{
 const start={...arc,id:'b',y:80,X:0,Y:0,angle:undefined},end={...arc,id:'c',x:40,y:-40,X:90,Y:-40,angle:undefined};
 const check=(a,r=20)=>checkRoundedRoutes([start,a,end],[{layer:1,nets:['x'],minY:-30,maxY:30,minRadiusMil:r}]);
 assert.deepEqual(check(arc),[]);
 assert.equal(check({...arc,angle:-90})[0].kind,'tangent-break');
 assert.equal(check(arc,42)[0].kind,'small-bend-radius');
});
import {measurePairClearances} from './pcb_arcs.mjs';
import {routeEdit} from './pcb_route_edit.mjs';
test('inter-pair edge clearance includes arc bulges, clips fanout and ignores partners',()=>{
 const rules=[{layer:1,pairs:[['a','b'],['c','d']],minY:-10,maxY:10,minGapMil:8}];
 const line=(net,x)=>({layer:1,net,id:net,x,y:-30,X:x,Y:30,width:4});
 const ls=[line('a',0),line('b',5),line('c',25),line('d',30),{...line('a',24),y:12}];
 assert.deepEqual(measurePairClearances(ls,rules).issues,[]);
 const bend={...line('c',25),y:-15,Y:15,angle:-180};
 const result=measurePairClearances([...ls,bend],rules);
 assert.equal(result.issues.length,1);
 assert.deepEqual(result.issues[0].nets,['b','c']);
 assert.ok(Math.abs(result.issues[0].gapMil-1)<.03);
 assert.equal(measurePairClearances(ls.slice(1),rules).issues[0].kind,'missing-pair-trace');
 assert.throws(()=>measurePairClearances(ls,[{...rules[0],pairs:[['a','b'],['b','d']]}]));
 const cross={...line('c',0),y:-2,X:10,Y:2};
 assert.equal(measurePairClearances([...ls,cross],rules).issues[0].gapMil,-4);
});
test('replace selected arcs only on the original unlocked routed layer',()=>{
 const records=[{head:{type:'POUR'},atom:{layerId:15}},...['a','b'].map(id=>({head:{id,type:'ARC'},atom:{netName:'n',layerId:1,width:5,startX:0,startY:0,endX:1,endY:1,angle:45}}))];
 const edit=(ids,layer=1)=>routeEdit({records,snapshot:{},plan:{replaceArcIds:ids,arcs:[['n',layer,5]],policy:{lengthGroups:[{}]}}});
 assert.deepEqual(edit(['a']).kept.map(r=>r.head.id),[undefined,'b']);
 for(const ids of [['a','a'],['c'],[]])assert.throws(()=>edit(ids),/replacement/);
 assert.throws(()=>edit(['a'],2),/replacement/);
 records[1].atom.locked=true;
 assert.throws(()=>edit(['a']),/replacement/);
});
