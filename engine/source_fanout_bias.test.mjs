import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planFanoutBias} from './source_fanout_bias.mjs';
import {compileSourcePlan,readRecords} from './source_transaction.mjs';
import {shortestWirePath} from './series_feed_roles.mjs';

test('a split bias bank retains the switch feed and both independent named taps',()=>{
  const records=[],model={components:[],netflags:[],wires:[]},nets={};
  const add=(type,id,atom)=>records.push({head:{type,id,ticket:records.length+1},atom});
  const box=(x,y)=>({minX:x-5,minY:y-5,maxX:x+5,maxY:y+5});
  function part(id,x,y,terms){
    const pins=terms.map(([x,y,rot],i)=>({num:String(i+1),x,y,rot}));
    nets[id]=Object.fromEntries(terms.map((t,i)=>[i+1,t[3]]));
    model.components.push({id,designator:id,pins,x,y,bbox:box(x,y),attrs:[]});
    add('COMPONENT',id,{x,y:-y,rotation:0});
    for(const key of ['Designator','Value'])add('ATTR',id+key,{key,x,y:-y,parentId:id,valueVisible:true});
  }
  function wire(id,x,y,u,v,name){
    add('WIRE',id,{});
    model.wires.push({id,line:[x,y,u,v]});
    add('LINE','l'+id,{lineGroup:id,startX:x,startY:-y,endX:u,endY:-v});
    if(!name)return;
    if(name==='VCC'){
      const f='f'+id;
      model.netflags.push({id:f,net:name,x:u,y:v,bbox:box(u,v+5),nameVisible:true,nameBox:box(u,v+20)});
      add('COMPONENT',f,{x:u,y:-v});add('ATTR','n'+f,{parentId:f,key:'Name',valueVisible:true,x:u,y:-v});
    }else{
      model.netflags.push({wireId:id,x:u,y:v,net:name,kind:'sig'});
      add('ATTR','n'+id,{key:'NET',parentId:id,value:name,x:u,y:-v,valueVisible:true});
    }
  }
  part('X1',350,220,[[300,260,180,'AUX'],[300,200,180,'VCC'],[300,160,180,'DATA'],[400,250,0,'A'],[400,240,0,'B']]);
  wire('a',300,260,250,260,'AUX');wire('b',300,160,250,160,'DATA');wire('p',300,200,250,200,'VCC');
  part('S1',470,155,[[490,155,0,'KEY'],[450,155,180,'GND']]);
  for(const [i,name] of ['KEY','AUX','DATA'].entries()){
    const x=530+i*60;
    part('R'+(i+1),x,175,[[x,195,90,'VCC'],[x,155,270,name]]);
    wire('q'+i,x,155,x-40,155,name);
  }
  wire('feed',530,195,530,245,'VCC');
  for(const x of [590,650]) {
    model.wires.push({id:'feed#'+x,line:[530,195,x,195]});
    add('LINE','bar'+x,{lineGroup:'feed',startX:530,startY:-195,endX:x,endY:-195});
  }
  const opts={model,nets,cellId:'host',biasId:'bank',cellRegions:[{id:'host',members:['X1']},{id:'bank',members:['S1','R1','R2','R3']}]};
  const plan=planFanoutBias(records,opts);
  assert.deepEqual(plan.moved,['R2','R3']);
  const raw=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  const result=readRecords(compileSourcePlan(raw,plan).source);
  const wires=result.filter(r=>r.head.type==='LINE').map(({atom:a},i)=>({id:a.lineGroup+'#'+i,line:[a.startX,-a.startY,a.endX,-a.endY]}));
  for(const [root,y] of [['a',260],['b',160]]){
    assert.ok(shortestWirePath({wires},root,{x:300,y},{x:200,y:y+15}));
    assert.ok(shortestWirePath({wires},'p',{x:300,y:200},{x:200,y:y+55}));
  }
  assert.ok(shortestWirePath({wires},'feed',{x:530,y:195},{x:530,y:245}));
  nets.R3[1]='VDD';
  assert.throws(()=>planFanoutBias(records,opts),/shared rail/);
});
