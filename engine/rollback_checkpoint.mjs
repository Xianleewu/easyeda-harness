import {writeFileSync,unlinkSync,existsSync} from 'node:fs';
import path from 'node:path';
import {verifyPersistedSource} from './source_transaction.mjs';

// A candidate readback must never remain the next turn's source after rollback.
// Publish only exact restored source and invalidate the consumed write receipt.
export function publishRollbackReadback({expectedSource,restoredSource,documentUuid,binding,artifactDir,receiptPath}={}){
 const verification=verifyPersistedSource(expectedSource,restoredSource,documentUuid);
 if(!verification.pass)throw Error('Cannot publish a mismatched rollback checkpoint');
 writeFileSync(path.join(artifactDir,'last_commit_after.txt'),restoredSource);
 writeFileSync(path.join(artifactDir,'last-reload-binding.json'),JSON.stringify({...binding,sourceContent:restoredSource,persistence:verification,rolledBack:true},null,2));
 if(receiptPath&&existsSync(receiptPath))unlinkSync(receiptPath);
 return verification;
}

// Recovery of an already saved candidate must replace the old baseline too.
// The next reconnect can then prove the persisted candidate instead of trying
// to bind a source that this successful transaction deliberately replaced.
export function publishSavedReadback({expectedSource,binding,artifactDir,receiptPath}={}){
 const documentUuid=binding?.document?.uuid;
 if(!documentUuid||!binding?.document?.parentProjectUuid||!binding?.windowId||binding.persistence?.pass!==true)
  throw Error('Saved checkpoint requires a verified document/project/source binding');
 const verification=verifyPersistedSource(expectedSource,binding.sourceContent,documentUuid);
 if(!verification.pass)throw Error('Cannot publish a mismatched saved checkpoint');
 writeFileSync(path.join(artifactDir,'last_commit_after.txt'),binding.sourceContent);
 writeFileSync(path.join(artifactDir,'last-reload-binding.json'),JSON.stringify({...binding,persistence:verification},null,2));
 if(receiptPath&&existsSync(receiptPath))unlinkSync(receiptPath);
 return verification;
}
