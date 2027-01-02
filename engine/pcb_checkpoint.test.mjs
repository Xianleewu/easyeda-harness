import test from 'node:test';
import assert from 'node:assert/strict';
import {checkpointCode} from './pcb_checkpoint.mjs';
test('save only the exact captured PCB in the same online tab',async()=>{
  const doc={uuid:'d',parentProjectUuid:'p',tabId:'tab',documentType:3};
  const env={EASYEDA_WINDOW_ID:'w',EASYEDA_DOCUMENT_UUID:'d',EASYEDA_PROJECT_UUID:'p'};
  const ctx={windowId:'w',document:doc},snap={document:doc,drc:{verified:true}};
  const src='{"type":"DOCHEAD"}||{"uuid":"d"}\n{"type":"LINE"}||{}';
  const code=checkpointCode(ctx,snap,src,env);
  const run=new Function('eda','return (async()=>{'+code+'})()');
  let saves=0,source=src,active=doc;
  const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>active},sys_Environment:{isOnlineMode:()=>true},
    sys_FileManager:{getDocumentSource:async()=>source},pcb_Document:{save:async()=>++saves}};
  assert.throws(()=>checkpointCode(ctx,snap,src,{...env,EASYEDA_WINDOW_ID:'other'}),/bound/);
  active={...doc,parentProjectUuid:'other'};
  await assert.rejects(run(eda),/identity/);
  active=doc;source+='changed';
  await assert.rejects(run(eda),/since capture/);
  source=src;assert.equal(await run(eda),1);
});
import {checkpointResidue} from './pcb_checkpoint.mjs';
test('retired pad record needs the same unique replacement in snapshot, editor and cloud',()=>{
  const snap={components:[{id:'c',pads:[{number:'1',id:'cnew',net:'N'}]}]};
  const line=net=>JSON.stringify({type:'PAD_NET',id:JSON.stringify(['PAD_NET','c','1','new'])})+'||'+JSON.stringify({padNet:net});
  const stale=[{id:JSON.stringify(['PAD_NET','c','1','old']),type:'PAD_NET',actual:{partitionId:'',padLen:null,propagationDelay:null,attrsMap:{}}}];
  assert.ok(checkpointResidue(stale,snap,line('N'),line('N')));
  for(const other of [line('M'),'',line('N')+'\n'+line('N')])
    assert.ok(!checkpointResidue(stale,snap,line('N'),other));
  assert.ok(!checkpointResidue([{type:'LAYER',id:'["LAYER",91]',actual:{layerType:'CUSTOM',use:true,show:false}}],snap,'',''));
  assert.ok(!checkpointResidue([{type:'RULE_SELECTOR',id:'["RULE_SELECTOR",["NET",""]]',actual:{ruleOrder:4}}],snap,'',''));
});
