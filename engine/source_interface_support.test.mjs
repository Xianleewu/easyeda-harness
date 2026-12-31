import test from 'node:test';
import assert from 'node:assert/strict';
import {planSourcePort,planSeriesInput,planSinkPort,planMonitorBank} from './source_interface_support.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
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
      if(net==='-'){c.pins.at(-1).noConnected=true;continue;}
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

  const column=(x,y,ns)=>ns.map((n,i)=>[x,y-i*10,x<0?180:0,n]);
  if(kind==='supply'){
    part('X8',280,250,[[-15,5,180,'VDD'],[-15,-5,180,'GND'],[10,25,90,'GND'],[10,-25,270,'GND']]);
    series('R8',410,250,'VDD','VCC');
  }else if(kind==='bus'){
    part('X8',270,310,[...column(-50,20,['GND','GND','-','A','B']),...column(50,20,['VCC','VBUS','VCC','GND','VDD'])]);
    series('C8',420,190,'VDD','GND');series('R8',160,200,'VDD','A');series('R9',270,200,'VDD','B');
  }else{
    part('X8',160,340,[...column(-35,55,['GND','VBUS','-','A','D','E','D','E','-','B','VBUS','GND']),...column(35,-25,Array(4).fill('GND'))]);
    part('X9',335,340,[...column(-45,10,['D','GND','E']),...column(45,10,['D','VBUS','E'])]);
    if(kind==='source'){
      series('R8',720,370,'VBUS','A');series('R9',720,260,'VBUS','B');
      model.rectangles=[100,550].map(x=>({bbox:{minX:x,maxX:x+400,minY:100,maxY:500}}));
      return {records,opts:{model,nets,cellId:'a',biasId:'b',cellRegions:[
        {id:'a',members:['X8','X9']},{id:'b',members:['R8','R9']}]}}
    }
    series('R8',480,370,'A','GND');series('R9',480,260,'B','GND');series('C8',335,210,'VBUS','GND');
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

test('current path crosses the inline element, leaving the far rail distinct',()=>{
  const {records,opts}=fixture('supply'),plan=planSeriesInput(records,opts);
  const {trace}=result(plan,opts);
  assert.ok(trace('X8w0','X8',0,'R8',0));
  assert.ok(!trace('X8w0','X8',0,'R8',1));
  opts.nets.R8[1]='VDD';
  assert.throws(()=>planSeriesInput(records,opts),/downstream rail/);
});
test('pair of pull-ups shares a feed and keeps separate signal wires',()=>{
  const {records,opts}=fixture('bus'),{trace}=result(planMonitorBank(records,opts),opts);
  assert.ok(trace('X8w3','X8',3,'R8',1));
  assert.ok(trace('X8w4','X8',4,'R9',1));
  assert.ok(trace('R8w0','R8',0,'R9',0));
  assert.ok(trace('X8w9','X8',9,'C8',0));
  assert.ok(trace('X8w0','X8',0,'X8',1));
  opts.nets.X8[4]='A';
  assert.throws(()=>planMonitorBank(records,opts),/pin order/);
});
test('both sink terminations and protection bypass have direct paths',()=>{
  const {records,opts}=fixture('port'),{trace}=result(planSinkPort(records,opts),opts);
  assert.ok(trace('X8w3','X8',3,'R8',0));
  assert.ok(trace('X8w9','X8',9,'R9',0));
  assert.ok(trace('X9w4','X9',4,'C8',0));
  assert.ok(trace('X8w12','X8',12,'X8',15));
  opts.nets.X8[6]='E';
  assert.throws(()=>planSinkPort(records,opts),/pin order/);
});

test('source pull-ups follow their own terminal through a frame change',()=>{
  const {records,opts}=fixture('source'),{trace}=result(planSourcePort(records,opts),opts);
  assert.ok(trace('X8w3','X8',3,'R8',1));
  assert.ok(trace('X8w9','X8',9,'R9',1));
  assert.ok(trace('X8w12','X8',12,'X8',15));
  opts.nets.R8[0]='GND';
  assert.throws(()=>planSourcePort(records,opts),/bias pair/);
});
