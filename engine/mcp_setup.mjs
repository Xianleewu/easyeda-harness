// Local inspection only. Do not launch the editor or read the Gateway token store.
import {accessSync, constants, statSync} from 'node:fs';
import path from 'node:path';
import {backendFor, editorLaunch} from './editor_mcp.mjs';

function usable(file, mode) {
  try {
    accessSync(file, mode);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function executable(command, env) {
  const paths = path.basename(command) === command
    ? (env.PATH || '').split(path.delimiter).filter(Boolean).map(dir => path.resolve(dir, command))
    : [path.resolve(command)];
  const candidates = process.platform === 'win32'
    ? paths.flatMap(file => path.extname(file) ? [file] : [file + '.exe', file])
    : paths;
  return candidates.find(file => usable(file, constants.X_OK));
}

export function inspectSetup(env = process.env) {
  const requested = backendFor('', env);
  const desktop = editorLaunch('desktop', env);
  const gateway = editorLaunch('gateway', env);
  const cli = executable(desktop.command, env);
  const bridge = path.resolve(gateway.args[0]);
  const hasBridge = usable(bridge, constants.R_OK);
  const hints = [];
  if (!cli && requested !== 'gateway') {
    const alternative = executable('easyeda-pro', env);
    hints.push('Install EasyEDA Pro >=4.1.70 from https://easyeda.com/page/download or set EASYEDA_CLI to its executable'
      + (alternative ? ' (' + alternative + ')' : '') + '.');
  }
  if (!hasBridge && requested !== 'desktop') {
    hints.push('Install https://jlc-ext.com/item/oshwhub/run-api-gateway and export the service package from Connection settings.',
      'Set EASYEDA_GATEWAY_DIR to the extracted directory containing bridge.mjs and config.json.');
  }
  const backend = requested === 'auto' ? (cli ? 'desktop' : 'gateway') : requested;
  if (backend === 'desktop' ? !cli : !hasBridge) return {hints};
  const server = backend === 'desktop'
    ? {...desktop, command: cli}
    : {...gateway, args: [bridge, ...gateway.args.slice(1)]};
  return {backend, hints, config: {mcpServers: {['easyeda-' + backend]: server}}};
}
