import {parallelAnnotationBanks} from './parallel_annotation_geometry.mjs';
import {pointOnWire,wireRoot,shortestWirePath} from './series_feed_roles.mjs';

const near=(a,b)=>Math.abs(a-b)<1e-6;
export function bankSupplyRoles(model,{nets,classify,grid=5}={}){
 const roles=[];
 for(const bank of parallelAnnotationBanks(model,{nets,classify})){
  const flags=(model.netflags||[]).filter(f=>classify(f.net)==='power'&&[90,270].includes(f.rotation)&&
   model.wires.some(w=>wireRoot(w.id)===bank.powerRoot&&pointOnWire(f,w.line)));
  if(flags.length!==1)continue;
  const flag=flags[0],host=bank.members.at(-1),pin=host.pins.find(p=>classify(nets[host.designator]?.[p.num]||'')==='power');
  const path=shortestWirePath(model,bank.powerRoot,pin,flag);if(!path)continue;
  const axes=path.points.slice(1).map((p,i)=>near(p.x,path.points[i].x)?'y':'x');
  const turns=axes.slice(1).filter((a,i)=>a!==axes[i]).length;if(turns<2)continue;
  const column=model.wires.filter(w=>wireRoot(w.id)===bank.powerRoot&&near(w.line[0],pin.x)&&near(w.line[2],pin.x)&&
   Math.min(w.line[1],w.line[3])>=pin.y-1e-6);
  let railY=pin.y,changed=true;
  while(changed){changed=false;for(const w of column){const lo=Math.min(w.line[1],w.line[3]),hi=Math.max(w.line[1],w.line[3]);
   if(lo<=railY+1e-6&&hi>railY+1e-6){railY=hi;changed=true;}}}
  if(near(railY,pin.y))continue;
  const target={x:pin.x,y:Math.ceil((railY+grid-1e-6)/grid)*grid};
  if(target.y-pin.y>=path.length-1e-6)continue;
  roles.push({bank,flag,host,pin,path,turns,railY,target});
 }
 return roles;
}
export function bankSupplyFindings(model,options){
 return bankSupplyRoles(model,options).map(r=>({kind:'bypass-supply-flag-detour',id:r.flag.id,net:r.flag.net,
  refs:r.bank.members.map(c=>c.designator),wireId:r.bank.powerRoot,at:[r.flag.x,r.flag.y],
  path:r.path.points.map(p=>[p.x,p.y]),pathLength:r.path.length,turns:r.turns,
  host:r.host.designator,railAt:[r.pin.x,r.railY],target:[r.target.x,r.target.y],
  required:'Supply a repeated vertical bypass bank from its existing upper branch corridor'}));
}
