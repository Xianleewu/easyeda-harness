import {GRID as G, HALF_GRID as H, GND_MIN_CLEARANCE as stub, wire} from './cell_helpers.mjs';
import {sourceRegionRoots,translateSourceCells} from './source_layout_ops.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';
import {attachedFlagNamePlacement} from './flag_typography.mjs';
import {classOfNet} from './token_conformance.mjs';
import {rootsAt,wireRoot,pointOnWire} from './series_feed_roles.mjs';
import {compileSourcePlan,stableSourceContent} from './source_transaction.mjs';

const only=(xs,role)=>{
  if(xs.length!==1)throw Error('Expected one '+role);
  return xs[0];
};

// A source bank and the input side of its downstream filter can form one
// straight rail. Both existing flags must be leaf stubs on the facing taps.
export function planBankFeed(records,{model,cellRegions,cellId,filterId,nets,componentTypes,pinOwners}){
  const bank=id=>only(cellRegions.filter(c=>c.id===id),'supply bank');
  const a=bank(cellId),b=bank(filterId);
  const roots=c=>sourceRegionRoots(records,model,c.members);
  const left=roots(a),right=roots(b);
  if(left.some(id=>right.includes(id)))throw Error('Shared supply corridor');
  const supplies=ids=>model.netflags.filter(f=>ids.includes(f.id)&&classOfNet(f.net)==='power');
  const [from,to]=only(supplies(left).flatMap(f=>supplies(right).filter(g=>g.net===f.net).map(g=>[f,g])),'shared supply');
  const tap=(f,region,sign)=>{
    const w=only(model.wires.filter(w=>pointOnWire(f,w.line)),'supply leaf');
    const [x,y,u,v]=w.line,row=Math.min(y,v);
    const id=wireRoot(w.id);
    if(x!==u||Math.max(y,v)!==f.y||row>=f.y||w.line.length!==4)throw Error('Expected upward rail flag');
    const span=model.wires.filter(s=>wireRoot(s.id)===id&&s.line[1]===row&&s.line[3]===row);
    if(!span.length||span.some(s=>[s.line[0],s.line[2]].some(t=>(t-x)*sign<0)))
      throw Error('Rail is not an outer tap');
    const cap=only(model.components.filter(c=>region.members.includes(c.designator)&&/^C\d/i.test(c.designator)&&
      c.pins.some(p=>p.x===x&&p.y<row&&nets[c.designator]?.[p.num]===f.net&&rootsAt(model,p).includes(id))),'shunt at tap');
    const line=only(records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===id&&
      r.atom.startX===x&&r.atom.endX===x&&Math.min(r.atom.startY,r.atom.endY)===-f.y&&
      Math.max(r.atom.startY,r.atom.endY)===-row),'flag source');
    return {x,row,cap,id,line};
  };
  const l=tap(from,a,-1),r=tap(to,b,1);
  const dy=l.row-r.row;
  const limit=19*G;
  const dx=Math.min(0,l.x+Math.floor(Math.sqrt(limit**2-(r.cap.y+dy-l.cap.y)**2)/H)*H-r.x);
  if(!Number.isFinite(dx)||r.x+dx<=l.x)throw Error('No facing shunt corridor');
  const {edit}=translateSourceCells(records,[{id:b.id,roots:right.filter(id=>id!==to.id),dx,dy}]);
  const drop=new Set([to.id,r.id]),add=[];
  const ids=new Set(records.map(r=>r.head.id));
  let next=0,ticket=Math.max(...records.map(r=>r.head.ticket||0))+1;
  for(const rec of records){
    const {head,atom}=rec;
    if(atom.parentId===to.id||atom.parentId===r.id)edit.delete(head.id);
    if(atom.parentId===r.id&&atom.key!=='Relevance')throw Error('Named downstream feed');
    if(head.type==='LINE'&&atom.lineGroup===r.id){
      const line={...(edit.get(head.id)??atom),lineGroup:l.id};
      edit.delete(head.id);
      if(head.id===r.line.head.id)Object.assign(line,{startX:l.x,startY:-l.row,endX:r.x+dx,endY:-l.row});
      let id;do{id='bb'+(++next).toString(16).padStart(14,'0');}while(ids.has(id));
      add.push({head:{type:'LINE',id,ticket:ticket++},atom:line});
    }
  }
  const corridor={from:a.id,to:b.id,net:from.net,line:[l.x,l.row,r.x+dx,l.row]};
  const plan={edit,drop,add,stage:{name:'Supply and filter',roots:[...left,...right]},corridor,
    note:'Join the source bypass and filter input along one supply rail'};
  const raw=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  const target=stableSourceContent(compileSourcePlan(raw,plan,{componentTypes,pinOwners}).source);
  return {...plan,validate:s=>({pass:stableSourceContent(s)===target,corridor})};
}


// Rebuild the wiring of an isolated rail cell from its own source strokes.
// Transfer only measured glyphs, never synthesize a NET or a library binding.
export function railEditor(records,{cell,model,net,componentTypes,pinOwners,branchRoots},powerRoots){
  const refRoots=sourceRegionRoots(records,model,cell.members),roots=new Set(branchRoots??refRoots);
  if(branchRoots&&(!branchRoots.length||branchRoots.some(id=>!refRoots.includes(id))||powerRoots.some(id=>!roots.has(id))))
    throw Error('Rail branch escapes declared cell');
  const byId=new Map(records.map(r=>[r.head.id,r])),drop=new Set(),edit=new Map(),add=[];
  const flags=model.netflags.filter(f=>f.id&&roots.has(f.id)&&f.kind!=='sig');
  const up=n=>Math.ceil(n/H)*H;
  const lines=records.filter(r=>r.head.type==='LINE'&&roots.has(r.atom.lineGroup));
  for(const r of records){
    if(r.head.type==='WIRE'&&roots.has(r.head.id)&&!powerRoots.includes(r.head.id))drop.add(r.head.id);
    if(r.head.type==='LINE'&&roots.has(r.atom.lineGroup))drop.add(r.head.id);
    if(r.head.type==='ATTR'&&roots.has(r.atom.parentId)&&r.atom.key==='NET')drop.add(r.head.id);
  }
  let seq=0,ticket=Math.max(...records.map(r=>r.head.ticket||0))+1;
  const route=(root,...points)=>{
    const donor=lines.find(r=>r.atom.lineGroup===root);
    if(!donor||drop.has(root))throw Error('Missing retained source stroke');
    const path=wire('',points).line;
    for(let i=0;i+3<path.length;i+=2){
      let id;do{id='ba'+(++seq).toString(16).padStart(14,'0');}while(byId.has(id));
      add.push({head:{type:'LINE',id,ticket:ticket++},atom:{...donor.atom,
        startX:path[i],startY:-path[i+1],endX:path[i+2],endY:-path[i+3]}});
    }
  };
  const move=(c,x,y,rotation)=>{
    for(const [id,a] of translateSourceCells(records,[{id:c.id,roots:[c.id],dx:x-c.x,dy:y-c.y}]).edit)edit.set(id,a);
    // Page attributes of virtual pin parents are outside the ordinary
    // descendant graph. Translate them rigidly with a measured owner.
    for(const r of records)if(r.head.type==='ATTR'&&pinOwners?.[r.atom.parentId]===c.id){
      if(rotation!==(c.rotation||0))throw Error('Pin children require a rigid translation');
      if(Number.isFinite(r.atom.x)&&Number.isFinite(r.atom.y))
        edit.set(r.head.id,{...r.atom,x:r.atom.x+x-c.x,y:r.atom.y-y+c.y});
    }
    edit.set(c.id,{...byId.get(c.id).atom,x,y:-y,rotation});
  };
  const placeSwitch=(c,x,y,rotation,mirror)=>{
    if(c.pins.some(p=>p.labels?.length))throw Error('Switch pin labels require measured geometry');
    move(c,x,y,rotation);
    edit.set(c.id,{...edit.get(c.id),isMirror:mirror});
    const pose=placeGeom(localGeom(c),x,y,rotation,mirror);
    const pair=records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===c.id&&r.atom.valueVisible);
    if(pair.length!==2||!pair.some(r=>r.atom.key==='Designator'))throw Error('Incomplete switch annotations');
    for(const r of pair)edit.set(r.head.id,{...r.atom,x,y:-up(pose.bbox.maxY+G)-(r.atom.key==='Designator'?G:0),
      rotation:0,align:'CENTER_MIDDLE'});
    return pose;
  };
  const flag=(n,x,y,rotation=0)=>{
    const f=flags.find(f=>f.net===n&&f.nameVisible&&f.nameBox&&!edit.has(f.id));
    if(!f)throw Error('Missing bound rail glyph for '+n);
    move(f,x,y,rotation);
    const bbox=placeGeom(localGeom({...f,pins:[],attrs:[]}),x,y,rotation,!!f.mirror).bbox;
    const label=only(records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===f.id&&r.atom.valueVisible),'rail name');
    edit.set(label.head.id,{...label.atom,...attachedFlagNamePlacement({...f,x,y,rotation,bbox},H)});
  };
  const shunt=(c,x,y,lower,captionLeft=false)=>{
    const pose=only([90,270,0,180].map(r=>({r,g:placeGeom(localGeom(c),x,y,r,!!c.mirror)}))
      .filter(({g})=>g.pins.every(p=>p.x===x&&p.rot===((lower?net(c,p)===lower:classOfNet(net(c,p))==='ground')?270:90))),'vertical shunt pose');
    move(c,x,y,pose.r);
    const pair=records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===c.id&&r.atom.valueVisible);
    if(pair.length!==2||!pair.some(r=>r.atom.key==='Designator'))throw Error('Incomplete bypass annotations');
    for(const r of pair)edit.set(r.head.id,{...r.atom,
      x:captionLeft?-up(-pose.g.bbox.minX+H):up(pose.g.bbox.maxX+H),y:-y+(r.atom.key==='Designator'?-H:H),
      rotation:0,align:captionLeft?'RIGHT_MIDDLE':'LEFT_MIDDLE'});
    return pose.g.pins.sort((a,b)=>b.y-a.y);
  };

  const label=(root,name,x,y,align='RIGHT_BOTTOM')=>{
    const a=only(records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===root&&
      r.atom.key==='NET'&&r.atom.valueVisible&&r.atom.value===name),'visible local wire name');
    drop.delete(a.head.id);
    edit.set(a.head.id,{...a.atom,x,y:-y,rotation:0,align});
  };
  const finish=note=>{
    for(const f of flags)if(!edit.has(f.id))drop.add(f.id);
    const plan={drop,edit,add,stage:{name:cell.id,roots:refRoots},note};
    const source=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
    const target=stableSourceContent(compileSourcePlan(source,plan,{componentTypes,pinOwners}).source);
    return {...plan,validate:s=>({pass:stableSourceContent(s)===target})};
  };
  const captionRight=(c,x,y)=>{
    const attrs=records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===c.id&&r.atom.valueVisible);
    if(!roots.has(c.id)||attrs.length!==2||!attrs.some(r=>r.atom.key==='Designator'))
      throw Error('Expected paired annotations inside the cell');
    for(const r of attrs)edit.set(r.head.id,{...r.atom,x,y:-y+(r.atom.key==='Designator'?-H:H),
      rotation:0,align:'LEFT_MIDDLE'});
  };
  return {roots,drop,route,move,placeSwitch,flag,shunt,label,captionRight,finish};
}

// A tied input and enable can straddle a return terminal. Leave a real
// corridor for the return between their escapes, then join the input bus
// beyond the ground glyph. Reuse the actual flags and their measured names.
export function planRailBypass(records,{model,nets,cellId,cellRegions,componentTypes,pinOwners}){
  const cell=only(cellRegions.filter(c=>c.id===cellId),'declared supply cell');
  const parts=model.components.filter(c=>cell.members.includes(c.designator));
  const owner=only(parts.filter(c=>c.pins.length>2),'supply owner');
  const net=(c,p)=>nets[c.designator][p.num];
  const pins=owner.pins.filter(p=>!p.noConnected);
  const [top,mid,bot]=pins.filter(p=>p.rot===180).sort((a,b)=>b.y-a.y);
  const out=only(pins.filter(p=>p.rot===0),'outgoing rail');
  if(pins.length!==4||!bot||top.x!==mid.x||bot.x!==mid.x||top.y-mid.y<G||mid.y-bot.y<G||
     net(owner,top)!==net(owner,bot)||net(owner,out)===net(owner,top)||
     [top,out,mid].map(p=>classOfNet(net(owner,p))).join('/')!=='power/power/ground')
    throw Error('Unproven tied input / return / enable sequence');
  const caps=parts.filter(c=>c!==owner);
  const groups=[top,out].map(pin=>caps.filter(c=>/^C\d/i.test(c.designator)&&c.pins.length===2&&
    c.pins.some(p=>net(c,p)===net(owner,pin))&&c.pins.some(p=>net(c,p)===net(owner,mid))));
  if(groups.flat().length!==caps.length||groups[0].length!==1||!groups[1].length)
    throw Error('Expected isolated input and output bypass branches');
  const bank=[...groups[1]].sort((a,b)=>a.x-b.x);
  const up=n=>Math.ceil(n/H)*H;
  const width=c=>Math.max(...c.attrs.filter(a=>a.valueVisible&&a.bbox).map(a=>a.bbox.maxX-a.bbox.minX));
  const pitch=up(Math.max(6*G,...bank.map(c=>width(c)+3*G)));
  const powerRoots=[top,out,mid].map(p=>only(rootsAt(model,p),'terminal wire'));
  const [input,output,ground]=powerRoots;
  if(new Set(powerRoots).size!==3)throw Error('Ambiguous original supply wiring');
  const {roots,drop,route,flag,shunt,finish}=railEditor(records,{cell,model,net,componentTypes,pinOwners},powerRoots);
  for(const c of parts)for(const p of c.pins.filter(p=>!p.noConnected)){
    const w=only(rootsAt(model,p),'free bypass stub');
    if(!roots.has(w)||model.wires.filter(l=>wireRoot(l.id)===w).length!==1)
      throw Error('Supply cell requires independent stubs');
  }
  const xp=mid.x-stub,xg=xp-4*G,xb=xg-3*G,xi=xb-pitch;
  const yt=top.y+4*G,yb=bot.y-5*G,cy=bot.y-G;
  const [ip,ig]=shunt(groups[0][0],xi,cy);
  const yret=Math.min(ig.y-stub,yb-G);
  route(input,[top.x,top.y],[xp,top.y],[xp,yt],[xb,yt],[xi,yt]);
  route(input,[bot.x,bot.y],[xp,bot.y],[xp,yb],[xb,yb],[xb,yt]);
  route(input,[xi,ip.y],[xi,yt],[xi,yt+stub]);
  flag(net(owner,top),xi,yt+stub);
  route(ground,[mid.x,mid.y],[xg,mid.y],[xg,mid.y-stub]);
  flag(net(owner,mid),xg,mid.y-stub);
  // Keep local downward returns independent when a rail separates them.
  const restoreReturn=(c,x,terminalY,railY)=>{
    const p=c.pins.find(p=>net(c,p)===net(owner,mid));
    const w=only(rootsAt(model,p),'return wire');
    if(!drop.delete(w))throw Error('Return is shared with another branch');
    route(w,[x,terminalY],[x,railY]);flag(net(owner,mid),x,railY);return w;
  };
  restoreReturn(groups[0][0],xi,ig.y,yret);
  const right=cell.contentBox.maxX-up(Math.max(...bank.map(width))+4*G);
  const end=Math.floor(Math.min(right,out.x+21*G)/H)*H;
  const start=end-(bank.length-1)*pitch;
  if(start-out.x<stub)throw Error('Output bank lacks clearance');
  const returnPin=bank[0].pins.find(p=>net(bank[0],p)===net(owner,mid));
  const common=only(rootsAt(model,returnPin),'bank return');
  if(!drop.delete(common))throw Error('Bank return is shared with another branch');
  let prev=out.x;
  for(const [i,c]of bank.entries()){
    const x=start+i*pitch,[p,g]=shunt(c,x,cy);
    if(p.y>=out.y)throw Error('Output bypass branch lacks clearance');
    route(output,[prev,out.y],[x,out.y]);
    route(output,[x,p.y],[x,out.y]);
    if(g.y<=yret)throw Error('Output return lacks clearance');
    route(common,[x,g.y],[x,yret]);
    if(i)route(common,[prev,yret],[x,yret]);
    prev=x;
  }
  route(common,[end,yret],[end,yret-stub]);flag(net(owner,mid),end,yret-stub);
  route(output,[end,out.y],[end,out.y+stub]);flag(net(owner,out),end,out.y+stub);
  return finish('Connect tied input, enable and vertical bypass banks');
}

// Fixed-output switching cell. Identify the sense, bootstrap, switched node,
// choke and shunt banks by numbered connectivity, not captions or pin order.
export function planSwitchingRail(records,{model,nets,cellId,cellRegions,componentTypes,pinOwners}){
  const cell=only(cellRegions.filter(c=>c.id===cellId),'switching cell');
  const parts=model.components.filter(c=>cell.members.includes(c.designator));
  const owner=only(parts.filter(c=>c.pins.length===6),'six-terminal controller');
  const net=(c,p)=>nets[c.designator]?.[p.num];
  const side=dir=>owner.pins.filter(p=>p.rot===dir).sort((a,b)=>b.y-a.y);
  const [sense,vin,en]=side(180),[boot,sw,gnd]=side(0);
  if(!en||!gnd||!side(180).every((p,i)=>p.x===vin.x&&p.y===side(0)[i].y&&side(0)[i].x===sw.x)||
     owner.pins.some(p=>p.noConnected)||net(owner,vin)!==net(owner,en))throw Error('Expected tied input bank opposite switching bank');
  const names=[sense,vin,boot,sw,gnd].map(p=>net(owner,p));
  if(names.some(n=>!n||n==='-')||new Set(names).size!==5||names.map(classOfNet).join('/')!=='power/power/sig/sig/ground')
    throw Error('Unproven switching cell nets');
  const [out,input,boost,node,ground]=names;
  const between=(type,a,b)=>parts.filter(c=>type.test(c.designator)&&c.pins.length===2&&
    [a,b].every(n=>c.pins.some(p=>!p.noConnected&&net(c,p)===n)));
  const bypass=only(between(/^C\d/i,input,ground),'input shunt');
  const bridge=only(between(/^C\d/i,boost,node),'bootstrap bridge');
  const choke=only(between(/^L\d/i,node,out),'output choke');
  const bank=between(/^C\d/i,out,ground).sort((a,b)=>a.x-b.x);
  if(parts.length!==4+bank.length||!choke.pins.every(p=>p.y===choke.y&&p.rot===(net(choke,p)===node?180:0)))
    throw Error('Expected isolated switching cell with outward horizontal choke');
  const root=p=>only(rootsAt(model,p),'isolated terminal root');
  const seen=new Map();
  for(const c of parts)for(const p of c.pins){
    const w=root(p),n=net(c,p);
    if(seen.has(w)&&(seen.get(w).n!==n||n!==input||c!==owner||seen.get(w).c!==owner))throw Error('Unexpected shared switching branch');
    seen.set(w,{c,n});
  }
  const returns=[bypass,...bank.slice(0,1)].map(c=>root(c.pins.find(p=>net(c,p)===ground)));
  const keep=[sense,vin,boot,sw,gnd].map(root).concat(returns);
  const [output,supply,bst,phase,ret]=keep;
  const {route,move,flag,shunt,label,finish}=railEditor(records,{cell,model,net,componentTypes,pinOwners},keep);
  const up=n=>Math.ceil(n/H)*H;
  const width=c=>Math.max(...c.attrs.filter(a=>a.valueVisible&&a.bbox).map(a=>a.bbox.maxX-a.bbox.minX));
  const pitch=up(Math.max(5*G,...bank.map(c=>width(c)+3*G)));
  const left=vin.x,right=sw.x;
  const raise=10*G,top=Math.floor(cell.contentBox.maxY/H)*H;
  const y=top-raise,dy=y-vin.y;
  const xi=left-16*G,xl=left-stub,xr=right+stub;
  const xb=right+6*G,xc=right+10*G,cy=y-7*G;
  // Keep a remote rail handoff near its original edge when the output
  // capacitors belong to the neighbouring cell.
  const xp=xc+4*G,edge=Math.floor((cell.contentBox.maxX-2*G)/H)*H;
  const xe=bank.length?xp+pitch*(bank.length-1):Math.max(xp+stub,edge);
  const gy=cy-4*G;
  move(owner,owner.x,owner.y+dy,owner.rotation||0);
  const [ip,ig]=shunt(bypass,xi,cy);
  const ie=en.y+dy;
  route(supply,[left,y],[xl,y],[xi,y],[xi,ip.y]);
  route(supply,[left,ie],[xl,ie],[xl,y]);
  route(supply,[xi,y],[xi,y+stub]);flag(input,xi,y+stub);
  route(returns[0],[xi,ig.y],[xi,gy]);flag(ground,xi,gy);
  route(ret,[right,gnd.y+dy],[xr,gnd.y+dy],[xr,gy]);flag(ground,xr,gy);

  // Keep the two real names on bends and taps of the local nets.
  const [bp,bn]=shunt(bridge,xb,y+4*G,node);
  const by=bp.y+stub;
  if(bn.y-y<G||top-by<2*G||width(bridge)>xc-xb-stub)throw Error('Bootstrap corridor lacks clearance');
  route(bst,[right,boot.y+dy],[xr,boot.y+dy],[xr,by],[xb,by],[xb,bp.y]);
  label(bst,boost,xb,by);
  move(choke,xc,y,choke.rotation||0);
  const [start,end]=choke.pins.map(p=>xc+p.x-choke.x).sort((a,b)=>a-b);
  if(start-xb<G||xp-end<G)throw Error('Choke tap lacks clearance');
  route(phase,[right,y],[xb,y],[start,y]);route(phase,[xb,y],[xb,bn.y]);
  label(phase,node,xb,y);
  // Return the output to the sense pin above the entire bootstrap loop.
  route(output,[left,sense.y+dy],[xl,sense.y+dy],[xl,top],[xp,top],[xp,y]);
  route(output,[end,y],[xp,y]);
  for(const [i,c]of bank.entries()){
    const x=xp+i*pitch,[p,g]=shunt(c,x,cy);
    if(g.y-gy<G||y-p.y<G)throw Error('Output shunt lacks clearance');
    if(i){
      route(output,[x-pitch,y],[x,y]);
      route(returns[1],[x-pitch,gy],[x,gy]);
    }
    route(output,[x,y],[x,p.y]);
    route(returns[1],[x,g.y],[x,gy]);
  }
  if(bank.length){
    route(returns[1],[xe,gy],[xe,gy-stub]);flag(ground,xe,gy-stub);
  }else route(output,[xp,y],[xe,y]);
  const tip=xe===xp?top:y;
  route(output,[xe,tip],[xe,tip+stub]);flag(out,xe,tip+stub);
  return finish('Connect switched rail, bootstrap, output sense and vertical bypass banks');
}

// A split supply tree and a priority selector both use parallel vertical
// capacitor banks. The only fixed input is the measured owner pin layout.
export function railCell({cellRegions,cellId,model,nets}){
  const cell=only(cellRegions.filter(c=>c.id===cellId),'rail bank cell');
  const parts=model.components.filter(c=>cell.members.includes(c.designator));
  const net=(c,p)=>nets[c.designator]?.[p.num];
  const root=p=>only(rootsAt(model,p),'terminal wire');
  const pair=(type,a,b)=>parts.filter(c=>type.test(c.designator)&&c.pins.length===2&&
    [a,b].every(n=>c.pins.some(p=>!p.noConnected&&net(c,p)===n))).sort((a,b)=>a.x-b.x);
  return {cell,parts,net,root,pair};
}

export function isolatedCell(options){
  const bank=railCell(options);
  const ids=bank.parts.flatMap(c=>c.pins.filter(p=>!p.noConnected).map(bank.root));
  if(new Set(ids).size!==ids.length)throw Error('Already joined rail cell');
  return bank;
}

function capacitorRow(editor,{bank,x,y,rail,ret,top,base,pitch}){
  const {shunt,route}=editor;
  const end=x+(bank.length-1)*pitch;
  for(const [i,c] of bank.entries()){
    const tx=x+i*pitch,[a,b]=shunt(c,tx,y);
    if(top-a.y<G||b.y-base<G)throw Error('Shunt corridor lacks clearance');
    route(rail,[tx,top],[tx,a.y]);route(ret,[tx,b.y],[tx,base]);
    if(i){
      route(rail,[tx-pitch,top],[tx,top]);
      route(ret,[tx-pitch,base],[tx,base]);
    }
  }
  return end;
}

export function planFilterBanks(records,options){
  const {cell,parts,net,root,pair}=isolatedCell(options);
  const feed=only(parts.filter(c=>/^(FB|L)\d/i.test(c.designator)),'series filter');
  const [left,right]=[...feed.pins].sort((a,b)=>a.x-b.x);
  const ground=only([...new Set(parts.flatMap(c=>c.pins.map(p=>net(c,p))).filter(n=>classOfNet(n)==='ground'))],'common bank ground');
  const names=[net(feed,left),net(feed,right)];
  if(feed.pins.length!==2||left.rot!==180||right.rot!==0||left.y!==right.y||names[0]===names[1]||
    names.some(n=>classOfNet(n)!=='power'))throw Error('Expected two distinct series rails');
  const banks=names.map(n=>pair(/^C\d/i,n,ground));
  if(banks.some(a=>!a.length)||banks.flat().length+1!==parts.length)throw Error('Unsupported filter branch');
  const returns=banks.map(a=>root(a[0].pins.find(p=>net(a[0],p)===ground)));
  const rails=[root(left),root(right)];
  const e=railEditor(records,{...options,cell,net},rails.concat(returns));
  const box=cell.contentBox,y=Math.floor((box.maxY-4*G)/H)*H;
  const base=Math.ceil((box.minY+4*G)/H)*H,cy=Math.round((base+y)/2/H)*H;
  const pitch=6*G,first=Math.ceil((box.minX+2*G)/H)*H,pre=first+(banks[0].length-1)*pitch;
  const start=pre+5*G,stop=start+right.x-left.x,post=stop+5*G;
  if(post+pitch*(banks[1].length-1)>box.maxX-4*G)throw Error('Filter bank exceeds cell');
  e.move(feed,feed.x+start-left.x,feed.y+y-left.y,feed.rotation||0);
  for(const i of [0,1]){
    const x=i?post:first,rail=rails[i],ret=returns[i];
    const end=capacitorRow(e,{bank:banks[i],x,y:cy,rail,ret,top:y,base,pitch});
    const tip=i?end:x;
    e.route(rail,i?[stop,y]:[start,y],i?[post,y]:[pre,y]);
    e.route(rail,[tip,y],[tip,y+stub]);e.flag(names[i],tip,y+stub);
    e.route(ret,[tip,base],[tip,base-stub]);e.flag(ground,tip,base-stub);
  }
  return e.finish('Align series filter and join both vertical bypass banks');
}

export function planPriorityRail(records,options){
  const {cell,parts,net,root,pair}=isolatedCell(options);
  const owner=only(parts.filter(c=>c.pins.length>2),'rail selector');
  const pins=owner.pins.filter(p=>!p.noConnected);
  const side=r=>pins.filter(p=>p.rot===r).sort((a,b)=>b.y-a.y);
  const [g,lo,li,sel]=side(180),[ro,alt,mode]=side(0);
  if(pins.length!==7||!sel||!mode||!side(180).every(p=>p.x===g.x)||!side(0).every(p=>p.x===ro.x)||
    lo.y!==ro.y||net(owner,li)!==net(owner,mode)||net(owner,lo)!==net(owner,ro))
    throw Error('Expected split output and tied mode terminal');
  const names=[g,lo,li,sel,alt].map(p=>net(owner,p));
  if(new Set(names).size!==5||names.some(n=>!n||n==='-')||names.map(classOfNet).join('/')!=='ground/power/power/sig/power')
    throw Error('Unproven priority assignment');
  const [ground,out,input,signal,other]=names;
  const upper=only(pair(/^R\d/i,input,signal),'upper divider');
  const lower=only(pair(/^R\d/i,signal,ground),'lower divider');
  const bank=pair(/^C\d/i,input,ground),load=only(pair(/^C\d/i,out,ground),'output shunt');
  if(!bank.length||parts.length!==bank.length+4)throw Error('Unsupported priority branch');
  const returns=[lower,bank[0],load].map(c=>root(c.pins.find(p=>net(c,p)===ground)));
  const keep=[g,lo,li,sel,ro,alt,mode].map(root).concat(returns);
  const [gr,ol,ir,sr,or,ar,mr]=keep;
  const e=railEditor(records,{...options,cell,net},keep);
  const l=li.x,r=ro.x,stem=l-stub,x=l-8*G,pitch=6*G;
  const first=x-bank.length*pitch,hand=first-3*G,tip=r+6*G;
  const mid=li.y-7*G,base=mid-9*G,cy=mid-G;
  const [a,b]=e.shunt(upper,x,mid+35,signal),[c,d]=e.shunt(lower,x,mid-35,ground);
  if(a.y>=li.y||b.y<=mid||c.y>=mid||d.y<=base)throw Error('Divider lacks clearance');
  e.route(ir,[l,li.y],[x,li.y],[x-pitch,li.y]);
  e.route(ir,[x,li.y],[x,a.y]);
  capacitorRow(e,{bank,x:first,y:cy,top:li.y,base,rail:ir,ret:returns[1],pitch});
  e.route(ir,[first,li.y],[hand,li.y]);e.flag(input,hand,li.y,90);
  e.route(sr,[l,sel.y],[stem,sel.y],[stem,mid],[x,mid]);
  e.route(sr,[x,b.y],[x,mid],[x,c.y]);e.label(sr,signal,x,mid,'LEFT_BOTTOM');
  e.route(returns[0],[x,d.y],[x,base]);e.flag(ground,x,base);
  e.route(returns[1],[first,base],[first,base-stub]);e.flag(ground,first,base-stub);
  const high=g.y+25;
  e.route(gr,[l,g.y],[stem,g.y],[stem,high],[l-6*G,high]);e.flag(ground,l-6*G,high,270);
  e.route(ol,[l,lo.y],[l-3*G,lo.y],[l-3*G,g.y],[hand,g.y]);e.flag(out,hand,g.y,90);
  for(const [pin,id,n,dx,dy] of [[mode,mr,input,stub,-2*G],[alt,ar,other,3*G,-G]]){
    const y=pin.y+dy;
    e.route(id,[r,pin.y],[r+dx,pin.y],[r+dx,y],[tip,y]);e.flag(n,tip,y,270);
  }
  const xo=r+16*G,up=r+2*G;
  e.route(or,[r,ro.y],[up,ro.y],[xo,ro.y]);
  e.route(or,[up,ro.y],[up,high+2*G]);e.flag(out,up,high+2*G);
  capacitorRow(e,{bank:[load],x:xo,y:cy,top:ro.y,base,rail:or,ret:returns[2],pitch});
  e.route(returns[2],[xo,base],[xo,base-stub]);e.flag(ground,xo,base-stub);
  return e.finish('Connect priority divider, input and output shunts');
}
