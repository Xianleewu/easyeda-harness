import {test} from 'node:test';
import assert from 'node:assert/strict';
import {alignCopperProfile} from './pcb_copper_profile.mjs';

function fixture(){
 const rows=[];
 const add=(type,id,atom)=>rows.push({head:{type,id:JSON.stringify([type,...id])},atom});
 for(const layer of [1,2])add('LAYER_PHYS',[layer],{material:'Outer layer thickness 1oz',thickness:2.756});
 for(const weight of [1,2]){
  const ruleState=weight===1?'DEFAULT':'NORMAL',name='copperThickness'+weight+'oz';
  add('RULE',['TRACK',name],{ruleState,ruleContext:{unit:'mm',track:{isOpen:true,content:[
    {layerId:1,stroMin:4*weight,stroDef:10,stroMax:100}]}}});
  add('RULE',['SAFE',name],{ruleState,ruleContext:{unit:'mm',isForAll:'ALL',safeSpacing:[
    {layerId:1,isOpen:true,content:[[4*weight],[6,6]]}]}});
 }
 for(const y of [0,16])add('LINE',[y],{startX:0,endX:40,startY:y,endY:y,layerId:16,width:8,netName:'n'+y});
 return rows;
}
test('outer copper rule pair converge without modifying traces or physical stack',()=>{
 const original=fixture(),{rows,changes}=alignCopperProfile(original,2);
 assert.deepEqual(original,fixture());
 assert.equal(changes.length,2);
 assert.equal(rows[1].atom.thickness,original[1].atom.thickness);
 assert.equal(rows[2].atom.ruleState,'NORMAL');
 assert.equal(rows[5].atom.ruleState,'DEFAULT');
 assert.deepEqual(rows.slice(6),original.slice(6));
 assert.deepEqual(alignCopperProfile(rows,2).changes,[]);
});
test('copper profile rejects unrelated rule deltas, bad layers, local overrides and inner track violations',()=>{
 for(const change of [a=>a[0].atom.thickness=1.378,a=>a[5].atom.ruleContext.safeSpacing[0].content[1][0]=5,
  a=>a[4].atom.ruleContext.track.content[0].stroMin=3,a=>a[6].atom.width=7,
  a=>a[7].atom.startY=14,a=>a.splice(4,1),a=>a.push({head:{type:'RULE_SELECTOR',id:'s'},atom:{ruleKeyValue:{TRACK:'exception'}}})]){
  const rows=fixture();change(rows);assert.throws(()=>alignCopperProfile(rows,2));
 }
});
import {selectRuleDefaults,applyCopperProfile} from './pcb_copper_profile.mjs';
test('only default flags change and unexpected source changes roll back the native group',async()=>{
 const group=family=>Object.fromEntries([1,2].map(n=>['copperThickness'+n+'oz',
   {unit:'mm',isSetDefault:n===1,...(family==='SAFE'?{tables:{1:{content:[[n*.1016]]}}}:{form:{data:{1:{minValue:n*.1016}}}})}]));
 const before={Spacing:{'Safe Spacing':group('SAFE')},Physics:{Track:group('TRACK')}};
 const profile={...alignCopperProfile(fixture(),2),oz:2};
 const next=selectRuleDefaults(before,profile);
 assert.equal(next.Physics.Track.copperThickness2oz.isSetDefault,true);
 assert.equal(before.Physics.Track.copperThickness2oz.isSetDefault,false);
 assert.throws(()=>selectRuleDefaults(next,profile));
 const bad=structuredClone(before);bad.Physics.Track.copperThickness2oz.form.data[1].minValue=0;
 assert.throws(()=>selectRuleDefaults(bad,profile));
 let changed=false,rollbacks=0;
 const run=async code=>{
  if(code.includes('getCurrentRule'))return changed?next:before;
  if(code.includes('getDocumentSource'))return changed?'unexpected':'initial';
  if(code.includes('beginCommandGroup'))return {groupId:1};
  if(code.includes('overwriteCurrent')){changed=true;return true;}
  if(code.includes('rollbackCommandGroup')){rollbacks++;changed=false;return true;}
  throw Error(code);
 };
 await assert.rejects(applyCopperProfile({source:'initial',target:'expected',run,profile,diagnose:()=>{},canonical:v=>v}),/Unexpected native/);
 assert.equal(rollbacks,1);assert.equal(changed,false);
});
import {sameRuleDisplay} from './pcb_copper_profile.mjs';
test('display rounding in a metric spacing table cannot hide an edited value or rule state',()=>{
 const config=(x,state=false)=>({Spacing:{'Safe Spacing':{entry:{unit:'mm',isSetDefault:state,tables:{1:{content:[[x]]}}}}}});
 assert.ok(sameRuleDisplay(config(.17526),config(.17525999999999997)));
 assert.ok(!sameRuleDisplay(config(.17526),config(.175259)));
 assert.ok(!sameRuleDisplay(config(.17526),config(.17526,true)));
});
