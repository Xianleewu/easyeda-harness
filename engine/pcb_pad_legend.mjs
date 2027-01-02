// Single-line uppercase lettering on a four by six grid. Each subpath is
// a separate native silkscreen polyline. Coordinates are face-on, y up.
const alphabet={
 A:'000416364440 0343',
 B:'00063645443303 3342413000',C:'4536160501103041',
 D:'00062645412000',E:'46060040 0333',F:'000646 0333',
 G:'45361605011030414323',H:'0006 4046 0343',I:'0646 2620 0040',
 J:'06464130100102',K:'0006 460340',L:'060040',M:'0006234640',
 N:'00064046',O:'011030414536160501',P:'00063645443303',
 Q:'011030414536160501 2240',R:'00063645443303 2340',
 S:'453616050413334241301001',T:'0646 2620',U:'060110304146',
 V:'062046',W:'0600234046',X:'0640 0046',Y:'062346 2320',
 Z:'06460040','0':'011030414536160501 0145','1':'052620 0040',
 '2':'05163645440040','3':'063645443323 3342413000',
 '4':'160343 3630','5':'4606033342413000','6':'4536160501103041423303',
 '7':'064610','8':'13334445361605041302011030414233','9':'0110304145361605041343',
 '+':'0343 2125','-':'0343'
};
const round=n=>+n.toFixed(4);
const inside=(b,p,g)=>b.minX<p.maxX+g&&p.minX<b.maxX+g&&b.minY<p.maxY+g&&p.minY<b.maxY+g;
const box=(x,y,r)=>({minX:x-r,maxX:x+r,minY:y-r,maxY:y+r});
export function legendStrokes({text,x,y,unit=4,width=5,vertical=false},layer){
 if(![3,4].includes(layer)||typeof text!=='string'||!/^[A-Z0-9+-]{1,16}$/.test(text)||
    ![x,y,unit,width].every(Number.isFinite)||unit<3.5||width<5||width>1.5*unit||typeof vertical!=='boolean')throw Error('Invalid pad legend');
 const strokes=[],xs=[],ys=[];
 for(const [i,ch] of [...text].entries())for(const part of alphabet[ch].split(' ')){
  const path=[];
  for(let j=0;j<part.length;j+=2){
   const u=(+part[j]-2+7*(i-(text.length-1)/2))*unit,v=(+part[j+1]-3)*unit;
   const X=round(x+(layer===3?1:-1)*(vertical?-v:u)),Y=round(y+(vertical?u:v));
   if(j===2)path.push('L');
   path.push(X,Y);xs.push(X);ys.push(Y);
  }
  // The editor orients closed rings clockwise even on the mirrored side.
  if(path[0]===path.at(-2)&&path[1]===path.at(-1)){
   const points=[path.slice(0,2)];
   for(let i=3;i<path.length;i+=2)points.push(path.slice(i,i+2));
   const area=points.slice(1).reduce((sum,[a,b],i)=>sum+points[i][0]*b-points[i][1]*a,0);
   if(area>0)path.splice(3,path.length-3,...points.reverse().slice(1).flat());
  }
  strokes.push({layerId:layer,width,path});
 }
 return {strokes,bbox:{minX:Math.min(...xs)-width/2,maxX:Math.max(...xs)+width/2,
  minY:Math.min(...ys)-width/2,maxY:Math.max(...ys)+width/2}};
}
export function legendGeometry(records){
 return records.filter(r=>r.head.type==='POLY'&&[3,4].includes(r.atom.layerId))
  .map(({head:{id},atom:{layerId,width,path}})=>({id,layerId,width,path}));
}
const key=({layerId,width,path})=>JSON.stringify([layerId,width,path]);
export function checkPadLegends(snapshot,items,mask={},bare=[]){
 if(!Array.isArray(items)||!items.length||items.length>64||!Array.isArray(snapshot.silkPaths))throw Error('Incomplete pad legend evidence');
 const obstacles=[],issues=[],strokes=[],seen=new Set();
 for(const c of snapshot.components){
  if(!bare.includes(c.ref))obstacles.push({layer:c.layer+2,id:c.ref,body:true,bbox:c.bbox});
  for(const p of c.pads){
   const g=mask[p.id]??4;
   if(!Number.isFinite(g)||g<0)throw Error('Invalid mask expansion');
   obstacles.push({layer:p.layer===1||p.layer===2?p.layer+2:0,id:p.id,bbox:p.bbox,gap:4+g});
  }
 }
 for(const t of [...snapshot.designators.filter(t=>t.visible),...snapshot.markingBoxes])obstacles.push(t);
 for(const v of snapshot.viaDrills)obstacles.push({id:v.id,bbox:box(v.x,v.y,v.diameter/2)});
 const available=new Set(snapshot.silkPaths.map(key));
 for(const item of items){
  const {ref,pin,net,text,x,y}=item,c=snapshot.components.find(a=>a.ref===ref);
  const pad=c?.pads.filter(p=>p.number===pin&&p.net===net);
  if(pad?.length!==1||![1,2].includes(c.layer)||pad[0].layer!==c.layer)throw Error('Unbound legend '+ref+'.'+pin);
  const layer=c.layer+2,tag={ref,pin,text,x,y,layer};
  const {bbox,strokes:paths}=legendStrokes(item,layer);
  const b=snapshot.board.bbox;
  if(bbox.minX<b.minX+20||bbox.maxX>b.maxX-20||bbox.minY<b.minY+20||bbox.maxY>b.maxY-20||
     Math.hypot(x-pad[0].x,y-pad[0].y)>160)issues.push({kind:'legend-location',...tag,bbox});
  for(const o of obstacles){
   if(o.layer&&o.layer!==layer||o.body&&o.id===ref)continue;
   if(!o.bbox||inside(bbox,o.bbox,o.gap??6))issues.push({kind:'legend-clearance',...tag,bbox,obstacle:o.id,other:o.bbox});
  }
  obstacles.push({layer,id:ref+'.'+pin+' '+text,bbox});
  for(const path of paths){
   if(seen.has(key(path)))throw Error('Duplicate legend stroke');
   seen.add(key(path));strokes.push(path);
  }
  const missing=paths.filter(t=>!available.has(key(t)));
  if(missing.length)issues.push({kind:'missing-pad-legend',...tag,bbox,missing});
 }
 return {issues,strokes};
}
