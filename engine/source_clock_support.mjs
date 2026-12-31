import {passiveSupportCells} from './passive_support_roles.mjs';
import {GRID as G,HALF_GRID as H,GND_MIN_CLEARANCE as stub} from './cell_helpers.mjs';
import {railEditor,railCell,isolatedCell} from './source_rail_bypass.mjs';
import {classOfNet} from './token_conformance.mjs';
import {rootsAt,wireRoot} from './series_feed_roles.mjs';

const one=(xs,name)=>{
 if(xs.length!==1)throw Error('Expected one '+name);
 return xs[0];
};
const snap=v=>H*Math.round(v/H);
const pin=(c,net,n)=>one(c.pins.filter(p=>!p.noConnected&&net(c,p)===n),'numbered terminal of '+c.designator);
const pairs=(parts,type)=>parts.filter(c=>type.test(c.designator)&&c.pins.length===2&&c.pins.every(p=>!p.noConnected));
const ofClass=(c,net,kind)=>one(c.pins.filter(p=>!p.noConnected&&classOfNet(net(c,p))===kind),kind+' terminal');
const sig=n=>n&&n!=='-'&&classOfNet(n)==='sig';

// Attach a single local shunt without rebuilding unrelated processor fanout.
// Keep its visible name in the original column. The lower adjacent supply
// caption, including the measured text, defines the outside drop corridor.
export function planPinShunt(records,options){
 const {cellId,cellRegions,model,nets}=options;
 const cell=one(cellRegions.filter(c=>c.id===cellId),'shunt cell');
 const parts=model.components.filter(c=>cell.members.includes(c.designator));
 const cap=one(pairs(parts,/^C\d/i),'local capacitor'),owner=one(parts.filter(c=>c.pins.length>2),'pin owner');
 const net=(c,p)=>nets[c.designator]?.[p.num];
 const ret=ofClass(cap,net,'ground'),hot=cap.pins.find(p=>p!==ret),name=net(cap,hot);
 const served=pin(owner,net,name),root=p=>one(rootsAt(model,p),'exclusive stub');
 if(parts.length!==2||!sig(name)||served.rot!==0)throw Error('Unsupported shunt bank');
 const [w,old,gr]=[served,hot,ret].map(root);
 if(new Set([w,old,gr]).size!==3)throw Error('Shunt already joined');
 for(const id of [w,old,gr]){
  if(model.wires.filter(l=>wireRoot(l.id)===id).length!==1||
    model.components.flatMap(c=>c.pins.filter(p=>rootsAt(model,p).includes(id))).length!==1)
   throw Error('Shared pin branch');
 }
 const label=one(model.netflags.filter(f=>f.kind==='sig'&&f.wireId===w&&f.y===served.y&&f.x>served.x),'outer signal name');
 const flag=one(model.netflags.filter(f=>f.id&&rootsAt(model,f).includes(gr)&&f.net===net(cap,ret)),'shunt ground');
 const obstacles=model.netflags.filter(f=>f.x===label.x&&f.y<served.y&&f.y>=served.y-3*G);
 const edge=Math.max(label.x,...obstacles.flatMap(f=>[f.nameBox?.maxX,f.bbox?.maxX].filter(Number.isFinite)));
 const x=Math.ceil((edge+H)/H)*H,y=served.y-3*G;
 const e=railEditor(records,{...options,cell,net,branchRoots:[cap.id,w,old,gr,flag.id]},[w,gr]);
 const [p,g]=e.shunt(cap,x,y,net(cap,ret));
 if(p.y>served.y-G)throw Error('Shunt pin escape too short');
 e.route(w,[served.x,served.y],[label.x,label.y],[x,label.y],[x,p.y]);e.label(w,name,label.x,label.y);
 e.route(gr,[x,g.y],[x,g.y-stub]);e.flag(net(cap,ret),x,g.y-stub);
 return e.finish('Connect the local bypass outside the adjacent fanout');
}

// Keep the normally open switch in its measured pose. Its grounded end
// escapes horizontally, then turns down. The same junction serves a pull-up
// and an optional timing capacitor, without an extra name-only leaf.
export function planStrapBank(records,options){
 const {cell,parts,net,root,pair}=isolatedCell(options);
 const sw=one(pairs(parts,/^(SW|KEY|S)\d/i),'grounding switch');
 const ret=ofClass(sw,net,'ground'),inPin=ofClass(sw,net,'sig');
 const ground=net(sw,ret),n=net(sw,inPin);
 const resistors=pairs(parts,/^R\d/i),caps=pairs(parts,/^C\d/i);
 const supply=one([...new Set(resistors.map(c=>net(c,ofClass(c,net,'power'))))],'pull-up rail');
 const bias=one(pair(/^R\d/i,n,supply),'local switch pull-up');
 const others=resistors.filter(c=>c!==bias).sort((a,b)=>a.x-b.x);
 if(!sig(n)||ret.rot!==180||inPin.rot!==0||ret.y!==inPin.y||caps.length>1||
    parts.length!==resistors.length+caps.length+1||caps.length!==pair(/^C\d/i,n,ground).length||
    new Set(resistors.map(c=>net(c,ofClass(c,net,'sig')))).size!==resistors.length)
    throw Error('Unsupported strap topology');
 const [s,r,v]=[inPin,ret,pin(bias,net,supply)].map(root);
 const extras=others.map(c=>root(ofClass(c,net,'sig')));
 const returns=caps.map(c=>root(pin(c,net,ground)));
 const e=railEditor(records,{...options,cell,net},[s,r,v,...extras,...returns]);
 const box=cell.contentBox;
 const x=snap(others.length?box.minX+13*G:box.maxX-10*G);
 const mid=snap((box.minY+box.maxY)/2)-G,cy=mid+5*G,top=cy+4*G;
 const right=x-4*G,left=right+ret.x-inPin.x;
 e.move(sw,sw.x+right-inPin.x,sw.y+mid-inPin.y,sw.rotation||0);
 const [a,b]=e.shunt(bias,x,cy,n);
 e.route(s,[right,mid],[x,mid],[x,b.y]);e.label(s,n,x,mid);
 e.route(r,[left,mid],[left-stub,mid],[left-stub,mid-4*G]);e.flag(ground,left-stub,mid-4*G);
 e.route(v,[x,a.y],[x,top],[x,top+stub]);e.flag(supply,x,top+stub);
 for(const [i,c]of caps.entries()){
  const [p,g]=e.shunt(c,x,mid-5*G,ground);
  e.route(s,[x,mid],[x,p.y]);e.route(returns[i],[x,g.y],[x,g.y-stub]);e.flag(ground,x,g.y-stub);
 }
 let last=x;
 for(const [i,c]of others.entries()){
  const signal=net(c,ofClass(c,net,'sig')),tx=x+9*G+i*6*G;
  const [p,q]=e.shunt(c,tx,cy,signal),end=mid-i*3*G;
  e.route(v,[last,top],[tx,top],[tx,p.y]);
  e.route(extras[i],[tx,q.y],[tx,end],[tx+5*G,end]);e.label(extras[i],signal,tx+5*G,end);
  last=tx;
 }
 return e.finish('Connect local switch, pull-up and timing or strap bank');
}

// Four-terminal passive crystal, series drive and one shunt on each end.
// Retain both case returns. Neither of them can replace a load capacitor.
export function planCrystalBank(records,options){
 const {cell,parts,net,root,pair}=isolatedCell(options);
 const crystal=one(parts.filter(c=>c.pins.length===4),'four-terminal resonator');
 const series=one(pairs(parts,/^[LR]\d/i),'series element');
 const contact=(kind,rot)=>one(crystal.pins.filter(p=>!p.noConnected&&p.rot===rot&&classOfNet(net(crystal,p))===kind),'crystal '+kind);
 const a=contact('sig',180),b=contact('sig',0),ga=contact('ground',180),gb=contact('ground',0);
 const ground=net(crystal,ga),na=net(crystal,a),nb=net(crystal,b);
 const [start,end]=series.pins.slice().sort((p,q)=>p.x-q.x);
 const drive=net(series,start);
 if(parts.length!==4||!sig(drive)||new Set([drive,na,nb]).size!==3||net(series,end)!==na||
   ground!==net(crystal,gb)||start.rot!==180||end.rot!==0||start.y!==end.y||
   a.y>=ga.y||b.y<=gb.y||a.x!==ga.x||b.x!==gb.x)
   throw Error('Unproven resonator connections');
 const caps=[na,nb].map(n=>one(pair(/^C\d/i,n,ground),'load capacitor'));
 const keep=[start,a,b,ga,gb,pin(caps[0],net,ground)].map(root);
 const [ext,left,right,caseL,caseR,common]=keep;
 const e=railEditor(records,{...options,cell,net},keep);
 const mid=snap((cell.contentBox.minY+cell.contentBox.maxY)/2)-G;
 const dy=mid-crystal.y,l=a.x,r=b.x,yl=a.y+dy,yr=b.y+dy;
 const xl=l-5*G,xr=r+6*G,bot=yl-9*G,cy=yl-5*G;
 const se=xl-25,ss=se-(end.x-start.x);
 e.move(crystal,crystal.x,mid,crystal.rotation||0);
 e.move(series,series.x+se-end.x,series.y+yl-end.y,series.rotation||0);
 e.route(ext,[ss-5*G,yl],[ss,yl]);e.label(ext,drive,ss-5*G,yl,'LEFT_BOTTOM');
 e.route(left,[se,yl],[xl,yl],[l,yl]);e.label(left,na,l,yl);
 e.route(right,[r,yr],[xr,yr]);e.label(right,nb,xr,yr);
 const top=ga.y+dy+3*G;
 e.route(caseL,[l,ga.y+dy],[l-stub,ga.y+dy],[l-stub,top],[xl,top]);e.flag(ground,xl,top,270);
 e.route(caseR,[r,gb.y+dy],[r+stub,gb.y+dy],[r+stub,cy+G]);e.flag(ground,r+stub,cy+G);
 for(const [i,c]of caps.entries()){
  const x=i?xr:xl,[p,q]=e.shunt(c,x,cy,ground);
  if(q.y-bot<G||yl-p.y<G)throw Error('Load capacitor escape too short');
  e.route(i?right:left,[x,i?yr:yl],[x,p.y]);
  e.route(common,[x,q.y],[x,bot]);
 }
 e.route(common,[xl,bot],[xr,bot],[xr,bot-stub]);e.flag(ground,xr,bot-stub);
 return e.finish('Join crystal, series drive and load pair with separate case returns');
}

export function planMatchingBank(records,options){
 const {cell,net,root}=isolatedCell(options);
 const row=one(passiveSupportCells(options.model,{...options,cellRegions:[cell],classify:classOfNet}),'isolated passive cell');
 if(row.kind==='indicator'){
  const {led,r,supply,an,cat}=row;
  const keep=[supply,an,cat].map(t=>root(t.p)),[v,series,load]=keep;
  const e=railEditor(records,{...options,cell,net},keep);
  const x=snap((cell.contentBox.minX+cell.contentBox.maxX)/2)-3*G,y=snap((cell.contentBox.minY+cell.contentBox.maxY)/2);
  const [p,q]=e.shunt(r,x,y+35,an.n);
  const [a,b]=e.shunt(led,x+6*G,y-35,cat.n);
  e.route(v,[x,p.y],[x,p.y+stub]);e.flag(supply.n,x,p.y+stub);
  e.route(series,[x,q.y],[x,y],[a.x,y],[a.x,a.y]);e.label(series,an.n,x,y,'LEFT_BOTTOM');
  e.route(load,[b.x,b.y],[b.x,b.y-stub],[b.x+5*G,b.y-stub]);e.label(load,cat.n,b.x+5*G,b.y-stub);
  return e.finish('Connect series indicator from supply to active-low control');
 }
 const {coil,port,ret,out,input,a,b}=row;
 if(input.p.rot!==180||out.p.rot!==270||ret.p.rot!==90||ret.p.x!==out.p.x||
   pin(coil,net,out.n).rot!==0||coil.pins.some(p=>p.y!==coil.y))throw Error('Unsupported termination pose');
 const keep=[input.p,out.p,ret.p,pin(a,net,ret.n)].map(root);
 const [left,right,shell,common]=keep;
 const e=railEditor(records,{...options,cell,net},keep);
 const box=cell.contentBox,y=snap(box.minY)+13*G,x=snap((box.minX+box.maxX)/2)-35;
 const xl=x-6*G,xr=x+6*G,tip=xr+6*G,base=y-7*G;
 e.move(coil,x,y,coil.rotation||0);
 e.move(port,port.x+tip-out.p.x,port.y+y+5*G-out.p.y,port.rotation||0);
 const [l,r]=coil.pins.map(p=>x+p.x-coil.x).sort((a,b)=>a-b);
 if(l-xl<3*G||xr-r<3*G)throw Error('Matching network lacks label clearance');
 e.route(left,[xl,y],[l,y]);e.label(left,input.n,xl,y,'LEFT_BOTTOM');
 e.route(right,[r,y],[xr,y],[tip,y],[tip,y+5*G]);e.label(right,out.n,tip,y);
 const top=y+5*G+ret.p.y-out.p.y;
 e.route(shell,[tip,top],[tip,top+stub],[tip+stub,top+stub]);e.flag(ret.n,tip+stub,top+stub,90);
 for(const [c,tx,id]of [[a,xl,left],[b,xr,right]]){
  const [p,q]=e.shunt(c,tx,y-3*G,ret.n);
  if(y-p.y<G||q.y-base<G)throw Error('Matching shunt lacks clearance');
  e.route(id,[tx,y],[tx,p.y]);e.route(common,[tx,q.y],[tx,base]);
 }
 e.route(common,[xl,base],[xr,base],[xr,base-stub]);e.flag(ret.n,xr,base-stub);
 return e.finish('Join both matching shunts and series element to the terminated port');
}

// A left crystal pair in the same cell as its owner has a lower inner
// route and an upper outer route. The two load branches leave on opposite
// sides of those routes. Keep data rows and all numbered NCs intact.
export function planClockedController(records,options){
 const compact=options.compact===true;
 const {model}=options;
 const {cell,parts,net,root,pair}=compact?railCell(options):isolatedCell(options);
 const ic=one(parts.filter(c=>c.pins.length>4),'clock owner');
 const y=one(parts.filter(c=>/^[XY]\d/i.test(c.designator)&&c.pins.length===4),'passive clock');
 const contact=(kind,rot)=>one(y.pins.filter(p=>!p.noConnected&&p.rot===rot&&classOfNet(net(y,p))===kind),'resonator '+kind);
 const a=contact('sig',180),b=contact('sig',0),ga=contact('ground',180),gb=contact('ground',0);
 const ground=net(y,ga),na=net(y,a),nb=net(y,b),lo=pin(ic,net,na),hi=pin(ic,net,nb);
 const ret=pin(ic,net,ground),used=ic.pins.filter(p=>!p.noConnected);
 const power=used.filter(p=>classOfNet(net(ic,p))==='power').sort((p,q)=>p.y-q.y);
 const data=used.filter(p=>![ret,lo,hi,...power].includes(p));
 if(parts.length!==6||power.length!==2||a.y>=b.y||a.x!==ga.x||b.x!==gb.x||a.y!==gb.y||b.y!==ga.y||
    !sig(na)||!sig(nb)||na===nb||ground!==net(y,gb)||lo.rot!==180||hi.rot!==180||ret.rot!==90||
    lo.x!==hi.x||hi.y-lo.y!==G||power.some(p=>p.rot!==0||p.x!==power[0].x)||power[1].y-power[0].y!==G||
    data.some(p=>![0,180].includes(p.rot)||!sig(net(ic,p))||p.y>=lo.y))
   throw Error('Unsupported local clock and supply banks');
 const caps=[na,nb,...power.map(p=>net(ic,p))].map(n=>one(pair(/^C\d/i,n,ground),'dedicated clock or supply shunt'));
 if(new Set(caps).size!==4)throw Error('Shared clock or rail shunt');
 const [ca,cb]=caps,hot=pin(cb,net,nb),cold=pin(cb,net,ground);
 if(hot.rot!==180||cold.rot!==0||hot.y!==cold.y)throw Error('Unsupported upper load orientation');
 const [wa,wb,gl,gr,rl,rr,bus,caseRoot,lowRail,highRail]=
   [lo,hi,ga,gb,pin(ca,net,ground),cold,pin(caps[2],net,ground),ret,...power].map(root);
 const retained=[wa,wb,gl,gr,rl,rr,bus,caseRoot,lowRail,highRail,...data.map(root)];
 if(compact){
   const expected=[[wa,a,pin(ca,net,na)],[wb,b,hot],[lowRail,pin(caps[2],net,net(ic,power[0]))],
     [highRail,pin(caps[3],net,net(ic,power[1]))],[bus,pin(caps[3],net,ground)]];
   if(new Set(retained).size!==retained.length||expected.some(([id,...ps])=>ps.some(p=>root(p)!==id))||
      model.components.some(c=>!parts.includes(c)&&c.pins.some(p=>rootsAt(model,p).some(id=>retained.includes(id)))))
      throw Error('Compact layout requires an intact local clock bank');
 }
 const e=railEditor(records,{...options,cell,net},retained);
 const box=cell.contentBox,axis=snap((box.minX+box.maxX)/2)+2*G;
 const dx=compact?0:axis-ic.x,dy=compact?0:snap((box.maxY+box.minY)/2)+2*G-ic.y;
 const x=lo.x+dx,row=lo.y+dy,upper=hi.y+dy,ax=x-12*G,bx=ax+b.x-a.x,ay=row+2*G,by=ay+b.y-a.y;
 const xl=ax-35,xr=x-H;
 if(bx+5*G>xr||bx-ax<5*G)throw Error('Insufficient load and return corridors');
 e.move(ic,ic.x+dx,ic.y+dy,ic.rotation||0);
 e.move(y,y.x+ax-a.x,y.y+ay-a.y,y.rotation||0);
 const lower=compact?ax:xl;
 const [p,q]=e.shunt(ca,lower,row-(compact?2*G+H:5*G),ground);
 e.route(wa,[ax,ay],[xl,ay],[xl,row],...(compact?[[lower,row]]:[]),[x,row]);
 e.route(wa,[lower,row],[lower,p.y]);e.label(wa,na,xl,ay,'LEFT_BOTTOM');
 e.route(rl,[lower,q.y],[lower,q.y-stub]);e.flag(ground,lower,q.y-stub);
 const tap=bx+(compact?stub:25);
 e.route(wb,[bx,by],[tap,by],[xr,by],[xr,upper],[x,upper]);
 if(compact){
   const [top,bottom]=e.shunt(cb,tap,by+3*G,nb);
   e.route(wb,[tap,by],[tap,bottom.y]);e.label(wb,nb,tap,by,'LEFT_BOTTOM');
   e.route(rr,[tap,top.y],[tap,top.y+stub],[tap+stub,top.y+stub]);e.flag(ground,tap+stub,top.y+stub,90);
 }else{
   const load=by+5*G,end=tap+stub+cold.x-hot.x;
   e.move(cb,cb.x+tap+stub-hot.x,cb.y+load-hot.y,cb.rotation||0);
   e.route(wb,[tap,by],[tap,load],[tap+stub,load]);e.label(wb,nb,tap,by);
   e.route(rr,[end,load],[end+stub,load]);e.flag(ground,end+stub,load,90);
 }
 e.route(gl,[ax,by],[ax-stub,by]);e.flag(ground,ax-stub,by,270);
 e.route(gr,[bx,ay],[bx+G,ay]);e.flag(ground,bx+G,ay,90);
 for(const pin of data){
  const sign=pin.rot===180?-1:1,tx=pin.x+dx+sign*55,ty=pin.y+dy;
  e.route(root(pin),[pin.x+dx,ty],[tx,ty]);e.label(root(pin),net(ic,pin),tx,ty,sign<0?'LEFT_BOTTOM':'RIGHT_BOTTOM');
 }
 const gx=ret.x+dx,gy=ret.y+dy;
 e.route(caseRoot,[gx,gy],[gx,gy+25],[gx+stub,gy+25]);e.flag(ground,gx+stub,gy+25,90);
 const sx=power[0].x+dx,sy=power[0].y+dy,left=sx+85,tip=left+stub,right=tip+(compact?5:6)*G;
 const cy=sy-7*G,base=cy-55;
 for(const [i,id]of [lowRail,highRail].entries()){
  const tx=i?right:left,ty=sy+i*3*G;
  const [t,g]=e.shunt(caps[2+i],tx,cy,ground);
  if(i){
   // The upper feed goes around both captions before descending.
   e.route(id,[sx,sy+G],[sx+stub,sy+G],[sx+stub,ty],[left,ty],[tip,ty]);
   e.route(id,[left,ty],[left,ty+3*G],[right,ty+3*G],[tx,t.y]);
  }else{
   e.route(id,[sx,ty],[tx,ty],[tip,ty]);
   e.route(id,[tx,ty],[tx,t.y]);
  }
  e.flag(net(ic,power[i]),tip,ty,270);e.route(bus,[tx,g.y],[tx,base]);
 }
 e.route(bus,[left,base],[right,base],[right,base-stub]);e.flag(ground,right,base-stub);
 return e.finish('Route clock loads and bypass banks at the numbered controller pins');
}
