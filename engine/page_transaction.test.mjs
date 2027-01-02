import test from 'node:test';
import assert from 'node:assert/strict';
import {validatePagePlan} from './page_transaction.mjs';
test('page operations bind identical page IDs to parent and validated action',()=>{
  const d={uuid:'a',documentType:1,parentProjectUuid:'b'};
  const p={action:'backup',project:'b',page:'a',schematic:'123456789abcdef0',name:'before'};
  validatePagePlan(p,d);validatePagePlan({...p,action:'append'},d);
  validatePagePlan({...p,action:'activate',target:p.schematic},d);
  for(const o of [{page:'z'},{project:'x'},{name:'a/b'},{action:'delete'},{action:'activate'},{schematic:''}])
    assert.throws(()=>validatePagePlan({...p,...o},d),/Page plan/);
});
test('detached schematic deletion binds the exact target and excludes the working sheet',()=>{
 const d={uuid:'a'.repeat(16),parentProjectUuid:'p',documentType:1};
 const p={action:'removeDetached',project:'p',page:d.uuid,schematic:'b'.repeat(16),target:'c'.repeat(16),pages:['d'.repeat(16)],name:'copy'};
 validatePagePlan(p,d);
 for(const fields of [{target:p.schematic},{pages:[]},{pages:[p.page]},{pages:[...p.pages,...p.pages]},{project:'q'}])
   assert.throws(()=>validatePagePlan({...p,...fields},d));
});
test('page retirement requires distinct successor and explicit part inventory',()=>{
 const d={uuid:'a'.repeat(16),parentProjectUuid:'p',documentType:1};
 const p={action:'retirePage',project:'p',page:d.uuid,schematic:'b'.repeat(16),target:'c'.repeat(16),members:['X1'],name:'module'};
 validatePagePlan(p,d);
 for(const f of [{target:d.uuid},{members:[]},{members:['X1','X1']},{page:p.target}])assert.throws(()=>validatePagePlan({...p,...f},d));
});
