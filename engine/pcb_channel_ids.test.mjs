import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcilePcbChannels} from './pcb_channel_ids.mjs';

test('channel reconciliation is bijective and cannot mask part, pin or channel drift',()=>{
 const line=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom)+'|\n';
 const base={components:{}};
 let src=line('DOCHEAD',undefined,{docType:'PCB'});
 for(const i of [1,2]){
  const uid='uid'+i,ref='X'+i,attrs={'Unique ID':uid,'Channel ID':'c'+i};
  const props={Designator:ref,Footprint:'f',Device:'d'};
  base.components[uid]={props:{...props,...attrs},pinInfoMap:{1:{net:'s'}}};
  src+=line('COMPONENT',ref,{x:i,y:1,attrs});
  for(const [key,value] of Object.entries(props))src+=line('ATTR',ref+key,{parentId:ref,key,value});
 }
 const current=structuredClone(base);
 current.components.uid1.props['Channel ID']='c2';
 assert.throws(()=>reconcilePcbChannels(src,base,current),/duplicate channel/);
 current.components.uid2.props['Channel ID']='c1';
 const r=reconcilePcbChannels(src,base,current);
 assert.equal(r.changes.length,2);
 assert.equal(reconcilePcbChannels(r.source,current,base).source,src);
 assert.throws(()=>reconcilePcbChannels(r.source,base,current),/Stale/);
 current.components.uid1.pinInfoMap[1].net='t';
 assert.throws(()=>reconcilePcbChannels(src,base,current),/pin drift/);
 assert.throws(()=>reconcilePcbChannels(src.replace('"value":"f"','"value":"g"'),base,base),/binding drift/);
});
