import {test} from 'node:test';
import assert from 'node:assert/strict';
import {catalogTerm,catalogSearch,catalogReadCode} from './catalog_term.mjs';
test('catalog binds library results to the active schematic or PCB on both sides of lookup',async()=>{
  const env={EASYEDA_PROJECT_UUID:'project',EASYEDA_DOCUMENT_UUID:'sheet'};
  const doc={uuid:'sheet',parentProjectUuid:'project',documentType:3};
  const run=async(args,first,last=first)=>{
    const read=[first,last];
    const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>read.shift()},
      lib_Device:{search:async(...a)=>a,getByLcscIds:async ids=>ids}};
    return Function('eda','return (async()=>{'+catalogReadCode(args,env)+'})()')(eda);
  };
  assert.deepEqual(await run(['c12'],doc),['C12']);
  assert.deepEqual(await run(['--keyword','sample','--page','2'],{...doc,documentType:1}),
    ['sample',undefined,undefined,undefined,25,2]);
  for(const change of [{uuid:'wrong'},{parentProjectUuid:'other'},{documentType:2}]){
    await assert.rejects(run(['C1'],{...doc,...change}),/mismatch/);
    await assert.rejects(run(['--mpn','sample'],doc,{...doc,...change}),/changed/);
  }
  for(const args of [[],['C1;'],['--mpn','a"']])assert.throws(()=>catalogReadCode(args,env));
});
test('catalog search can inspect later pages without changing the query or accepting extra arguments',()=>{
  assert.deepEqual(catalogSearch(['--keyword','通用 件']),{term:'通用 件',page:1});
  assert.deepEqual(catalogSearch(['--mpn','AB-10','--page','13']),{term:'AB-10',page:13});
  for(const extra of [['--page'],['--other','2'],['--page','2','3'],...['0','-1','02',' 1','2.1','1e2','1);','9007199254740992'].map(n=>['--page',n])])
    assert.throws(()=>catalogSearch(['--keyword','通用',...extra]),/--page/);
  assert.throws(()=>catalogSearch(['--other','abc']));
  assert.throws(()=>catalogSearch(['--mpn','abc"','--page','2']));
});
test('localized catalog terms are keywords only and have bounded length',()=>{
  assert.equal(catalogTerm(['--keyword','通用 2.0']),'通用 2.0');
  assert.equal(catalogTerm(['--mpn','ABC-10']),'ABC-10');
  assert.throws(()=>catalogTerm(['--mpn','通用']));
  for(const bad of ['a\nb','a"', '甲'.repeat(81)])assert.throws(()=>catalogTerm(['--keyword',bad]));
});
