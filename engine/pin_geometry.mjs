// Visible symbol-pin shafts, in the same coordinate system as live terminals.
// Pin rotation points outward; the drawn shaft extends one pin length inward.
export function visiblePinTexts(model){
 return (model.components||[]).flatMap(c=>(c.pins||[]).flatMap(p=>(p.labels||[]).map(a=>
  ({...a,component:c.designator,componentId:c.id,pin:String(p.num)}))));
}

// Native NoConnected marks have two strokes, each spanning 5.76 pt
// on both axes in a 0.72 pt/unit schematic export. Test the strokes
// themselves, including captions on neighbouring rows.
export const markerRadius=4;
export function markerTextFindings(model){
 const texts=visiblePinTexts(model),out=[];
 for(const c of model.components??[])for(const p of c.pins??[]){
  if(!p.noConnected)continue;
  for(const t of texts){
   const b=t.bbox;
   if(!b)continue;
   for(const sign of [1,-1]){
    const dy1=sign*(b.minY-p.y),dy2=sign*(b.maxY-p.y);
    const lo=Math.max(-markerRadius,b.minX-p.x,Math.min(dy1,dy2));
    const hi=Math.min(markerRadius,b.maxX-p.x,Math.max(dy1,dy2));
    if(hi-lo<=1e-6)continue;
    out.push({kind:'no-connect-through-pin-caption',component:c.designator,pin:p.num,
     at:[p.x,p.y],text:'pin:'+t.component+'.'+t.pin+'.'+t.key,captionId:t.id,
     textBox:b,segment:[p.x-markerRadius,p.y-sign*markerRadius,p.x+markerRadius,p.y+sign*markerRadius]});
    break;
   }
  }
 }
 return out;
}

// Only use a body edge corroborated by an actual pin root. A body
// bounding box alone would incorrectly flag non-rectangular symbols.
export function pinEdgeFindings(model){
 const out=[];
 for(const c of model.components??[])for(const p of c.pins??[]){
  if(!c.bbox||!(p.len>0)||![0,90,180,270].includes(p.rot))continue;
  const axis=p.rot%180?'Y':'X',cross=axis==='X'?'Y':'X',sign=p.rot<180?1:-1;
  const root=p[axis.toLowerCase()]-sign*p.len;
  if(Math.abs(root-c.bbox[(sign>0?'max':'min')+axis])>0.51)continue;
  for(const l of p.labels??[]){
   const b=l.bbox;
   if(l.key!=='Pin Number'||!b||!(b['min'+axis]<root&&root<b['max'+axis]))continue;
   const lo=Math.max(b['min'+cross],c.bbox['min'+cross]);
   const hi=Math.min(b['max'+cross],c.bbox['max'+cross]);
   if(!(hi>lo))continue;
   out.push({kind:'pin-number-through-body-edge',component:c.designator,pin:p.num,
    at:[p.x,p.y],captionId:l.id,text:'pin:'+c.designator+'.'+p.num+'.'+l.key,textBox:b,
    segment:axis==='Y'?[lo,root,hi,root]:[root,lo,root,hi]});
  }
 }
 return out;
}

export function visiblePinSegments(model) {
  const segments=[];
  for (const c of model.components||[]) for (const p of c.pins||[]) {
    if (p.len == null || p.len === 0) continue;
    if (!Number.isFinite(p.len) || p.len<0 || !Number.isFinite(p.rot) ||
        !Number.isFinite(p.x) || !Number.isFinite(p.y) || Math.abs(p.rot/90-Math.round(p.rot/90))>1e-6)
      throw new Error(`Incomplete visible pin geometry: ${c.designator}.${p.num}`);
    const angle=p.rot*Math.PI/180;
    segments.push({component:c.designator,pin:String(p.num),
      line:[p.x,p.y,p.x-Math.round(Math.cos(angle))*p.len,p.y-Math.round(Math.sin(angle))*p.len]});
  }
  return segments;
}

export function pinShaftWireFindings(model){
 const findings=[],eps=1e-6,lo=Math.min,hi=Math.max;
 for(const p of visiblePinSegments(model))for(const w of model.wires||[])
  for(let i=0;i+3<(w.line||[]).length;i+=2){const l=w.line.slice(i,i+4),s=p.line;let at;
   if(s[1]===s[3]&&l[0]===l[2]&&l[0]>lo(s[0],s[2])+eps&&l[0]<hi(s[0],s[2])-eps&&s[1]>=lo(l[1],l[3])-eps&&s[1]<=hi(l[1],l[3])+eps)at=[l[0],s[1]];
   if(s[0]===s[2]&&l[1]===l[3]&&l[1]>lo(s[1],s[3])+eps&&l[1]<hi(s[1],s[3])-eps&&s[0]>=lo(l[0],l[2])-eps&&s[0]<=hi(l[0],l[2])+eps)at=[s[0],l[1]];
   const axis=s[0]===s[2]?1:0,other=1-axis;
   if(l[other]===l[other+2]&&s[other]===l[other]&&Math.max(lo(s[axis],s[axis+2]),lo(l[axis],l[axis+2]))<Math.min(hi(s[axis],s[axis+2]),hi(l[axis],l[axis+2]))-eps)
    at=[axis===0?Math.max(lo(s[0],s[2]),lo(l[0],l[2])):s[0],axis===1?Math.max(lo(s[1],s[3]),lo(l[1],l[3])):s[1]];
   if(at)findings.push({kind:'wire-through-pin-shaft',component:p.component,pin:p.pin,wireId:String(w.id||'').replace(/#\d+$/,''),wireNet:w.net||'',at,segment:l,pinSegment:s,
    required:'reserve the complete visible pin shaft; escape outward from the external terminal'});
  }
 return findings;
}

// Live flag bboxes describe the glyph, excluding the straight terminal shaft.
// Recover its visible extent from the measured anchor and the nearest glyph
// edge. This also handles rotated/mirrored library flags without a fixed length
// or an assumed ground/power rotation convention.
export function visibleFlagTerminalSegments(model) {
  const out=[];
  for(const f of model.netflags||[]){
    if(f.kind==='sig'||!f.id||!f.bbox)continue;
    const b=f.bbox,{x,y}=f;
    if(![x,y,b.minX,b.maxX,b.minY,b.maxY].every(Number.isFinite))
      throw new Error(`Incomplete flag terminal geometry: ${f.id}`);
    let end;
    if(y>=b.minY&&y<=b.maxY){if(x<b.minX)end=[b.minX,y];else if(x>b.maxX)end=[b.maxX,y];}
    if(x>=b.minX&&x<=b.maxX){if(y<b.minY)end=[x,b.minY];else if(y>b.maxY)end=[x,b.maxY];}
    if(end)out.push({flagId:f.id,net:f.net||'',pin:'terminal',line:[x,y,...end]});
  }
  return out;
}

// A wire can terminate at a flag anchor, but cannot cross the interior of its
// drawn shaft. Keep the complete object/root/segment/intersection evidence.
export function flagTerminalWireFindings(model) {
  const findings=[],eps=1e-6;
  const root=w=>String(w.id||'').replace(/#\d+$/,'');
  const on=(p,l)=>l[0]===l[2]?Math.abs(p.x-l[0])<eps&&p.y>=Math.min(l[1],l[3])-eps&&p.y<=Math.max(l[1],l[3])+eps:
    l[1]===l[3]&&Math.abs(p.y-l[1])<eps&&p.x>=Math.min(l[0],l[2])-eps&&p.x<=Math.max(l[0],l[2])+eps;
  for(const p of visibleFlagTerminalSegments(model))for(const w of model.wires||[])
    for(let i=0;i+3<(w.line||[]).length;i+=2){
      const l=w.line.slice(i,i+4),s=p.line;
      const lo=(a,b)=>Math.min(a,b),hi=(a,b)=>Math.max(a,b);
      let at;
      if(s[1]===s[3]&&l[0]===l[2]&&l[0]>lo(s[0],s[2])+eps&&l[0]<hi(s[0],s[2])-eps&&s[1]>=lo(l[1],l[3])-eps&&s[1]<=hi(l[1],l[3])+eps)at=[l[0],s[1]];
      if(s[0]===s[2]&&l[1]===l[3]&&l[1]>lo(s[1],s[3])+eps&&l[1]<hi(s[1],s[3])-eps&&s[0]>=lo(l[0],l[2])-eps&&s[0]<=hi(l[0],l[2])+eps)at=[s[0],l[1]];
      const axis=s[0]===s[2]?1:0,other=1-axis;
      if(l[other]===l[other+2]&&s[other]===l[other]&&
        Math.max(lo(s[axis],s[axis+2]),lo(l[axis],l[axis+2]))<Math.min(hi(s[axis],s[axis+2]),hi(l[axis],l[axis+2]))-eps)
        at=[axis===0?Math.max(lo(s[0],s[2]),lo(l[0],l[2])):s[0],axis===1?Math.max(lo(s[1],s[3]),lo(l[1],l[3])):s[1]];
      if(at){const attachedRoots=new Set((model.wires||[]).filter(w=>on({x:s[0],y:s[1]},w.line)).map(root));
        const refs=(model.components||[]).filter(c=>c.pins?.some(pin=>(model.wires||[]).some(w=>attachedRoots.has(root(w))&&on(pin,w.line)))).map(c=>c.designator).filter(Boolean);
        findings.push({kind:'wire-through-flag-terminal',id:p.flagId,net:p.net,wireId:root(w),refs,
          wireNet:w.net||'',at,segment:l,terminalSegment:s,required:'reserve the complete flag glyph and its visible terminal shaft'});
      }
    }
  return findings;
}
