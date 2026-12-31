import test from 'node:test';
import assert from 'node:assert/strict';
import {planBufferedPort,planBufferedChannels,planFloatingContact,planClampedHighSide} from './source_buffered_port.mjs';
import {compileSourcePlan,readRecords} from './source_transaction.mjs';
import {placeGeom,localGeom} from './local_geom.mjs';
import {classOfNet} from './token_conformance.mjs';
import {shortestWirePath} from './series_feed_roles.mjs';

function fixture(kind){
  const records=[],model={components:[],wires:[],netflags:[]},nets={};
  const add=(type,id,atom)=>records.push({head:{type,id,ticket:records.length+1},atom});
  const box=(x,y)=>({minX:x-5,minY:y-5,maxX:x+5,maxY:y+5});
  function part(id,x,y,pins){
    const c={id,designator:id,x,y,bbox:box(x,y),attrs:[],pins:[]};
    model.components.push(c);nets[id]={};add('COMPONENT',id,{x,y:-y,rotation:0});
    for(const key of ['Designator','Value']){
      const a={key,x,y,parentId:id,valueVisible:true};
      c.attrs.push({...a,bbox:box(x,y)});add('ATTR',id+key,a);
    }
    for(const [i,[dx,dy,rot,net,name]]of pins.entries()){
      const px=x+dx,py=y+dy,w=id+'w'+i,f='f'+w;
      const fx=px+(rot===180?-25:rot===0?25:0),fy=py+(rot===90?25:rot===270?-25:0);
      nets[id][i]=net;c.pins.push({num:i,x:px,y:py,rot,name});
      model.wires.push({id:w,line:[px,py,fx,fy]});
      add('WIRE',w,{});add('LINE','l'+w,{lineGroup:w,startX:px,startY:-py,endX:fx,endY:-fy});
      const cls=classOfNet(net);
      if(cls==='sig'){
        add('ATTR','n'+w,{key:'NET',parentId:w,value:net,x:fx,y:-fy,valueVisible:true});continue;
      }
      const d=cls==='ground'?-1:1;
      model.netflags.push({id:f,x:fx,y:fy,net,kind:cls,bbox:box(fx,fy+d*5),nameVisible:true,nameBox:box(fx,fy+d*20)});
      add('COMPONENT',f,{x:fx,y:-fy});add('ATTR','n'+f,{parentId:f,key:'Name',valueVisible:true,x:fx,y:-fy});
    }
  }
  const series=(id,x,y,a,b)=>part(id,x,y,[[-20,0,180,a,'K'],[20,0,0,b,'A']]);
  const sw=(id,x,y,g,s,d)=>part(id,x,y,[[-20,0,180,g,'G'],[10,-20,270,s,'S'],[10,20,90,d,'D']]);
  const mounts=[[10,30,90,'GND'],[10,-30,270,'GND']];
  if(kind==='port'){
    part('X8',240,490,[[-20,10,180,'A'],[-20,0,180,'GND'],[-20,-10,180,'B'],[-20,-20,180,'VDD']]);
    part('J8',460,510,[[-15,10,180,'GND'],[-15,0,180,'VDD'],[-15,-10,180,'Z'],...mounts]);
    series('C8',200,300,'VDD','GND');series('C9',400,300,'VDD','GND');
    series('R8',200,385,'A','GND');series('R9',400,385,'B','Z');
  }else if(kind==='contact'){
    part('X8',220,510,[[-50,30,180,'A'],[-50,-30,180,'B'],[50,30,0,'X'],[50,-30,0,'Y']]);
    part('J8',490,510,[[-15,5,180,'X'],[-15,-5,180,'Y']]);
    sw('Q8',390,350,'T','GND','B');
    series('R8',185,390,'VDD','A');series('R9',185,315,'CMD','T');series('R7',185,250,'T','GND');
  }else{
    sw('Q8',225,840,'HI','VIN','Z');sw('Q9',540,800,'LO','GND','T');
    part('J8',860,860,[[-15,5,180,'Z'],[-15,-5,180,'GND'],...mounts]);
    series('R8',390,910,'VIN','HI');series('D8',390,805,'VIN','HI');series('R9',600,915,'HI','T');
    series('R6',245,720,'CMD','LO');series('R7',440,720,'LO','GND');
  }
  return {records,opts:{model,nets,cellId:'c',cellRegions:[{id:'c',members:Object.keys(nets),contentBox:{minX:100,maxY:600}}]}};
}
function paths(plan){
  const wires=plan.add.map(({atom:a},i)=>({id:a.lineGroup+'#'+i,line:[a.startX,-a.startY,a.endX,-a.endY]}));
  return (id,x,y,tx,ty)=>shortestWirePath({wires},id,{x,y},{x:tx,y:ty});
}
test('buffered output joins both supply shunts and terminates at the connector',()=>{
  const {records,opts}=fixture('port'),p=planBufferedPort(records,opts),trace=paths(p);
  assert.ok(trace('X8w3',220,510,290,480));
  assert.ok(trace('X8w3',220,510,360,480));
  assert.ok(trace('X8w3',220,510,445,490));
  assert.ok(trace('X8w0',220,540,130,510));
  assert.ok(trace('J8w2',445,480,385,370));
  assert.ok(trace('X8w2',220,520,345,370));
  assert.equal(trace('J8w2',445,480,345,370),null);
  opts.nets.J8[3]='VDD';assert.throws(()=>planBufferedPort(records,opts),/supply/);
});
test('a compact channel keeps the series break and moves the bypass pair to the connector',()=>{
  const {records,opts}=fixture('port'),initial=planBufferedPort(records,opts);
  const raw=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  const placed=readRecords(compileSourcePlan(raw,initial).source);
  const m=opts.model;
  for(const c of [...m.components,...m.netflags]){
    const a=initial.edit.get(c.id);
    if(!a)continue;
    const target=placeGeom(localGeom({...c,pins:c.pins||[],attrs:c.attrs||[]}),a.x,-a.y,a.rotation,false);
    Object.assign(c,target,{x:a.x,y:-a.y,rotation:a.rotation});
  }
  m.netflags=m.netflags.filter(f=>!initial.drop.has(f.id));
  m.wires=initial.add.map(({atom:a},i)=>({id:a.lineGroup+'#'+i,line:[a.startX,-a.startY,a.endX,-a.endY]}));
  const p=planBufferedChannels(placed,{...opts,cellIds:['c']}),trace=paths(p);
  assert.equal(p.edit.get('C9').x-p.edit.get('C8').x,60);
  assert.ok(trace('X8w3',220,510,445,490));
  assert.ok(trace('X8w2',220,520,190,485));
  assert.ok(trace('J8w2',445,480,190,445));
  assert.equal(trace('J8w2',445,480,190,485),null);
  assert.throws(()=>planBufferedChannels(placed,{...opts,cellIds:['c','c']}),/distinct/);
});
test('floating output requires two disjoint point-to-point paths',()=>{
  const {records,opts}=fixture('contact'),p=planFloatingContact(records,opts),trace=paths(p);
  assert.ok(trace('X8w2',380,540,480,515));
  assert.ok(trace('X8w3',380,480,480,505));
  assert.equal(trace('X8w3',380,480,480,515),null);
  assert.ok(trace('Q8w0',220,400,190,370));
  opts.nets.X9={1:'X'};assert.throws(()=>planFloatingContact(records,opts),/extra terminal/);
  delete opts.nets.X9;opts.nets.J8={0:'Y',1:'X'};assert.throws(()=>planFloatingContact(records,opts),/terminal order/);
});
test('pass stage preserves cathode on the source and joins the drain directly to the load',()=>{
  const {records,opts}=fixture('pass'),p=planClampedHighSide(records,opts),trace=paths(p);
  assert.ok(trace('Q8w1',330,945,210,930));
  assert.ok(trace('Q8w1',330,945,280,930));
  assert.ok(trace('Q8w0',350,915,210,890));
  assert.ok(trace('J8w0',370,945,845,865));
  assert.ok(trace('Q9w0',440,810,410,790));
  opts.nets.D8={0:'HI',1:'VIN'};assert.throws(()=>planClampedHighSide(records,opts),/polarity/);
});
