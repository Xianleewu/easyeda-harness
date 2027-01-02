import test from 'node:test';
import assert from 'node:assert/strict';
import {predictSourceCandidate} from './source_candidate_twin.mjs';

const L=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom);
const source=(x=10)=>[
  L('COMPONENT','p',{partId:'generic.1',x,y:-10,rotation:0,isMirror:false}),
  L('ATTR','d',{parentId:'p',key:'Designator',value:'P1',x:0,y:0,valueVisible:true}),
  L('ATTR','v',{parentId:'p',key:'Name',value:'part',x:0,y:-10,valueVisible:true}),
  L('WIRE','w',{}),L('LINE','l',{lineGroup:'w',startX:x,startY:-10,endX:x+20,endY:-10}),
].join('|\n');
const geometry={components:[{id:'p',designator:'P1',x:10,y:10,rotation:0,mirror:false,bbox:{minX:5,minY:5,maxX:15,maxY:15},
  pins:[{num:'1',x:10,y:10,noConnected:false}],attrs:[{key:'Designator',value:'P1',valueVisible:true,x:0,y:0,bbox:{minX:0,minY:0,maxX:8,maxY:8}}]}],netflags:[],
  wires:[{id:'w#0',net:'N',line:[10,10,30,10]}],texts:[],rectangles:[],sheetEvidence:{id:'s'}};

test('source candidate twin replays component and wire coordinates from compiled source',()=>{
  const out=predictSourceCandidate(source(20),{baselineSource:source(10),baselineGeometry:geometry,baselineNets:{P1:{'1':'N'}},componentTypes:{p:'part'}});
  assert.equal(out.model.components[0].x,20);
  assert.deepEqual(out.model.wires[0].line,[20,10,40,10]);
  assert.equal(out.nets.P1['1'],'N');
  assert.equal(out.evidence.sourceDerived,true);
});

test('flag replay binds measured Name text separately from the hidden electrical attribute',()=>{
 const draw=(id,x,net,dup=false)=>[
  L('COMPONENT',id,{partId:'rail',x,y:-10,rotation:0}),
  L('ATTR',id+'g',{parentId:id,key:'Global Net Name',value:net,valueVisible:dup,x,y:-10}),
  L('ATTR',id+'n',{parentId:id,key:'Name',value:net,valueVisible:true,x:x+15,y:-10,align:'LEFT_MIDDLE'}),
 ].join('|\n');
 const original=[source(),draw('a',30,'N'),draw('b',60,'other')].join('|\n');
 const flags=['a','b'].map((id,i)=>({id,x:30+i*30,y:10,rotation:0,net:i?'other':'N',
  bbox:{minX:31+i*30,minY:5,maxX:39+i*30,maxY:15},nameVisible:true,
  nameBox:{minX:45+i*30,maxX:50+i*45,minY:6,maxY:14}}));
 const baselineGeometry={...geometry,_requireRenderedText:true,netflags:flags,
  components:[{...geometry.components[0],attrs:[...geometry.components[0].attrs,
   {key:'Name',value:'part',x:0,y:10,bbox:{minX:0,minY:6,maxX:10,maxY:14}}]}]};
 const replay=add=>predictSourceCandidate(original+'|\n'+add,{baselineGeometry,baselineSource:original,
   baselineNets:{P1:{1:'N'}},componentTypes:{p:'part',a:'netflag',b:'netflag',c:'netflag'}});
 const f=replay(draw('c',105,'other')).model.netflags.at(-1);
 assert.equal(f.nameVisible,true);
 assert.deepEqual(f.nameBox,{minX:120,minY:6,maxX:140,maxY:14});
 assert.throws(()=>replay(draw('c',105,'other',true)),/Ambiguous visible/);
 assert.throws(()=>replay(draw('c',105,'unmeasured')),/VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN/);
 const text={parentId:'w',key:'NET',value:'supply',x:30,y:-10,rotation:0,align:'RIGHT_BOTTOM',valueVisible:true};
 const measured={wireId:'w',net:'supply',x:30,y:10,id:'caption',rotation:0,
   bbox:{minX:8,maxX:30,minY:10,maxY:17}};
 const converted=()=>predictSourceCandidate(original+'|\n'+draw('c',105,'supply').replaceAll('"align":','"rotation":0,"align":'),{
   baselineSource:original+'|\n'+L('ATTR','caption',text),baselineGeometry:{...baselineGeometry,_netLabelGeometry:[measured]},
   baselineNets:{P1:{1:'N'}},componentTypes:{p:'part',a:'netflag',b:'netflag',c:'netflag'}});
 assert.deepEqual(converted().model.netflags.at(-1).nameBox,{minX:120,maxX:142,minY:6.5,maxY:13.5});
 measured.style={fontSize:9};
 assert.throws(converted,/VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN/);
});

test('strict candidate text keeps measured dimensions and alignment, refusing changed typography or unmeasured text',()=>{
 const model={...geometry,_requireRenderedText:true,components:[{...geometry.components[0],attrs:[...geometry.components[0].attrs,
  {key:'Name',value:'part',valueVisible:true,x:0,y:10,bbox:{minX:0,minY:10,maxX:20,maxY:18}}]}]};
 const before=source(),options={baselineSource:before,baselineGeometry:model,baselineNets:{P1:{1:'N'}},componentTypes:{p:'part'}};
 const aligned=before.replace('"value":"P1"','"value":"P1","align":"RIGHT_BOTTOM"');
 const out=predictSourceCandidate(aligned,options);
 assert.deepEqual(JSON.parse(JSON.stringify(out.model.components[0].attrs.find(a=>a.key==='Designator').bbox)),{minX:-8,minY:0,maxX:0,maxY:8});
 for(const after of [before.replace('"value":"P1"','"value":"P1","fontSize":12'),
  before+'\n'+L('ATTR','new',{parentId:'p',key:'Comment',value:'new text',valueVisible:true,x:10,y:-30})])
  assert.throws(()=>predictSourceCandidate(after,options),/VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN/);
});

test('candidate preserves measured library pin text on translations and refuses uncalibrated reorientation',()=>{
 const model=structuredClone(geometry),pin=model.components[0].pins[0];
 pin.pinLabelsVerified=true;pin.labels=[{id:'pn',key:'Pin Number',value:'1',x:7,y:12,bbox:{minX:7,minY:12,maxX:11,maxY:20}}];
 const options={baselineSource:source(),baselineGeometry:model,baselineNets:{P1:{1:'N'}}};
 const out=predictSourceCandidate(source(20),options),after=out.model.components[0].pins[0];
 assert.equal(after.pinLabelsVerified,true);assert.deepEqual(after.labels[0].bbox,{minX:17,minY:12,maxX:21,maxY:20});
 assert.throws(()=>predictSourceCandidate(source().replace('"rotation":0','"rotation":90'),options),/PIN_LABEL_GEOMETRY_UNKNOWN/);
});

test('an explicitly unnamed target inherits only a geometrically proven multi-pin local net',()=>{
  const clone=[L('COMPONENT','p2',{partId:'generic.1',x:30,y:-10,rotation:0,isMirror:false}),L('ATTR','d2',{parentId:'p2',key:'Designator',value:'P2',x:30,y:-20,valueVisible:true})].join('|\n');
  const g={...geometry,wires:geometry.wires.map(w=>({...w,net:''}))};
  const out=predictSourceCandidate(source(10)+'|\n'+clone,{baselineSource:source(10),baselineGeometry:g,baselineNets:{P1:{1:''},P2:{1:''}},componentTypes:{p:'part',p2:'part'}});
  assert.match(out.nets.P1[1],/^LOCAL_/);
  assert.equal(out.nets.P1[1],out.nets.P2[1]);
  const floating=source(10).replace('"endX":30','"endX":20')+'|\n'+clone;
  const disconnected=predictSourceCandidate(floating,{baselineSource:source(10),baselineGeometry:g,baselineNets:{P1:{1:''},P2:{1:''}},componentTypes:{p:'part',p2:'part'}});
  assert.equal(disconnected.nets.P1[1],'');
  assert.equal(disconnected.nets.P2[1],'');
});

test('new component LEFT_BOTTOM text grows from the live anchor toward positive visual Y',()=>{
  const candidate=source(10)+'|\n'+L('ATTR','comment',{parentId:'p',key:'Comment',value:'note',x:20,y:-30,
    align:'LEFT_BOTTOM',valueVisible:true,keyVisible:false});
  const out=predictSourceCandidate(candidate,{baselineSource:source(10),baselineGeometry:geometry,
    baselineNets:{P1:{'1':'N'}},componentTypes:{p:'part'}});
  const box=out.model.components[0].attrs.find(a=>a.key==='Comment').bbox;
  assert.deepEqual(box,{minX:20,minY:30,maxX:36,maxY:38});
});

test('source candidate twin preserves live-resolved footprint when source omits it',()=>{
  const enriched={...geometry,components:[{...geometry.components[0],attrs:[
    ...geometry.components[0].attrs,{key:'Footprint',value:'fp-resolved',valueVisible:false,bbox:null},
  ]}]};
  const out=predictSourceCandidate(source(20),{baselineSource:source(10),baselineGeometry:enriched,
    baselineNets:{P1:{'1':'N'}},componentTypes:{p:'part'}});
  assert.equal(out.model.components[0].attrs.find(a=>a.key==='Footprint')?.value,'fp-resolved');
});

test('a new identity-matched catalog clone inherits omitted ratings without resurrecting removed annotations',()=>{
  const baseline=source(10)+'|\n'+L('ATTR','device',{parentId:'p',key:'Device',value:'catalog-device'})+'|\n'+L('ATTR','symbol',{parentId:'p',key:'Symbol',value:'catalog-symbol'});
  const clone=[L('COMPONENT','p2',{partId:'generic.1',x:50,y:-50,rotation:0,isMirror:false}),
    L('ATTR','d2',{parentId:'p2',key:'Designator',value:'P2',x:50,y:-60,valueVisible:true}),
    L('ATTR','device2',{parentId:'p2',key:'Device',value:'catalog-device'}),L('ATTR','symbol2',{parentId:'p2',key:'Symbol',value:'catalog-symbol'})].join('|\n');
  const enriched={...geometry,components:[{...geometry.components[0],attrs:[...geometry.components[0].attrs,{key:'Value',value:'100kΩ',valueVisible:false,bbox:null},{key:'Name',value:'part',valueVisible:true,x:0,y:10,bbox:{minX:0,minY:10,maxX:16,maxY:18}}]}]};
  const out=predictSourceCandidate(baseline+'|\n'+clone,{baselineSource:baseline,baselineGeometry:enriched,baselineNets:{P1:{1:'N'},P2:{1:''}},componentTypes:{p:'part',p2:'part'}});
  const added=out.model.components.find(c=>c.designator==='P2');
  assert.equal(added.attrs.find(a=>a.key==='Value').value,'100kΩ');
  assert.equal(added.attrs.some(a=>a.key==='Name'),false);
});

test('source candidate twin resolves a stable null footprint placeholder from live geometry',()=>{
  const nullFootprint=source(10)+'|\n'+L('ATTR','fp',{parentId:'p',key:'Footprint',value:null});
  const enriched={...geometry,components:[{...geometry.components[0],attrs:[
    ...geometry.components[0].attrs,{key:'Footprint',value:'fp-resolved',valueVisible:false,bbox:null},
  ]}]};
  const out=predictSourceCandidate(nullFootprint,{baselineSource:nullFootprint,baselineGeometry:enriched,
    baselineNets:{P1:{'1':'N'}},componentTypes:{p:'part'}});
  assert.equal(out.model.components[0].attrs.find(a=>a.key==='Footprint')?.value,'fp-resolved');
});

test('source candidate twin resolves stable null library annotation placeholders and recomputes their moved boxes',()=>{
  const placeholder=source(10).replace('"value":"part"','"value":null');
  const enriched={...geometry,components:[{...geometry.components[0],attrs:[
    ...geometry.components[0].attrs,{key:'Name',value:'MODEL-1',valueVisible:true,x:0,y:10,bbox:{minX:0,minY:10,maxX:28,maxY:18}},
  ]}]};
  const records=placeholder.split('|\n').map(line=>line.includes('"key":"Name"')
    ? line.replace('"x":0,"y":-10','"x":20,"y":-30') : line).join('|\n');
  const out=predictSourceCandidate(records,{baselineSource:placeholder,baselineGeometry:enriched,
    baselineNets:{P1:{'1':'N'}},componentTypes:{p:'part'}});
  const name=out.model.components[0].attrs.find(a=>a.key==='Name');
  assert.equal(name.value,'MODEL-1');
  assert.deepEqual(name.bbox,{minX:20,minY:30,maxX:48,maxY:38});
});

test('source candidate twin does not reuse a hidden zero-area expression bbox',()=>{
  const placeholder=source(10).replace('"value":"part"','"value":null');
  const enriched={...geometry,components:[{...geometry.components[0],attrs:[
    ...geometry.components[0].attrs,
    {key:'Name',value:'={Manufacturer Part}',valueVisible:false,x:0,y:10,bbox:{minX:0,minY:0,maxX:0,maxY:0}},
    {key:'Manufacturer Part',value:'MODEL-1',valueVisible:false,bbox:null},
  ]}]};
  const records=placeholder.split('|\n').map(line=>line.includes('"key":"Name"')
    ? line.replace('"x":0,"y":-10,"valueVisible":true','"x":20,"y":-30,"valueVisible":true') : line).join('|\n');
  const out=predictSourceCandidate(records,{baselineSource:placeholder,baselineGeometry:enriched,
    baselineNets:{P1:{'1':'N'}},componentTypes:{p:'part'}});
  const name=out.model.components[0].attrs.find(a=>a.key==='Name');
  assert.equal(name.value,'={Manufacturer Part}');
  assert.ok(name.bbox.maxX>name.bbox.minX&&name.bbox.maxY>name.bbox.minY);
  assert.notDeepEqual(name.bbox,{minX:20,minY:20,maxX:20,maxY:20});
});

test('source candidate twin does not resurrect a library annotation intentionally removed from source',()=>{
  const withName=source(10);
  const withoutName=withName.split('|\n').filter(line=>!line.includes('"key":"Name"')).join('|\n');
  const enriched={...geometry,components:[{...geometry.components[0],attrs:[
    ...geometry.components[0].attrs,{key:'Name',value:'part',valueVisible:true,x:0,y:10,bbox:{minX:0,minY:10,maxX:16,maxY:18}},
  ]}]};
  const out=predictSourceCandidate(withoutName,{baselineSource:withName,baselineGeometry:enriched,
    baselineNets:{P1:{'1':'N'}},componentTypes:{p:'part'}});
  assert.equal(out.model.components[0].attrs.some(a=>a.key==='Name'),false);
});

test('source candidate twin does not resurrect a source footprint intentionally removed',()=>{
  const withFootprint=source(10)+'|\n'+L('ATTR','fp',{parentId:'p',key:'Footprint',value:'fp-source'});
  const enriched={...geometry,components:[{...geometry.components[0],attrs:[
    ...geometry.components[0].attrs,{key:'Footprint',value:'fp-source',valueVisible:false,bbox:null},
  ]}]};
  const out=predictSourceCandidate(source(10),{baselineSource:withFootprint,baselineGeometry:enriched,
    baselineNets:{P1:{'1':'N'}},componentTypes:{p:'part'}});
  assert.equal(out.model.components[0].attrs.some(a=>a.key==='Footprint'),false);
});

test('a current net flag replaces the preserved wire root name instead of creating a false dual identity',()=>{
	const flag=(x)=>[
		L('COMPONENT','g',{partId:'ground.1',x,y:-10,rotation:0,isMirror:false}),
		L('ATTR','gg',{parentId:'g',key:'Global Net Name',value:'GND',x,y:-10,valueVisible:false}),
	];
	const baseline=[source(10),L('ATTR','wn',{parentId:'w',key:'NET',value:'OLD',x:30,y:-10,valueVisible:true}),...flag(50)].join('|\n');
	const candidate=[source(10),...flag(10)].join('|\n');
	const withFlag={...geometry,netflags:[{id:'g',kind:'ground',net:'GND',x:50,y:10,rotation:0,bbox:{minX:45,minY:5,maxX:55,maxY:15}}],
		wires:[{id:'w#0',net:'OLD',line:[10,10,30,10]}]};
	const out=predictSourceCandidate(candidate,{baselineSource:baseline,baselineGeometry:withFlag,baselineNets:{P1:{'1':'GND'}},componentTypes:{p:'part',g:'netflag'}});
	assert.equal(out.nets.P1['1'],'GND');
	assert.equal(out.model.wires[0].net,'GND');
});

test('source candidate twin fails closed when an added component has no proven geometry donor',()=>{
  const candidate=source(10)+'|\n'+L('COMPONENT','q',{partId:'unknown.1',x:40,y:-10,rotation:0,isMirror:false})+'|\n'+L('ATTR','qd',{parentId:'q',key:'Designator',value:'P2'});
  assert.throws(()=>predictSourceCandidate(candidate,{baselineSource:source(10),baselineGeometry:geometry,baselineNets:{P1:{'1':'N'}},componentTypes:{p:'part',q:'part'}}),/geometry-donor-missing/);
});

test('added donor matching includes library identity and object role, not shared partId alone',()=>{
  const candidate=source(10)+'|\n'+L('COMPONENT','q',{partId:'generic.1',x:40,y:-10,rotation:0,isMirror:false})+'|\n'+L('ATTR','qd',{parentId:'q',key:'Global Net Name',value:'GND'});
  assert.throws(()=>predictSourceCandidate(candidate,{baselineSource:source(10),baselineGeometry:geometry,baselineNets:{P1:{'1':'N'}},componentTypes:{p:'part',q:'netflag'}}),/geometry-donor-missing/);
});

test('unnamed recovered local component inherits its one authoritative baseline net name',()=>{
  const unnamed={...geometry,components:[{...geometry.components[0],pins:[{num:'1',x:10,y:10,noConnected:false},{num:'2',x:30,y:10,noConnected:false}]}],wires:[{id:'w#0',net:'',line:[10,10,30,10]}]};
  const out=predictSourceCandidate(source(10),{baselineSource:source(10),baselineGeometry:unnamed,baselineNets:{P1:{'1':'INTERNAL','2':'INTERNAL'}},componentTypes:{p:'part'}});
  assert.equal(out.nets.P1['1'],'INTERNAL');
});

test('different touching WIRE roots cannot inherit a NET name geometrically',()=>{
  const part=(id,ref,x)=>[
    L('COMPONENT',id,{partId:'generic.1',x,y:-10,rotation:0,isMirror:false}),
    L('ATTR',`${id}d`,{parentId:id,key:'Designator',value:ref,x,y:-10,valueVisible:true}),
    L('ATTR',`${id}v`,{parentId:id,key:'Name',value:'part',x,y:-20,valueVisible:true}),
  ];
  const base=[...part('p1','P1',10),...part('p2','P2',50),
    L('WIRE','w',{}),L('ATTR','wn',{parentId:'w',key:'NET',value:'N',x:10,y:-10,valueVisible:true}),
    L('LINE','wl',{lineGroup:'w',startX:10,startY:-10,endX:30,endY:-10}),
    L('WIRE','old2',{}),L('LINE','old2l',{lineGroup:'old2',startX:30,startY:-10,endX:50,endY:-10}),
  ].join('|\n');
  const candidate=[...part('p1','P1',10),...part('p2','P2',50),
    L('WIRE','w',{}),L('ATTR','wn',{parentId:'w',key:'NET',value:'N',x:10,y:-10,valueVisible:true}),
    L('LINE','wl',{lineGroup:'w',startX:10,startY:-10,endX:30,endY:-10}),
    L('WIRE','new2',{}),L('LINE','new2l',{lineGroup:'new2',startX:30,startY:-10,endX:50,endY:-10}),
  ].join('|\n');
  const p1={...geometry.components[0],id:'p1',designator:'P1'};
  const p2={...geometry.components[0],id:'p2',designator:'P2',x:50,bbox:{minX:45,minY:5,maxX:55,maxY:15},
    pins:[{num:'1',x:50,y:10,noConnected:false}]};
  const baselineGeometry={...geometry,components:[p1,p2],wires:[
    {id:'w#0',net:'N',line:[10,10,30,10]},
    {id:'old2#0',net:'N',line:[30,10,50,10]},
  ]};
  assert.throws(()=>predictSourceCandidate(candidate,{baselineSource:base,baselineGeometry,
    baselineNets:{P1:{'1':'N'},P2:{'1':'N'}},componentTypes:{p1:'part',p2:'part'}}),/WIRE-root connectivity mismatch/);
});

test('removing the last flag or NET label cannot leave a wire named by stale pin evidence',()=>{
  const baselineNets={P1:{1:'N'}};
  const baselineSource=source()+'|\n'+L('ATTR','label',{parentId:'w',key:'NET',value:'N',valueVisible:false});
  const check=options=>predictSourceCandidate(source(),{baselineNets,baselineSource,baselineGeometry:geometry,...options});
  assert.throws(()=>check({}),/candidate-wire-root-net-mismatch/);
  assert.throws(()=>check({baselineSource:source(),baselineGeometry:{...geometry,
    netflags:[{id:'rail',x:30,y:10,net:'N'}]}}),/candidate-wire-root-net-mismatch/);
});

test('inherited flag text retains measured dimensions when a native side label is made horizontal',()=>{
 const flag=(rotation,valueVisible,fontSize=8)=>[
   L('COMPONENT','a',{partId:'rail',x:30,y:-10,rotation:90}),
   L('ATTR','ag',{parentId:'a',key:'Global Net Name',value:'N'}),
   L('ATTR','an',{parentId:'a',key:'Name',value:'N',valueVisible,fontSize,x:45,y:-10,rotation,align:'LEFT_MIDDLE'}),
 ].join('|\n');
 const baselineSource=source()+'|\n'+flag(90,null);
 const run=(nameVisible,size=8)=>predictSourceCandidate(source()+'|\n'+flag(0,true,size),{
  baselineSource,baselineNets:{P1:{1:'N'}},componentTypes:{p:'part',a:'netflag'},
  baselineGeometry:{...geometry,_requireRenderedText:true,
   components:[{...geometry.components[0],attrs:[...geometry.components[0].attrs,
     {key:'Name',value:'part',x:0,y:10,bbox:{minX:0,minY:6,maxX:10,maxY:14}}]}],
   netflags:[{id:'a',x:30,y:10,rotation:90,net:'N',nameVisible,nameRotation:90,
     bbox:{minX:31,minY:5,maxX:39,maxY:15},nameBox:{minX:41,maxX:49,minY:4,maxY:16}}]}});
 assert.deepEqual(run(true).model.netflags[0].nameBox,{minX:45,minY:6,maxX:57,maxY:14});
 assert.throws(()=>run(false),/VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN/);
 assert.throws(()=>run(true,10),/VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN/);
});

test('unchanged library-resolved flag survives null source metadata, never a changed or removed child',()=>{
 const f=L('COMPONENT','f',{partId:'rail',x:30,y:-10,rotation:0});
 const label=L('ATTR','fg',{parentId:'f',key:'Global Net Name',value:null,valueVisible:true,x:35,y:-10});
 const baselineSource=[source(),f,label].join('|\n');
 const flag={id:'f',type:'netflag',net:'N',x:30,y:10,bbox:{minX:29,minY:8,maxX:31,maxY:12},nameVisible:true,nameBox:{minX:32,minY:10,maxX:38,maxY:18}};
 const opts={baselineSource,baselineGeometry:{...geometry,netflags:[flag]},baselineNets:{P1:{'1':'N'}},componentTypes:{p:'part',f:'netflag'}};
 assert.equal(predictSourceCandidate(baselineSource,opts).model.netflags[0].net,'N');
 for(const bad of [[source(),f].join('|\n'),baselineSource.replace('"x":35','"x":36')])
   assert.throws(()=>predictSourceCandidate(bad,opts),/component-role-unknown/);
});

test('local wire names cover every connected bend and stop at a disconnected segment',()=>{
  const start=source().replace('"endX":30','"endX":15');
  const s=[start,...[[15,10,15,20],[15,20,30,20],[30,20,30,10],[40,10,45,10]].map(([x,y,u,v],i)=>
    L('LINE','seg'+i,{lineGroup:'w',startX:x,startY:-y,endX:u,endY:-v}))].join('|\n');
  const g={...geometry,wires:[],components:[{...geometry.components[0],pins:[...geometry.components[0].pins,{num:'2',x:30,y:10}]}]};
  const out=predictSourceCandidate(s,{baselineSource:start,baselineGeometry:g,baselineNets:{P1:{1:'',2:''}},componentTypes:{p:'part'}});
  const n=out.nets.P1[1];assert.match(n,/^LOCAL_/);
  assert.deepEqual(out.model.wires.map(w=>w.net),[n,n,n,n,'']);
});

test('visible expressions track their source field and reject frozen captions',()=>{
  const before=source().replace('"value":"part"','"value":"={Manufacturer Part}"')+'|\n'+
    L('ATTR','m',{parentId:'p',key:'Manufacturer Part',value:'Model-A'});
  const measured={minX:0,minY:10,maxX:32.1,maxY:18};
  const model=structuredClone(geometry);
  model._requireRenderedText=true;
  model.components[0].attrs.push(
    {key:'Name',value:'={Manufacturer Part}',valueVisible:true,x:0,y:10,bbox:measured},
    {key:'Manufacturer Part',value:'Model-A',valueVisible:false});
  const options={baselineSource:before,baselineGeometry:model,baselineNets:{P1:{1:'N'}},componentTypes:{p:'part'}};
  const predict=s=>predictSourceCandidate(s,options).model.components[0].attrs.find(a=>a.key==='Name');
  const changed=before.replace('Model-A','Model-A-Grade-2');
  const frozen=changed.replace('={Manufacturer Part}','Model-A');
  assert.deepEqual(predict(before).bbox,measured);
  assert.throws(()=>predict(changed),/VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN/);
  assert.throws(()=>predict(before.split('|\n').slice(0,-1).join('|\n')),/VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN/);
  options.resolvedAttributesByRef={P1:{Name:'Model-A','Manufacturer Part':'Model-A-Grade-2'}};
  assert.throws(()=>predict(frozen),/VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN/);
  for(const bad of [frozen.replace('Model-A','OTHER'),frozen.replace('"value":"Model-A"','"fontSize":18,"value":"Model-A"')])
    assert.throws(()=>predict(bad),/VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN/);
  model.components[0].attrs.at(-1).value='different';
  assert.throws(()=>predict(frozen),/VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN/);
});

test('live supplier description needs unchanged device, symbol and supplier code and cannot undo a deletion',()=>{
  const key='LCSC Part Name', value='catalog description';
  const attr=(k,v)=>'|\n'+L('ATTR',k,{parentId:'p',key:k,value:v,valueVisible:false});
  const bound=source()+attr('Device','dev')+attr('Symbol','sym')+attr('Supplier Part','code');
  const baselineGeometry=structuredClone(geometry);
  baselineGeometry.components[0].attrs.push({key,value,valueVisible:false,bbox:null});
  const replay=(before,after)=>predictSourceCandidate(after,{baselineSource:before,baselineGeometry,
    baselineNets:{P1:{1:'N'}},componentTypes:{p:'part'}}).model.components[0].attrs.find(a=>a.key===key)?.value;
  assert.equal(replay(bound,bound),value);
  assert.equal(replay(bound,bound.replace('"code"','"another"')),undefined);
  assert.equal(replay(bound+attr(key,value),bound),undefined);
  assert.equal(replay(source(),source()),undefined);
});
