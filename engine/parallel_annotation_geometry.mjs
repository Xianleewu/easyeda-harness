import {rootsAt} from './series_feed_roles.mjs';

const rendered=a=>a?.valueVisible&&a.bbox?.maxX>a.bbox?.minX&&a.bbox?.maxY>a.bbox?.minY;
export function annotationPair(component){
 const attrs=(component.attrs||[]).filter(rendered),des=attrs.find(a=>a.key==='Designator');
 const values=attrs.filter(a=>['Name','Value','Comment'].includes(a.key));
 return des&&values.length===1&&attrs.length===2?[des,values[0]]:null;
}
export function annotationOutsideSides(box,body){
 const sides=[];
 if(box.maxX<=body.minX+1e-6)sides.push('left');if(box.minX>=body.maxX-1e-6)sides.push('right');
 if(box.maxY<=body.minY+1e-6)sides.push('above');if(box.minY>=body.maxY-1e-6)sides.push('below');
 return sides;
}

// A repeated shunt bank is proven by numbered rail roles, aligned terminals
// and one physical supply root. Equal names on remote stubs are insufficient.
export function parallelAnnotationBanks(model,{nets,classify}={}){
 if(!nets||typeof classify!=='function')return [];
 const banks=[];
 for(const c of model.components||[]){
  if(!/^C\d/i.test(c.designator||'')||c.pins?.length!==2||!c.bbox)continue;
  const p=c.pins.find(p=>classify(nets[c.designator]?.[p.num]||'')==='power');
  const g=c.pins.find(p=>classify(nets[c.designator]?.[p.num]||'')==='ground');
  if(!p||!g||Math.abs(p.x-g.x)>1e-6||p.rot!==90||g.rot!==270)continue;
  const roots=rootsAt(model,p);if(roots.length!==1)continue;
  let bank=banks.find(b=>b.powerRoot===roots[0]&&b.returnNet===nets[c.designator][g.num]&&
   Math.abs(b.powerY-p.y)<1e-6&&Math.abs(b.returnY-g.y)<1e-6);
  if(!bank){bank={powerRoot:roots[0],returnNet:nets[c.designator][g.num],powerY:p.y,returnY:g.y,members:[]};banks.push(bank);}
  bank.members.push(c);
 }
 return banks.filter(b=>b.members.length>1).map(b=>({...b,members:b.members.sort((a,z)=>a.x-z.x)}));
}
export function parallelAnnotationFindings(model,{nets,classify,tolerance=5}={}){
 const findings=[];
 for(const bank of parallelAnnotationBanks(model,{nets,classify})){
  const rows=bank.members.map(c=>({c,pair:annotationPair(c)}));if(rows.some(r=>!r.pair))continue;
  const evidence=rows.map(({c,pair})=>({designator:c.designator,at:[c.x,c.y],body:{...c.bbox},
   sides:annotationOutsideSides(pair[0].bbox,c.bbox).filter(s=>annotationOutsideSides(pair[1].bbox,c.bbox).includes(s)),
   annotationBoxes:pair.map(a=>({...a.bbox})),rowOffsets:pair.map(a=>a.bbox.minY-c.y)}));
  const shared=evidence[0].sides.filter(s=>evidence.every(e=>e.sides.includes(s)));
  const spread=[0,1].map(i=>Math.max(...evidence.map(e=>e.rowOffsets[i]))-Math.min(...evidence.map(e=>e.rowOffsets[i])));
  if(!shared.length||spread.some(v=>v>tolerance+1e-6))findings.push({kind:'parallel-annotation-inconsistent',
   refs:evidence.map(e=>e.designator),powerRoot:bank.powerRoot,powerY:bank.powerY,returnY:bank.returnY,
   members:evidence,sharedSides:shared,rowOffsetSpread:spread,required:'Repeated physical shunt branches use one annotation side and common relative rows',tolerance});
 }
 return findings;
}
