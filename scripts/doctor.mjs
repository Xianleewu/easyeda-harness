#!/usr/bin/env node
import {createRequire} from 'node:module';
import {evaluateInstall} from '../engine/install_doctor.mjs';

const offline=process.argv.includes('--offline'),require=createRequire(import.meta.url);
let dependenciesOk=true;for(const name of ['@modelcontextprotocol/sdk/client/index.js','@resvg/resvg-js','elkjs'])try{require.resolve(name);}catch{dependenciesOk=false;}
let bridge=null, connectionError;
if(!offline)try{
 const {listEdaWindows}=await import('../engine/bridge_client.mjs');
 const {withEditorWorkflow}=await import('../engine/editor_mcp.mjs');
 bridge=(await withEditorWorkflow(listEdaWindows)).bridge.health;
}catch(error){connectionError=error.code;console.error(error.message);}
const result=evaluateInstall({nodeMajor:Number(process.versions.node.split('.')[0]),dependenciesOk,bridge,offline});
for(const check of result.checks)console.log(`${check.pass?'✓':'✗'} ${check.id}: ${check.detail}`);
if(!offline&&!result.pass){
  if(!dependenciesOk)console.log('  Run npm ci before MCP setup.');
  else if(!bridge)console.log('  Run npm run setup:mcp for official installation links and stdio paths.');
  if(connectionError==='EDA_NOT_CONNECTED'||(bridge?.service==='gateway-mcp'&&!bridge.edaWindowCount))
    console.log('  Enable External Interaction, then Run API Gateway → Start Bridge. Keep its panel open or minimized.');
  if(bridge?.service==='desktop-mcp'&&!bridge.edaWindowCount)
    console.log('  Open the target project in EasyEDA Pro. Check session visibility and TMPDIR on Linux.');
  console.log('  See docs/getting-started.md or docs/getting-started.en.md.');
}
process.exitCode=result.pass?0:1;
