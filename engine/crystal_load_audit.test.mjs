import {test} from 'node:test';
import assert from 'node:assert/strict';
import {auditCrystalLoad} from './crystal_load_audit.mjs';

const profile=()=>({
 targetPf:12,frequencyMHz:8,temperatureSwingK:70,
 branches:[0,1].map(i=>({ref:'C'+(i+1),net:'node'+i,internalPf:10,capPf:8,tolerancePct:5,
   voltageRating:25,voltagePeak:3,ppmPerK:30,source:'component sheet'})),
});
function fixture(){
 const components=[0,1].map(i=>({designator:'C'+(i+1),x:100*i,y:0,pins:[{num:'a'},{num:'b'}]}));
 const nets=Object.fromEntries(components.map(({designator:r},i)=>[r,{a:'node'+i,b:'return'}]));
 return {components,nets,ground:'return'};
}
test('account for internal capacitance before series combination and stray allowance',()=>{
 const result=auditCrystalLoad(profile(),fixture());
 assert.equal(result.findings.length,0);
 assert.equal(result.requiredStrayPf.nominal,3);
 assert.ok(result.requiredStrayPf.min<2.8&&result.requiredStrayPf.max>3.2);
 assert.equal(result.externalOmittedStrayPf,7);
 assert.ok(result.branches.every(r=>r.rmsMilliamp>0));
 const asymmetric=profile();asymmetric.branches[1].internalPf=28;
 assert.equal(auditCrystalLoad(asymmetric,fixture()).requiredStrayPf.nominal,0);
});
test('flag impossible loads, swapped terminals and overstress at the offending part',()=>{
 const p=profile(),f=fixture();p.targetPf=5;p.branches[1].voltagePeak=30;
 f.nets.C2.a='node0';
 const r=auditCrystalLoad(p,f);
 assert.deepEqual(r.findings.map(v=>v.kind).sort(),['excess-load-capacitance','load-voltage-rating','wrong-load-branch']);
 assert.deepEqual(r.findings.find(i=>i.kind==='wrong-load-branch').at,[100,0]);
});
test('missing evidence, duplicate terminals, nonfinite and unitless zero values fail closed',()=>{
 for(const mutate of [p=>p.branches[1].source='',p=>p.branches[0].internalPf=null,
   p=>p.branches[0].capPf=Infinity,p=>p.branches[0].net='node1',p=>p.branches[1].ref='C1',
   p=>p.branches[0].tolerancePct=100,p=>p.frequencyMHz=0]){
  const p=profile();mutate(p);
  assert.throws(()=>auditCrystalLoad(p,fixture()));
 }
});
