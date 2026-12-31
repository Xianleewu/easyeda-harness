import test from 'node:test';
import assert from 'node:assert/strict';
import {visiblePinSegments,visibleFlagTerminalSegments,flagTerminalWireFindings} from './pin_geometry.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {checkWireThruText,checkNoThru,checkFlagAlign} from './token_conformance.mjs';

test('visible shafts point inward on all four outward terminal axes',()=>{
  const model={components:[{designator:'A1',pins:[0,90,180,270].map((rot,i)=>({num:String(i+1),rot,len:10,x:50,y:50}))}]};
  assert.deepEqual(visiblePinSegments(model).map(p=>p.line),[
    [50,50,40,50],[50,50,50,40],[50,50,60,50],[50,50,50,60]]);
  assert.throws(()=>visiblePinSegments({components:[{designator:'A1',pins:[{num:'1',x:0,y:0,len:10}]}]}),/Incomplete visible pin/);
});

test('measured glyph-to-anchor gaps recover terminal shafts on all four sides without assumed flag rotation or pin length',()=>{
  const make=(id,bbox)=>({id,net:'GND',x:30,y:40,bbox});
  const flags=[make('left',{minX:10,maxX:20,minY:30,maxY:50}),make('right',{minX:40,maxX:50,minY:30,maxY:50}),
    make('down',{minX:20,maxX:40,minY:20,maxY:30}),make('up',{minX:20,maxX:40,minY:50,maxY:60})];
  assert.deepEqual(visibleFlagTerminalSegments({netflags:flags}).map(p=>p.line),[[30,40,20,40],[30,40,40,40],[30,40,30,30],[30,40,30,50]]);
  assert.deepEqual(visibleFlagTerminalSegments({netflags:[{...flags[0],kind:'sig'},{...flags[0],bbox:{minX:20,maxX:40,minY:30,maxY:50}}]}),[]);
  assert.throws(()=>visibleFlagTerminalSegments({netflags:[{...flags[0],x:null}]}),/Incomplete flag terminal/);
});

test('flag shaft intersections report exact coordinates and source roots while a normal anchor termination remains legal',()=>{
  const flag={id:'flag',net:'GND',x:30,y:40,bbox:{minX:10,maxX:20,minY:30,maxY:50}};
  const base={components:[],netflags:[flag],wires:[{id:'return',net:'',line:[40,40,30,40]}]};
  assert.deepEqual(flagTerminalWireFindings(base),[]);
  const model={...base,wires:[...base.wires,{id:'signal#0',net:'PHASE_A',line:[25,30,25,50]}]};
  const [d]=checkNoThru(model).deviations;
  assert.equal(d.kind,'wire-through-flag-terminal');assert.deepEqual(d.at,[25,40]);assert.equal(d.wireId,'signal');
  assert.deepEqual(d.terminalSegment,[30,40,20,40]);
  assert.equal(flagTerminalWireFindings({...base,wires:[{id:'parallel',net:'GND',line:[22,40,28,40]}]}).length,1,'same-net ink crossing remains a visual defect');
  assert.equal(flagTerminalWireFindings({...base,wires:[{id:'boundary',line:[20,20,20,60]}]}).length,0,'glyph edge is checked separately');
});

test('flag terminal shafts are also measured text keepouts',()=>{
  const model={components:[],wires:[],netflags:[{id:'flag',net:'GND',x:30,y:40,bbox:{minX:10,maxX:20,minY:30,maxY:50}}],
    texts:[{id:'caption',bbox:{minX:22,maxX:28,minY:38,maxY:42}}]};
  const d=checkWireThruText(model).deviations[0];
  assert.equal(d.kind,'flag-terminal-through-text');assert.equal(d.id,'flag');assert.deepEqual(d.segment,[30,40,20,40]);
});

test('source names belong to their closest numbered support terminal and actual horizontal free-end side',()=>{
  const owner={id:'owner',designator:'U7',bbox:{minX:10,maxX:80,minY:100,maxY:150},pins:[{num:'1',x:0,y:120},{num:'2',x:0,y:110}]};
  const support={id:'support',designator:'Y7',bbox:{minX:10,maxX:30,minY:0,maxY:30},pins:[{num:'1',x:5,y:20},{num:'2',x:35,y:10}]};
  const wires=[['a',[0,120,-20,120]],['a',[-20,120,-20,20]],['a',[-20,20,5,20]],['a',[-20,20,-25,20]],
    ['b',[0,110,-10,110]],['b',[-10,110,-10,40]],['b',[-10,40,50,40]],['b',[50,40,50,10]],['b',[50,10,35,10]],['b',[50,10,60,10]]]
    .map(([id,line],i)=>({id:id+'#'+i,line}));
  const flags=[{kind:'sig',wireId:'a',net:'PHASE_A',x:-25,y:20},{kind:'sig',wireId:'b',net:'PHASE_B',x:60,y:10}];
  assert.equal(checkFlagAlign({components:[owner,support],wires,netflags:flags}).conform,true,
    'names on opposite support sides do not form an upstream bottom row');
  const sameOwner={components:[owner],netflags:[flags[0],{...flags[1],x:-40}],wires:[...wires.filter(w=>!w.id.startsWith('b#')),
    {id:'b#0',line:[0,110,-10,110]},{id:'b#1',line:[-10,110,-10,10]},{id:'b#2',line:[-10,10,-40,10]}]};
  const d=checkFlagAlign(sameOwner).deviations.find(d=>d.kind==='same-side-signal-axis-spread');
  assert.equal(d.component,'U7');assert.equal(d.side,'left');assert.equal(d.axis,'x');assert.equal(d.spread,15);
});

test('candidate geometry retains pin length and transforms the shaft orientation',()=>{
  const c={x:0,y:0,rotation:0,mirror:false,pins:[{num:'1',x:30,y:0,rot:0,len:10}],attrs:[]};
  const local=localGeom(c),placed=placeGeom(local,50,60,90,false);
  assert.equal(placed.pins[0].rot,90);
  assert.equal(placed.pins[0].len,10);
  assert.deepEqual(visiblePinSegments({components:[{designator:'A1',pins:placed.pins}]}).map(p=>p.line),[[50,90,50,80]]);
  const mirror=placeGeom(local,50,60,0,true);
  assert.equal(mirror.pins[0].rot,180);
  assert.deepEqual(visiblePinSegments({components:[{designator:'A1',pins:mirror.pins}]}).map(p=>p.line),[[20,60,30,60]]);
});

test('text at a clear wire endpoint can still intersect its visible symbol pin',()=>{
  const model={components:[{designator:'A1',bbox:{minX:10,minY:20,maxX:40,maxY:40},
    pins:[{num:'2',x:30,y:10,rot:270,len:10}],attrs:[
      {key:'Comment',valueVisible:true,bbox:{minX:20,minY:10,maxX:38,maxY:17}}]}],
    wires:[{net:'GND',line:[30,0,30,10]}]};
  const finding=checkWireThruText(model).deviations;
  assert.deepEqual(finding,[{kind:'pin-through-text',component:'A1',pin:'2',text:'attr:A1.Comment',net:'',
    segment:[30,10,30,20],textBox:{minX:20,minY:10,maxX:38,maxY:17}}]);
  model.components[0].attrs[0].bbox={minX:10,minY:10,maxX:30,maxY:17};
  assert.equal(checkWireThruText(model).conform,true,'edge contact is allowed');
});
