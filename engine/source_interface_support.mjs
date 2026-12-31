import {GRID as G,HALF_GRID as H,GND_MIN_CLEARANCE as stub} from './cell_helpers.mjs';
import {railEditor} from './source_rail_bypass.mjs';
import {classOfNet} from './token_conformance.mjs';
import {rootsAt} from './series_feed_roles.mjs';
import {localGeom,placeGeom} from './local_geom.mjs';

const one=(xs,name)=>{
  if(xs.length!==1)throw Error('Expected one '+name);
  return xs[0];
};
const snap=v=>H*Math.round(v/H);
const xy=p=>[p.x,p.y];
const side=(c,rot)=>c.pins.filter(p=>p.rot===rot).sort((a,b)=>b.y-a.y);
function bank(records,options,count){
  const {cellId,cellRegions,model,nets}=options;
  const cell=one(cellRegions.filter(c=>c.id===cellId),'interface cell');
  const parts=model.components.filter(c=>cell.members.includes(c.designator));
  if(parts.length!==count||cell.members.length!==count)throw Error('Unexpected interface members');
  const net=(c,p)=>nets[c.designator][p.num];
  const root=p=>one(rootsAt(model,p),'source wire');
  const start=pins=>railEditor(records,{...options,cell,net},[...new Set(pins.map(root))]);
  const get=(size,re)=>one(parts.filter(c=>c.pins.length===size&&(!re||re.test(c.designator))),'role with '+size+' terminals');
  const pair=(a,b)=>one(parts.filter(c=>/^R\d/i.test(c.designator)&&c.pins.length===2&&a!==b&&
    [a,b].every(n=>c.pins.some(p=>net(c,p)===n))),'bias pair');
  return {net,root,start,get,pair,box:cell.contentBox};
}

// The outer pull-up clears both names. Route the grounded straps above the inner bias.
export function planMonitorBank(records,options){
  const {net,root,start,get,pair}=bank(records,options,4);
  const ic=get(10),cap=get(2,/^C\d/i),n=p=>net(ic,p);
  const [a,b,nc,s,t]=side(ic,180),right=side(ic,0);
  const [u,v,w,g,h]=right;
  if(!t||!h||!nc.noConnected||n(a)!==n(b)||n(a)!==n(g)||classOfNet(n(a))!=='ground'||
    n(w)!==n(u)||n(s)===n(t)||[s,t].some(p=>classOfNet(n(p))!=='sig')||
    [u,v,h].some(p=>classOfNet(n(p))!=='power')||!cap.pins.some(p=>net(cap,p)===n(h)))
    throw Error('Unsupported monitor pin order');
  const ret=one(cap.pins.filter(p=>net(cap,p)===n(g)),'bypass return');
  const rs=[s,t].map(p=>pair(n(p),n(h)));
  const supply=rs[0].pins.find(p=>net(rs[0],p)===n(h));
  const e=start([a,s,t,...right,ret,supply]);
  const x=a.x-G,y=a.y+5*G;
  e.route(root(a),xy(b),[x,b.y],[x,a.y],[x,y],[a.x+stub,y]);
  e.route(root(a),xy(a),[x,a.y]);e.flag(n(a),a.x+stub,y,90);
  const rail=s.y+8*G,name=s.x-4*G;
  const taps=[s,t].map((p,i)=>{
    const k=s.x-(i?9:4)*G;
    const [high,low]=e.shunt(rs[i],k,s.y+4*G,n(p));
    if(!i){
      e.route(root(p),xy(p),[k,p.y],xy(low));
    }else e.route(root(p),xy(p),[name,p.y],[k,p.y],xy(low));
    e.label(root(p),n(p),name,p.y,'LEFT_BOTTOM');
    e.route(root(supply),xy(high),[k,rail]);
    return k;
  });
  e.route(root(supply),[taps[0],rail],[taps[1],rail],[taps[1],rail+stub]);
  e.flag(n(h),taps[1],rail+stub);
  const cx=h.x+3*G+H,cy=h.y-7*G;
  const [hot,cold]=e.shunt(cap,cx,cy,n(g));
  for(const [i,p] of right.entries()){
    const k=p.x+stub+i%2*G,row=p.y+[5,3,1,-2,-5][i]*H,end=p.x+5*G+H;
    e.route(root(p),xy(p),[k,p.y],[k,row],...(p===h?[[cx,row]]:[]),[end,row]);
    e.flag(n(p),end,row,p===g?90:270);
    if(p===h)e.route(root(p),[cx,row],xy(hot));
  }
  e.route(root(ret),xy(cold),[cx,cold.y-stub]);e.flag(n(g),cx,cold.y-stub);
  return e.finish('Join both bus pull-ups, strap returns and monitor bypass');
}

// Keep all mounting pins on a single spine. Each termination is in line
// with its own pin. The protector's bypass drops beyond both data labels.
export function planSinkPort(records,options){
  return terminatedPort(records,options);
}

// A separate bias bank can share its frame with the receptacle. Keep the
// protection array and its two through channels together in the original frame.
export function planSourcePort(records,options){
  const {model,cellRegions,cellId,biasId}=options;
  const a=one(cellRegions.filter(c=>c.id===cellId),'protected interface');
  const b=one(cellRegions.filter(c=>c.id===biasId),'bias bank');
  const frame=c=>{
    const parts=model.components.filter(p=>c.members.includes(p.designator));
    if(parts.length!==2||c.members.length!==2)throw Error('Expected a pair in each frame');
    return one(model.rectangles.map(r=>r.bbox).filter(f=>parts.every(p=>
      f.minX<p.x&&p.x<f.maxX&&f.minY<p.y&&p.y<f.maxY)),'containing frame');
  };
  const fa=frame(a),fb=frame(b);
  if(fa===fb)throw Error('Expected distinct frames');
  const cell={id:cellId,members:[...a.members,...b.members]};
  const layout={xc:snap((fa.minX+fa.maxX)/2),yc:snap((fa.minY+fa.maxY)/2)+6*G,
    xj:snap((fb.minX+fb.maxX)/2)+8*G,y:snap((fb.minY+fb.maxY)/2)};
  return terminatedPort(records,{...options,cellRegions:[cell]},layout);
}

function terminatedPort(records,options,layout){
  const {net,root,start,get,pair,box}=bank(records,options,layout?4:5);
  const port=get(16),array=get(6),cap=layout?null:get(2,/^C\d/i);
  const left=side(port,180),mount=side(port,0),l=side(array,180),r=side(array,0);
  const n=p=>net(port,p),d=p=>net(array,p);
  const ground=n(left[0]),rail=n(left[1]);
  if(left.length!==12||mount.length!==4||l.length!==3||r.length!==3||
    classOfNet(ground)!=='ground'||classOfNet(rail)!=='power'||
    mount.some(p=>n(p)!==ground)||n(left[11])!==ground||n(left[10])!==rail||
    !left[2].noConnected||!left[8].noConnected||d(l[1])!==ground||d(r[1])!==rail||
    (cap&&!cap.pins.some(p=>net(cap,p)===rail))||n(left[3])===n(left[9])||
    left.slice(4,8).some((p,i)=>n(p)!==d(l[i%2*2])||n(p)!==d(r[i%2*2])))
    throw Error('Unsupported port pin order');
  const bias=layout?rail:ground;
  const ret=cap&&one(cap.pins.filter(p=>net(cap,p)===ground),'return');
  const terms=[left[3],left[9]].map(p=>pair(n(p),bias));
  const e=start([...left.filter(p=>!p.noConnected),mount[0],...l,...r,...(ret?[ret]:[]),
    ...terms.map(c=>c.pins.find(p=>net(c,p)===bias))]);
  const y=layout?.y??(snap((box.maxY+box.minY)/2)+2*G);
  const xc=layout?.xc??(snap(box.maxX)-16*G),xj=layout?.xj??(xc-17*G);
  e.move(port,xj,y,port.rotation||0);e.move(array,xc,layout?.yc??y,array.rotation||0);
  const x=left[0].x-port.x+xj,col=x-5*G-H;
  for(const [i,p] of left.entries()){
    if(p.noConnected)continue;
    const k=p.y-port.y+y,w=root(p);
    if(n(p)===ground){
      const row=k+(i?-stub:stub);
      e.route(w,[x,k],[x-stub,k],[x-stub,row],[x-3*G-H,row]);e.flag(ground,x-3*G-H,row,270);
    }else if(n(p)===rail){
      e.route(w,[x,k],[x-3*G-H,k]);e.flag(rail,x-3*G-H,k,90);
    }else{
      e.route(w,[x,k],[col,k]);e.label(w,n(p),col,k,'LEFT_BOTTOM');
      if(i!==3&&i!==9)continue;
      const c=terms[i===3?0:1],cx=x-11*G;
      const pose=horizontal(e,c,net,n(p),cx,k);
      const gr=root(c.pins.find(q=>net(c,q)===bias));
      e.route(w,[col,k],xy(pose.right));e.route(gr,xy(pose.left),[pose.left.x-stub,k]);
      e.flag(bias,pose.left.x-stub,k,layout?90:270);
    }
  }
  const spine=mount[0].x-port.x+xj+stub,mw=root(mount[0]);
  let prev;
  for(const p of mount){
    const row=p.y-port.y+y;
    e.route(mw,[spine-stub,row],[spine,row]);
    if(prev!==undefined)e.route(mw,[spine,prev],[spine,row]);
    prev=row;
  }
  e.route(mw,[spine,prev],[spine,prev-stub]);e.flag(ground,spine,prev-stub);
  for(const p of [...l,...r]){
    const sign=p.rot===180?-1:1,k=p.x-array.x+xc,row=p.y-array.y+(layout?.yc??y),w=root(p);
    const end=k+sign*(2*G+H);
    if(d(p)===ground){
      e.route(w,[k,row],[end-G,row]);e.flag(ground,end-G,row,270);
    }else if(d(p)===rail){
      if(!cap){
        e.route(w,[k,row],[end+G,row]);e.flag(rail,end+G,row,270);
        continue;
      }
      const tap=k+4*G;
      const [a,b]=e.shunt(cap,xc,row-6*G,ground);
      e.route(w,[k,row],[tap,row],[tap+4*G+H,row]);e.flag(rail,tap+4*G+H,row,270);
      e.route(w,[tap,row],[tap,a.y+G],[xc,a.y+G],xy(a));e.route(root(ret),xy(b),[xc,b.y-stub]);e.flag(ground,xc,b.y-stub);
    }else{
      e.route(w,[k,row],[end,row]);e.label(w,d(p),end,row,sign<0?'LEFT_BOTTOM':'RIGHT_BOTTOM');
    }
  }
  return e.finish(layout?'Join both port pull-ups and retain the protected data pair':
    'Connect both independent sink terminations and the protector bypass');
}

function horizontal(e,c,net,rightNet,x,y){
  const {rotation,pins}=one([0,90,180,270].map(rotation=>({
    rotation,pins:placeGeom(localGeom(c),x,y,rotation,!!c.mirror).pins
  })).filter(({pins})=>pins.every(p=>p.y===y&&p.rot===(net(c,p)===rightNet?0:180))),'inline pose');
  e.move(c,x,y,rotation);
  return {left:pins.find(p=>p.rot===180),right:pins.find(p=>p.rot===0)};
}

// Input connector with opposing shield tabs and a series sensing element.
// The Kelvin pickoff is on the same physical stroke as the input terminal.
export function planSeriesInput(records,options){
  const {net,root,start,get,box}=bank(records,options,2);
  const jack=get(4),series=get(2,/^R\d/i);
  const [hot,ret]=side(jack,180),top=one(side(jack,90),'upper tab'),bottom=one(side(jack,270),'lower tab');
  const input=net(jack,hot),ground=net(jack,ret);
  const output=one(series.pins.filter(p=>net(series,p)!==input),'downstream rail');
  if([top,bottom].some(p=>net(jack,p)!==ground)||classOfNet(ground)!=='ground'||
    [input,net(series,output)].some(n=>classOfNet(n)!=='power'))throw Error('Expected two series rails');
  const e=start([...jack.pins,output]);
  const x=snap(box.maxX)+4*G,y=jack.y+2*G;
  e.move(jack,x,y,jack.rotation||0);
  // Reserve the space above the input line for the sense branch.
  e.captionRight(jack,x+3*G,y);
  const move=p=>[x+p.x-jack.x,y+p.y-jack.y];
  const [hx,hy]=move(hot),[gx,gy]=move(ret),[tx,ty]=move(top),[bx,by]=move(bottom);
  const pose=horizontal(e,series,net,input,x-6*G,hy);
  const tap=hx-G;
  e.route(root(hot),[hx,hy],[tap,hy],xy(pose.right));
  e.route(root(hot),[tap,hy],[tap,hy+4*G]);e.flag(input,tap,hy+4*G);
  e.route(root(output),xy(pose.left),[pose.left.x-stub,hy]);e.flag(net(series,output),pose.left.x-stub,hy,90);
  e.route(root(ret),[gx,gy],[gx-stub,gy],[gx-stub,gy-2*G],[gx-4*G,gy-2*G]);e.flag(ground,gx-4*G,gy-2*G,270);
  e.route(root(top),[tx,ty],[tx,ty+2*G],[tx+stub,ty+2*G]);e.flag(ground,tx+stub,ty+2*G,90);
  e.route(root(bottom),[bx,by],[bx,by-2*G]);e.flag(ground,bx,by-2*G);
  return e.finish('Wire the input current path through its series element');
}
