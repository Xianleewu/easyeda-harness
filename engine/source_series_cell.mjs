// Parameterized two-terminal series cell. Coordinates are model coordinates
// (Y up); source serialization alone converts them to EasyEDA source Y down.
export function addClonedSeriesCell(records,{templateId,wireRootId,ref,center,rotation,
  annotation,upstreamSegments,downstreamSegments,downstreamNet,cutLineIds,idPrefix='bc'}={}){
  const byId=new Map(records.map(r=>[r.head.id,r]));
  const donor=byId.get(templateId),wire=byId.get(wireRootId);
  const attrs=records.filter(r=>r.head.type==='ATTR'&&r.atom.parentId===templateId);
  const lines=records.filter(r=>r.head.type==='LINE'&&r.atom.lineGroup===wireRootId);
  if(downstreamNet)throw Error('A direct series cell uses an unnamed local net; hidden NET attributes become visible after reload');
  if(donor?.head.type!=='COMPONENT'||wire?.head.type!=='WIRE'||!lines.length||
    !attrs.some(r=>r.atom.key==='Device')||!attrs.some(r=>r.atom.key==='Designator'))throw Error('Series cell requires verified part and wire donors');
  if(!ref||(downstreamNet!=null&&typeof downstreamNet!=='string')||!/[0-9a-f]{2}/i.test(idPrefix)||idPrefix.length!==2||
    ![center?.x,center?.y,rotation,annotation?.designator?.x,annotation?.designator?.y,annotation?.value?.x,annotation?.value?.y].every(Number.isFinite))throw Error('Series cell placement is incomplete');
  if(!Array.isArray(cutLineIds)||!cutLineIds.length||cutLineIds.some(id=>!lines.some(r=>r.head.id===id)))throw Error('Series cell cuts must belong to its upstream wire');
  for(const path of [upstreamSegments,downstreamSegments])if(!Array.isArray(path)||!path.length||path.some(s=>!Array.isArray(s)||s.length!==4||!s.every(Number.isFinite)||(s[0]!==s[2]&&s[1]!==s[3])||(s[0]===s[2]&&s[1]===s[3])))throw Error('Series cell paths must be nonempty orthogonal segments');
  const ids=new Set(byId.keys());let seq=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
  const next=()=>{let id;do{id=idPrefix+(seq++).toString(16).padStart(14,'0');}while(ids.has(id));ids.add(id);return id;};
  const add=[],fresh=(type,atom,id=next())=>{add.push({head:{type,id,ticket:ticket++},atom});return id;};
  const componentId=fresh('COMPONENT',{...donor.atom,x:center.x,y:-center.y,rotation,isMirror:false});
  for(const r of attrs){
    const atom={...r.atom,parentId:componentId};
    if(Number.isFinite(atom.x))atom.x+=center.x-donor.atom.x;
    if(Number.isFinite(atom.y))atom.y+=-center.y-donor.atom.y;
    if(atom.key==='Unique ID')atom.value=`${idPrefix}-${ref}`;
    if(atom.key==='Designator'||atom.key==='Name'){
      const p=atom.key==='Designator'?annotation.designator:annotation.value;
      Object.assign(atom,{x:p.x,y:-p.y,rotation:0,align:'LEFT_BOTTOM',keyVisible:false,valueVisible:true});
      if(atom.key==='Designator')atom.value=ref;
    }
    fresh('ATTR',atom);
  }
  const downstreamWireId=fresh('WIRE',{...wire.atom});
  for(const [root,path]of [[wireRootId,upstreamSegments],[downstreamWireId,downstreamSegments]])
    for(const[x1,y1,x2,y2]of path)fresh('LINE',{...lines[0].atom,lineGroup:root,startX:x1,startY:-y1,endX:x2,endY:-y2});
  fresh('ATTR',{parentId:downstreamWireId,key:'Relevance',value:'[]',x:null,y:null,keyVisible:false,valueVisible:false});
  return{add,drop:new Set(cutLineIds),componentId,downstreamWireId,componentTypes:{[componentId]:'part'},roots:[wireRootId,downstreamWireId,componentId]};
}
