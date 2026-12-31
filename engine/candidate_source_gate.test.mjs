import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCandidateSource} from './candidate_source_gate.mjs';
const record=(type,id,atom)=>JSON.stringify({type,id})+'||'+JSON.stringify(atom);
const source=(bad=false)=>[
 record('WIRE','local',{}),record('LINE','local-line',{lineGroup:'local',startX:0,startY:0,endX:10,endY:bad?10:0}),
 record('WIRE','remote',{}),record('LINE','remote-line',{lineGroup:'remote',startX:30,startY:0,endX:40,endY:10}),
].join('|\n');
const plan=validate=>({stage:{name:'support',roots:['local']},validate});

test('ordinary offline source validation rejects a source assertion even before token preflight',async()=>{
 await assert.rejects(validateCandidateSource({candidateSource:source()}),/Candidate source assertions failed.*A1/);
});
test('repair accepts an unchanged remote source defect only when its complete cell validates',async()=>{
 let calls=0;
 const result=await validateCandidateSource({baselineSource:source(),candidateSource:source(),repair:true,
  plan:plan(async candidate=>{calls++;assert.equal(candidate,source());return {pass:true};})});
 assert.equal(calls,1);assert.equal(result.pre.findings.length,1);
 assert.equal(result.stagePreflight.source.findings.length,0);
 assert.equal(result.stagePreflight.scope.outsideUnchanged,true);
 assert.equal(result.stagePreflight.deliveryVerified,false);
});
test('repair rejects a broken local source before invoking its validator',async()=>{
 let called=false;
 await assert.rejects(validateCandidateSource({baselineSource:source(),candidateSource:source(true),repair:true,
  plan:plan(()=>{called=true;return {pass:true};})}),/Repair cell source assertions failed.*A1/);
 assert.equal(called,false);
});
test('repair rejects outside edits, absent scopes and validators that fail or return unknown',async()=>{
 await assert.rejects(validateCandidateSource({baselineSource:source(),candidateSource:source().replace('"startX":30','"startX":35'),repair:true,plan:plan(()=>({pass:true}))}),/outside/);
 await assert.rejects(validateCandidateSource({baselineSource:source(),candidateSource:source(),repair:true,plan:{}}),/scope/);
 for(const evidence of [undefined,{pass:false},{pass:1}])await assert.rejects(validateCandidateSource({baselineSource:source(),candidateSource:source(),repair:true,plan:plan(()=>evidence)}),/validation failed/);
});
