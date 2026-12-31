import {GRID as G, HALF_GRID as H,GND_MIN_CLEARANCE as stub} from './cell_helpers.mjs';
import {isolatedCell,railCell,railEditor} from './source_rail_bypass.mjs';
import {mergeSourcePlans} from './source_layout_ops.mjs';
import {compileSourcePlan,stableSourceContent} from './source_transaction.mjs';
import {classOfNet} from './token_conformance.mjs';

const one=(xs,role)=>{
  if(xs.length!==1)throw Error('Expected one '+role);
  return xs[0];
};
const named=(nets,pattern)=>{
  if(nets.some(n=>!n||n==='-')||new Set(nets).size!==nets.length||nets.map(classOfNet).join('/')!==pattern)
    throw Error('Unproven port net assignment');
};
const active=c=>c.pins.filter(p=>!p.noConnected);
const bank=(c,rot)=>active(c).filter(p=>p.rot===rot).sort((a,b)=>b.y-a.y);
const series=(c,net,n,x)=>{
  const ends=c.pins.slice().sort((a,b)=>a.x-b.x);
  if(ends[0].rot!==180||ends[1].rot!==0||ends.some(p=>p.y!==c.y)||net(c,ends[0])!==n)
    throw Error('Expected outward horizontal series part');
  return ends.map(p=>x+p.x-c.x);
};

// A single-sided buffer needs nested escapes. Leave the supply closest to
// its bank, take the driven output below the returns, then rise on the
// connector side of the shunts. No symbol mirroring or pin swaps.
export function planBufferedPort(records,options){
  const compact=options.compact===true;
  const {cell,parts,net,root,pair}=compact?railCell(options):isolatedCell(options);
  const port=one(parts.filter(c=>active(c).length===5&&bank(c,180).length===3),'three-contact port with two mounting terminals');
  const chip=one(parts.filter(c=>active(c).length===4&&bank(c,180).length===4),'one-sided four-terminal buffer');
  const [a,g,b,v]=bank(chip,180),[ret,power,out]=bank(port,180);
  const upper=one(bank(port,90),'upper mounting pin'),lower=one(bank(port,270),'lower mounting pin');
  const names=[net(chip,a),net(chip,g),net(chip,b),net(chip,v),net(port,out)];
  named(names,'sig/ground/sig/power/sig');
  const [input,ground,drive,supply,signal]=names;
  if([ret,upper,lower].some(p=>net(port,p)!==ground)||net(port,power)!==supply||
    ![a,g,b,v].every((p,i)=>p.x===a.x&&a.y-p.y===i*G)||
    ![ret,power,out].every((p,i)=>p.x===ret.x&&ret.y-p.y===i*G))
    throw Error('Unproven port supply, return or pin pitch');
  const bias=one(pair(/^R\d/i,input,ground),'input pull-down');
  const resistor=one(pair(/^R\d/i,drive,signal),'output series resistor');
  const caps=pair(/^C\d/i,supply,ground);
  if(caps.length!==2||parts.length!==6||caps[0].x===caps[1].x)throw Error('Expected two ordered bypass capacitors');
  const returns=[bias,caps[0]].map(c=>root(c.pins.find(p=>net(c,p)===ground)));
  const keep=[a,g,b,v,ret,out,upper,lower].map(root).concat(returns);
  const [ia,ig,ib,iv,pg,po,pu,pl,rg,cg]=keep;
  if(compact){
    const same=(c,n,id)=>root(c.pins.find(p=>net(c,p)===n))===id;
    if(new Set(keep).size!==keep.length||!same(bias,input,ia)||!same(resistor,drive,ib)||
      !same(resistor,signal,po)||root(power)!==iv||caps.some(c=>!same(c,supply,iv)||!same(c,ground,cg)))
      throw Error('Expected integral buffered channel');
  }
  const e=railEditor(records,{...options,cell,net},keep);
  const l=compact?a.x:Math.ceil(cell.contentBox.minX/H)*H+12*G,r=out.x;
  const y=compact?power.y:Math.floor(cell.contentBox.maxY/H)*H-11*G,dy=y+2*G-v.y;
  const inputY=a.y+dy,biasX=l-9*G,escape=l-3*G,driveY=y-12*G;
  const first=compact?r-95:l+7*G,last=first+(compact?6:7)*G,sx=r-8*G,turn=r-25;
  if(compact?first-l<9*G:turn-last<3*G||sx-first<5*G||sx-last>2*G)throw Error('Port lacks an output corridor');
  e.move(chip,chip.x+l-a.x,chip.y+dy,chip.rotation||0);
  e.move(port,port.x,port.y+y-power.y,port.rotation||0);
  const [bp,bg]=e.shunt(bias,biasX,inputY-5*G,ground);
  e.route(ia,[l,inputY],[biasX,inputY],[biasX,bp.y]);
  e.label(ia,input,biasX,inputY,'LEFT_BOTTOM');
  e.route(rg,[biasX,bg.y],[biasX,bg.y-stub]);e.flag(ground,biasX,bg.y-stub);
  e.route(ig,[l,g.y+dy],[l-4*G,g.y+dy]);e.flag(ground,l-4*G,g.y+dy,270);
  if(compact){
    const [p,n]=e.shunt(resistor,escape,y-2*G-H,signal);
    e.route(ib,[l,b.y+dy],[escape,b.y+dy],[escape,p.y]);
    e.label(ib,drive,escape,b.y+dy,'LEFT_BOTTOM');
    e.route(po,[escape,n.y],[escape,driveY],[turn,driveY],[turn,y-G],[r,y-G]);
  }else{
    const [left,right]=series(resistor,net,drive,sx);
    if(turn-right<stub)throw Error('Output resistor lacks escape clearance');
    e.move(resistor,sx,driveY,resistor.rotation||0);
    e.route(ib,[l,b.y+dy],[escape,b.y+dy],[escape,driveY],[left,driveY]);
    e.label(ib,drive,escape,driveY,'LEFT_BOTTOM');
    e.route(po,[right,driveY],[turn,driveY],[turn,y-G],[r,y-G]);
  }
  e.label(po,signal,turn,y-G,'LEFT_BOTTOM');
  const feed=l+7*G;
  e.route(iv,[l,v.y+dy],[l-stub,v.y+dy],[l-stub,y],...(compact?[[feed,y]]:[]),[first,y],[last,y],[r,y]);
  e.route(iv,[feed,y],[feed,y+stub]);e.flag(supply,feed,y+stub);
  const base=y-65;
  for(const [i,c] of caps.entries()){
    const x=i?last:first,[p,n]=e.shunt(c,x,y-3*G,ground,compact);
    if(p.y>y-G||n.y<base+G)throw Error('Bypass lacks clearance');
    e.route(iv,[x,y],[x,p.y]);e.route(cg,[x,n.y],[x,base]);
  }
  e.route(cg,[last,base],[first,base],[first,base-stub]);e.flag(ground,first,base-stub);
  const high=y+G+stub;
  e.route(pg,[r,y+G],[r-stub,y+G],[r-stub,high],[r-75,high]);e.flag(ground,r-75,high,270);
  const top=upper.y+y-power.y,bot=lower.y+y-power.y;
  e.route(pu,[upper.x,top],[upper.x,top+25],[upper.x+stub,top+25]);e.flag(ground,upper.x+stub,top+25,90);
  e.route(pl,[lower.x,bot],[lower.x,bot-25]);e.flag(ground,lower.x,bot-25);
  return e.finish('Join buffered port, bias, series output and local supply bank');
}

export function planBufferedChannels(records,options){
  const {cellIds,componentTypes,pinOwners}=options;
  if(!cellIds?.length||new Set(cellIds).size!==cellIds.length)throw Error('Expected distinct channels');
  const plans=cellIds.map(cellId=>planBufferedPort(records,{...options,cellId,compact:true}));
  const plan=mergeSourcePlans(...plans);
  const used=new Set(records.map(r=>r.head.id));
  let next=0,ticket=Math.max(...records.map(r=>r.head.ticket||0))+1;
  for(const {head} of plan.add){
    do{head.id='bc'+(++next).toString(16).padStart(14,'0');}while(used.has(head.id));
    head.ticket=ticket++;
  }
  plan.stage={name:'Matched output channels',roots:plans.flatMap(p=>p.stage.roots)};
  const raw=records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n');
  const target=stableSourceContent(compileSourcePlan(raw,plan,{componentTypes,pinOwners}).source);
  return {...plan,note:'Match the inline drive and connector bypasses of repeated channels',
    validate:s=>({pass:stableSourceContent(s)===target})};
}

// A two-terminal floating output must never acquire a control-side return.
// Prove both pairs from the authoritative nets before routing either side.
export function planFloatingContact(records,options){
  const {cell,parts,net,root,pair}=isolatedCell(options);
  const relay=one(parts.filter(c=>active(c).length===4&&bank(c,180).length===2&&bank(c,0).length===2),'four-terminal isolator');
  const port=one(parts.filter(c=>active(c).length===2&&bank(c,180).length===2),'two-terminal contact port');
  const transistor=one(parts.filter(c=>active(c).length===3),'low-side switch');
  const [an,ka]=bank(relay,180),contacts=bank(relay,0),loads=bank(port,180);
  const gate=one(bank(transistor,180),'left drive pin'),drain=one(bank(transistor,90),'top switched pin');
  const source=one(bank(transistor,270),'bottom return');
  const [pos,neg]=[an,ka].map(p=>net(relay,p)),drive=net(transistor,gate),ground=net(transistor,source);
  const outputs=contacts.map(p=>net(relay,p));
  if(contacts.some((p,i)=>net(port,loads[i])!==outputs[i])||net(transistor,drain)!==neg||
      an.x!==ka.x||drain.x!==source.x||contacts[0].x!==contacts[1].x||loads[0].x!==loads[1].x)
    throw Error('Unexpected isolated terminal order');
  const seriesEnd=(n,kind)=>one(parts.flatMap(c=>/^R\d/i.test(c.designator)&&c.pins.length===2&&c.pins.some(p=>net(c,p)===n)?
    c.pins.filter(p=>net(c,p)!==n&&classOfNet(net(c,p))===kind).map(p=>net(c,p)):[]),'series '+kind);
  const supply=seriesEnd(pos,'power'),control=seriesEnd(drive,'sig');
  named([pos,neg,drive,ground,...outputs,supply,control],'sig/sig/sig/ground/sig/sig/power/sig');
  const feed=one(pair(/^R\d/i,supply,pos),'series current setter');
  const seriesIn=one(pair(/^R\d/i,control,drive),'gate resistor');
  const bias=one(pair(/^R\d/i,drive,ground),'gate return');
  if(parts.length!==6)throw Error('Unexpected branch on isolated output');
  for(const n of outputs){
    const ends=Object.values(options.nets).flatMap(m=>Object.values(m)).filter(v=>v===n);
    if(ends.length!==2)throw Error('Floating output has an extra terminal');
  }
  const ext=(c,n)=>root(one(c.pins.filter(p=>net(c,p)===n),'series terminal'));
  const keep=[an,ka,...contacts,gate,source].map(root).concat(ext(feed,supply),ext(seriesIn,control));
  const [ra,rk,rt,rb,rg,rs,rv,ri]=keep;
  const e=railEditor(records,{...options,cell,net},keep);
  const x=Math.ceil(cell.contentBox.minX/H)*H+18*G;
  const dx=x-an.x,right=contacts[0].x+dx,bend=right+5*G,target=bend+5*G;
  const gx=x-6*G,gy=ka.y-8*G,tx=gx+drain.x-gate.x,ty=gy+drain.y-gate.y;
  const fx=x-7*G,ix=gx-7*G,bx=gx-3*G,base=gy-10*G;
  if(tx>=x-stub||ty>=ka.y-stub||loads[0].y>=contacts[0].y||loads[1].y<=contacts[1].y)
    throw Error('Floating output lacks escape clearance');
  e.move(relay,relay.x+dx,relay.y,relay.rotation||0);
  e.move(port,port.x+target-loads[0].x,port.y,port.rotation||0);
  e.move(transistor,transistor.x+gx-gate.x,transistor.y+gy-gate.y,transistor.rotation||0);
  for(const [i,id]of [rt,rb].entries()){
    const y=contacts[i].y,yp=loads[i].y;
    e.route(id,[right,y],[bend,y],[bend,yp],[target,yp]);
    e.label(id,outputs[i],right,y,'LEFT_BOTTOM');
  }
  const [fl,fr]=series(feed,net,supply,fx);
  e.move(feed,fx,an.y,feed.rotation||0);
  e.route(rv,[fl,an.y],[fl-stub,an.y]);e.flag(supply,fl-stub,an.y,90);
  e.route(ra,[x,an.y],[fr,an.y]);e.label(ra,pos,x,an.y);
  e.route(rk,[x,ka.y],[tx,ka.y],[tx,ty]);e.label(rk,neg,x,ka.y);
  const [il,ir]=series(seriesIn,net,control,ix);
  e.move(seriesIn,ix,gy,seriesIn.rotation||0);
  e.route(ri,[il,gy],[il-5*G,gy]);e.label(ri,control,il-5*G,gy,'LEFT_BOTTOM');
  const [bp,bg]=e.shunt(bias,bx,gy-5*G,ground);
  if(ir>=bx||bp.y>=gy||bg.y<=base)throw Error('No space for gate return');
  e.route(rg,[ir,gy],[bx,gy],[gx,gy]);e.route(rg,[bx,gy],[bx,bp.y]);e.label(rg,drive,gx,gy);
  e.route(rs,[bx,bg.y],[bx,base],[tx,base],[tx,gy+source.y-gate.y]);
  e.route(rs,[tx,base],[tx,base-stub]);e.flag(ground,tx,base-stub);
  return e.finish('Join floating contact pair, isolated input and grounded drive');
}

// High-side pass transistor with a parallel gate clamp and one low-side
// driver. Require real G/S/D and K/A pin semantics, even when the package
// numbers differ. The clamp cathode must already be on the source rail.
export function planClampedHighSide(records,options){
  const {cell,parts,net,root,pair}=isolatedCell(options);
  const pin=(c,name)=>one(active(c).filter(p=>p.name===name),name+' terminal');
  const switches=parts.filter(c=>active(c).length===3);
  const pick=kind=>one(switches.filter(c=>classOfNet(net(c,pin(c,'S')))===kind),kind+' switch');
  const high=pick('power'),low=pick('ground');
  const port=one(parts.filter(c=>active(c).length===4&&bank(c,180).length===2),'switched port');
  const [out,ret]=bank(port,180),up=one(bank(port,90),'upper mount'),down=one(bank(port,270),'lower mount');
  const [hg,hs,hd,lg,ls,ld]=[high,low].flatMap(c=>['G','S','D'].map(k=>pin(c,k)));
  const [gate,input,output,bias,ground,drive]=[hg,hs,hd,lg,ls,ld].map((p,i)=>net(i<3?high:low,p));
  const z=one(pair(/^D\d/i,input,gate),'parallel clamp');
  if(net(z,pin(z,'K'))!==input||net(z,pin(z,'A'))!==gate||
     net(port,out)!==output||[ret,up,down].some(p=>net(port,p)!==ground))throw Error('Invalid clamp polarity or load return');
  if(lg.rot!==180||ls.rot!==270||ld.rot!==90||ld.x!==ls.x||parts.length!==8)
    throw Error('Unproven low-side driver');
  const pull=one(pair(/^R\d/i,input,gate),'source bias');
  const sink=one(pair(/^R\d/i,bias,ground),'driver bias');
  const limiter=one(pair(/^R\d/i,gate,drive),'drive resistor');
  const seriesIn=one(parts.filter(c=>/^R\d/i.test(c.designator)&&c!==sink&&c.pins.length===2&&
    c.pins.some(p=>net(c,p)===bias)),'control feed');
  const ctrl=one(seriesIn.pins.filter(p=>net(seriesIn,p)!==bias),'control input');
  const control=net(seriesIn,ctrl);
  named([gate,input,output,bias,ground,drive,control],'sig/power/sig/sig/ground/sig/sig');
  const keep=[hg,hs,out,lg,ls,ld,ctrl,ret,up,down].map(root);
  const [pwr,supply,load,ng,rs,dr,cmd,pg,pu,pd]=keep;
  const e=railEditor(records,{...options,cell,net},keep);
  const x=Math.ceil(cell.contentBox.minX/H)*H+25*G,y=out.y+8*G;
  const pose=e.placeSwitch(high,x,y-G,90,true);
  const tip=p=>one(pose.pins.filter(q=>q.num===p.num),'projected switch terminal');
  const s=tip(hs),d=tip(hd),g=tip(hg);
  if(s.y!==y||d.y!==y||s.rot!==180||d.rot!==0||g.rot!==270||g.x!==x)throw Error('Unsupported horizontal source and drain');
  const zx=x-14*G,rx=x-7*G,mid=y-7*G,top=y-35;
  const [zp,zn]=e.shunt(z,zx,top,gate),[rp,rn]=e.shunt(pull,rx,top,gate);
  e.route(supply,[s.x,y],[rx,y],[zx,y],[zx,y+stub]);e.flag(input,zx,y+stub);
  e.route(supply,[rx,y],[rx,rp.y]);e.route(supply,[zx,y],[zx,zp.y]);
  const limitX=x+55,[la,lb]=series(limiter,net,gate,limitX);
  e.move(limiter,limitX,mid,limiter.rotation||0);
  e.route(pwr,[zx,zn.y],[zx,mid],[rx,mid],[x,mid],[la,mid]);
  e.route(pwr,[rx,rn.y],[rx,mid]);e.route(pwr,[x,g.y],[x,mid]);
  e.label(pwr,gate,zx,mid,'LEFT_BOTTOM');
  const sinkX=x+12*G,gy=mid-65,gx=sinkX+lg.x-ld.x;
  const bx=gx-3*G,ix=gx-7*G,base=gy-8*G;
  e.move(low,low.x+sinkX-ld.x,low.y+gy-lg.y,low.rotation||0);
  e.route(dr,[lb,mid],[sinkX,mid],[sinkX,gy+ld.y-lg.y]);e.label(dr,drive,lb,mid,'LEFT_BOTTOM');
  const [bp,bg]=e.shunt(sink,bx,gy-4*G,ground);
  const [il,ir]=series(seriesIn,net,control,ix);
  e.move(seriesIn,ix,gy,seriesIn.rotation||0);
  e.route(cmd,[il,gy],[il-5*G,gy]);e.label(cmd,control,il-5*G,gy,'LEFT_BOTTOM');
  e.route(ng,[ir,gy],[bx,gy],[gx,gy]);e.route(ng,[bx,gy],[bx,bp.y]);e.label(ng,bias,gx,gy);
  e.route(rs,[bx,bg.y],[bx,base],[sinkX,base],[sinkX,base-stub]);
  e.route(rs,[sinkX,gy+ls.y-lg.y],[sinkX,base]);e.flag(ground,sinkX,base-stub);
  const corner=out.x-7*G;
  if(corner<=sinkX+stub)throw Error('No switched output corridor');
  e.route(load,[d.x,d.y],[corner,y],[corner,out.y],[out.x,out.y]);e.label(load,output,corner,out.y,'LEFT_BOTTOM');
  e.route(pg,[ret.x,ret.y],[ret.x-55,ret.y]);e.flag(ground,ret.x-55,ret.y,270);
  e.route(pu,[up.x,up.y],[up.x,up.y+25],[up.x+stub,up.y+25]);e.flag(ground,up.x+stub,up.y+25,90);
  e.route(pd,[down.x,down.y],[down.x,down.y-25]);e.flag(ground,down.x,down.y-25);
  return e.finish('Join high-side output, parallel clamp, gate bias and drive');
}
