import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {publishRollbackReadback,publishSavedReadback} from './rollback_checkpoint.mjs';
import {spawnSync} from 'node:child_process';

test('the workflow rejects a misspelled repair flag before bridge access or any write',()=>{
 const run=spawnSync(process.execPath,[new URL('../wf.mjs',import.meta.url).pathname,'commit','/missing/transform.mjs'],{
  env:{...process.env,REPAIR_STAGE:'1'},encoding:'utf8'});
 assert.equal(run.status,1);assert.match(run.stderr,/Unknown REPAIR_STAGE; use EASYEDA_REPAIR_STAGE=1/);
 assert.doesNotMatch(run.stderr,/bridge|断开|connected|ENOENT/);
});

test('exact rollback replaces the rejected candidate checkpoint and invalidates its write receipt',()=>{
 const artifactDir=mkdtempSync(path.join(tmpdir(),'rollback-checkpoint-')),receiptPath=path.join(artifactDir,'receipt.json');
 const source='{"type":"DOCHEAD"}||{"uuid":"document","docType":"SCH_PAGE"}';
 writeFileSync(receiptPath,'{}');writeFileSync(path.join(artifactDir,'last_commit_after.txt'),'rejected candidate');
 const options={artifactDir,receiptPath,documentUuid:'document',binding:{windowId:'restored-window'},expectedSource:source,restoredSource:source};
 assert.equal(publishRollbackReadback(options).pass,true);
 assert.equal(readFileSync(path.join(artifactDir,'last_commit_after.txt'),'utf8'),source);
 assert.equal(JSON.parse(readFileSync(path.join(artifactDir,'last-reload-binding.json'))).windowId,'restored-window');
 assert.equal(existsSync(receiptPath),false);
 assert.throws(()=>publishRollbackReadback({...options,restoredSource:source+'\n{"type":"TEXT","id":"residual"}||{"text":"unrestored"}'}),/mismatched/);
 assert.equal(readFileSync(path.join(artifactDir,'last_commit_after.txt'),'utf8'),source);
});

test('saved recovery publishes only exact bound source and invalidates the old baseline receipt',()=>{
 const artifactDir=mkdtempSync(path.join(tmpdir(),'saved-checkpoint-')),receiptPath=path.join(artifactDir,'receipt.json');
 const expectedSource='{"type":"DOCHEAD"}||{"uuid":"document","docType":"SCH_PAGE"}';
 const binding={windowId:'replacement',document:{uuid:'document',parentProjectUuid:'project'},sourceContent:expectedSource,persistence:{pass:true}};
 writeFileSync(receiptPath,'{}');writeFileSync(path.join(artifactDir,'last_commit_after.txt'),'old baseline');
 const options={expectedSource,binding,artifactDir,receiptPath};
 for(const change of [{sourceContent:expectedSource+'\n{"type":"TEXT","id":"extra"}||{"text":"drift"}'},
  {persistence:{pass:false}},{document:{uuid:'document'}}]){
  assert.throws(()=>publishSavedReadback({...options,binding:{...binding,...change}}),/checkpoint/);
  assert.equal(readFileSync(path.join(artifactDir,'last_commit_after.txt'),'utf8'),'old baseline');
  assert.equal(existsSync(receiptPath),true);
 }
 assert.equal(publishSavedReadback(options).pass,true);
 assert.equal(readFileSync(path.join(artifactDir,'last_commit_after.txt'),'utf8'),expectedSource);
 assert.equal(JSON.parse(readFileSync(path.join(artifactDir,'last-reload-binding.json'))).windowId,'replacement');
 assert.equal(existsSync(receiptPath),false);
});
