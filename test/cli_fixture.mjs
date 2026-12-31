import {copyFileSync,mkdirSync,realpathSync,symlinkSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// A project-local TMPDIR puts synthetic evidence inside the checkout. Run
// an isolated CLI entrypoint beside it so the real private-directory guard
// stays enabled. The enclosing fixture removes this directory on teardown.
export function workflowCli(dir){
  const repo=realpathSync(fileURLToPath(new URL('../',import.meta.url)));
  if(!realpathSync(dir).startsWith(repo+path.sep))return path.join(repo,'wf.mjs');
  const cli=path.join(dir,'checkout');
  mkdirSync(cli);
  for(const file of ['wf.mjs','assert_source.mjs'])copyFileSync(path.join(repo,file),path.join(cli,file));
  symlinkSync(path.join(repo,'engine'),path.join(cli,'engine'),'junction');
  return path.join(cli,'wf.mjs');
}
