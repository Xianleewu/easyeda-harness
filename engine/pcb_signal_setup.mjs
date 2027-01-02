import path from 'node:path';
import {tmpdir} from 'node:os';
import {readRecords} from './source_transaction.mjs';
import {judgePcbPlacement} from './pcb_placement_qc.mjs';
import {isDeepStrictEqual as equal} from 'node:util';

function inspect(source,plan) {
 const rows=readRecords(source);
 if(plan?.removeUnusedInner){
  checkRetainedCopper(rows,plan);
 }else if(rows.some(r=>['LINE','POUR','POURED','VIA','REGION','FILL'].includes(r.head.type)))
  throw Error('Stack configuration requires an unrouted board');
 const nets=new Map(rows.filter(r=>r.head.type==='NET').map(r=>[JSON.parse(r.head.id)[1],r.atom]));
 const metals=rows.filter(r=>r.head.type==='LAYER'&&r.atom.use&&['TOP','BOTTOM','SIGNAL','PLANE'].includes(r.atom.layerType));
 return {nets,layers:metals.length};
}
export function setupDelta(source,plan,snapshot){
 const {layers,pairs}=plan;
 const state=inspect(source,plan),legs=new Set(),names=new Set(),missing=[];
 if(!Number.isInteger(layers)||layers%2||(layers<state.layers&&!plan.removeUnusedInner)||layers>32||layers<2||!state.layers)throw Error('Invalid copper layer increase');
 const endpoints=n=>snapshot.components.flatMap(c=>c.pads.filter(p=>p.net===n).map(()=>c.ref)).sort();
 for(const {name,p,n} of pairs){
  if(!name||!p||!n||p===n||names.has(name)||legs.has(p)||legs.has(n))throw Error('Invalid or repeated pair '+name);
  const ends=endpoints(p);
  if(ends.length!==2||ends[0]===ends[1]||!equal(ends,endpoints(n)))throw Error('Pair endpoints differ '+name);
  names.add(name);legs.add(p);legs.add(n);
  const a=state.nets.get(p),b=state.nets.get(n);
  if(!a||!b)throw Error('Pair nets missing '+name);
  if(!a.differentialName&&!b.differentialName){
   if([...state.nets.values()].some(net=>net.differentialName===name))throw Error('Name in use '+name);
   missing.push({name,p,n});
  }else if(a.differentialName!==name||b.differentialName!==name||!a.isPositiveNet||b.isPositiveNet)
   throw Error('Pair conflict '+name);
 }
 const physical=stackDifferences(source,plan);
 if(plan.physical&&(missing.length||layers!==state.layers&&!plan.removeUnusedInner))throw Error('Configure layer count and pairs before physical stack');
 return {before:state.layers,layers,missing,physical,count:physical.length+missing.length+Number(layers!==state.layers)};
}
export function compileSignalSetup(source,snapshot,plan){
 const delta=setupDelta(source,plan,snapshot),policy={...plan.policy,stage:plan.removeUnusedInner?'routed':'placement'};
 const report=judgePcbPlacement(snapshot,policy);
 if(!delta.count||!report.deterministicPass)throw Error('Setup needs a new constraint and a checked placement');
 const baselineReport=structuredClone(report);
 baselineReport.deviationCount+=delta.count;baselineReport.deterministicPass=false;
 baselineReport.results.push({id:'PCB-SIGNAL-SETUP',pass:false,deviations:[delta]});
 return {source,snapshot,policy,signalSetup:plan,report,baselineReport};
}

export async function applySignalSetup({source,plan,snapshot,run,canonical,diagnose}){
 const delta=setupDelta(source,plan,snapshot);
 const get=()=>run('return await eda.sys_FileManager.getDocumentSource();');
 if(!delta.count||canonical(await get())!==canonical(source))throw Error('Source changed before signal setup');
 if(delta.physical.length||plan.removeUnusedInner)return confirmStackDialog({source,plan,run,get,canonical,diagnose});
 const group=await run('if(!eda.sys_Environment.isOnlineMode())return null;return await eda.pcb_Document.beginCommandGroup("Board stack and differential pairs");');
 if(!group?.groupId)throw Error('Online PCB group unavailable');
 const id=JSON.stringify(group.groupId);
 try{
  if(delta.layers!==delta.before&&!await run('return !!await eda.pcb_Layer.setTheNumberOfCopperLayers('+delta.layers+');'))throw Error('Native layer setup failed');
  for(let i=0;i<delta.missing.length;i+=8){
   const result=await run('for(const v of '+JSON.stringify(delta.missing.slice(i,i+8))+'){if(!await eda.pcb_Drc.createDifferentialPair(v.name,v.p,v.n))return v.name;}return true;');
   if(result!==true)throw Error('Native differential pair rejected '+result);
  }
  const actual=await get();
  try{
   verifySignalSetup(source,actual,plan,snapshot,canonical);
  }catch(error){diagnose(actual);throw error;}
  if(!await run('return await eda.pcb_Document.commitCommandGroup('+id+');'))throw Error('Setup commit failed');
  return actual;
 }catch(err){
  const rolled=await run('return await eda.pcb_Document.rollbackCommandGroup('+id+');');
  const current=await get();
  if(!rolled||canonical(current)!==canonical(source)){diagnose(current);throw Error('Setup rollback differs: '+err.message);}
  throw err;
 }
}

export function verifySignalSetup(source,actual,plan,snapshot,canonical){
 if(plan.physical)return verifyPhysicalSetup(source,actual,plan,canonical);
 const delta=setupDelta(source,plan,snapshot);
 const invariant=text=>canonical(readRecords(text).filter(({head,atom})=>{
  if(head.type!=='RULE_SELECTOR')return true;
  const [kind,name]=JSON.parse(head.id)[1];
  return !(kind==='DIFF_PAIR'&&delta.missing.some(v=>v.name===name)&&isEmptySelector(atom));
 }).map(({head,atom})=>{
  if(head.type==='NET'&&delta.missing.some(v=>[v.p,v.n].includes(JSON.parse(head.id)[1]))){
   delete atom.differentialName;delete atom.isPositiveNet;
  }
  if(head.type==='LAYER'&&delta.before!==delta.layers){
   if(atom.layerId>=15+delta.before-2&&atom.layerId<15+delta.layers-2){
    if(text===actual&&(!atom.use||!atom.show))throw Error('Inner layer disabled');
    delete atom.use;delete atom.show;
   }
   for(const k of ['activateTransparency','inactiveTransparency'])atom[k]=Math.round(255*atom[k]);
  }
  return JSON.stringify(head)+'||'+JSON.stringify(atom);
 }).join('|\n'));
 if(setupDelta(actual,plan,snapshot).count||invariant(actual)!==invariant(source))throw Error('Unexpected native setup delta');
}
function isEmptySelector(a){return equal(a,{ruleOrder:4,ruleKeyValue:{},copperValue:{},innerPlaneValue:{},parent:null});}
export function cloudSerializationOnly(d){
 if(d.id===JSON.stringify(['RULE_SELECTOR',['NET','']])&&d.type==='RULE_SELECTOR'&&!d.actual&&equal(d.expected?.ruleKeyValue,{NET_LENGTH_TOLERANCE:['default',null]})&&isEmptySelector({...d.expected,ruleKeyValue:{}}))return true;
 if(d.type==='RULE_SELECTOR'&&JSON.parse(d.id)[1][0]==='NET'&&!d.actual&&isEmptySelector(d.expected))return true;
 if(d.type!=='LAYER_PHYS'||!d.expected||!d.actual||d.expected.material!==null||d.expected.permittivity!==0||d.expected.lossTangent!==0)return false;
 return equal({...d.expected,permittivity:null,lossTangent:null},d.actual);
}

export function stackDifferences(source,plan){
 const layers=readRecords(source).filter(r=>r.head.type==='LAYER_PHYS');
 const expected=plan.physical;
 if(!expected)return [];
 if(expected.length!==2*plan.layers-1)throw Error('Incomplete physical stack');
 return expected.flatMap(([id,mm,dk],i)=>{
  const key=i%2?361+(i-1)/2:i===0?1:i===expected.length-1?2:14+i/2;
  const a=layers.find(r=>r.head.id===JSON.stringify(['LAYER_PHYS',id]))?.atom;
  if(!a||key!==id||!Number.isFinite(mm)||mm<=0||!Number.isFinite(dk)||(i%2?dk<1:dk!==0))throw Error('Invalid stack row '+id);
  return Math.abs(a.thickness*.0254-mm)<.00004&&a.permittivity===dk?[]:[{id,mm,dk,actual:a}];
 });
}
export function stackWindowHelper(env=process.env) {
 const helper=env.EASYEDA_STACK_WINDOW_HELPER;
 if(!helper||!path.isAbsolute(helper))throw Error('Set EASYEDA_STACK_WINDOW_HELPER to a trusted absolute Python helper path for native stack confirmation');
 return helper;
}
async function confirmStackDialog({source,plan,run,get,canonical,diagnose}){
 const helper=stackWindowHelper();
 const {execFileSync}=await import('node:child_process');
 const {readFileSync,realpathSync,mkdtempSync,rmSync}=await import('node:fs');
 const {createHash}=await import('node:crypto');
 const {xid,bounds,button,sha256}=plan.dialog||{};
 if(!/^0x[0-9a-f]+$/i.test(xid)||!Array.isArray(bounds)||bounds.length!==4||!Array.isArray(button)||button.length!==2||!/^([a-f0-9]{64})$/.test(sha256)||
   !bounds.concat(button).every(Number.isInteger)||button.some((p,i)=>p<bounds[i]||p>=bounds[i]+bounds[i+2]))throw Error('Invalid dialog coordinates');
 const action=(name,args,env=process.env)=>execFileSync('python3',[helper,xid,name,...args.map(String)],{env,encoding:'utf8',timeout:5000}).trim();
 const digest=()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'stack-'));
  try{
   const file=realpathSync(action('crop',bounds,{...process.env,TMPDIR:dir,TEMP:dir,TMP:dir}));
   if(path.dirname(file)!==realpathSync(dir))throw Error('Stack capture outside temporary directory');
   return createHash('sha256').update(readFileSync(file)).digest('hex');
  }finally{rmSync(dir,{recursive:true,force:true});}
 };
 if(!await run('return eda.sys_Environment.isOnlineMode();'))throw Error('Stack confirmation requires online mode');
 // Let the native DRC notification clear before comparing the reviewed region.
 await new Promise(r=>setTimeout(r,1800));
 const observed=digest();
 if(observed!==sha256)throw Error('Reviewed stack dialog is not active: '+observed);
 action('click',button);
 await new Promise(r=>setTimeout(r,1200));
 const actual=await get();
 if(canonical(actual)===canonical(source))throw Error('No stack change. Recheck the dialog before retrying.');
 verifyPhysicalSetup(source,actual,plan,canonical,diagnose);
 return actual;
}
export function verifyPhysicalSetup(source,actual,plan,canonical,diagnose=()=>{}){
 if(plan.removeUnusedInner){
  const after=inspect(actual,plan);
  if(after.layers!==plan.layers||readRecords(actual).find(r=>r.head.type==='PREFERENCE')?.atom.preferenceConfig!==plan.stackName){diagnose(actual);throw Error('Wrong physical stack selection');}
 }
 const other=s=>canonical(readRecords(s).filter(r=>r.head.type!=='LAYER_PHYS'&&!(plan.removeUnusedInner&&r.head.type==='LAYER'&&r.atom.layerType==='SUBSTRATE'&&r.atom.layerId>=364&&!r.atom.use)).map(({head,atom})=>{
  if(plan.removeUnusedInner&&head.type==='LAYER'&&[17,18].includes(atom.layerId)&&atom.layerType==='SIGNAL'){
   if(s===actual&&atom.use)throw Error('Unexpected active inner layer');
   delete atom.show;delete atom.use;
  }
  if(head.type==='LAYER')for(const k of ['activateTransparency','inactiveTransparency'])atom[k]=Math.round(255*atom[k]);
  if(head.type==='LAYER'&&atom.layerType==='SUBSTRATE'&&!atom.use&&!atom.show)delete atom.activateTransparency;
  if(head.type==='PREFERENCE'&&Object.hasOwn(plan,'previousStack')&&Object.hasOwn(plan,'stackName')){
   if(atom.preferenceConfig!==(s===source?plan.previousStack:plan.stackName))throw Error('Unexpected stack name');
   delete atom.preferenceConfig;
  }else if(head.type==='PREFERENCE'&&atom.preferenceConfig===plan.stackName)delete atom.preferenceConfig;
  return JSON.stringify(head)+'||'+JSON.stringify(atom);
 }).join('|\n'));
 if(other(source)!==other(actual)||stackDifferences(actual,plan).length){diagnose(actual);throw Error('Unexpected stack readback');}
 return actual;
}


export function checkRetainedCopper(rows,plan){
 if(plan.layers!==4||plan.physical?.length!==7||!plan.previousStack||!plan.stackName)throw Error('Expected a declared physical transition to four layers');
 const active=rows.filter(r=>r.head.type==='LAYER'&&r.atom.use&&['TOP','BOTTOM','SIGNAL','PLANE'].includes(r.atom.layerType)).map(r=>r.atom.layerId).sort((a,b)=>a-b);
 if(!equal(active,[1,2,15,16])&&!equal(active,[1,2,15,16,17,18]))throw Error('Unexpected active layer set');
 const ref=rows.filter(r=>r.head.type==='POUR'&&r.atom.layerId===15);
 if(ref.length!==1||!ref[0].atom.netName||![1,2,16].every(id=>rows.some(r=>r.head.type==='POUR'&&r.atom.layerId===id&&r.atom.netName===ref[0].atom.netName)))throw Error('Missing retained ground pours');
 for(const {head,atom} of rows){
  if(head.type==='LAYER'||head.type==='LAYER_PHYS')continue;
  if([17,18].includes(atom.layerId)||head.type==='VIA'&&atom.viaType!=='NORMAL'||head.type==='LINE'&&![1,2].includes(atom.layerId)||['REGION','FILL'].includes(head.type))throw Error('Incompatible inner layer object '+head.id);
 }
}
