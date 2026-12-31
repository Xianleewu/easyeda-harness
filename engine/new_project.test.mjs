import {test} from 'node:test';
import assert from 'node:assert/strict';
import {callGateway} from './bridge_client.mjs';
import {checkProjectNames} from './new_project.mjs';

const inventory=['first','last'];
const request=async(_, {offset})=>({ok:true,offset,total:2,hasMore:!offset,nextOffset:offset+1,
  projects:[{uuid:inventory[offset],friendlyName:'Example-'+offset}]});
test('project preflight checks later pages as well as first page',async()=>{
  await checkProjectNames(request,inventory,'example-2');
  await assert.rejects(checkProjectNames(request,inventory,'EXAMPLE-1'),/exists: last/);
});
test('missing, unbound and stalled inventory cannot authorize creation',async()=>{
  for(const change of [{hasMore:false},{nextOffset:0},{projects:[{uuid:'other',name:'x'}]}])
    await assert.rejects(checkProjectNames(async(...a)=>({...await request(...a),...change}),inventory,'y'));
});
test('semantic project creation is a guarded write',()=>{
  assert.throws(()=>callGateway('eda_project',{action:'create_project'}),/LIVE_WRITE_BLOCKED/);
});

import {assertBlankSheet} from './blank_sheet.mjs';
test('sheet setup refuses drawn objects, other pages and fitted devices',()=>{
  const rec=(type,atom)=>JSON.stringify({type,id:type+atom.key})+'||'+JSON.stringify(atom);
  const attr=key=>rec('ATTR',{parentId:'COMPONENTundefined',key});
  const blank=[rec('DOCHEAD',{uuid:'p',docType:'SCH_PAGE'}),rec('COMPONENT',{}),attr('Title Block'),attr('Page Size')].join('|\n');
  assertBlankSheet(blank,'p');
  for(const r of [attr('Designator'),rec('WIRE',{}),rec('TEXT',{})])
    assert.throws(()=>assertBlankSheet(blank+'|\n'+r,'p'),/empty sheet/);
  assert.throws(()=>assertBlankSheet(blank,'q'),/empty sheet/);
  assert.throws(()=>callGateway('eda_schematic',{action:'set_page_size'}),/LIVE_WRITE_BLOCKED/);
});
import {verifyBlankSheet} from './blank_sheet.mjs';
test('only known hidden sheet binding alignment defaults can be materialized',()=>{
 const page=(extra={})=>[['DOCHEAD',{uuid:'p',docType:'SCH_PAGE'}],['COMPONENT',{}],
  ...['Title Block','Page Size','Symbol'].map(key=>['ATTR',{key,parentId:'1',...(key==='Symbol'?extra:{})}])]
  .map(([type,a],i)=>JSON.stringify({type,id:String(i)})+'||'+JSON.stringify(a)+'|').join('\n');
 const align={symbolAlign:{hAlign:1,vAlign:1}};
 assert.ok(verifyBlankSheet(page(),page(align),'p').pass);
 for(const change of [{...align,valueVisible:true},{...align,value:'changed'},{symbolAlign:{hAlign:2,vAlign:1}}])
   assert.ok(!verifyBlankSheet(page(),page(change),'p').pass);
});
