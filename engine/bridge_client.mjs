import { readFileSync, writeFileSync, realpathSync } from 'node:fs';

import { homedir } from 'node:os';
import path from 'node:path';

import {backendFor,withEditor} from './editor_mcp.mjs';
export {gatewayPath} from './editor_mcp.mjs';

const readActions = new Set([
  'eda_project.get_status','eda_project.list_projects','eda_check.get_netlist',
  'eda_check.run_drc','eda_check.get_unrouted','eda_schematic.get_snapshot',
  'eda_pcb.get_snapshot','eda_pcb.get_stackup','eda_library.get_source',
]);
const transactionActions = new Map([
  ['eda_project.create_project','api-transaction'],['eda_project.save_document','api-transaction'],
  ['eda_project.close_document','api-transaction'],['eda_project.open_page','api-transaction'],
  ['eda_schematic.set_page_size','api-transaction'],['eda_pcb.import_changes','pcb-transaction'],
  ['eda_pcb.set_layers','pcb-transaction'],['eda_pcb.set_stackup','pcb-transaction'],
]);
const readMethods = new Set(['sys_Environment.isOnlineMode','dmt_Team.getAllTeamsInfo',
  'dmt_Project.getAllProjectsUuid','dmt_SelectControl.getCurrentDocumentInfo',
  'dmt_Board.getAllBoardsInfo','sys_FileManager.getDocumentSource']);

export function callGateway(tool,args={},timeoutMs=120000,writeContext='') {
  const action=tool+'.'+args.action;
  if (!(tool==='eda_context' || tool==='eda_api' || tool==='eda_task' ||
      (tool==='eda_call' && readMethods.has(args.className+'.'+args.method)) ||
      readActions.has(action) || (writeContext && transactionActions.get(action)===writeContext)))
    throw Error('LIVE_WRITE_BLOCKED: unsupported or unauthorized Gateway action');
  if (transactionActions.has(action) && !args.window) throw Error('Gateway write requires a pinned window');
  if (args.window?.startsWith('desktop:')) throw Error('Gateway action requires a Gateway clientId');
  return withEditor('gateway',async ({call})=>decodeGatewayReply(await call(tool,args,timeoutMs)));
}

export function runtimeWindows(context) {
  return (context.windows ?? [context.window]).filter(w=>w?.online && w.consumer===true && w.clientId)
    .map(w=>({...w,connected:true,windowId:w.clientId}));
}

async function connected(editor,timeoutMs) {
  if(editor.gateway) return runtimeWindows(await editor.call('eda_context',{},timeoutMs));
  const sessions=await editor.command('session.list',{},timeoutMs);
  if(!Array.isArray(sessions))throw Error('Invalid desktop MCP session list');
  return sessions.filter(s=>s.status==='alive' && s.sessionId!=null)
    .map(s=>({connected:true,windowId:'desktop:'+s.sessionId,sessionId:s.sessionId,mode:s.mode,origin:s.origin}));
}

function describe(editor,windows) {
  return {health:{service:editor.gateway?'gateway-mcp':'desktop-mcp',
    edaConnected:windows.length>0,edaWindowCount:windows.length}};
}

export async function listEdaWindows({timeoutMs=15000}={}) {
  return withEditor(backendFor(),async editor=>{
    const windows=await connected(editor,timeoutMs);
    return {bridge:describe(editor,windows),windows};
  });
}

function selectedWindow(windows,windowId) {
  const matches=windows.filter(w=>!windowId||w.windowId===windowId);
  if (matches.length!==1) throw Error('MCP_WINDOW_REQUIRED: select one connected target with wf status');
  return matches[0];
}

export function decodeGatewayReply(data, root = path.join(homedir(), '.config/easyeda-gateway/blobs')) {
	if (data?.__largeResult !== true) return data;
	const file = realpathSync(data.path);
	if (path.dirname(file) !== realpathSync(root)) throw Error('GATEWAY_BLOB_OUTSIDE_ROOT');
	const bytes = readFileSync(file);
	if (bytes.length !== data.bytes) throw Error('GATEWAY_BLOB_SIZE_MISMATCH');
	return JSON.parse(bytes.toString('utf8'));
}

const WRITE_CONTEXTS = new Set([
	'source-transaction', 'catalog-seed', 'api-transaction',
	'delivery-transaction', 'rollback-transaction', 'pcb-transaction',
]);

const MUTATION_SIGNATURES = [
  /\b(?:sch|pcb)_Source\w*\.(?:add|remove|replace|update|set|create|delete|modify)\w*\s*\(/,
  /\bpcb_Document\.(?:startAutoRouting|cancelAutoJob)\s*\(/,
 /\bpcb_Drc\.(?:create|modify|delete|add|remove)\w*\s*\(/,
 /\b(?:pcb_Layer\.setTheNumberOfCopperLayers|pcb_PrimitivePour\.rebuildAllCopperRegions)\s*\(/,
	/\bpcb_Document\.(?:beginCommandGroup|commitCommandGroup|rollbackCommandGroup|undoLastCommandGroup|redoLastCommandGroup)\s*\(/,
	/\bsetDocumentSource\s*\(/,
	/\b(?:sch|pcb)_Document\.save\s*\(/,
	/\bpcb_Document\.(?:importChanges|autoRouting|clearRouting|importAutoRouteJsonFile|importAutoRouteSesFile)\s*\(/,
	/\b(?:sch|pcb)_Primitive[A-Za-z0-9_]*\.(?:create|delete|modify|update)\w*\s*\(/,
	/\bdmt_(?:Schematic|Pcb|Board)[A-Za-z0-9_]*\.(?:create|delete|copy|modify|update|rename)\w*\s*\(/,
	/\bdmt_Project\.(?:create|delete|copy|modify|update|rename|move)[A-Za-z0-9_]*\s*\(/,
	/\bsys_FileManager\.(?:importProjectByProjectFile|importLibrary)\s*\(/,
	/\blib_[A-Za-z0-9_]+\.(?:create|copy|delete|modify|updateDocumentSource)\s*\(/,
];

export function bridgeMutationSignatures(code) {
	const source = String(code || '');
	return MUTATION_SIGNATURES.filter(re => re.test(source)).map(re => re.source);
}

export function assertBridgeWriteAuthorized(code, writeContext = '') {
	const signatures = bridgeMutationSignatures(code);
	if (!signatures.length) return { mutating: false, signatures: [] };
	if (!WRITE_CONTEXTS.has(writeContext)) {
		throw new Error('LIVE_WRITE_BLOCKED: mutating EasyEDA calls must run inside wf commit, wf seed, or wf api transaction');
	}
	return { mutating: true, signatures };
}

export function assertBridgeWindow(requestedWindowId, body) {
	const requested = String(requestedWindowId || '');
	const actual = String(body?.windowId || '');
	if (requested && actual !== requested) {
		throw new Error(`BRIDGE_WINDOW_MISMATCH: requested ${requested}, received ${actual || '<missing>'}`);
	}
	return actual;
}

// Composite operations keep their source/identity guards inside one editor
// invocation. A JSON envelope prevents Gateway array summaries from silently
// discarding pins, attributes or DRC rows.
export async function executeCode(code,{
  windowId=process.env.EASYEDA_WINDOW_ID||'',timeoutMs=120000,writeContext='',
}={}) {
  const {mutating}=assertBridgeWriteAuthorized(code,writeContext);
  const requested=windowId || process.env.EASYEDA_WINDOW_ID ||
    (process.env.EASYEDA_SESSION_ID?'desktop:'+process.env.EASYEDA_SESSION_ID:'');
  return withEditor(backendFor(requested),async editor=>{
    const win=selectedWindow(await connected(editor,timeoutMs),requested);
    const id=win.windowId;
    const script=String(code||'').replace(/^\uFEFF/,'');
    const method=/^\s*return await eda\.(\w+)\.(\w+)\(\);?\s*$/.exec(script);
    let value;
    if(editor.gateway && method && readMethods.has(method[1]+'.'+method[2]) &&
       method[1]!=='sys_FileManager') {
      value=decodeGatewayReply(await editor.call('eda_call',{window:id,className:method[1],method:method[2],args:[]},timeoutMs));
    } else {
      const wrapped=`const value=await(async()=>{\n${script}\n})();return {workflowResponse:true,json:JSON.stringify({value})};`;
      const reply=editor.gateway ?
        decodeGatewayReply(await editor.call('eda_script',{window:id,intent:mutating?writeContext:'Workflow inspection',code:wrapped},timeoutMs)) :
        await editor.command('invoke',{session:id.slice('desktop:'.length),code:wrapped,timeout:timeoutMs},timeoutMs+1500);
      if(reply?.workflowResponse!==true || typeof reply.json!=='string') throw Error('MCP_INVALID_SCRIPT_RESPONSE');
      try { value=JSON.parse(reply.json).value; }
      catch { throw Error('MCP_TRUNCATED_SCRIPT_RESPONSE'); }
    }
    const body={success:true,windowId:id,result:value};
    assertBridgeWindow(requested,body);
    return {bridge:describe(editor,[win]),body,result:value};
  });
}

export async function executeJsFile(jsFile, options = {}) {
	const code = readFileSync(jsFile, 'utf8');
	return executeCode(code, options);
}

export async function saveJsonResult({ jsFile, outFile, ...options }) {
	const { result } = await executeJsFile(jsFile, options);
	writeFileSync(outFile, JSON.stringify(result, null, 2), 'utf8');
	return result;
}

export async function saveImageResult({ jsFile, outFile, ...options }) {
	const { result } = await executeJsFile(jsFile, options);
	if (!result?.b64) throw new Error('NO_IMAGE_B64');
	writeFileSync(outFile, Buffer.from(result.b64, 'base64'));
	return { type: result.type || '', size: result.size || 0, outFile };
}
