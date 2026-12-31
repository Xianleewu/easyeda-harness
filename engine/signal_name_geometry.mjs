import {wireRoot,pointOnWire} from './series_feed_roles.mjs';
const near=(a,b)=>Math.abs(a-b)<1e-6;
const same=(a,b)=>near(a.x,b.x)&&near(a.y,b.y);
export function signalNameGeometry(model,f){
 const at={x:f.x??f.textX,y:f.y??f.textY};
 const wires=(model.wires||[]).filter(w=>f.wireId?wireRoot(w.id)===f.wireId:!f.net||!w.net||w.net===f.net);
 const lines=wires.flatMap(w=>{const out=[];for(let i=0;i+3<w.line.length;i+=2)out.push(w.line.slice(i,i+4));return out;});
 const ends=p=>lines.flatMap(l=>same(p,{x:l[0],y:l[1]})?[{x:l[2],y:l[3]}]:same(p,{x:l[2],y:l[3]})?[{x:l[0],y:l[1]}]:[]);
 const incident=ends(at),horizontal=incident.filter(p=>near(p.y,at.y)&&!near(p.x,at.x));
 const terminals=(model.components||[]).flatMap(c=>(c.pins||[]).filter(p=>lines.some(l=>pointOnWire(p,l))).map(p=>({ref:c.designator||c.id,pin:p.num,x:p.x,y:p.y})));
 const leaf=incident.length===1&&horizontal.length===1&&!terminals.some(p=>same(p,at));
 const path=[at];let junction=null;
 if(leaf){let previous=at,current=incident[0];const visited=new Set();
  while(true){const key=`${current.x},${current.y}`;if(visited.has(key))break;visited.add(key);path.push(current);
   const next=ends(current).filter(p=>!same(p,previous));
   const through=lines.some(l=>pointOnWire(current,l)&&!same(current,{x:l[0],y:l[1]})&&!same(current,{x:l[2],y:l[3]}));
   if(terminals.some(p=>same(p,current))||through||next.length!==1||!near(next[0].y,at.y)){junction=current;break;}
   previous=current;current=next[0];
  }
 }
 return {at,lines,incident,horizontal,terminals,path,junction,leaf,
  side:horizontal.length===1?(horizontal[0].x>at.x?'left':'right'):null};
}
export function signalNameLeafFindings(model){
 return (model.netflags||[]).filter(f=>f.kind==='sig'&&f.wireId).flatMap(f=>{
  const g=signalNameGeometry(model,f),refs=[...new Set(g.terminals.map(p=>p.ref))];
  if(!g.leaf||!g.junction||refs.length<2)return [];
  return [{kind:'local-signal-name-leaf',net:f.net,wireId:f.wireId,at:[g.at.x,g.at.y],bbox:f.bbox,
   junction:[g.junction.x,g.junction.y],path:g.path.map(p=>[p.x,p.y]),refs,terminals:g.terminals,
   required:'name the existing physical signal graph; remove the extra name-only wire leaf'}];
 });
}
