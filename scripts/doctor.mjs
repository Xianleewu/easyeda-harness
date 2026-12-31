#!/usr/bin/env node
import {createRequire} from 'node:module';
import {evaluateInstall} from '../engine/install_doctor.mjs';

const offline=process.argv.includes('--offline'),require=createRequire(import.meta.url);
let dependenciesOk=true;for(const name of ['@modelcontextprotocol/sdk/client/index.js','@resvg/resvg-js','elkjs'])try{require.resolve(name);}catch{dependenciesOk=false;}
let bridge=null;
if(!offline)try{
 const {listEdaWindows}=await import('../engine/bridge_client.mjs');
 bridge=(await listEdaWindows()).bridge.health;
}catch(error){console.error(error.message);}
const result=evaluateInstall({nodeMajor:Number(process.versions.node.split('.')[0]),dependenciesOk,bridge,offline});
for(const check of result.checks)console.log(`${check.pass?'✓':'✗'} ${check.id}: ${check.detail}`);
if(!offline&&!result.pass){
  if(!bridge)console.log('  Check EASYEDA_CLI for desktop MCP or EASYEDA_GATEWAY_DIR for extension MCP.');
  if(!bridge?.edaWindowCount)console.log('  Open a desktop session or enable External Interaction in Run API Gateway.');
}
process.exitCode=result.pass?0:1;
