import {railEditor} from './source_rail_bypass.mjs';
import {rootsAt,wireRoot} from './series_feed_roles.mjs';
import {classOfNet} from './token_conformance.mjs';
import {GRID as G,HALF_GRID as H,GND_MIN_CLEARANCE as stub} from './cell_helpers.mjs';

function one(xs,name){
  if(xs.length!==1)throw Error('Expected one '+name);
  return xs[0];
}

// Move the two remote pull-ups onto the exposed side of a dense fanout.
// Leave the switch bias on its own supply and take the local pull-ups from
// the intervening rail pin, around the outside of the signal column.
export function planFanoutBias(records,options){
  const {cellRegions,cellId,biasId,model,nets}=options;
  const region=id=>one(cellRegions.filter(c=>c.id===id),'functional bank');
  const host=region(cellId),bias=region(biasId);
  const parts=cell=>model.components.filter(c=>cell.members.includes(c.designator));
  const chip=one(parts(host).filter(c=>c.pins.length>4),'controller');
  const bank=parts(bias);
  const resistors=bank.filter(c=>/^R\d/i.test(c.designator)&&c.pins.length===2);
  const sw=one(bank.filter(c=>/^(SW|KEY|S)\d/i.test(c.designator)),'switch');
  const net=(c,p)=>nets[c.designator][p.num],pin=(c,k)=>one(c.pins.filter(p=>!p.noConnected&&classOfNet(net(c,p))===k),k+' pin');
  const root=p=>one(rootsAt(model,p),'numbered branch');
  const supply=one([...new Set(resistors.map(c=>net(c,pin(c,'power'))))],'shared rail');
  const tied=one(resistors.filter(c=>root(pin(c,'sig'))===root(pin(sw,'sig'))),'switched pull-up');
  const rows=resistors.filter(c=>c!==tied).map(c=>{
    const p=pin(c,'sig'),n=net(c,p);
    const at=one(chip.pins.filter(q=>q.rot===180&&net(chip,q)===n),'served pin');
    const w=root(at),f=one(model.netflags.filter(t=>t.wireId===w&&t.net===n),'signal label');
    if(f.y!==at.y||f.x>=at.x||model.wires.filter(l=>wireRoot(l.id)===w).length!==1)throw Error('Shared signal stub');
    return {c,at,n,w,f,old:root(p)};
  }).sort((a,b)=>b.at.y-a.at.y);
  if(rows.length!==2||bank.length!==4)throw Error('Expected two unswitched pull-ups');
  const [hi,lo]=rows;
  const power=one(chip.pins.filter(p=>p.rot===180&&net(chip,p)===supply&&p.y>lo.at.y&&p.y<hi.at.y),'inner supply');
  const local=root(power),remote=root(pin(tied,'power'));
  const flag=id=>one(model.netflags.filter(f=>f.id&&f.net===supply&&rootsAt(model,f).includes(id)),'feed flag');
  const feed=flag(local),outer=flag(remote);
  if(hi.f.x!==lo.f.x||feed.x!==hi.f.x||feed.y!==power.y||rows.some(r=>root(pin(r.c,'power'))!==remote)||
    new Set([local,remote,...rows.flatMap(r=>[r.w,r.old])]).size!==6)throw Error('Unsupported bias corridor');
  const v=pin(tied,'power');
  if(v.rot!==90||outer.x!==v.x||outer.y<=v.y)throw Error('Offset switch supply');
  const keep=[remote,local,hi.w,lo.w],cell={id:host.id,members:[...host.members,...bias.members]};
  const branchRoots=[...keep,feed.id,outer.id,...rows.flatMap(r=>[r.c.id,r.old])];
  const e=railEditor(records,{...options,cell,net,branchRoots},keep);
  const axis=feed.x,x=axis-5*G,spine=x-4*G,turn=axis-stub;
  const positions=rows.map(({at,c,n,w,f})=>{
    const [p,q]=e.shunt(c,x,at.y+3*G+H,n,true);
    if(q.y-at.y<G)throw Error('Insufficient bias escape');
    e.route(w,[at.x,at.y],[f.x,f.y],[x,at.y],[x,q.y]);
    e.label(w,n,f.x,f.y,'LEFT_BOTTOM');
    return p.y;
  });
  const top=positions[0]+stub,mid=positions[1]+stub;
  if(mid>=hi.at.y||mid<=power.y)throw Error('Insufficient clearance between bias taps');
  e.route(local,[power.x,power.y],[turn,power.y],[turn,mid],[x,mid],[spine,mid],[spine,top],[x,top],[axis,top],[axis,top+stub]);
  e.route(local,[x,mid],[x,positions[1]]);e.route(local,[x,top],[x,positions[0]]);
  e.flag(supply,axis,top+stub);
  e.route(remote,[v.x,v.y],[outer.x,outer.y]);e.flag(supply,outer.x,outer.y);
  return {...e.finish('Attach unswitched pull-ups to their controller pins'),moved:rows.map(r=>r.c.designator)};
}
