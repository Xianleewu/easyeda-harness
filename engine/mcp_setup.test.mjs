import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inspectSetup} from './mcp_setup.mjs';

function local(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mcp setup-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return {PATH:dir, EASYEDA_GATEWAY_DIR:dir};
}

test('clean machine gets official install links and explicit target errors', t => {
  const env = local(t);
  const {config, hints} = inspectSetup(env);
  assert.equal(config, undefined);
  assert.match(hints.join(' '), /4\.1\.70.*EASYEDA_CLI.*run-api-gateway.*EASYEDA_GATEWAY_DIR/);
  assert.throws(() => inspectSetup({...env, EASYEDA_SESSION_ID:'one', EASYEDA_TRANSPORT:'gateway'}), /session/);
});

test('desktop wins PATH discovery and registration preserves argument boundaries', t => {
  const env = local(t);
  const command = join(env.PATH, process.platform === 'win32' ? 'lceda-pro.exe' : 'lceda-pro');
  writeFileSync(command, '', {mode:0o700});
  writeFileSync(join(env.PATH, 'bridge.mjs'), '');
  assert.deepEqual(inspectSetup(env).config.mcpServers['easyeda-desktop'], {command, args:['--mcp','stdio']});
  assert.equal(inspectSetup({...env, EASYEDA_CLI:join(env.PATH,'missing')}).config, undefined);
  assert.equal(inspectSetup({...env, EASYEDA_WINDOW_ID:'one'}).backend, 'gateway');
});

test('Gateway JSON is usable without starting the service or exporting environment values', t => {
  const env = local(t);
  const bridge = join(env.PATH, 'bridge.mjs');
  writeFileSync(bridge, "throw Error('unexpected launch')");
  const script = fileURLToPath(new URL('../scripts/setup-mcp.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [script, '--json'], {
    env:{...env, PRIVATE_VALUE:'never-export', SystemRoot:process.env.SystemRoot}, encoding:'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), {mcpServers:{'easyeda-gateway':{
    command:process.execPath, args:[bridge,'--mcp-stdio'],
  }}});
  assert.equal(inspectSetup({...env, EASYEDA_TRANSPORT:'desktop'}).config, undefined);
});
