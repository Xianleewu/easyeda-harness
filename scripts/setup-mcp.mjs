#!/usr/bin/env node
import {inspectSetup} from '../engine/mcp_setup.mjs';

const args = process.argv.slice(2);
try {
  if (args.length && (args.length !== 1 || args[0] !== '--json'))
    throw Error('Usage: npm run setup:mcp [-- --json]');
  const {backend, hints, config} = inspectSetup();
  if (!config) throw Error(hints.join('\n'));
  if (!args.length) {
    console.log('Local paths only. No MCP server started or agent settings changed.');
    console.log('Selected EASYEDA_TRANSPORT=' + backend);
    console.log(backend === 'desktop'
      ? 'Open the target in EasyEDA Pro >=4.1.70.'
      : 'Enable External Interaction and open Run API Gateway → Start Bridge. Keep the panel open or minimized.');
    console.log('Run npm run doctor and node wf.mjs status. Verify project and document UUIDs.');
    console.log('Optional native agent registration (see docs/getting-started.en.md or docs/getting-started.md):');
  }
  console.log(JSON.stringify(config, null, 2));
} catch (error) {
  console.error(error.message + '\nSee docs/getting-started.md or docs/getting-started.en.md.');
  process.exitCode = 1;
}
