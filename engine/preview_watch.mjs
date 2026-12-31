import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, renameSync, statSync, unwatchFile, watch, watchFile, writeFileSync } from 'node:fs';
import { actionableQueue } from './actionable_report.mjs';
import { renderTwinSvg } from './twin_svg.mjs';

const json = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

function atomicWrite(file, data) {
	const tmp = `${file}.tmp-${process.pid}`;
	writeFileSync(tmp, data);
	renameSync(tmp, file);
}

export function writeCandidatePreview({ artifactDir, model, moduleRegions = [], cellRegions = [], sheetBounds,
	titleBlockKeepout, preflight = null }) {
	const modelPath = path.join(artifactDir, 'candidate-preview-model.json');
	const imagePath = path.join(artifactDir, 'candidate-preview.svg');
	atomicWrite(modelPath, JSON.stringify({ model, moduleRegions, cellRegions }, null, 2));
	const rendered = renderTwinSvg(model, { moduleRegions, sheetBounds, titleBlockKeepout });
	atomicWrite(imagePath, rendered.svg);
	return {
		modelPath, imagePath,
		updatedAt: new Date().toISOString(),
		components: model?.components?.length || 0,
		wires: model?.wires?.length || 0,
		queueItems: preflight ? actionableQueue(preflight).reduce((n, q) => n + q.magnitude, 0) : null,
		render: rendered.report,
	};
}

export function buildPreviewStatus({ phase, transformPath, startedAt, durationMs = null, exitCode = null,
	preflight = null, baseline = null, log = '', previewUpdatedAt = null }) {
	const rows=Array.isArray(preflight?.results)?preflight.results.filter(r=>!r.pass).map(r=>({priority:2,token:r.id,magnitude:r.deviations.length,deviations:r.deviations})):preflight?actionableQueue(preflight):[];
	const queue = rows.map(row=>({
		priority:row.priority, token:row.token, magnitude:row.magnitude,
		deviations:row.deviations.map(d=>Object.fromEntries([
			'kind','id','component','designator','ref','pin','net','side','a','b','at','segment','gap','minGap','dist','expect','got','objects','minimum','expected','actual',
		].filter(k=>d?.[k]!==undefined).map(k=>[k,d[k]]))),
	}));
	return {
		schema: 'easyeda-harness-preview/v1',
		phase,
		transform: path.resolve(transformPath),
		startedAt,
		updatedAt: new Date().toISOString(),
		durationMs,
		exitCode,
		gatePass: preflight?.deterministicPass===true||preflight?.pass === true,
		previewUpdatedAt,
		baselineDeviationCount: baseline?.state?.deviationCount ?? null,
		candidateDeviationCount: preflight?.deviationCount ?? null,
		queue,
		queueItemCount: queue.reduce((n, q) => n + q.magnitude, 0),
		problems: preflight?.prewriteGate?.problems || [],
		log: String(log).split('\n').slice(-80).join('\n'),
	};
}

export function renderPreviewDashboard({domain='schematic'}={}) {
	return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>EasyEDA Candidate Preview</title>
<style>
:root{color-scheme:light;--paper:#f4f3ee;--ink:#20231f;--muted:#6a6f67;--line:#c9cbc4;--panel:#fff;--ok:#177245;--bad:#b3332d;--active:#b66a12}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:14px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;letter-spacing:0}
header{height:58px;padding:0 20px;display:flex;align-items:center;gap:14px;border-bottom:1px solid var(--line);background:#fbfbf8}h1{font-size:16px;margin:0;font-weight:650}.status{font-weight:700}.status.ready{color:var(--ok)}.status.blocked{color:var(--bad)}.status.compiling{color:var(--active)}.meta{margin-left:auto;color:var(--muted);font-variant-numeric:tabular-nums}
main{height:calc(100vh - 58px);display:grid;grid-template-columns:minmax(0,1fr) minmax(320px,430px)}.preview{min-width:0;padding:14px;display:flex;align-items:center;justify-content:center;overflow:auto}.preview img{display:block;max-width:100%;max-height:100%;background:#fff;border:1px solid var(--line);box-shadow:0 2px 10px #00000012}.side{border-left:1px solid var(--line);background:var(--panel);overflow:auto}.summary{display:grid;grid-template-columns:repeat(3,1fr);border-bottom:1px solid var(--line)}.metric{padding:12px;border-right:1px solid var(--line)}.metric:last-child{border-right:0}.metric b{display:block;font-size:19px;font-variant-numeric:tabular-nums}.metric span{font-size:11px;color:var(--muted)}
.section{padding:14px 16px;border-bottom:1px solid var(--line)}h2{font-size:12px;text-transform:uppercase;margin:0 0 10px;color:var(--muted)}.queue{display:grid;gap:10px}.token{border-left:3px solid var(--bad);padding-left:10px}.token-head{display:flex;justify-content:space-between;font-weight:700}.token pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:5px 0 0;color:#4f544d;font:11px/1.45 ui-monospace,SFMono-Regular,Consolas,monospace}.empty{color:var(--ok);font-weight:700}.log{white-space:pre-wrap;overflow-wrap:anywhere;margin:0;font:11px/1.45 ui-monospace,SFMono-Regular,Consolas,monospace;color:#383c37}.stale{position:fixed;left:24px;bottom:20px;background:#fff4d8;border:1px solid #d9b86c;padding:7px 10px;display:none}
@media(max-width:900px){header{height:auto;min-height:58px;flex-wrap:wrap;padding:10px 14px}.meta{width:100%;margin:0}main{height:auto;grid-template-columns:1fr}.preview{min-height:52vh}.side{border-left:0;border-top:1px solid var(--line)}}
</style></head><body>
<header><h1>${domain==='pcb'?'候选 PCB 布局':'候选原理图'}</h1><span id="state" class="status compiling">等待编译</span><span id="meta" class="meta"></span></header>
<main><section class="preview"><img id="image" alt="确定性候选原理图预览"></section><aside class="side"><div class="summary"><div class="metric"><b id="base">-</b><span>基线偏差</span></div><div class="metric"><b id="candidate">-</b><span>候选偏差</span></div><div class="metric"><b id="duration">-</b><span>编译耗时</span></div></div><section class="section"><h2>修复队列</h2><div id="queue" class="queue"></div></section><section class="section"><h2>编译输出</h2><pre id="log" class="log"></pre></section></aside></main><div id="stale" class="stale">当前图片来自上一次成功建模，最新编译未生成新预览。</div>
<script>
let lastImage='';const el=id=>document.getElementById(id);const value=v=>v==null?'-':String(v);
function compact(d){const keep=['kind','ref','designator','pin','net','a','b','at','segment','gap','minGap'];const out={};for(const k of keep)if(d&&d[k]!=null)out[k]=d[k];return JSON.stringify(out)}
async function refresh(){try{const r=await fetch('/status.json?'+Date.now(),{cache:'no-store'});const s=await r.json();const pending=s.queueItemCount||0;el('state').textContent=s.phase==='compiling'?'编译中':s.phase==='ready'?(pending?'候选已刷新 · '+pending+' 项待修':'候选规则通过'):'编译有问题';el('state').className='status '+(s.phase==='ready'&&pending?'compiling':s.phase);el('meta').textContent=(s.updatedAt?new Date(s.updatedAt).toLocaleTimeString():'')+'  ·  '+s.transform;el('base').textContent=value(s.baselineDeviationCount);el('candidate').textContent=value(s.candidateDeviationCount);el('duration').textContent=s.durationMs==null?'-':s.durationMs+' ms';el('log').textContent=s.log||'';const q=el('queue');q.replaceChildren();if(!s.queue?.length){const x=document.createElement('div');x.className='empty';x.textContent=s.phase==='ready'?'确定性队列为 0':'尚无候选队列';q.append(x)}else for(const row of s.queue){const box=document.createElement('div');box.className='token';const head=document.createElement('div');head.className='token-head';const name=document.createElement('span');name.textContent='P'+row.priority+'  '+row.token;const count=document.createElement('span');count.textContent=row.magnitude;head.append(name,count);const pre=document.createElement('pre');pre.textContent=(row.deviations||[]).slice(0,8).map(compact).join('\n');box.append(head,pre);q.append(box)}const fresh=s.previewUpdatedAt||'';if(fresh&&fresh!==lastImage){el('image').src='/candidate.svg?v='+encodeURIComponent(fresh);lastImage=fresh}el('stale').style.display=s.phase==='blocked'&&(!fresh||new Date(fresh)<new Date(s.startedAt))?'block':'none'}catch(e){el('state').textContent='监视器断开';el('state').className='status blocked'}}
refresh();setInterval(refresh,500);
</script></body></html>`;
}

function latestPreviewTime(artifactDir) {
	const file = path.join(artifactDir, 'candidate-preview.svg');
	return existsSync(file) ? statSync(file).mtime.toISOString() : null;
}

async function listenWithFallback(server, requestedPort) {
	for (let port = requestedPort; port < requestedPort + 20; port++) {
		try {
			await new Promise((resolve, reject) => {
				const onError = error => { server.off('listening', onListening); reject(error); };
				const onListening = () => { server.off('error', onError); resolve(); };
				server.once('error', onError).once('listening', onListening).listen(port, '127.0.0.1');
			});
			return port;
		} catch (error) {
			if (error?.code !== 'EADDRINUSE') throw error;
		}
	}
	throw new Error(`No preview port available from ${requestedPort}`);
}

export async function startPreviewWatch({ repo, artifactDir, transformPath, port = 4173,domain='schematic' }) {
	const absoluteTransform = path.resolve(transformPath);
	const statusPath = path.join(artifactDir, 'preview-status.json');
	let status = buildPreviewStatus({phase:'compiling',transformPath:absoluteTransform,startedAt:new Date().toISOString()});
	const persist = next => { status = next; atomicWrite(statusPath, JSON.stringify(next, null, 2)); };
	let running = false;
	let rerun = false;
	let timer = null;
	const compile = () => {
		if (running) { rerun = true; return; }
		running = true;
		const started = Date.now();
		const startedAt = new Date(started).toISOString();
		persist(buildPreviewStatus({phase:'compiling',transformPath:absoluteTransform,startedAt,
			previewUpdatedAt:latestPreviewTime(artifactDir)}));
		const argv=domain==='pcb'?[path.join(repo,'wf.mjs'),'pcb-compile',absoluteTransform]:[path.join(repo,'compile.mjs'),absoluteTransform];
		const child = spawn(process.execPath, argv, {
			cwd: repo, env:{...process.env,EASYEDA_ARTIFACT_DIR:artifactDir}, stdio:['ignore','pipe','pipe'],
		});
		let output = '';
		const append = chunk => { output = (output + chunk.toString()).slice(-64000); };
		child.stdout.on('data', append);
		child.stderr.on('data', append);
		child.on('close', code => {
			let preflight = null;
			let baseline = null;
			const preflightPath = path.join(artifactDir, domain==='pcb'?'pcb-candidate-report.json':'last-offline-preflight.json');
			const contextPath = path.join(artifactDir, domain==='pcb'?'pcb-context.json':'workflow-context.json');
			try { if (existsSync(preflightPath) && statSync(preflightPath).mtimeMs >= started) preflight = json(preflightPath); } catch {}
			try { if (existsSync(contextPath)) baseline = json(contextPath); } catch {}
			persist(buildPreviewStatus({phase:code === 0 ? 'ready' : 'blocked',transformPath:absoluteTransform,
				startedAt,durationMs:Date.now()-started,exitCode:code,preflight,baseline,log:output,
				previewUpdatedAt:latestPreviewTime(artifactDir)}));
			running = false;
			if (rerun) { rerun = false; compile(); }
		});
	};
	const schedule = () => { clearTimeout(timer); timer = setTimeout(compile, 120); };
	const watchedDir = path.dirname(absoluteTransform);
	const watcher = watch(watchedDir, (_event, file) => {
		const name = String(file || '');
		if (isPreviewInputChange(name,absoluteTransform)) schedule();
	});
	const contextFile=path.join(artifactDir,domain==='pcb'?'pcb-context.json':'workflow-context.json');
	watchFile(contextFile,{interval:500},(current,previous)=>{
		if(current.mtimeMs!==previous.mtimeMs)schedule();
	});
	const dashboard = renderPreviewDashboard({domain});
	const server = http.createServer((req, res) => {
		const url = new URL(req.url || '/', 'http://127.0.0.1');
		if (url.pathname === '/') {
			res.writeHead(200, {'content-type':'text/html; charset=utf-8','cache-control':'no-store'}); res.end(dashboard); return;
		}
		if (url.pathname === '/status.json') {
			res.writeHead(200, {'content-type':'application/json; charset=utf-8','cache-control':'no-store'}); res.end(JSON.stringify(status)); return;
		}
		if (url.pathname === '/candidate.svg') {
			const file = path.join(artifactDir, 'candidate-preview.svg');
			if (!existsSync(file)) { res.writeHead(404); res.end('preview pending'); return; }
			res.writeHead(200, {'content-type':'image/svg+xml; charset=utf-8','cache-control':'no-store'}); res.end(readFileSync(file)); return;
		}
		res.writeHead(404); res.end('not found');
	});
	const actualPort = await listenWithFallback(server, Number(port) || 4173);
	const close = () => { watcher.close(); unwatchFile(contextFile); server.close(); };
	process.once('SIGINT', close);
	process.once('SIGTERM', close);
	compile();
	return {url:`http://127.0.0.1:${actualPort}/`,port:actualPort,close};
}

export function isPreviewInputChange(name,transformPath){
 return name===path.basename(transformPath)||name.endsWith('.mjs');
}
