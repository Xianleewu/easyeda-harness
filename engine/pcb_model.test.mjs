import test from 'node:test';
import assert from 'node:assert/strict';
import {canonicalPcbSource} from './pcb_layout_compile.mjs';
import {verifyAttributes} from './pcb_model.mjs';
import {detachedChildren} from './pcb_cloud_check.mjs';
const record=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom);
const source=record('COMPONENT','live',{x:0,y:0});
test('model changes require exact hidden fields and no electrical or placement changes',()=>{
 const b={id:'live',props:{'3D Model':'m'}};
 const check=(parentId,extra={},base=source)=>verifyAttributes(base+'',source+'\n'+record('ATTR','t',{parentId,key:'3D Model',value:'m',...extra}),b,canonicalPcbSource);
 check('live');
 for(const patch of [{valueVisible:true},{value:'x'},{key:'Device'}])assert.throws(()=>check('live',patch));
 assert.throws(()=>check('other'));
 assert.throws(()=>check('live',{},source.replace('"x":0','"x":1')));
});
test('isolate orphaned pad groups in cloud evidence but preserve every live parent and lone label',()=>{
 const row=id=>record('PAD_NET',JSON.stringify(['PAD_NET',id,'1','a']),{padNet:'n'});
 const label=parentId=>record('ATTR','label',{parentId});
 const live=source+'\n'+row('live');
 const group=[row('old'),label('old')].join('\n');
 const x=detachedChildren(live,live+'\n'+group);
 assert.equal(x.source,live);
 assert.equal(x.detached.length,2);
 assert.equal(detachedChildren(live,live+'\n'+label('old')).detached.length,0);
 assert.equal(detachedChildren(live+'\n'+record('COMPONENT','old',{}),group).detached.length,0);
});
