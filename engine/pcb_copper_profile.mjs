import {isDeepStrictEqual as equal} from 'node:util';
import {routeLines,outerTrackClearance} from './pcb_route_limits.mjs';
import {judgePcbPlacement} from './pcb_placement_qc.mjs';

// Only select an existing, stricter pair of profiles. No geometry edits,
// physical stack changes, new rule values or local net overrides.
export function alignCopperProfile(records,oz) {
 if(![1,2].includes(oz))throw Error('Unsupported outer copper weight');
 const descriptions=[];
 const target='copperThickness'+oz+'oz',changes=[],limits={};
 const one=(rows,label)=>{
  if(rows.length!==1)throw Error('Missing or ambiguous '+label);
  return rows[0];
 };
 const rows=structuredClone(records);
 for(const id of [1,2]){
  const row=one(rows.filter(r=>r.head.type==='LAYER_PHYS'&&r.head.id===JSON.stringify(['LAYER_PHYS',id])),'outer layer '+id);
  const {material,thickness}=row.atom;
  if(!Number.isFinite(thickness)||Math.abs(thickness*.0254-.035*oz)>.0001||
     !/^Outer layer thickness [12]oz$/.test(material))throw Error('Unverified physical copper on layer '+id);
  const expected='Outer layer thickness '+oz+'oz';
  if(material!==expected){
   descriptions.push({kind:'outer-copper-description',id,material,expected,thickness});

  }
 }
 for(const family of ['SAFE','TRACK']){
  const rules=rows.filter(r=>r.head.type==='RULE'&&JSON.parse(r.head.id)[1]===family);
  const prior=one(rules.filter(r=>r.atom.ruleState==='DEFAULT'),family+' default');
  const next=one(rules.filter(r=>JSON.parse(r.head.id)[2]===target),family+' target');
  for(const r of rows.filter(r=>r.head.type==='RULE_SELECTOR')){
   if(Object.hasOwn(r.atom.ruleKeyValue??{},family))throw Error('Explicit rule override '+r.head.id);
  }
  const normalize=r=>{
   const c=structuredClone(r.atom.ruleContext);
   const isGap=family==='SAFE';
   const rule=isGap?one(c.safeSpacing,'spacing matrix'):c.track;
   const field=isGap?rule.content[0]:one(rule.content,'width range');
   const key=isGap?0:'stroMin',value=field[key];
   if(c.unit!=='mm'||!rule.isOpen||!Number.isFinite(value)||value<=0||
      (isGap?(c.isForAll!=='ALL'||rule.layerId!==1):
       (field.layerId!==1||!(value<=field.stroDef&&field.stroDef<=field.stroMax))))throw Error('Unknown rule scope '+r.head.id);
   field[key]=null;
   return {c,value};
  };
  const a=normalize(prior),b=normalize(next);
  if(!equal(a.c,b.c)||a.value>b.value)throw Error('Unsafe rule delta '+family);
  limits[family]=b.value;
  if(next!==prior){
   if(next.atom.ruleState!=='NORMAL')throw Error('Inactive profile '+target);
   changes.push({kind:'copper-rule-default',family,prior:prior.head.id,next:next.head.id,minimumMil:b.value});
   prior.atom.ruleState='NORMAL';next.atom.ruleState='DEFAULT';
  }
 }
 const lines=routeLines(rows);
 if(!lines.length||lines.some(t=>t.angle!=null||!t.net||!Number.isInteger(t.layer)))throw Error('Require named straight tracks');
 const failures=lines.filter(t=>t.width<limits.TRACK).map(t=>({kind:'track-width',track:t,minimum:limits.TRACK}));
 for(const layer of new Set(lines.map(t=>t.layer))){
  const tracks=lines.filter(t=>t.layer===layer).map(t=>({...t,layer:1}));
  for(const issue of outerTrackClearance(tracks,limits.SAFE))
   failures.push({...issue,kind:'track-clearance',layer,a:{...issue.a,layer},b:{...issue.b,layer}});
 }
 if(failures.length)throw Error('Existing tracks violate new rules '+JSON.stringify(failures.slice(0,5)));
 return {rows,changes,limits,descriptions};
}

export function compileCopperProfile(records,snapshot,plan,serialize) {
 if(Object.keys(plan).some(k=>!['policy','kind','outerOz'].includes(k)))throw Error('Unexpected copper profile plan fields');
 if(plan.policy?.stage!=='routed'||!snapshot.drc?.verified||snapshot.drc.findings.length||
    !equal(routeLines(records),snapshot.routeLines))throw Error('Require a fully routed, matching PCB snapshot');
 const policy=plan.policy,report=judgePcbPlacement(snapshot,policy);
 if(!report.deterministicPass)throw Error('Fix placement and routing before selecting copper rules');
 const {rows,changes,limits,descriptions}=alignCopperProfile(records,plan.outerOz);
 if(!changes.length||alignCopperProfile(rows,plan.outerOz).changes.length)throw Error('No convergent copper profile repair');
 const baselineReport=structuredClone(report);
 baselineReport.deviationCount+=changes.length;
 baselineReport.deterministicPass=false;
 baselineReport.results.push({id:'PCB-COPPER-PROFILE',pass:false,deviations:changes});
 report.results.push({id:'PCB-COPPER-PROFILE',pass:true,deviations:[],detail:{limits,descriptions}});
 return {source:serialize(rows),policy,snapshot,report,baselineReport,copperProfile:{limits,changes,oz:plan.outerOz}};
}

// The editor exposes design rules separately from its stack dialog.
// Pass only the current PCB configuration and change only default flags.
export function selectRuleDefaults(config,{changes,limits,oz}){
 const updated=structuredClone(config);
 for(const {family,prior,next} of changes){
  const group=family==='SAFE'?updated.Spacing?.['Safe Spacing']:updated.Physics?.Track;
  const from=JSON.parse(prior)[2],to=JSON.parse(next)[2];
  if(to!=='copperThickness'+oz+'oz'||!group?.[from]?.isSetDefault||group?.[to]?.isSetDefault!==false||
     Object.values(group).filter(r=>r.isSetDefault).length!==1)throw Error('Native rule default mismatch '+family);
  const rule=group[to];
  const n=family==='SAFE'?rule.tables?.[1]?.content?.[0]?.[0]:rule.form?.data?.[1]?.minValue;
  if(rule.unit!=='mm'||!Number.isFinite(n)||Math.abs(n-limits[family]*.0254)>.000001)throw Error('Native rule minimum mismatch '+family);
  group[from].isSetDefault=false;rule.isSetDefault=true;
 }
 return updated;
}

// Millimetres returned by the API can differ by a rounding bit after
// conversion from mils. The complete source rule records must still match.
export function sameRuleDisplay(expected,actual){
 const copy=structuredClone(actual);
 for(const [key,rule] of Object.entries(expected?.Spacing?.['Safe Spacing']??{})){
  if(rule?.unit!=='mm')continue;
  const table=copy?.Spacing?.['Safe Spacing']?.[key]?.tables?.[1]?.content;
  if(!Array.isArray(table))continue;
  for(const [i,row] of table.entries()){
   if(!Array.isArray(row))return false;
   for(const [j,x] of row.entries()){
    const y=rule.tables?.[1]?.content?.[i]?.[j];
    if(Number.isFinite(x)&&Number.isFinite(y)&&Math.abs(x-y)<=Number.EPSILON*Math.abs(y))row[j]=y;
   }
  }
 }
 return equal(expected,copy);
}

export async function applyCopperProfile({source,target,profile,run,canonical,diagnose}){
 const get=()=>run('return await eda.sys_FileManager.getDocumentSource();');
 const config=()=>run('return (await eda.pcb_Drc.getCurrentRuleConfiguration())?.config;');
 const current=await config(),next=selectRuleDefaults(current,profile);
 if(canonical(await get())!==canonical(source))throw Error('Stale board before rule update');
 const group=await run('if(!eda.sys_Environment.isOnlineMode())return null;return await eda.pcb_Document.beginCommandGroup("Match design rules to outer copper");');
 if(!group?.groupId)throw Error('Online rule group unavailable');
 const id=JSON.stringify(group.groupId);
 try{
  if(!equal(current,await config()))throw Error('Rules changed before update');
  if(await run('return await eda.pcb_Drc.overwriteCurrentRuleConfiguration('+JSON.stringify(next)+');')!==true)throw Error('Native rule change rejected');
  const actual=await get();
  if(canonical(actual)!==canonical(target)||!sameRuleDisplay(next,await config())){
   diagnose(actual);throw Error('Unexpected native rule delta');
  }
  if(!await run('return await eda.pcb_Document.commitCommandGroup('+id+');'))throw Error('Rule commit failed');
  return actual;
 }catch(e){
  const reverted=await run('return await eda.pcb_Document.rollbackCommandGroup('+id+');');
  const after=await get();
  if(!reverted||canonical(after)!==canonical(source)||!sameRuleDisplay(current,await config())){
   diagnose(after);throw Error('Rule rollback differs: '+e.message);
  }
  throw e;
 }
}
