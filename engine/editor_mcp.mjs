// One negotiated stdio connection per editor backend. No network port probing,
// implicit active-window fallback, credentials in arguments or write retries.
import {timed} from './efficiency.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

export const gatewayPath = (env=process.env) =>
  path.join(env.EASYEDA_GATEWAY_DIR || path.join(homedir(),'.easyeda-gateway'),'bridge.mjs');

export function backendFor(windowId='',env=process.env) {
  const target = windowId || env.EASYEDA_WINDOW_ID;
  if (target==='desktop:') throw Error('Missing desktop session ID');
  const backend = env.EASYEDA_TRANSPORT;
  if (backend && !['desktop','gateway'].includes(backend)) throw Error('Expected EASYEDA_TRANSPORT=desktop or gateway');
  if (target) {
    const desktop = target.startsWith('desktop:');
    if (backend && desktop !== (backend==='desktop')) throw Error('MCP transport conflicts with pinned target');
    if (env.EASYEDA_SESSION_ID && target!=='desktop:'+env.EASYEDA_SESSION_ID)
      throw Error('MCP session conflicts with pinned target');
    return desktop?'desktop':'gateway';
  }
  if (env.EASYEDA_SESSION_ID && backend==='gateway') throw Error('Desktop session cannot select Gateway');
  return backend || (env.EASYEDA_SESSION_ID || env.EASYEDA_CLI ? 'desktop':'auto');
}

function failure(name,detail) {
  const reason = detail?.error?.code ?? detail?.code;
  const code = /^[A-Z][A-Z_0-9]{0,63}$/.test(reason) ? reason : 'TOOL_ERROR';
  const taskId = /^[a-zA-Z0-9_-]{1,128}$/.test(detail?.taskId ?? '') ? detail.taskId : '';
  return Object.assign(Error(`MCP_FAIL: ${name} (${code})`+(taskId?' taskId='+taskId:'')),{code,taskId});
}

// Only retrieve a task created by this very call. Never submit its arguments again.
export async function checkedTool(send,name,args,timeoutMs) {
  const reply = await send(name,args,timeoutMs);
  let data = reply.structuredContent;
  if (data===undefined) {
    const text=reply.content?.[0]?.text;
    if (typeof text!=='string') throw failure(name);
    try { data=JSON.parse(text); } catch { data=text; }
  }
  if (!reply.isError) return data;
  const error=failure(name,data);
  if (name!=='eda_task' && error.taskId && ['TASK_TIMEOUT','TASK_UNKNOWN'].includes(error.code)) {
    const late=await checkedTool(send,'eda_task',{taskId:error.taskId},5000).catch(()=>null);
    if (late?.taskId===error.taskId && late.result?.status==='ok' && !late.result.truncated)
      return late.result.result;
  }
  throw error;
}

export function desktopCommands(call,prefix) {
    const schemas=new Map();
    return async function command(path,input={},timeout=15000) {
      if(!schemas.has(path)) schemas.set(path,await call(prefix+'.help',{path}));
      const help=schemas.get(path);
      if (help?.path!==path || Object.keys(input).some(k=>!Object.hasOwn(help.inputSchema?.properties ?? {},k)))
        throw Error('Unexpected desktop MCP command schema: '+path);
      const reply=await call(prefix+'.call',{path,input},timeout);
      if(reply?.ok!==true || reply.path!==path) throw failure(path,reply);
      return reply.data;
    };
}

export function editorLaunch(backend,env=process.env) {
  if (!['desktop','gateway'].includes(backend)) throw Error('Select desktop or gateway');
  return backend==='gateway' ? {command:process.execPath,args:[gatewayPath(env),'--mcp-stdio']} :
    {command:env.EASYEDA_CLI || 'lceda-pro',args:['--mcp','stdio',...(env.EASYEDA_CLI_NO_SANDBOX==='1'?['--no-sandbox']:[])]};
}

async function open(backend,env,onClose) {
  const gateway=backend==='gateway';
  const options=editorLaunch(backend,env);
  const childEnv={};
  for (const key of ['TMPDIR','TMP','TEMP','LANG','LC_ALL','DISPLAY','WAYLAND_DISPLAY','XAUTHORITY',
    'XDG_RUNTIME_DIR','XDG_CONFIG_HOME','XDG_CACHE_HOME','DBUS_SESSION_BUS_ADDRESS'])
    if (env[key]) childEnv[key]=env[key];
  const transport=new StdioClientTransport({...options,env:childEnv,stderr:'ignore'});
  const client=new Client({name:'easyeda-harness',version:'0.1.0'});
  client.onclose=onClose;
  try {
    await client.connect(transport,{timeout:15000});
    const {tools}=await client.listTools({},{timeout:15000});
    const names=new Set(tools.map(t=>t.name));
    const prefix=tools.find(t=>/^(lc|easy)eda-pro\.help$/.test(t.name))?.name.split('.')[0];
    if (gateway ? !names.has('eda_context') || !names.has('eda_project') : !prefix || !names.has(prefix+'.call'))
      throw Error('Missing EasyEDA MCP tools');
    const send=(name,params,timeout)=>timed(gateway?'gatewayCall':'desktopCall',()=>client.callTool({name,arguments:params,
      _meta:{idempotencyKey:randomUUID()}},undefined,{timeout}));
    const call=(name,args,timeout=15000)=>{
      if(!names.has(name)) throw Error('Unavailable MCP tool: '+name);
      return checkedTool(send,name,args,timeout);
    };
    const command=desktopCommands(call,prefix);
    return {gateway,tools,call,command,close:()=>client.close()};
  } catch (error) {
    await client.close().catch(()=>{});
    throw error;
  }
}

// A command owns its transports, including idle time during compilation and
// editor consistency waits. Direct library calls retain the short idle grace.
const workflows=new AsyncLocalStorage();
const standalone={pool:new Map()};

function retire(scope,entry) {
  clearTimeout(entry.timer);
  for(const [key,current] of scope.pool) if(current===entry) scope.pool.delete(key);
}

function dispose(scope,entry) {
  retire(scope,entry);
  return entry.pending.then(editor=>editor.close()).catch(()=>{});
}

export async function withEditorWorkflow(operation) {
  if(workflows.getStore()) return operation();
  const scope={pool:new Map(),finished:false};
  try {
    return await workflows.run(scope,operation);
  } finally {
    scope.finished=true;
    const entries=new Set(scope.pool.values());
    await Promise.all([...entries].filter(entry=>!entry.users).map(entry=>dispose(scope,entry)));
  }
}

// Resolve the backend before calling user code. In particular, an ENOENT
// thrown by an operation must never replay that operation on another backend.
async function acquire(scope,backend,env) {
  const keyFor=name=>JSON.stringify([name,env.EASYEDA_CLI,env.EASYEDA_GATEWAY_DIR,env.EASYEDA_CLI_NO_SANDBOX]);
  const fallback=backend==='auto' && !env.EASYEDA_CLI && !env.EASYEDA_SESSION_ID;
  const selected=backend==='auto'?'desktop':backend;
  const key=keyFor(selected);
  let entry=(fallback && scope.pool.get(keyFor('auto'))) || scope.pool.get(key);
  if(!entry) {
    entry={users:0,backend:selected};
    scope.pool.set(key,entry);
    entry.pending=timed(selected+'Handshake',()=>open(selected,env,()=>retire(scope,entry)));
  }
  clearTimeout(entry.timer);
  entry.users++;
  try {
    const editor=await entry.pending;
    return {entry,editor};
  } catch(error) {
    entry.users--;
    retire(scope,entry);
    if(!fallback || entry.backend!=='desktop' || error.code!=='ENOENT') throw error;
    const gateway=await acquire(scope,'gateway',env);
    if(scope.pool.get(keyFor('gateway'))===gateway.entry)
      scope.pool.set(keyFor('auto'),gateway.entry);
    return gateway;
  }
}

export async function withEditor(backend,operation,env=process.env) {
  const scope=workflows.getStore() ?? standalone;
  if(scope.finished) throw Error('Editor workflow already finished');
  const {entry,editor}=await acquire(scope,backend,env);
  try {
    return await operation(editor);
  } finally {
    if(--entry.users===0) {
      if(scope.finished) await dispose(scope,entry);
      else if(scope===standalone) entry.timer=setTimeout(()=>dispose(scope,entry),200);
    }
  }
}
