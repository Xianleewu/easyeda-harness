import {test} from 'node:test';
import assert from 'node:assert/strict';
import {shortestWirePath} from './series_feed_roles.mjs';
import {planBankFeed,planRailBypass,planSwitchingRail,planFilterBanks,planPriorityRail} from './source_rail_bypass.mjs';
import {compileSourcePlan,readRecords} from './source_transaction.mjs';

test('adjacent banks share a continuous input rail and retain a single supply flag',()=>{
  const records=[],model={components:[],netflags:[],wires:[]},nets={},cellRegions=[];
  const add=(type,id,atom)=>records.push({head:{type,id,ticket:records.length},atom});
  for(const [id,x,y,sign] of [['C1',100,100,-1],['C2',330,80,1]]){
    cellRegions.push({id,members:[id]});
    const w='w'+id,f='f'+id;
    add('WIRE',w,{});add('COMPONENT',id,{x,y:30-y});add('COMPONENT',f,{x,y:-y-15});
    nets[id]={1:'VDD'};
    model.components.push({id,designator:id,x,y:y-30,pins:[{num:'1',x,y:y-15}]});
    model.netflags.push({id:f,net:'VDD',x,y:y+15});
    for(const [i,[u,v]] of [[x+sign*20,y],[x,y+15],[x,y-15]].entries()){
      model.wires.push({id:w+'#'+i,line:[x,y,u,v]});
      add('LINE',w+i,{lineGroup:w,startX:x,startY:-y,endX:u,endY:-v});
    }
  }
  const opts={model,nets,cellRegions,cellId:'C1',filterId:'C2'};
  const plan=planBankFeed(records,opts);
  const raw=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  const after=readRecords(compileSourcePlan(raw,plan).source);
  assert.deepEqual(after.filter(r=>r.head.type==='WIRE').map(r=>r.head.id),['wC1']);
  assert.deepEqual(after.filter(r=>r.head.id?.startsWith('f')).map(r=>r.head.id),['fC1']);
  const wires=after.filter(r=>r.head.type==='LINE').map(({atom:a},i)=>({id:a.lineGroup+'#'+i,line:[a.startX,-a.startY,a.endX,-a.endY]}));
  assert.ok(shortestWirePath({wires},'wC1',{x:100,y:85},{x:290,y:85}));
  model.netflags[1].net='VCC';
  assert.throws(()=>planBankFeed(records,opts),/shared supply/);
});

function fixture(count){
  const records=[],model={components:[],netflags:[],wires:[]},nets={};
  const add=(type,id,atom)=>records.push({head:{type,id,ticket:records.length+1},atom});
  const box=(x,y)=>({minX:x-5,minY:y-5,maxX:x+5,maxY:y+5});
  function part(id,x,y,terms){
    const c={id,designator:id,x,y,bbox:box(x,y),attrs:[],pins:[]};
    model.components.push(c);nets[id]={};add('COMPONENT',id,{x,y:-y,rotation:0});
    for(const key of ['Designator','Value']){
      const a={key,x,y,parentId:id,valueVisible:true};
      c.attrs.push({...a,bbox:box(x,y)});add('ATTR',id+key,a);
    }
    for(const [index,[num,dx,dy,rot,net]] of terms.entries()){
      const px=x+dx,py=y+dy,fx=px+(rot===180?-20:20),w='w'+id+index,f='f'+w;
      nets[id][num]=net;c.pins.push({num,x:px,y:py,rot});
      model.wires.push({id:w,line:[px,py,fx,py]});
      add('WIRE',w,{});add('LINE','l'+w,{lineGroup:w,startX:px,startY:-py,endX:fx,endY:-py});
      if(['AUX','PHASE'].includes(net)){
        add('ATTR','n'+w,{key:'NET',parentId:w,value:net,x:fx,y:-py,valueVisible:true});continue;
      }
      if(count==null&&net==='GND'&&id==='C3')continue;
      const dir=net==='GND'?-1:1;
      model.netflags.push({id:f,x:fx,y:py,net,kind:dir>0?'power':'ground',bbox:box(fx,py+dir*5),nameVisible:true,nameBox:box(fx,py+dir*20)});
      add('COMPONENT',f,{x:fx,y:-py});add('ATTR','n'+f,{parentId:f,key:'Name',valueVisible:true,x:fx,y:-py});
    }
  }
  if(count==='filter'||count==='selector'){
    const selector=count==='selector';
    if(selector){
      part('X1',350,390,[[1,-50,15,180,'GND'],[2,-50,5,180,'VOUT'],[3,-50,-5,180,'VIN'],
        [4,-50,-15,180,'AUX'],[5,50,-15,0,'VIN'],[6,50,-5,0,'VCC'],[7,50,5,0,'VOUT']]);
    }else part('L1',350,390,[[1,-20,0,180,'VIN'],[2,20,0,0,'VOUT']]);
    const bank=[['C1','VIN','GND'],['C2','VIN','GND'],['C3','VOUT','GND']];
    if(selector)bank.push(['R1','VIN','AUX'],['R2','AUX','GND']);
    for(const [i,[ref,a,b]]of bank.entries())
      part(ref,100+i*120,200,[[1,-20,0,180,a],[2,20,0,0,b]]);
  }else if(count!=null){
    part('X1',350,390,[[1,-50,10,180,'VOUT'],[2,-50,0,180,'VIN'],[3,-50,-10,180,'VIN'],
      [4,50,-10,0,'GND'],[5,50,0,0,'PHASE'],[6,50,10,0,'AUX']]);
    for(const [i,[ref,a,b]] of [['C1','VIN','GND'],['C2','AUX','PHASE'],['L1','PHASE','VOUT'],
      ...Array.from({length:count},(_,j)=>['C'+(j+3),'VOUT','GND'])].entries())
      part(ref,100+i*120,200,[[1,-20,0,180,a],[2,20,0,0,b]]);
  }else{
  part('X1',350,390,[[1,-50,10,180,'VIN'],[2,-50,0,180,'GND'],[3,-50,-10,180,'VIN'],[4,50,10,0,'VOUT']]);
  for(let i=1;i<=3;i++)part('C'+i,i*150,200,[[1,-20,0,180,i===1?'VIN':'VOUT'],[2,20,0,0,'GND']]);
  }
  const opts={model,nets,cellId:'unit',cellRegions:[{id:'unit',members:Object.keys(nets),contentBox:{minX:20,minY:180,maxX:700,maxY:490}}]};
  return {records,opts};
}
test('join a tied input around the return, using a single common output return',()=>{
  const {records,opts}=fixture(),p=planRailBypass(records,opts);
  assert.equal(opts.model.netflags.filter(f=>!p.drop.has(f.id)).length,5);
  const lines=p.add.map(r=>r.atom);
  assert.ok(lines.every(l=>(l.startX===l.endX)!==(l.startY===l.endY)));
  assert.deepEqual(new Set(lines.map(l=>l.lineGroup)),new Set(['wX10','wX11','wX13','wC11','wC21']));
  assert.equal(lines.filter(l=>l.lineGroup==='wC21'&&l.startY===l.endY).length,1);
  for(const y of [-400,-380])assert.ok(lines.some(l=>l.lineGroup==='wX10'&&l.startX===300&&l.startY===y&&l.endX<300));
});
test('reject a separately driven enable or a shared corridor',()=>{
  const {records,opts}=fixture();
  opts.nets.X1[3]='EN';assert.throws(()=>planRailBypass(records,opts),/tied input/);
  opts.nets.X1[3]='VIN';opts.model.components.push({designator:'X2',pins:[{x:290,y:400}]});
  assert.throws(()=>planRailBypass(records,opts),/shared physical/);
});

test('switched rail joins the sense loop, phase tap and every shunt without label-only hops',()=>{
  for(const n of [0,1,2]){
    const {records,opts}=fixture(n),p=planSwitchingRail(records,opts);
    const wires=p.add.map(({atom:a},i)=>({id:a.lineGroup+'#'+i,line:[a.startX,-a.startY,a.endX,-a.endY]}));
    const path=(id,x,y,px,py)=>assert.ok(shortestWirePath({wires},id,{x,y},{x:px,y:py}),id);
    path('wX10',300,400,520,390);
    path('wX11',300,390,300,380);
    path('wX11',300,390,140,340);
    path('wX14',400,390,460,410);
    path('wX14',400,390,480,390);
    path('wX15',400,400,460,450);
    if(!n)path('wX10',520,390,680,390);
    for(let j=0;j<n;j++)path('wX10',520,390,540+50*j,340);
    for(const i of [4,5])assert.equal(p.edit.get('nwX1'+i).align,'RIGHT_BOTTOM');
  }
});
test('reject unrelated enable, missing phase name, swapped bridge net and shared output',()=>{
  for(const [change,error] of [
    [({opts:o})=>o.nets.X1[3]='EN',/tied input/],
    [({records:r})=>r.splice(r.findIndex(a=>a.head.id==='nwX14'),1),/visible local/],
    [({opts:o})=>o.nets.C2[2]='GND',/bootstrap bridge/],
    [({opts:o})=>o.model.components.push({designator:'X2',pins:[{x:280,y:400}]}),/shared physical/],
  ]){
    const f=fixture(2);change(f);
    assert.throws(()=>planSwitchingRail(f.records,f.opts),error);
  }
});

test('series filter has distinct through paths and downward returns on both sides',()=>{
  const {records,opts}=fixture('filter'),p=planFilterBanks(records,opts);
  const wires=p.add.map(({atom:a},i)=>({id:a.lineGroup+'#'+i,line:[a.startX,-a.startY,a.endX,-a.endY]}));
  const trace=(id,x,px)=>shortestWirePath({wires},id,{x,y:450},{x:px,y:355});
  assert.ok(trace('wL10',150,40));assert.ok(trace('wL10',150,100));
  assert.ok(trace('wL11',190,240));assert.equal(trace('wL10',150,240),null);
  opts.nets.L1[2]='VIN';assert.throws(()=>planFilterBanks(records,opts),/distinct/);
});
test('split output selector builds one sensed junction without merging its inputs',()=>{
  const {records,opts}=fixture('selector'),p=planPriorityRail(records,opts);
  const wires=p.add.map(({atom:a},i)=>({id:a.lineGroup+'#'+i,line:[a.startX,-a.startY,a.endX,-a.endY]}));
  for(const ref of ['R1','R2']){
    const a=p.edit.get(ref);
    assert.ok(shortestWirePath({wires},'wX13',{x:300,y:375},{x:a.x,y:-a.y+(ref==='R1'?-20:20)}));
  }
  assert.equal(p.edit.get('nwX13').align,'LEFT_BOTTOM');
  assert.ok(shortestWirePath({wires},'wX12',{x:300,y:385},{x:100,y:325}));
  assert.ok(shortestWirePath({wires},'wX16',{x:400,y:395},{x:560,y:325}));
  opts.nets.X1[5]='VCC';assert.throws(()=>planPriorityRail(records,opts),/tied mode/);
});
