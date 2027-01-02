import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkRouteLimits,checkSignalKeepouts,reviewRouteReservations} from './pcb_route_limits.mjs';
test('offline reservation review locates crossings and close edges without modifying either path',()=>{
 const a={id:'a',layer:1,net:'first',width:6,x:0,y:0,X:30,Y:0};
 const b={id:'b',layer:1,net:'next',width:4,x:7,y:-20,X:7,Y:20};
 const other={...b,id:'second-side',layer:2};
 const lines=[a],reserved=[b,other],before=structuredClone([lines,reserved]);
 const {issues,nearest}=reviewRouteReservations(lines,reserved,4);
 assert.deepEqual(issues,[{kind:'reserved-track-clearance',reserved:'b',net:'next',layer:1,track:'a',otherNet:'first',x:7,y:0,gapMil:-5,minimumMil:4}]);
 assert.equal(nearest[1].track,null);
 assert.deepEqual([lines,reserved],before);
 const gap=y=>reviewRouteReservations(lines,[{...b,y,Y:y,X:15}],4);
 assert.equal(gap(8).issues[0].gapMil,3);assert.equal(gap(9).issues.length,0);
 assert.equal(reviewRouteReservations(lines,[{...b,net:a.net}],4).issues.length,0);
 for(const bad of [[],[b,b],[{...b,width:NaN}],[{...b,angle:90}],[{...b,layer:0}],[{...b,Y:b.y}]])
  assert.throws(()=>reviewRouteReservations(lines,bad,4));
});
test('route budgets count bends and lengths, ignoring reversed straight splits',()=>{
 const line=(id,x,y,X,Y)=>({id,net:'bus',layer:2,x,y,X,Y});
 const a=line('a',0,0,40,0),b=line('b',80,0,40,0),c=line('c',80,0,90,10);
 const limits=[{layer:2,net:'bus',maxBends:0,maxLengthMm:2.1}];
 assert.deepEqual(checkRouteLimits([a,b],limits),[]);
 const [issue]=checkRouteLimits([a,b,c],limits);
 assert.deepEqual(issue.corners,[{x:80,y:0,segments:['b','c']}]);
 assert.equal(issue.bends,1);
 assert.ok(issue.lengthMm>2.1);
 assert.equal(checkRouteLimits([],limits)[0].kind,'missing-route');
});
import {routeDelta,routeEdit} from './pcb_route_edit.mjs';
import {joinTrackExtensions} from './pcb_route_edit.mjs';
test('saved line extension explicitly replaces the touched span without coalescing unrelated splits',()=>{
 const part=(x,X,y=0)=>['n',1,6,x,y,X,y];
 const end=part(20,30);
 const old=[part(0,10),part(10,20),part(10,20,1),part(20,30,1)];
 assert.deepEqual(joinTrackExtensions([...old,end],[end]),[old[0],part(10,30),old[2],old[3]]);
 assert.deepEqual(joinTrackExtensions([...old,end],[end],(net,layer,[x])=>net==='n'&&layer===1&&x===20),[...old,end]);
 const tee=['n',1,6,20,0,20,10];
 assert.equal(joinTrackExtensions([...old,end,tee],[end]).length,6);
});
test('route edits preserve matched lines, reject locked copper and refuse duplicate geometry',()=>{
 const line={head:{type:'LINE',id:'a'},atom:{netName:'a',layerId:1,width:10,startX:0,startY:0,endX:30,endY:0}};
 const src=JSON.stringify(line.head)+'||'+JSON.stringify(line.atom);
 const plan={policy:{routeLimits:[{}]},lines:[['a',1,10,0,0,30,0]],vias:[]};
 assert.deepEqual(routeDelta(src,plan).remove.LINE,[]);
 const changed={...plan,lines:[['a',1,10,0,0,40,0]]};
 assert.deepEqual(routeDelta(src,changed),{remove:{LINE:['a'],VIA:[]},insert:{LINE:changed.lines,VIA:[]}});
 line.atom.locked=true;
 assert.throws(()=>routeEdit({records:[line],plan,snapshot:{}}),/unlocked/);
 plan.lines.push(plan.lines[0]);
 assert.throws(()=>routeDelta(src,plan),/Duplicate/);
});
import {restoreCopper} from './pcb_restore_copper.mjs';
test('failed group restoration cannot overwrite a concurrent track-width change',()=>{
 const rows=[{head:{type:'DOCHEAD'},atom:{uuid:'page',docType:'PCB'}},{head:{type:'LINE',id:'x'},atom:{netName:'n',layerId:1,width:9,startX:1,startY:2,endX:5,endY:2}}];
 const target=rows.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
 const snapshot={document:{uuid:'page'},drc:{verified:true,findings:[]},routeLines:[{id:'x',net:'n',width:9,layer:1,x:1,y:2,X:5,Y:2}],viaDrills:[]};
 const plan={target,evidence:snapshot,delta:[],policy:{stage:'routed'}};
 rows[1].atom.width=10;
 assert.throws(()=>restoreCopper({records:rows,snapshot,plan}),/Unexpected rollback/);
});
import {projectedEditorOrder} from './pcb_route_edit.mjs';
test('native draw order can recover only for previously indexed translated attributes',()=>{
 const old='{"type":"ATTR","id":"a"}||{"parentId":"p","key":"Designator","zIndex":12,"x":10}';
 const sent=old.replace(':12',':-1').replace(':10',':11');
 assert.equal(projectedEditorOrder(old,sent,[{id:'p'}]),old.replace(':10',':11'));
 assert.equal(projectedEditorOrder(old,sent,[{id:'other'}]),sent);
});
import {projectReconnected} from './pcb_route_edit.mjs';
test('only verified line additions can project resolved opens on their exact networks',()=>{
 const drc={verified:true,findings:[{net:'a',errorType:'Connection Error'},{net:'b',errorType:'Connection Error'},{net:'a',errorType:'Clearance Error'}]};
 const d={remove:{LINE:[],VIA:[]},insert:{LINE:[['a']],VIA:[]},moved:[]};
 assert.deepEqual(projectReconnected({drc},d,[]).drc.findings,drc.findings.slice(1));
 assert.equal(projectReconnected({drc},d,[{kind:'open-copper'}]).drc,drc);
 d.remove.LINE.push('x');
 assert.equal(projectReconnected({drc},d,[]).drc,drc);
});
test('monotone escapes reject a reversal across a flat stretch even within budget',()=>{
 const limits=[{net:'a',layer:1,maxBends:4,maxLengthMm:2,monotone:true}];
 const line=(id,x,y,X,Y)=>({id,net:'a',layer:1,x,y,X,Y});
 const path=[line('a',0,0,5,5),line('b',10,5,5,5)];
 assert.deepEqual(checkRouteLimits([...path,line('c',15,10,10,5)],limits),[]);
 const [issue]=checkRouteLimits([...path,line('c',15,0,10,5)],limits);
 assert.equal(issue.axis,'y');
 assert.deepEqual(issue.tracks.map(t=>t.id),['a','b','c']);
 assert.equal(issue.excessMm,.127);
});
test('routed quarter turns project pad coordinates and keep horizontal text',()=>{
 const make=(type,id,atom)=>({head:{type,id},atom});
 const records=[make('COMPONENT','p',{x:0,y:0,angle:0}),make('ATTR','l',{parentId:'p',key:'Designator',x:5,y:5,angle:0}),make('POUR','g',{layerId:15})];
 const bbox={minX:1,minY:2,maxX:3,maxY:6};
 const snapshot={components:[{id:'p',ref:'a',x:0,y:0,rotation:0,bbox,pads:[{x:2,y:4,bbox}]}],designators:[{id:'l',parent:'p',visible:true,x:5,y:5,bbox}]};
 const run=rotation=>routeEdit({records:structuredClone(records),plan:{placements:[{ref:'a',x:20,y:10,rotation}],policy:{routeLimits:[{}]}},snapshot});
 const {next,moved}=run(90);
 assert.deepEqual(next.components[0].pads[0],{x:16,y:12,bbox:{minX:14,minY:11,maxX:18,maxY:13}});
 assert.equal(moved[0].angle,0);
 assert.equal(moved[0].rotation,90);
 assert.throws(()=>run(60),/rotation/);
});
import {removedResidue} from './pcb_copper_group.mjs';
test('detect editor-merged tracks only inside removed spans',()=>{
 const line=(id,startX,endX)=>JSON.stringify({type:'LINE',id})+'||'+JSON.stringify({startX,endX,startY:0,endY:0,netName:'a',layerId:1,width:1});
 const keep=JSON.stringify({type:'DOCHEAD'})+'||{}|\n'+line('keep',20,30),old=[line('a',1,5),line('b',5,10),keep].join('|\n');
 const remove={LINE:['a','b'],VIA:[]};
 assert.deepEqual(removedResidue(old,keep+'|\n'+line('c',1,10),remove),['c']);
 assert.throws(()=>removedResidue(old,keep+'|\n'+line('c',1,11),remove));
 assert.deepEqual(removedResidue(old,keep,remove),[]);
});

test('body keepouts check full segments and trace widths on selected layers',()=>{
 const bbox={minX:1,maxX:3,minY:1,maxY:3};
 const components=[{ref:'a',bbox}],rules=[{ref:'a',layers:[2],nets:['n']}];
 const line={id:'s',net:'n',width:1,layer:2,x:0,y:0,X:4,Y:4};
 const run=(...lines)=>checkSignalKeepouts({components,routeLines:lines},rules);
 assert.deepEqual(run(line),[{kind:'signal-under-body',ref:'a',net:'n',layer:2,bbox,track:line}]);
 assert.equal(run({...line,y:.6,Y:.6}).length,1);
 assert.deepEqual(run({...line,layer:1},{...line,y:.4,Y:.4},{...line,x:4,Y:0}),[]);
 assert.equal(run()[0].kind,'missing-signal');
 assert.equal(run({...line,width:null})[0].kind,'unknown-track');
 assert.equal(checkSignalKeepouts({},rules)[0].kind,'unknown-body');
});
import {checkLengthGroups} from './pcb_route_limits.mjs';
test('length group measures both legs of each lane across layers and rejects missing members',()=>{
 const lines=[{net:'one',x:0,y:0,X:3,Y:4,layer:1},{net:'one',x:3,y:4,X:8,Y:4,layer:2},{net:'two',x:0,y:0,X:10,Y:0,layer:1}];
 const check=()=>checkLengthGroups(lines,[{name:'bus',nets:['one','two'],maxSpreadMil:.5}]);
 assert.deepEqual(check(),[]);
 lines[2].X=11;assert.equal(check()[0].spread,1);
 lines.pop();assert.equal(check()[0].kind,'missing-group-track');
});
import {coalesceTracks} from './pcb_route_edit.mjs';
test('straight spans merge in both directions without hiding a tee or overlap',()=>{
 const span=(x,X,l=1)=>['N',l,6,x,0,X,0];
 const straight=[span(5,9),span(1,5),span(14,9)];
 assert.deepEqual(coalesceTracks(straight),[span(1,14)]);
 assert.deepEqual(coalesceTracks(straight,new Set()),straight);
 assert.equal(coalesceTracks([...straight,['N',1,6,5,0,5,3]]).length,3);
 assert.equal(coalesceTracks([span(0,1),span(1,0)]).length,2);
 assert.equal(coalesceTracks([span(0,1),span(1,2,2)]).length,2);
});

import {checkReferenceCrossings} from './pcb_route_limits.mjs';
test('check projected tracks even across different nets and layers without a DRC short',()=>{
 const rule={layer:2,referenceLayer:16,referenceNet:'return',nets:['a']};
 const a={id:'s',layer:2,net:'a',x:2,y:8,X:8,Y:2,width:1};
 const b={id:'t',layer:16,net:'b',x:1,y:5,X:9,Y:5,width:1};
 const run=t=>checkReferenceCrossings([a,{...b,...t}],[rule]);
 assert.deepEqual(run({})[0],{kind:'reference-track-crossing',net:'a',layer:2,referenceLayer:16,
  referenceNet:'return',obstruction:'b',x:5,y:5,tracks:['s','t'],distanceMil:0});
 assert.deepEqual(run({net:'return'}),[]);
 assert.deepEqual(run({layer:15}),[]);
 assert.equal(run({x:8,y:3,X:2,Y:9}).length,1);
 assert.deepEqual(run({x:8,y:4,X:2,Y:10}),[]);
 assert.equal(run({width:undefined})[0].kind,'invalid-projected-track');
 assert.equal(checkReferenceCrossings([],[rule])[0].kind,'missing-route');
 assert.throws(()=>checkReferenceCrossings([],[{...rule,layer:16}]),/Invalid reference/);
});
import {checkWidthClasses} from './pcb_route_limits.mjs';
test('width schedule accepts conversion rounding, pinpoints even small stray changes',()=>{
 const a={id:'a',net:'feed',layer:1,x:2,y:8,X:8,Y:2,width:12.5984};
 const rules=[{net:'feed',widthsMm:[.32,.5]}];
 const run=width=>checkWidthClasses([{...a,width}],rules);
 assert.deepEqual(run(a.width),[]);
 assert.deepEqual(run(.5/.0254),[]);
 assert.equal(run(.31/.0254)[0].track.id,'a');
 assert.equal(run(null)[0].kind,'unlisted-width');
 assert.equal(checkWidthClasses([],rules)[0].kind,'missing-route');
 assert.throws(()=>checkWidthClasses([],[{net:'feed',widthsMm:[]}]),/Invalid trace/);
});
test('length paths sum both sides of series parts and identify each missing section',()=>{
 const lines=[2,5,4,3].map((X,i)=>({net:'n'+i,id:'t'+i,x:0,y:0,X,Y:0,layer:1}));
 const paths=[['n0','n1'],['n2','n3']];
 const check=(changes={})=>checkLengthGroups(lines,[{name:'paired',paths,maxSpreadMil:.1,...changes}]);
 assert.deepEqual(check(),[]);
 lines[3].X++;
 const [gap]=check();
 assert.equal(gap.spread,1);
 assert.deepEqual(gap.long.tracks,['t2','t3']);
 assert.equal(gap.long.sections[1].mil,4);
 lines.pop();
 assert.deepEqual(check(),[{kind:'missing-group-track',name:'paired',net:'n3'}]);
 for(const changes of [{nets:['a','b']},{paths:[[],['b']]},{paths:[['a'],['a','c']]},{paths:[['a'],[null]]}])
  assert.throws(()=>check(changes),/Invalid length group/);
});
test('native dangling track is resolved only at the exact added endpoint',()=>{
 const finding={errorType:'No Connection',obj1Type:'Track',obj1:'a'};
 const s={drc:{verified:true,findings:[finding]},routeLines:[{net:'n',layer:1,width:5,id:'a',x:0,y:0,X:2,Y:2}]};
 const check=x=>projectReconnected(s,{remove:{LINE:[],VIA:[]},moved:[],insert:{LINE:[['n',1,5,x,2,2,6]],VIA:[]}},[]).drc.findings;
 assert.deepEqual(check(2),[]);assert.deepEqual(check(3),[finding]);
});

import {measureLocalRoutes} from './pcb_route_limits.mjs';
import {viaDrills} from './pcb_placement_qc.mjs';
test('a local spine includes reversed splits, opposite-face branches and all net vias',()=>{
 const limits=[{net:'a',layer:1,maxLengthMm:1.1}];
 const track={id:'s',net:'a',layer:1,x:0,y:0,X:40,Y:0};
 const via=(id,netName)=>({head:{type:'VIA',id},atom:{netName,centerX:40,centerY:0,holeDiameter:12}});
 const base={routeLines:[track],viaDrills:viaDrills([via('other','b')]),fills:[]};
 const check=props=>measureLocalRoutes({...base,...props},limits);
 assert.deepEqual(check({}).issues,[]);
 const branch={...track,id:'r',layer:2,x:60,X:40};
 const result=check({routeLines:[track,branch],viaDrills:viaDrills([via('v','a')])});
 assert.equal(result.measurements[0].lengthMm,1.524);
 assert.deepEqual(result.issues[0].offLayer,[branch]);
 assert.equal(result.issues[0].vias[0].id,'v');
 assert.equal(check({viaDrills:viaDrills([via('v','a')])}).issues.length,1);
 assert.equal(check({routeLines:[track,{...branch,layer:1}]}).issues.length,1);
 assert.equal(check({fills:[{id:'f',netName:'a'}]}).issues[0].solids[0].id,'f');
 assert.equal(check({routeLines:[]}).issues[0].kind,'missing-local-route');
 assert.equal(check({viaDrills:viaDrills([via('v')])}).issues[0].kind,'unknown-via-net');
 assert.throws(()=>check({viaDrills:undefined}),/evidence/);
 assert.throws(()=>measureLocalRoutes(base,limits.concat(limits)),/duplicate/);
});
