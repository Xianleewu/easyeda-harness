// Without a multi-pin anchor, require a complete local pattern before
// judging direct paths. Remote peers are deliberately outside this rule.
export function passiveSupportCells(model,{nets,cellRegions,classify}){
 const rows=[];
 const type=(c,re)=>re.test(c.designator||'');
 const one=a=>a.length===1?a[0]:null;
 for(const cell of cellRegions||[]){
  const parts=(model.components||[]).filter(c=>cell.members?.includes(c.designator));
  if(![2,4].includes(parts.length)||parts.length!==cell.members.length||
    parts.some(c=>c.pins?.length!==2||c.pins.some(p=>p.noConnected)))continue;
  const ends=c=>c.pins.map(p=>({c,p,n:nets?.[c.designator]?.[p.num]}));
  const terminals=parts.flatMap(ends);
  if(terminals.some(t=>!t.n||t.n==='-')||parts.some(c=>new Set(ends(c).map(t=>t.n)).size!==2))continue;
  const has=(c,n)=>ends(c).some(t=>t.n===n);
  const role=(c,cls)=>one(ends(c).filter(t=>classify(t.n)===cls));
  if(parts.length===2){
   const led=one(parts.filter(c=>type(c,/^LED\d/i))),r=one(parts.filter(c=>type(c,/^R\d/i)));
   if(!led||!r)continue;
   const an=one(ends(led).filter(t=>/^A(NODE)?$/i.test(t.p.name))),cat=one(ends(led).filter(t=>/^(K|C|CATHODE)$/i.test(t.p.name)));
   const supply=role(r,'power');
   if(!an||!cat||!supply||!has(r,an.n)||[an,cat].some(t=>classify(t.n)!=='sig'))continue;
   rows.push({cell,parts,kind:'indicator',led,r,an,cat,supply,groups:[[an,role(r,'sig')]]});
  }else{
   const caps=parts.filter(c=>type(c,/^C\d/i)),coil=one(parts.filter(c=>type(c,/^L\d/i)));
   const port=one(parts.filter(c=>type(c,/^(ANT|J|CN|P)\d/i)));
   if(!port||!coil||caps.length!==2)continue;
   const ret=role(port,'ground'),out=role(port,'sig');
   if(!ret||!out||!has(coil,out.n)||ends(coil).some(t=>classify(t.n)!=='sig')||caps.some(c=>!has(c,ret.n)))continue;
   const input=ends(coil).find(t=>t.n!==out.n),a=one(caps.filter(c=>has(c,input.n))),b=one(caps.filter(c=>has(c,out.n)));
   if(!a||!b||a===b)continue;
   rows.push({cell,parts,kind:'pi-termination',coil,port,ret,out,input,a,b,groups:[
    [input,role(a,'sig')],[out,ends(coil).find(t=>t.n===out.n),role(b,'sig')]]});
  }
 }
 return rows;
}

export function passiveSupportFindings(model,options,comp){
 const rows=passiveSupportCells(model,options),dev=[];
 for(const row of rows)for(const group of row.groups){
   const roots=group.map(({p})=>comp(p.x,p.y));
   if(roots[0]&&new Set(roots).size===1)continue;
   dev.push({kind:row.kind+'-not-direct',cell:row.cell.id,net:group[0].n,
     refs:group.map(t=>t.c.designator),pins:group.map(({c,p})=>({designator:c.designator,pin:String(p.num),at:[p.x,p.y]})),
     required:'Wire the local numbered terminals together and name the existing connection'});
 }
 return {dev,checked:rows.reduce((n,r)=>n+r.groups.length,0)};
}
