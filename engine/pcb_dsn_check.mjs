// Validate the native interchange against captured geometry. Native exporters
// may flatten all components into a single virtual image; names alone cannot
// prove pad/net coverage. No placement or routing is generated here.
export function parseDsn(text){
 const roots=[],stack=[roots];let i=0;
 while(i<text.length){
  const c=text[i];
  if(/\s/.test(c)){i++;continue;}
  if(c==='('){const a=[];stack.at(-1).push(a);stack.push(a);i++;continue;}
  if(c===')'){if(stack.length===1)throw Error('Unexpected DSN closing parenthesis');stack.pop();i++;continue;}
  let value='';
  // SPECCTRA declares the delimiter itself as a bare token.
  if(c==='"'&&stack.at(-1).length===1&&stack.at(-1)[0]?.toLowerCase()==='string_quote'&&/^"\s*\)/.test(text.slice(i))){
   stack.at(-1).push(c);i++;continue;
  }
  if(c==='"'){
   i++;let closed=false;
   while(i<text.length){const x=text[i++];if(x==='"'){closed=true;break;}if(x==='\\'){if(i>=text.length)throw Error('Unterminated DSN escape');value+=text[i++];}else value+=x;}
   if(!closed)throw Error('Unterminated DSN string');
  }else{while(i<text.length&&!/[\s()]/.test(text[i]))value+=text[i++];}
  stack.at(-1).push(value);
 }
 if(stack.length!==1||roots.length!==1||!Array.isArray(roots[0])||roots[0][0]?.toLowerCase()!=='pcb')throw Error('Malformed DSN root');
 return roots[0];
}
const children=(node,key)=>node.filter(x=>Array.isArray(x)&&x[0]?.toLowerCase()===key);
const one=(node,key)=>{const rows=children(node,key);if(rows.length!==1)throw Error('DSN requires one '+key);return rows[0];};
const number=x=>{if(typeof x!=='string'||!x.trim()||!Number.isFinite(Number(x)))throw Error('Invalid DSN number');return Number(x);};
const box=points=>({minX:Math.min(...points.map(p=>p[0])),maxX:Math.max(...points.map(p=>p[0])),minY:Math.min(...points.map(p=>p[1])),maxY:Math.max(...points.map(p=>p[1]))});

export function verifyPcbDsn(text,snapshot,{toleranceMil=0.02}={}){
 const tree=parseDsn(text),unit=one(tree,'resolution')[1],scale=unit==='mil'?1:unit==='mm'?1/.0254:NaN;
 if(!Number.isFinite(scale)||!(toleranceMil>0&&toleranceMil<=.02))throw Error('Unsupported DSN units or verification precision');
 const boundaries=children(one(tree,'structure'),'boundary');
 const paths=boundaries.flatMap(b=>children(b,'path')),rects=boundaries.flatMap(b=>children(b,'rect'));
 if(paths.length!==1||rects.length>1||boundaries.length!==1+rects.length||boundaries.some(b=>b.length!==2))
  throw Error('DSN requires one boundary path and at most one bounding rectangle');
 const xy=paths[0].slice(3);
 if(xy.length<6||xy.length%2)throw Error('Incomplete DSN outline');
 const points=[];for(let i=0;i<xy.length;i+=2)points.push([number(xy[i])*scale,number(xy[i+1])*scale]);
 const dsnBox=box(points),board=snapshot.board?.bbox;
 if(!board||!snapshot.components?.length)throw Error('Missing live PCB geometry for DSN verification');
 const deviations=[];
 if(rects.length){
  const rect=rects[0];
  if(rect.length!==6||rect[1]!=='pcb')throw Error('Unsupported DSN boundary rectangle');
  const bounds=rect.slice(2).map(v=>number(v)*scale);
  for(const [index,edge] of ['minX','minY','maxX','maxY'].entries())
   if(Math.abs(bounds[index]-dsnBox[edge])>toleranceMil)deviations.push({kind:'dsn-boundary-disagreement',edge,expected:dsnBox[edge],actual:bounds[index]});
 }
 for(const axis of ['X','Y'])if(Math.abs((dsnBox['max'+axis]-dsnBox['min'+axis])-(board['max'+axis]-board['min'+axis]))>toleranceMil)deviations.push({kind:'dsn-outline-size',axis,expected:board,actual:dsnBox});
 const library=one(tree,'library'),images=new Map(),padstacks=new Set(children(library,'padstack').map(n=>n[1]));
 for(const image of children(library,'image')){if(images.has(image[1]))throw Error('Duplicate DSN image');images.set(image[1],image);}
 const pins=new Map(),polygons=new Map();
 for(const stack of children(library,'padstack')){
  const shapes=children(stack,'shape');
  const poly=shapes[0]?.[1];
  if(shapes.length!==1||poly?.[0]!=='polygon'||poly.length<9||poly.length%2===0)continue;
  const points=[];
  for(let i=3;i<poly.length;i+=2)points.push([number(poly[i])*scale,number(poly[i+1])*scale]);
  polygons.set(stack[1],points);
 }
 for(const component of children(one(tree,'placement'),'component')){
  const image=images.get(component[1]);if(!image)throw Error('Missing DSN image');
  for(const place of children(component,'place')){
   const [,,px,py,side,angle]=place,a=number(angle);
   const back=side==='back',owner=snapshot.components.find(c=>c.ref===place[1]);
   if((side!=='front'&&!back)||![0,90,180,270].includes(a)||
      (back&&(owner?.layer!==2||!Number.isFinite(owner.rotation)||Math.abs((owner.rotation-a-180)%360)>1e-6))||
      (!back&&owner?.layer===2))throw Error('Unsupported DSN placement transform');
   for(const pin of children(image,'pin')){
    if(pin.length!==5||!padstacks.has(pin[1]))throw Error('Incomplete DSN pin/padstack');
    const x=number(pin[3])*(back?-1:1),y=number(pin[4]),r=a===0?[x,y]:a===90?[-y,x]:a===180?[-x,-y]:[y,-x];
    const key=place[1]+'-'+pin[2];if(pins.has(key))throw Error('Duplicate DSN pin identity');
    const value={id:key,x:(number(px)+r[0])*scale,y:(number(py)+r[1])*scale,net:''};
    if(polygons.has(pin[1]))value.bounds=box(polygons.get(pin[1]).map(([u,v])=>{
     if(back)u=-u;
     const [i,j]=a===0?[u,v]:a===90?[-v,u]:a===180?[-u,-v]:[v,-u];
     return [value.x+i,value.y+j];
    }));
    pins.set(key,value);
   }
  }
 }
 const network=one(tree,'network'),assigned=new Set();
 for(const net of children(network,'net'))for(const id of one(net,'pins').slice(1)){
  if(!pins.has(id)||assigned.has(id))throw Error('Missing or multiply assigned DSN network pin: '+id);
  assigned.add(id);pins.get(id).net=net[1];
 }
 const dx=dsnBox.minX-board.minX,dy=dsnBox.minY-board.minY,coverage=[];
 for(const c of snapshot.components)for(const p of c.pads||[]){
  // SDK pad origins are quantized to 0.1 mil in affected editor versions;
  // measured pad boxes retain precision. Use their center only when the SDK
  // value agrees within its half-quantum, without increasing DSN tolerance.
  let x=p.x,y=p.y,polygon=false;
  if(p.bbox){
   const cx=(p.bbox.minX+p.bbox.maxX)/2,cy=(p.bbox.minY+p.bbox.maxY)/2;
   if(![cx,cy,x,y].every(Number.isFinite)||Math.abs(cx-x)>.050001||Math.abs(cy-y)>.050001){
    // A non-centred polygon has a distinct electrical origin. Require
    // the named pin, measured SDK origin and all four transformed extents.
    const q=pins.get(c.ref+'-'+p.number);
    if(!q?.bounds||![x,y].every(Number.isFinite)||Math.abs(q.x-x-dx)>.050001||Math.abs(q.y-y-dy)>.050001||
      Object.keys(q.bounds).some(k=>!Number.isFinite(p.bbox[k])||Math.abs(q.bounds[k]-p.bbox[k]-(k.endsWith('X')?dx:dy))>toleranceMil)){
     deviations.push({kind:'dsn-unproven-pad-center',ref:c.ref,pad:p.number,at:[x,y],bbox:p.bbox});continue;
    }
    polygon=true;
   }
   x=cx;y=cy;
  }
  const matches=polygon?[pins.get(c.ref+'-'+p.number)]:[...pins.values()].filter(q=>Math.abs(q.x-(x+dx))<=toleranceMil&&Math.abs(q.y-(y+dy))<=toleranceMil);
  if(matches.length!==1){deviations.push({kind:'dsn-pad-coverage',ref:c.ref,pad:p.number,at:[p.x,p.y],matches:matches.map(q=>q.id)});continue;}
  const q=matches[0];pins.delete(q.id);
  if(q.net!==(p.net||''))deviations.push({kind:'dsn-pad-net',ref:c.ref,pad:p.number,at:[p.x,p.y],expected:p.net||'',actual:q.net});
  coverage.push({ref:c.ref,pad:p.number,nativePin:q.id,net:q.net,at:polygon?[p.x,p.y]:[x,y],coordinateEvidence:polygon?'polygon-extents-and-sdk-origin':p.bbox?'measured-pad-bbox-center':'sdk-origin'});
 }
 for(const q of pins.values())deviations.push({kind:'dsn-unexpected-pad',id:q.id,at:[q.x-dx,q.y-dy],net:q.net});
 const netRules=children(network,'class').map(row=>({id:row[1],nets:row.slice(2).filter(x=>typeof x==='string'),
  widthsMm:children(one(row,'rule'),'width').map(w=>number(w[1])*scale*.0254),
  clearancesMm:children(one(row,'rule'),'clearance').map(w=>number(w[1])*scale*.0254)}));
 return {pass:deviations.length===0,deviations,components:snapshot.components.length,pads:coverage.length,netCount:children(network,'net').length,
  nativeImageCount:images.size,translationMil:[dx,dy],coverage,netRules,routed:false,manufacturingAccepted:false};
}
