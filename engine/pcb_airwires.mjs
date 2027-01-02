const point=p=>[p.x,p.y];
export function airwireRows(model){
  if(!Array.isArray(model.ratlines))throw Error('No captured ratlines. Use a full folder --bundle or a supported live capture.');
  const objects=new Map();
  const add=(id,value)=>{
    if(id)objects.set(id,objects.has(id)?null:value);
  };
  for(const c of model.components)for(const p of c.pads)add(p.id,{kind:'pad',ref:c.ref,number:p.number,layer:p.layer,net:p.net});
  for(const via of model.viaDrills??[])add(via.id,{kind:'via',net:via.net});
  for(const f of model.fills??[])add(f.id,{kind:'fill',layer:f.layerId,net:f.netName});
  for(const p of model.freePads??[])add(p.id,{kind:'freePad',layer:p.layerId,net:p.netName});
  for(const s of model.routeLines??[])add(s.id,{kind:'track',layer:s.layer,net:s.net});
  const seen=new Set();
  return model.ratlines.map(e=>{
    const id=e.primitiveId;
    if(!id||seen.has(id)||!e.net||!e.startId||!e.endId||
      ![e.start?.x,e.start?.y,e.end?.x,e.end?.y].every(Number.isFinite))throw Error('Invalid or duplicate ratline '+id);
    seen.add(id);
    const end=(object,p)=>{
      const hit=objects.get(object);
      if(hit?.net&&hit.net!==e.net)throw Error('Ratline net mismatch at '+object);
      return {id:object,at:point(p),...(hit??{kind:'unresolved'})};
    };
    return {id,net:e.net,from:end(e.startId,e.start),to:end(e.endId,e.end),
      spanMil:+Math.hypot(e.start.x-e.end.x,e.start.y-e.end.y).toFixed(4),locked:e.locked};
  });
}
