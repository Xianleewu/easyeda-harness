// No document exists at this point. This one-use receipt authorizes only the
// native creation of a new project, never mutations of an existing document.
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import path from 'node:path';
import {callGateway} from './bridge_client.mjs';
import {ruleHashes,executionHashes} from './workflow_receipt.mjs';

const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const read=file=>JSON.parse(readFileSync(file,'utf8'));
const save=(file,x)=>writeFileSync(file,JSON.stringify(x,null,2)+'\n',{flag:'wx'});

export async function checkProjectNames(request,ids,name){
  const seen=new Set();
  let offset=0;
  do{
    const page=await request('eda_project',{action:'list_projects',offset,limit:200});
    if(!page.ok||page.total!==ids.length||page.offset!==offset||!Array.isArray(page.projects))
      throw Error('Incomplete project inventory');
    for(const p of page.projects){
      if(!ids.includes(p.uuid)||seen.has(p.uuid)||!(p.name||p.friendlyName))throw Error('Unidentified or duplicate project');
      seen.add(p.uuid);
      if([p.name,p.friendlyName].some(s=>s?.trim().toLowerCase()===name.toLowerCase()))
        throw Error('Project already exists: '+p.uuid);
    }
    if(page.hasMore!==true)break;
    if(!(page.nextOffset>offset&&page.nextOffset===seen.size))throw Error('Invalid project cursor');
    offset=page.nextOffset;
  }while(offset<ids.length);
  if(seen.size!==ids.length)throw Error('Missing project names');
}

export async function newProject({cmd,repo,outDir,windowId,file},gateway=callGateway){
  const {name,description='',teamUuid}=read(file);
  if(!['check','api'].includes(cmd)||!windowId||typeof name!=='string'||!/^[-a-z0-9]+$/i.test(name)||
     typeof description!=='string'||!teamUuid)throw Error('Need a named project, explicit team and window');
  const request=(tool,args)=>gateway(tool,{...args,window:windowId},35000);
  const context=path.join(outDir,'workflow-context.json');
  const receipt=path.join(outDir,'new-project-receipt.json');
  const pending=path.join(outDir,'creation-started.json');
  if(existsSync(pending))throw Error('Already attempted. Verify cloud state before retrying');
  const query=(className,method,args=[])=>request('eda_call',{className,method,args});
  const state=async()=>{
    const ctx=await request('eda_context',{});
    const status=await request('eda_project',{action:'get_status'});
    if(ctx.window?.clientId!==windowId||ctx.eda?.mode!=='online'||!status.ok||status.project!==null||
      status.documents?.length!==0||await query('sys_Environment','isOnlineMode')!==true)
      throw Error('Need an empty online workspace');
    const teams=await query('dmt_Team','getAllTeamsInfo');
    const team=teams.find(t=>t.uuid===teamUuid);
    if(!team)throw Error('Unknown team');
    const ids=await query('dmt_Project','getAllProjectsUuid',[teamUuid]);
    if(!Array.isArray(ids)||new Set(ids).size!==ids.length)throw Error('Invalid inventory');
    return {kind:'new-project',windowId,teamUuid,team:team.name,name,description,
      count:ids.length,inventory:digest([...ids].sort()),rules:digest(ruleHashes(repo)),
      implementation:digest(executionHashes(repo)),document:null,ids};
  };
  const {ids,...binding}=await state();
  if(cmd==='check'){
    await checkProjectNames(request,ids,name);
    const packet={...binding,created:Date.now()};
    save(context,packet);
    save(receipt,{digest:digest(packet)});
    return packet;
  }
  const packet=read(context),age=Date.now()-packet.created;
  if(!Number.isFinite(age)||age<0||age>300000||digest(packet)!==read(receipt).digest||
    digest(packet)!==digest({...binding,created:packet.created}))throw Error('Stale creation receipt');
  save(pending,packet);
  const reply=await gateway('eda_project',{action:'create_project',window:windowId,teamUuid,
    name,projectName:name,description,withBoard:true},45000,'api-transaction');
  save(path.join(outDir,'creation-result.json'),reply);
  if(!reply.ok)throw Error('Creation unconfirmed. Check project list');
  const after=await query('dmt_Project','getAllProjectsUuid',[teamUuid]);
  const added=after.filter(id=>!ids.includes(id));
  if(added.length!==1)throw Error('Ambiguous project readback');
  const project=await query('dmt_Project','getProjectInfo',added);
  if(project?.uuid!==added[0]||project.friendlyName!==name||project.teamUuid!==teamUuid)
    throw Error('Cloud project identity mismatch');
  const result={uuid:project.uuid,teamUuid,name};
  save(path.join(outDir,'creation-verified.json'),result);
  return result;
}
