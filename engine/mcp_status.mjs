// Discovery is deliberately separate from receipt issuance and live transactions.
// Only fixed, read-only operations are reachable through this module.
import {backendFor,withEditor,desktopCommands} from './editor_mcp.mjs';
import {runtimeWindows} from './bridge_client.mjs';

const identityProbe = `
const before = await eda.dmt_SelectControl.getCurrentDocumentInfo();
const project = await eda.dmt_Project.getCurrentProjectInfo();
const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (before?.uuid !== doc?.uuid || before?.parentProjectUuid !== doc?.parentProjectUuid ||
    (doc?.parentProjectUuid && doc.parentProjectUuid !== project?.uuid))
  throw Error('Active document or project changed');
return {online:eda.sys_Environment.isOnlineMode(), version:eda.sys_Environment.getEditorCurrentVersion(),
  projectUuid:project?.uuid ?? null, documentUuid:doc?.uuid ?? null, documentType:doc?.documentType ?? null};`;

function select(rows, key, wanted, selector) {
  const matches = rows.filter(row=>row[key] != null && (!wanted || String(row[key])===wanted));
  if (matches.length!==1) {
    const ids = rows.map(row=>row[key]).join(', ') || 'none';
    throw Error(`Expected one live target. Set ${selector}. Available IDs: ${ids}`);
  }
  return matches[0];
}

async function desktopStatus(call, prefix, sessionId, command) {
  const invoke=command ?? desktopCommands(call,prefix);
  const sessions = await invoke('session.list');
  if (!Array.isArray(sessions)) throw Error('Invalid desktop MCP session list');
  const session = select(sessions.filter(s=>s.status==='alive'), 'sessionId',sessionId,'EASYEDA_SESSION_ID');
  const info = await invoke('invoke',{session:session.sessionId,code:identityProbe});
  if (typeof info?.online!=='boolean' || !info.version || !Object.hasOwn(info,'documentUuid'))
    throw Error('Invalid desktop identity response');
  const {online,version,projectUuid,documentUuid,documentType} = info;
  return {sessionId:session.sessionId,mode:session.mode,online,version,projectUuid,documentUuid,documentType};
}

async function gatewayStatus(call, windowId) {
  const ctx = await call('eda_context',windowId ? {window:windowId} : {});
  const {clientId} = select(runtimeWindows(ctx),'clientId',windowId,'EASYEDA_WINDOW_ID');
  if (ctx.ambiguous || ctx.window?.clientId!==clientId) throw Error('Gateway window changed');
  const status = await call('eda_project',{action:'get_status',window:clientId});
  if (status?.ok!==true || !Array.isArray(status.documents)) throw Error('Invalid Gateway project status');
  const active = status.documents.filter(d=>d.active);
  if (active.length>1) throw Error('Multiple active Gateway documents');
  return {windowId:clientId,mode:ctx.eda?.mode,version:ctx.eda?.version,
    projectUuid:status.project?.uuid ?? null,documentUuid:active[0]?.uuid ?? null,documentType:active[0]?.type ?? null};
}

export async function inspectMcpTarget({gateway, tools, call, env, command}) {
  const names = new Set(tools.map(t=>t.name));
  const prefix = [...names].find(n=>/^(lc|easy)eda-pro\.help$/.test(n))?.split('.')[0];
  if (gateway ? !names.has('eda_context') || !names.has('eda_project') : !prefix || !names.has(prefix+'.call'))
    throw Error('Missing EasyEDA MCP tools');
  const info = gateway ? await gatewayStatus(call,env.EASYEDA_WINDOW_ID) :
    await desktopStatus(call,prefix,env.EASYEDA_SESSION_ID || env.EASYEDA_WINDOW_ID?.replace(/^desktop:/,''),command);
  for (const [key,actual] of [['EASYEDA_PROJECT_UUID',info.projectUuid],['EASYEDA_DOCUMENT_UUID',info.documentUuid]])
    if (env[key] && env[key]!==actual) throw Error('MCP target differs from '+key);
  return {transport:gateway?'gateway-mcp':'desktop-mcp',...info};
}

export function verifyMcpIdentity(desktop,gateway) {
  for (const key of ['projectUuid','documentUuid']) {
    if (!desktop[key] || !gateway[key] || desktop[key]!==gateway[key])
      throw Error('Desktop and Gateway need the same active '+key+'. Check both targets before proceeding.');
  }
  return {transport:'desktop-mcp+gateway-mcp',sessionId:desktop.sessionId,windowId:gateway.windowId,
    projectUuid:desktop.projectUuid,documentUuid:desktop.documentUuid,
    desktopMode:desktop.mode,gatewayMode:gateway.mode};
}

export async function readMcpStatus(args=[],env=process.env) {
  if (args.length===1 && args[0]==='--verify') {
    const results = await Promise.allSettled([connectStatus('desktop',env),connectStatus('gateway',env)]);
    for (const result of results) if (result.status==='rejected') throw result.reason;
    return verifyMcpIdentity(results[0].value,results[1].value);
  }
  if (args.length && (args.length!==1 || args[0]!=='--gateway')) throw Error('Usage: wf status [--gateway | --verify]');
  return connectStatus(args.length ? 'gateway' : backendFor('',env),env);
}

function connectStatus(backend,env) {
  return withEditor(backend,editor=>inspectMcpTarget({...editor,env}),env);
}
