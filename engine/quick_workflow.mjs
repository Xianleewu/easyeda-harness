import {trackDocument} from './efficiency.mjs';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { evaluateDeliveryGate } from './delivery_gate.mjs';

const readJson=file=>JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const stamp=file=>{try{const s=statSync(file,{bigint:true});return`${s.mtimeNs}:${s.size}`;}catch{return'';}};

export function inspectFreshQuickBaseline({artifactDir,previous={},maxParts=25}){
	const reportPath=path.join(artifactDir,'workflow-lint.json');
	const receiptPath=path.join(artifactDir,'workflow-preflight-receipt.json');
	for(const file of [reportPath,receiptPath])if(!stamp(file)||stamp(file)===previous[file])
		throw new Error(`quick baseline artifact is stale: ${path.basename(file)}`);
	const report=readJson(reportPath),windowId=String(report?.windowId||''),documentUuid=String(report?.document?.uuid||'');
	if(!windowId||!documentUuid)throw new Error('quick lint did not bind an EasyEDA window and schematic document');
	const geometryPath=String(report?.live?.geometryArtifact||'');
	if(!geometryPath)throw new Error('quick lint lacks complete geometry evidence');
	const geometry=readJson(geometryPath);
	const fitted=(geometry.components||[]).filter(component=>String(component?.designator||'').trim()).length;
	if(fitted>maxParts)throw new Error(`quick is limited to ${maxParts} fitted parts; current board has ${fitted}`);
	return{report,windowId,documentUuid,fitted,reportPath,receiptPath};
}

export function runQuickWorkflow({repo,artifactDir,transformPath,env=process.env,run=spawnSync,maxParts=25,
	clock=()=>performance.now(),budgetMs=300000}){
	if(!transformPath)throw new Error('Usage: wf quick <transform.mjs>');
	if(!Number.isFinite(budgetMs)||budgetMs<=0)throw new Error('quick budget must be positive');
	const node=process.execPath,wf=path.join(repo,'wf.mjs'),compile=path.join(repo,'compile.mjs');
	const tracked=[path.join(artifactDir,'workflow-lint.json'),path.join(artifactDir,'workflow-preflight-receipt.json')];
	const previous=Object.fromEntries(tracked.map(file=>[file,stamp(file)]));
	const started=clock(),stages=[];
	const performancePath=path.join(artifactDir,'quick-performance.json');
	let baseline=null,finalDeviationCount=null;
	const record=(pass,error=null)=>{
		const durationMs=Math.max(0,Math.round(clock()-started));
		const measurement={schema:'easyeda-harness-quick-performance/v1',capturedAt:new Date().toISOString(),
			pass,error,documentUuid:baseline?.documentUuid||null,windowId:baseline?.windowId||null,fitted:baseline?.fitted??null,
			baselineDeviationCount:baseline?.report?.live?.deviationCount??null,finalDeviationCount,
			budgetMs,durationMs,withinBudget:durationMs<=budgetMs,
			efficiencyVerified:pass&&durationMs<=budgetMs&&Number.isFinite(baseline?.report?.live?.deviationCount)&&
				Number.isFinite(finalDeviationCount)&&finalDeviationCount<baseline.report.live.deviationCount,
			scope:'one continuous lint/compile/commit/audit invocation; excludes candidate authoring and LLM time',stages};
		writeFileSync(performancePath,JSON.stringify(measurement,null,2));
		return measurement;
	};
	const invoke=(label,file,args,stepEnv,{allowFreshRedLint=false}={})=>{
		const start=clock();
		let result;
		try{result=run(node,[file,...args],{cwd:artifactDir,env:stepEnv,stdio:'inherit'});}
		finally{stages.push({name:label.replace('quick ',''),durationMs:Math.max(0,Math.round(clock()-start)),exitCode:result?.status??null});}
		if(result?.error)throw new Error(`${label} failed to start: ${result.error.message}`);
		if(result?.status!==0&&!allowFreshRedLint)throw new Error(`${label} failed with exit ${result?.status ?? 'unknown'}`);
		return result;
	};
	const baseEnv={...env,EASYEDA_ARTIFACT_DIR:artifactDir};
	try{
		invoke('quick lint',wf,['lint'],baseEnv,{allowFreshRedLint:true});
		baseline=inspectFreshQuickBaseline({artifactDir,previous,maxParts});
		trackDocument(baseline.report.document);
		const pinnedEnv={...baseEnv,EASYEDA_WINDOW_ID:baseline.windowId,EASYEDA_DOCUMENT_UUID:baseline.documentUuid};
		invoke('quick compile',compile,[path.resolve(transformPath),'--artifact-dir',artifactDir],{...pinnedEnv,EASYEDA_REPAIR_STAGE:'1'});
		invoke('quick commit',wf,['commit',path.resolve(transformPath)],{...pinnedEnv,EASYEDA_REPAIR_STAGE:'1'});
		const auditPath=path.join(artifactDir,'workflow-audit.json'),oldAudit=stamp(auditPath);
		invoke('quick audit',wf,['audit'],pinnedEnv);
		if(!stamp(auditPath)||stamp(auditPath)===oldAudit)throw new Error('quick final audit artifact is stale');
		const audit=readJson(auditPath);
		if(audit.windowId!==baseline.windowId||audit.document?.uuid!==baseline.documentUuid)
			throw new Error('quick final audit identity changed');
		if(audit.pass!==true||audit.sourcePass!==true||!evaluateDeliveryGate(audit.live).pass)
			throw new Error('quick final audit did not prove commercial delivery');
		finalDeviationCount=audit.live.deviationCount;
		const measurement=record(true);
		return{pass:true,windowId:baseline.windowId,documentUuid:baseline.documentUuid,fitted:baseline.fitted,
			steps:['lint','compile','commit','audit'],measurement,performancePath};
	}catch(error){record(false,error.message);throw error;}
}
