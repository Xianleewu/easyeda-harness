import {tokenById} from './design_tokens.mjs';
import {classOfNet} from './token_conformance.mjs';
import {stageSourceRailFlags} from './source_netflag_stage.mjs';
import {HALF_GRID as grid,GND_MIN_CLEARANCE} from './cell_helpers.mjs';

// A label sits above its wire, but a side-facing supply caption continues
// beyond the wire. Reserve the measured caption width before the next stub.
export function railTip({x,sign,bank,rows,obstacles}){
 const nominal=Math.max(6*grid,...bank.map(p=>Math.abs(p.end-x)));
 let distance=nominal;
 for(const row of rows){
  if(row.pins.length>1&&row.pins.every(p=>p.mount)&&classOfNet(row.net)==='ground')continue;
  const glyph=classOfNet(row.net)==='ground'?23:15;
  const width=Math.max(...row.pins.map(p=>p.label.bbox.maxX-p.label.bbox.minX));
  const halfHeight=Math.max(...row.pins.map(p=>(p.label.bbox.maxY-p.label.bbox.minY)/2));
  for(const b of obstacles){
   const gap=sign>0?b.minX-x:x-b.maxX;
   // Same-column labels extend inward and leave the caption corridor free.
   // The complete twin rechecks all clearances after any shortening.
   const far=sign>0?b.maxX-x:x-b.minX;
   if(far<=nominal||b.minY>row.tap+halfHeight+grid||b.maxY<row.tap-halfHeight-grid)continue;
   distance=Math.min(distance,grid*Math.floor((gap-glyph-width-grid)/grid));
  }
 }
 const required=Math.max(GND_MIN_CLEARANCE,...rows.map(r=>r.escape+2*grid));
 if(!Number.isFinite(distance)||distance<required)throw Error('Rail caption lacks clearance at '+x+' for '+bank[0].net);
 return x+sign*distance;
}

// A bank is a set of independent, straight, same-side labelled escapes.
// Group only consecutive equal rails. The common wire is split at each tap.
// Space adjacent glyphs symmetrically and keep all branch tips on one axis.
export function railRows(pins,obstacles=[]) {
 const rows=[];
 for(const pin of [...pins].sort((a,b)=>a.y-b.y)){
  const last=rows.at(-1);
  if(last&&pin.y===last.high)throw Error('Coincident rail terminals');
  if(last&&last.net===pin.net&&pin.y-last.high===2*grid){
   last.pins.push(pin);last.high=pin.y;
  }else rows.push({low:pin.y,high:pin.y,net:pin.net,pins:[pin]});
 }
 const radius=row=>classOfNet(row.net)==='ground'?3*grid:2*grid;
 const packs=[];
 for(const row of rows){
  const center=(row.low+row.high)/2;
  const pack=packs.at(-1),prior=pack?.at(-1);
  row.center=center;
  if(prior&&center-prior.center<radius(prior)+radius(row)&&
     !obstacles.some(y=>y>prior.high&&y<row.low))pack.push(row);
  else packs.push([row]);
 }
 for(const pack of packs){
  const gaps=pack.map((row,i)=>i?radius(pack[i-1])+radius(row):0);
  const span=gaps.reduce((a,b)=>a+b,0);
  let y=grid*Math.round((pack[0].center+pack.at(-1).center-span)/(2*grid));
  const below=Math.max(-Infinity,...obstacles.filter(v=>v<pack[0].low));
  const above=Math.min(Infinity,...obstacles.filter(v=>v>pack.at(-1).high));
  const min=below+2*grid,max=above-2*grid-span;
  if(min>max||obstacles.some(v=>v>=pack[0].low&&v<=pack.at(-1).high))
   throw Error('No free rail interval between adjacent signals');
  y=Math.min(max,Math.max(min,y));
  for(const [i,row] of pack.entries()){
   y+=gaps[i];row.tap=y;
   // When several lanes must bend the same way, turn the outer
   // lane first. A single shared X would short neighbouring rails.
   row.escape=3*grid;
   if(y>row.high)row.escape+=2*grid*pack.slice(i+1).filter(p=>p.low<=y).length;
   if(y<row.low)row.escape+=2*grid*pack.slice(0,i).filter(p=>p.high>=y).length;
  }
 }
 for(let i=1;i<rows.length;i++){
  const a=rows[i-1],b=rows[i];
  const d=radius(a)+radius(b)-(b.tap-a.tap);
  if(d<=0)continue;
  if(i===1&&obstacles.every(y=>y>a.tap||y<=a.tap-d-2*grid))a.tap-=d;
  else if(i===rows.length-1&&obstacles.every(y=>y<b.tap||y>=b.tap+d+2*grid))b.tap+=d;
  else throw Error('Rail glyphs need a wider free interval');
 }
 return rows;
}

// A named rail squeezed between two data rows needs the full caption
// beyond the tip. Shorten both adjacent free stubs to the same column
// before the glyph. Keep the text clear of from the pins.
export function flankedRailColumn({x,sign,y,signals,distance}){
 if(signals.length!==2||![-1,1].every(k=>signals.some(f=>f.y===y+k*grid*2))||
   !signals.every(f=>f.bbox&&sign*(f.x-x)>0))return null;
 const width=Math.max(...signals.map(f=>f.bbox.maxX-f.bbox.minX));
 const length=grid*Math.ceil((width+tokenById('T-LABEL-CROWD').value.minTextGap)/grid);
 if(distance<length)throw Error('Rail would intrude into a flanking signal caption');
 return x+sign*length;
}
export function planRailBank(records,{model,cellRegions,cellId,options={},mountingBank=false}){
 const cell=cellRegions.find(r=>r.id===cellId);
 if(!cell?.members?.length)throw Error('Rail bank needs a declared functional cell');
 const byId=new Map(records.map(r=>[r.head.id,r]));
 const attrs=id=>records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===id);
 const occupied=new Set(byId.keys()),edit=new Map(),drop=new Set(),add=[],roots=new Set();
 let serial=0,ticket=Math.max(...records.map(r=>Number(r.head.ticket)||0));
 const append=(type,atom)=>{
  let id;
  do{id='be'+(++serial).toString(16).padStart(14,'0');}while(occupied.has(id));
  occupied.add(id);add.push({head:{type,id,ticket:++ticket},atom});return id;
 };
 const labels=new Map((model.netflags||[]).filter(f=>f.kind==='sig'&&classOfNet(f.net)!=='sig')
   .map(f=>[f.wireId,f]));
 const donors=new Map();
 for(const f of model.netflags||[])if(f.id&&f.type==='netflag'&&!f.mirror&&f.nameVisible&&f.nameBox){
  const own=attrs(f.id),name=own.filter(r=>r.atom.valueVisible===true);
  if(name.length===1&&name[0].atom.value===f.net&&name[0].atom.rotation===0&&f.bbox)
   donors.set(f.net,{f,own});
 }
 // A visible supply label can be converted only when the strict twin also
 // has a measured caption for this exact library binding and text.
 for(const label of labels.values())if(classOfNet(label.net)==='power'&&!donors.has(label.net)){
  const donor=[...donors.values()].find(d=>classOfNet(d.f.net)==='power');
  if(donor)donors.set(label.net,donor);
 }
 const stageAnchors=new Map();
 const emitFlag=(net,x,y,sign,original)=>{
  const {f,own}=donors.get(net);
  const ground=classOfNet(net)==='ground';
  const rotation=sign===0?0:(sign>0)===ground?90:270;
  const src=byId.get(f.id);
  const id=append('COMPONENT',{...src.atom,x,y:-y,rotation,zIndex:ticket+1});
  stageAnchors.set(id,original.label.sourceAttrId);
  roots.add(id);
  for(const r of own){
   const a={...r.atom,parentId:id,zIndex:ticket+1};
   if(a.key==='Global Net Name'||(a.key==='Name'&&a.valueVisible))a.value=net;
   if(a.valueVisible){
    a.x=x+sign*(ground?23:15);a.y=-y+(sign===0?26:0);
    a.align=sign===0?'CENTER_MIDDLE':sign>0?'LEFT_MIDDLE':'RIGHT_MIDDLE';
   }else if(Number.isFinite(a.x)&&Number.isFinite(a.y)){
    a.x+=x-f.x;a.y-=y-f.y;
   }
   append('ATTR',a);
  }
 };
 for(const c of model.components.filter(c=>cell.members.includes(c.designator))){
  if(mountingBank&&!c.pins.some(p=>/^(EH|SHIELD|SHELL|MH|MP|MOUNT)/i.test(p.name||'')&&
    c.pins.some(q=>q!==p&&q.x===p.x&&q.rot===p.rot&&/^(EH|SHIELD|SHELL|MH|MP|MOUNT)/i.test(q.name||''))))continue;
  const sides=new Map();
  for(const p of c.pins){
   const ws=model.wires.filter(w=>w.line[0]===p.x&&w.line[1]===p.y);
   if(ws.length!==1)continue;
   const w=ws[0],id=w.id.replace(/#\d+$/,''),label=labels.get(id);
   if(!label||!donors.has(label.net)||w.line.length!==4||w.line[3]!==p.y)continue;
   const sign=Math.sign(w.line[2]-p.x),lines=records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===id);
   const line=lines[0],a=line?.atom;
   if(!sign||lines.length!==1||a.startX!==p.x||a.startY!==-p.y||
      a.endX!==label.x||a.endY!==-label.y||label.net!==w.net||
      byId.get(label.sourceAttrId)?.atom.parentId!==id||byId.get(label.sourceAttrId)?.atom.value!==w.net)
    throw Error('Unproven exclusive rail stub at '+c.designator+'.'+p.num);
   const key=p.x+':'+sign;
   if(!sides.has(key))sides.set(key,[]);
   sides.get(key).push({id,line,sign,x:p.x,y:p.y,end:label.x,label,net:w.net,
     mount:/^(EH|SHIELD|SHELL|MH|MP|MOUNT)/i.test(p.name||'')});
  }
  for(const bank of sides.values()){
   const {sign,x}=bank[0];
   const fixed=c.pins.filter(p=>p.x===x&&!bank.some(a=>a.y===p.y)).map(p=>p.y);
   const rows=railRows(bank,fixed);
   const obstacles=model.netflags.filter(f=>f.kind==='sig'&&classOfNet(f.net)==='sig'&&f.bbox).map(f=>f.bbox);
   let tip=railTip({x,sign,bank,rows,obstacles});
   if(bank.length===1&&fixed.length===2){
    const local=model.netflags.filter(f=>f.kind==='sig'&&classOfNet(f.net)==='sig'&&
      model.wires.some(w=>w.id.replace(/#\d+$/,'')===f.wireId&&w.line[0]===x&&
       fixed.includes(w.line[1])&&w.line[2]===f.x&&w.line[3]===f.y));
    const end=flankedRailColumn({x,sign,y:bank[0].y,signals:local,distance:Math.abs(tip-x)});
    if(end!==null){
     // Bound an isolated flanked symbol to its own column plus one
     // escape interval. Keep the donor text and both numbered terminals.
     tip=x+sign*Math.min(Math.abs(tip-x),Math.abs(end-x)+2*grid);
     for(const f of local){
      const a=byId.get(f.sourceAttrId),line=records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===f.wireId);
      if(line.length!==1||a?.atom.parentId!==f.wireId||a.atom.value!==f.net||!a.atom.valueVisible||
        line[0].atom.startX!==x||line[0].atom.endX!==f.x||line[0].atom.startY!==-f.y||line[0].atom.endY!==-f.y)
       throw Error('Flanking signal is not a free straight stub');
      roots.add(f.wireId);edit.set(a.head.id,{...a.atom,x:end});edit.set(line[0].head.id,{...line[0].atom,endX:end});
     }
    }
   }
   for(const row of rows){
    const spine=x+sign*row.escape;
    if(sign*(tip-spine)<2*grid)throw Error('Insufficient horizontal rail clearance');
    const root=row.pins[0].id,template=row.pins[0].line.atom;
    const paths=[];
    const segment=(x1,y1,x2,y2)=>paths.push({...template,startX:x1,startY:-y1,endX:x2,endY:-y2,lineGroup:root});
    const down=classOfNet(row.net)==='ground'&&row.pins.length>1&&row.pins.every(p=>p.mount);
    const tap=down?row.low-3*grid:row.tap;
    const ys=[...new Set([tap,...row.pins.map(p=>p.y)])].sort((a,b)=>a-b);
    for(const p of row.pins){
     roots.add(p.id);
     if(p.id!==root)drop.add(p.id);else drop.add(p.label.sourceAttrId);
     segment(x,p.y,ys.length===1?tip:spine,p.y);
    }
    if(ys.length>1){
     for(let i=1;i<ys.length;i++)segment(spine,ys[i-1],spine,ys[i]);
     if(!down)segment(spine,tap,tip,tap);
    }
    edit.set(row.pins[0].line.head.id,paths.shift());
    for(const path of paths)append('LINE',path);
    emitFlag(row.net,down?spine:tip,tap,down?0:sign,row.pins[0]);
   }
  }
 }
 if(!roots.size)throw Error('No supported labelled supply escapes in '+cellId);
 return stageSourceRailFlags(records,{edit,drop,add,roots:[...roots],stage:{name:cellId},
  note:'Replace supply labels with bound rail symbols and shared local taps'},{...options,stageAnchors,retainNativeRailBinding:true});
}
