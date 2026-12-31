// Outward direction comes from the measured glyph, because power and ground
// library symbols do not share rotation semantics. All coordinates are model Y-up.
export function flagNameGeometry(flag) {
  const b=flag.bbox,n=flag.nameBox,x=flag.x??flag.textX,y=flag.y??flag.textY;
  if(!b||!n||![x,y,...Object.values(b),...Object.values(n)].every(Number.isFinite))return null;
  const dx=(b.minX+b.maxX)/2-x,dy=(b.minY+b.maxY)/2-y;
  if(Math.abs(dx)<1e-6&&Math.abs(dy)<1e-6)return null;
  if(Math.abs(dx)>Math.abs(dy))return dx>0
    ? {side:'right',gap:n.minX-b.maxX,x:b.maxX,y,align:'LEFT_MIDDLE'}
    : {side:'left',gap:b.minX-n.maxX,x:b.minX,y,align:'RIGHT_MIDDLE'};
  return dy>0
    ? {side:'top',gap:n.minY-b.maxY,x,y:b.maxY,align:'CENTER_BOTTOM'}
    : {side:'bottom',gap:b.minY-n.maxY,x,y:b.minY,align:'CENTER_TOP'};
}

export function attachedFlagNamePlacement(flag,gap=5) {
  const g=flagNameGeometry(flag);
  if(!g||!Number.isFinite(gap)||gap<=0)throw new Error('Flag name placement requires measured glyph and text boxes');
  return {x:g.x+(g.side==='right'?gap:g.side==='left'?-gap:0),
    y:-(g.y+(g.side==='top'?gap:g.side==='bottom'?-gap:0)),align:g.align,rotation:0};
}

export function attachedFlagNameBox(flag,gap=5){
  const p=attachedFlagNamePlacement(flag,gap),w=flag.nameBox.maxX-flag.nameBox.minX,h=flag.nameBox.maxY-flag.nameBox.minY;
  const x=p.x,y=-p.y,[hor,vert]=p.align.split('_');
  const minX=hor==='RIGHT'?x-w:hor==='CENTER'?x-w/2:x;
  const minY=vert==='TOP'?y-h:vert==='BOTTOM'?y:y-h/2;
  return {minX,minY,maxX:minX+w,maxY:minY+h};
}

// Subtract all obstacle shadows from one finite movement corridor. Endpoints
// may touch, interiors may not. This is interval arithmetic, not candidate trials.
export function clearFlagTranslation(shapes,obstacles,{dx,dy,maxDistance,grid=5}){
  if(Math.abs(dx)+Math.abs(dy)!==1||!Number.isFinite(maxDistance)||maxDistance<0)throw new Error('Invalid flag movement corridor');
  const axis=dx?'X':'Y',other=dx?'Y':'X',sign=dx||dy;
  let intervals=[[0,maxDistance]];
  for(const shape of shapes)for(const obstacle of obstacles){
    if(shape['min'+other]>=obstacle['max'+other]-1e-6||shape['max'+other]<=obstacle['min'+other]+1e-6)continue;
    const a=(obstacle['min'+axis]-shape['max'+axis])/sign,b=(obstacle['max'+axis]-shape['min'+axis])/sign;
    const lo=Math.min(a,b),hi=Math.max(a,b);
    intervals=intervals.flatMap(([s,e])=>hi<=s||lo>=e?[[s,e]]:[...(lo>=s?[[s,lo]]:[]),...(hi<=e?[[hi,e]]:[])]);
  }
  const starts=intervals.map(([a,b])=>({a:Math.ceil((a-1e-6)/grid)*grid,b})).filter(p=>p.a<=p.b+1e-6);
  if(!starts.length)throw new Error('Supply name has no clear finite terminal corridor');
  return Math.min(...starts.map(p=>p.a));
}
