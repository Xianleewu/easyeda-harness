import {isDeepStrictEqual as same} from 'node:util';

// Decode the editor's rectangular constraint selectors from the measured
// document. A matching name alone cannot establish a local process rule.
export function constraintFields(records,board){
 const regions=records.filter(r=>r.head.type==='REGION'&&r.atom.regionType==='CONSTRAINT');
 if(!regions.length)return [];
 const fail=id=>{throw Error('Unverified local copper rules for '+id);};
 const rules=records.filter(r=>r.head.type==='RULE');
 const selectors=records.filter(r=>r.head.type==='RULE_SELECTOR');
 const fields=[];
 for(const {head:{id},atom:a} of regions){
  const {layerId,partitionId,groupId,path,prohibitType,regionType,width,locked,name}=a;
  const [kind,x,y,w,h,angle,radius]=path?.[0]??[];
  const b=board?.bbox;
  if(!id||!b||layerId!==1||partitionId!==''||groupId!==0||width!==.2||locked!==false||
     typeof name!=='string'||!name||!same(prohibitType,[])||kind!=='R'||angle!==0||radius!==0||
     !same(path,[[kind,x,y,w,h,0,0]])||![x,y,w,h,b.minX,b.minY,b.maxX,b.maxY].every(Number.isFinite)||
     w<=0||h<=0||x<=b.minX||x+w>=b.maxX||y>=b.maxY||y-h<=b.minY||
     !same(a,{layerId,partitionId,groupId,path,prohibitType,regionType,width,locked,name})||
     fields.some(f=>f.id===id||x<=f.right&&x+w>=f.left&&y>=f.bottom&&y-h<=f.top))fail(id);
  const key=JSON.stringify(['RULE_SELECTOR',['REGION',id]]);
  const selected=selectors.filter(t=>t.head.id===key);
  const profile=selected[0]?.atom.ruleKeyValue?.TRACK;
  if(selected.length!==1||typeof profile!=='string'||!profile||
     !same(selected[0].atom,{ruleOrder:2,ruleKeyValue:{TRACK:profile,SAFE:profile},copperValue:{},innerPlaneValue:{},parent:null}))fail(id);
  const field={id,left:x,right:x+w,top:y,bottom:y-h,layer:layerId};
  for(const family of ['TRACK','SAFE']){
   const key=name=>JSON.stringify(['RULE',family,name]);
   const defaults=rules.filter(r=>r.head.id?.startsWith('["RULE","'+family+'",')&&r.atom.ruleState==='DEFAULT');
   const choices=rules.filter(r=>r.head.id===key(profile));
   if(defaults.length!==1||choices.length!==1)fail(id);
   const expected=structuredClone(defaults[0].atom),ctx=expected.ruleContext;
   if(ctx?.unit!=='mil')fail(id);
   expected.ruleState='NORMAL';
   if(family==='TRACK'){
    const [top,back]=ctx.track?.content??[];
    if(!ctx.track?.isOpen||top?.layerId!==1||back?.layerId!==2||top.stroMin!==5||
       ctx.track.content.length!==2||back.stroMin!==5)fail(id);
    field.minWidth=top.stroMin=4;
   }else{
    const table=ctx.safeSpacing?.[0],m=table?.content;
    if(ctx.isForAll!=='ALL'||ctx.safeSpacing?.length!==1||table?.layerId!==1||table.isOpen!==true||
       m?.[0]?.[0]!==4.0158||m?.[1]?.[0]!==5.9843)fail(id);
    field.padGap=m[1][0]=m[0][0];
   }
   if(!same(expected,choices[0].atom))fail(id);
  }
  fields.push(field);
 }
 for(const {head,atom} of selectors){
  if(!['TRACK','SAFE'].some(k=>Object.hasOwn(atom.ruleKeyValue??{},k)))continue;
  if(!fields.some(f=>head.id===JSON.stringify(['RULE_SELECTOR',['REGION',f.id]])))fail(head.id);
 }
 return fields;
}

// Both round endcaps and the entire land must fit the same closed box.
export function fieldForLine(fields,line){
 if(line.p||!line.l||!(line.r>0))return;
 return fields.find(f=>line.l===f.layer&&Math.min(line.x,line.X)-line.r>=f.left&&
  Math.max(line.x,line.X)+line.r<=f.right&&Math.min(line.y,line.Y)-line.r>=f.bottom&&
  Math.max(line.y,line.Y)+line.r<=f.top);
}

export function fieldPadGap(line,pad){
 const f=line.field,b=pad.p;
 if(f&&b&&pad.circle&&pad.l===f.layer&&b.minX>=f.left&&b.maxX<=f.right&&
    b.minY>=f.bottom&&b.maxY<=f.top)return f.padGap;
}

// Native net selectors can assign a smaller through-via profile. Recognize
// only the measured 14/6 process inside a four-land escape, never as a new
// board default. Validate the pad geometry separately from the rule name.
export function arrayViaProfile(records,via,components,circle){
 const {netName:net,centerX:x,centerY:y}=via;
 if(!net||via.viaType!=='NORMAL'||via.viaDiameter!==14||via.holeDiameter!==6||
    via.ruleName!==''||!same(via.unusedInnerLayers,[]))return;
 const selectors=records.filter(r=>r.head.type==='RULE_SELECTOR'&&
  r.head.id===JSON.stringify(['RULE_SELECTOR',['NET',net]]));
 const name=selectors[0]?.atom.ruleKeyValue?.RADIUS;
 if(selectors.length!==1||!name||typeof name!=='string'||
    !same(selectors[0].atom,{ruleOrder:4,ruleKeyValue:{RADIUS:name},copperValue:{},innerPlaneValue:{},parent:null}))return;
 const rules=records.filter(r=>r.head.type==='RULE'&&r.head.id?.startsWith('["RULE","RADIUS",'));
 const defaults=rules.filter(r=>r.atom.ruleState==='DEFAULT');
 const local=rules.filter(r=>r.head.id===JSON.stringify(['RULE','RADIUS',name]));
 const base=defaults[0]?.atom.ruleContext;
 if(defaults.length!==1||local.length!==1||base?.unit!=='mil'||base.minRadius!==9||base.minInner!==4||
    !(base.maxRadius>=base.defRadius&&base.defRadius>=9&&base.maxInner>=base.defInner&&base.defInner>=4))return;
 const ruleContext={...base,minRadius:7,defRadius:7,minInner:3,defInner:3};
 if(!same(local[0].atom,{ruleState:'NORMAL',ruleContext}))return;
 for(const component of components){
  for(const layer of [1,2]){
   const near=component.pads.filter(p=>p.layer===layer).flatMap(p=>{
    const c=circle(p);
    if(!c||Math.hypot(c.x-x,c.y-y)>24)return [];
    return [{net:p.net,dx:c.x-x,dy:c.y-y}];
   });
   if(near.length!==4||!near.some(t=>t.net===net))continue;
   const pitch=near.map(t=>Math.abs(t.dx)).concat(near.map(t=>Math.abs(t.dy)));
   if(Math.min(...pitch)>0&&Math.max(...pitch)-Math.min(...pitch)<=.2&&
      new Set(near.map(t=>[Math.sign(t.dx),Math.sign(t.dy)].join())).size===4)return ruleContext;
  }
 }
}
