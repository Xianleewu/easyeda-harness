import test from 'node:test';
import assert from 'node:assert/strict';
import {splitUnitPins,verifiedRemoteNets} from './candidate_preflight.mjs';

test('preserve only independently identified pins of other units of a split symbol',()=>{
 const doc=rows=>rows.map(([type,id,atom])=>JSON.stringify({type,id})+'||'+JSON.stringify(atom)+'|').join('\n');
 const props={Designator:'X','Unique ID':'ch',Symbol:'s',Device:'d'};
 const raw={projectId:'p',components:{ch:{props,pinInfoMap:{1:{net:'a'},2:{net:'b'}}}}};
 const sheet=partId=>doc([['COMPONENT','i',{partId}],...Object.entries(props).map(([key,value])=>['ATTR',key,{key,value,parentId:'i'}])]);
 const symbol=doc([['DOCHEAD',undefined,{docType:'SYMBOL',uuid:'s'}],...['a','b'].flatMap((partId,i)=>[
  ['PART',partId,{}],['PIN','p'+i,{partId}],['ATTR','n'+i,{partId,parentId:'p'+i,key:'Pin Number',value:String(i+1)}]])]);
 const geom={components:[{id:'i',designator:'X',pins:[{num:'1'}]}],sheetEvidence:{attrs:[{key:'@Page Count',value:2}]}};
 const run=(source=symbol,unit='a',remote='b')=>splitUnitPins({X:source},raw,geom,sheet('a'),sheet(unit),{X:{1:'a',2:remote}});
 assert.deepEqual(run(),{local:{X:{1:'a'}},remote:{X:{2:'b'}}});
 for(const fail of [()=>run(symbol,'b'),()=>run(symbol,'a','changed'),()=>run(symbol.replace('"uuid":"s"','"uuid":"other"')),()=>run(symbol.replace('"value":"2"','"value":"1"'))])assert.throws(fail,/Unverified split/);
 geom.components[0].pins=[];
 assert.throws(()=>run(),/Unverified split/);
});

test('same-sheet units require immutable binding and disjoint measured pin sets for each part',()=>{
 const doc=rows=>rows.map(([type,id,atom])=>JSON.stringify({type,id})+'||'+JSON.stringify(atom)+'|').join('\n');
 const props={Designator:'X','Unique ID':'uid',Symbol:'s',Device:'d'};
 const raw={projectId:'pr',components:{uid:{props,pinInfoMap:{1:{net:'a'},2:{net:'b'},3:{net:'c'}}}}};
 const nets={X:{1:'a',2:'b',3:'c'}};
 const sheet=(ids=['a','b'])=>doc(ids.flatMap((partId,i)=>[['COMPONENT','i'+i,{partId}],
  ...Object.entries(props).map(([key,value])=>['ATTR',key+i,{parentId:'i'+i,key,value}])]));
 const symbol=doc([['DOCHEAD',undefined,{docType:'SYMBOL',uuid:'s'}],...['a','b','c'].flatMap((partId,i)=>[
  ['PART',partId,{}],['PIN','p'+i,{partId}],['ATTR','n'+i,{partId,parentId:'p'+i,key:'Pin Number',value:String(i+1)}]])]);
 const geom={sheetEvidence:{attrs:[{key:'@Page Count',value:2}]},components:[0,1].map(i=>({id:'i'+i,designator:'X',
  attrs:[{key:'Unique ID',value:'uid'}],pins:[{num:i+1}]}))};
 const check=(after=sheet(),symbols={X:symbol})=>verifiedRemoteNets(raw,geom,sheet(),after,nets,symbols);
 assert.deepEqual(check(),{});
 assert.deepEqual(splitUnitPins({X:symbol},raw,geom,sheet(),sheet(),nets),{local:{X:{1:'a',2:'b'}},remote:{X:{3:'c'}}});
 assert.throws(()=>check(sheet(),{}),/sheet identity/);
 for(const ids of [['a','a'],['b','a'],['a'],['a','b','c']])assert.throws(()=>check(sheet(ids)),/Unverified split/);
 geom.components.reverse().forEach((c,i)=>c.pins[0].num=i+1);
 assert.throws(()=>check(),/Unverified split/);
});
