import test from 'node:test';
import assert from 'node:assert/strict';
import {planClockedController,planPinShunt,planStrapBank,planCrystalBank,planMatchingBank} from './source_clock_support.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {classOfNet,checkAdjacency} from './token_conformance.mjs';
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
        model.netflags.push({kind:'sig',net,x:fx,y:fy,wireId:w});
        add('ATTR','n'+w,{key:'NET',parentId:w,value:net,x:fx,y:-fy,valueVisible:true});continue;
      }
      const d=cls==='ground'?-1:1;
      model.netflags.push({id:f,x:fx,y:fy,net,kind:cls,bbox:box(fx,fy+d*5),nameVisible:true,nameBox:box(fx,fy+d*20)});
      add('COMPONENT',f,{x:fx,y:-fy});add('ATTR','n'+f,{parentId:f,key:'Name',valueVisible:true,x:fx,y:-fy});
    }
  }
  const series=(id,x,y,a,b)=>part(id,x,y,[[-20,0,180,a,'K'],[20,0,0,b,'A']]);
  switch(kind){
    case 'controller':
      part('X8',310,340,[[-60,20,180,'A'],[-60,30,180,'B'],[0,50,90,'GND'],[60,30,0,'VDD'],[60,20,0,'VCC'],[-60,-10,180,'D'],[60,-10,0,'E']]);
      part('Y9',465,390,[[-30,-10,180,'A'],[-30,10,180,'GND'],[30,10,0,'B'],[30,-10,0,'GND']]);
      series('C8',180,180,'A','GND');series('C9',430,180,'B','GND');
      series('C10',180,250,'VCC','GND');series('C11',430,250,'VDD','GND');
      add('ATTR','nc',{parentId:'spare',key:'NO_CONNECT',x:370,y:-340,value:'yes'});break;
    case 'shunt':
      part('X8',270,380,[[50,0,0,'A'],[50,-10,0,'VDD'],[50,30,0,'GND']]);
      series('C8',280,190,'A','GND');break;
    case 'reset':case 'straps':
      part('SW9',290,190,[[-30,0,180,'GND'],[30,0,0,'EN']]);
      series('R8',180,400,'VDD','EN');
      if(kind==='reset')series('C8',400,400,'EN','GND');
      else{series('R9',330,400,'VDD','B');series('R10',450,400,'VDD','Z');}
      break;
    case 'crystal':
      part('Y9',330,390,[[-30,-10,180,'A'],[-30,10,180,'GND'],[30,10,0,'B'],[30,-10,0,'GND']]);
      series('L8',330,285,'Z','A');series('C8',180,180,'A','GND');series('C9',430,180,'B','GND');break;
    case 'pi':
      series('L8',340,380,'A','B');series('C8',180,240,'A','GND');series('C9',430,240,'B','GND');
      part('J9',330,170,[[0,-15,270,'B'],[0,25,90,'GND']]);break;
    case 'indicator':
      series('R9',180,380,'VDD','A');series('LED9',430,180,'Z','A');break;
  }
  return {records,opts:{model,nets,cellId:'c',cellRegions:[{id:'c',members:Object.keys(nets),
    contentBox:{minX:100,maxX:520,minY:140,maxY:460}}]}};
}
function result(plan,opts){
  const wires=plan.add.map(({atom:a},i)=>({id:a.lineGroup+'#'+i,line:[a.startX,-a.startY,a.endX,-a.endY]}));
  const components=opts.model.components.map(c=>{
    const pose=plan.edit.get(c.id);
    return pose?{...c,...placeGeom(localGeom(c),pose.x,-pose.y,pose.rotation,pose.isMirror)}:c;
  });
  const model={components,wires,netflags:[]};
  const pin=(id,i)=>components.find(c=>c.id===id).pins[i];
  return {model,trace:(root,a,i,b,j)=>shortestWirePath(model,root,pin(a,i),pin(b,j))};
}
test('branch replacement preserves unrelated adjacent power and return stubs',()=>{
  const {records,opts}=fixture('shunt'),plan=planPinShunt(records,opts);
  for(const id of ['X8','X8w1','X8w2','fX8w1','fX8w2','lX8w1','lX8w2'])assert.ok(!plan.drop.has(id)&&!plan.edit.has(id));
  assert.ok(result(plan,opts).trace('X8w0','X8',0,'C8',0));
  opts.model.wires.push({id:'X8w0#1',line:[345,380,355,380]});
  assert.throws(()=>planPinShunt(records,opts),/Shared pin branch/);
});
for(const kind of ['reset','straps'])test('direct switch contact with '+kind,()=>{
  const {records,opts}=fixture(kind),{trace}=result(planStrapBank(records,opts),opts);
  assert.ok(trace('SW9w1','SW9',1,'R8',1));
  if(kind==='reset')assert.ok(trace('SW9w1','SW9',1,'C8',0));
  else assert.ok(trace('R8w0','R9',0,'R10',0));
});
test('resonator has two discrete drive nodes and a separate common load return',()=>{
  const {records,opts}=fixture('crystal'),{trace}=result(planCrystalBank(records,opts),opts);
  assert.ok(trace('Y9w0','Y9',0,'L8',1));
  assert.ok(trace('Y9w0','Y9',0,'C8',0));
  assert.ok(trace('Y9w2','Y9',2,'C9',0));
  assert.ok(trace('C8w1','C8',1,'C9',1));
  opts.nets.Y9[3]='B';assert.throws(()=>planCrystalBank(records,opts),/crystal/);
});
for(const [kind,count]of [['pi',2],['indicator',1]])test(kind+' requires real paths even without an IC anchor',()=>{
  const {records,opts}=fixture(kind);
  const faults=m=>checkAdjacency(m,opts).deviations.filter(d=>d.kind?.startsWith(kind)&&d.kind.endsWith('-not-direct'));
  const before=faults(opts.model);
  assert.equal(before.length,count);
  assert.ok(before.every(d=>d.cell==='c'&&d.pins.every(p=>p.at.every(Number.isFinite))));
  const {model}=result(planMatchingBank(records,opts),opts);
  assert.deepEqual(faults(model),[]);
  if(kind==='pi')opts.nets.C9[0]='A';
  else opts.model.components.at(-1).pins[1].name='K';
  assert.deepEqual(faults(opts.model),[]);
  assert.throws(()=>planMatchingBank(records,opts),/isolated passive cell/);
});
test('compact clock bank requires joined loads and preserves both feeds',()=>{
  const {records,opts}=fixture('controller');
  opts.compact=true;
  opts.pinOwners={spare:'X8'};
  assert.throws(()=>planClockedController(records,opts),/intact local clock bank/);
  const join={Y9w0:'X8w0',Y9w2:'X8w1',C8w0:'X8w0',C9w0:'X8w1',C10w0:'X8w4',C11w0:'X8w3',C11w1:'C10w1'};
  for(const w of opts.model.wires)if(join[w.id])w.id=join[w.id]+'#1';
  const {trace,model}=result(planClockedController(records,opts),opts);
  for(const [i,c] of [[0,'C8'],[1,'C9'],[3,'C11'],[4,'C10']])
    assert.ok(trace('X8w'+i,'X8',i,c,0));
  assert.ok(trace('C10w1','C10',1,'C11',1));
  const [,y,a,b]=model.components;
  for(const c of [a,b])assert.ok(Math.hypot(c.bbox.minX-y.bbox.minX,c.bbox.minY-y.bbox.minY)<=65);
});
test('clock owner, two loads, dual supply and virtual pin child move in one cell',()=>{
  const {records,opts}=fixture('controller');
  opts.pinOwners={spare:'X8'};
  const plan=planClockedController(records,opts),{trace,model}=result(plan,opts);
  const nc=plan.edit.get('nc'),owner=plan.edit.get('X8');
  assert.deepEqual([nc.x,nc.y],[owner.x+60,owner.y]);
  for(const [i,p,cap]of [[0,0,'C8'],[1,2,'C9']]){
    assert.ok(trace('X8w'+i,'X8',i,'Y9',p));
    assert.ok(trace('X8w'+i,'X8',i,cap,0));
  }
  assert.ok(trace('X8w3','X8',3,'C11',0));
  assert.ok(trace('X8w4','X8',4,'C10',0));
  assert.ok(trace('C10w1','C10',1,'C11',1));
  assert.equal(trace('X8w3','X8',3,'C10',0),null);
  const at=i=>model.components.find(c=>c.id==='X8').pins[i];
  assert.equal(at(1).y-at(0).y,10);
  opts.nets.C11[0]='VCC';
  assert.throws(()=>planClockedController(records,opts),/shunt/);
});
