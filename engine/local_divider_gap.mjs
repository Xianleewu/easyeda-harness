import {visiblePinSegments} from './pin_geometry.mjs';

const near=(a,b)=>Math.abs(a-b)<1e-6;
const root=id=>String(id||'').replace(/#\d+$/,'');
const point=f=>[f.x??f.textX,f.y??f.textY];
const contains=(l,[x,y])=>near(l[1],l[3])?near(y,l[1])&&x>=Math.min(l[0],l[2])&&x<=Math.max(l[0],l[2]):
 near(l[0],l[2])&&near(x,l[0])&&y>=Math.min(l[1],l[3])&&y<=Math.max(l[1],l[3]);

// Only a proven local divider, two facing free name stubs and a completely
// unobstructed horizontal gap qualify. Offset/long/obstructed feedback
// returns retain their existing labelled-return policy.
export function measureLocalDividerGap(model,{net,owner,refs,labels,maxGap,ownedReturns=[]}){
 if(labels.length!==2||!labels.every(f=>f.wireId))return null;
 const sides=labels.map(f=>{
  const at=point(f),incident=(model.wires||[]).filter(w=>root(w.id)===f.wireId&&
   (near(w.line[0],at[0])&&near(w.line[1],at[1])||near(w.line[2],at[0])&&near(w.line[3],at[1])));
  if(incident.length!==1||!near(incident[0].line[1],incident[0].line[3]))return null;
  const l=incident[0].line,other=near(l[0],at[0])?l[2]:l[0];
  return {f,at,other};
 });
 if(sides.some(s=>!s)||!near(sides[0].at[1],sides[1].at[1]))return null;
 sides.sort((a,b)=>a.at[0]-b.at[0]);const [left,right]=sides,gap=right.at[0]-left.at[0];
 if(gap<=0||gap>maxGap||left.other>=left.at[0]||right.other<=right.at[0])return null;
 if((model.components||[]).some(c=>!c.bbox))return null;
 const y=left.at[1],x0=left.at[0],x1=right.at[0],line=[x0,y,x1,y];
 const blocks=b=>b&&y>=b.minY&&y<=b.maxY&&x0<b.maxX&&x1>b.minX;
 const boxes=(model.components||[]).flatMap(c=>[c.bbox,...(c.attrs||[]).filter(a=>a.valueVisible===true||a.keyVisible===true).map(a=>a.bbox)]);
 if(boxes.some(blocks))return null;
 const blockingFlags=(model.netflags||[]).filter(f=>!labels.includes(f)&&[f.bbox,f.nameBox].some(blocks));
 if(blockingFlags.some(f=>!ownedReturns.includes(f)||f.rotation!==270||f.nameVisible===true)||blockingFlags.length>1)return null;
 const roots=new Set(labels.map(f=>f.wireId));
 const obstacles=[...(model.wires||[]).filter(w=>!roots.has(root(w.id))),...visiblePinSegments(model)];
 for(const w of obstacles){const l=w.line;for(let i=0;i+3<l.length;i+=2){const s=l.slice(i,i+4);
  if(contains(s,[x0,y])||contains(s,[x1,y])||contains(line,[s[0],s[1]])||contains(line,[s[2],s[3]])||
   near(s[0],s[2])&&s[0]>=x0&&s[0]<=x1&&y>=Math.min(s[1],s[3])&&y<=Math.max(s[1],s[3]))return null;
 }}
 return {kind:'local-divider-label-gap',net,component:owner.des,refs,servedPin:String(owner.num),at:[owner.x,owner.y],
  gap,th:maxGap,line,labels:sides.map(s=>({wireId:s.f.wireId,at:s.at,bbox:s.f.bbox})),
  blockingReturns:blockingFlags.map(f=>({id:f.id,at:[f.x,f.y],bbox:f.bbox,rotation:f.rotation})),
  required:'one physical short return, clearing any bound side-facing ground glyph'};
}
