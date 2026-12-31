const same=(a,b)=>Math.abs(a-b)<1e-6;
const root=id=>String(id||'').replace(/#\d+$/,'');
const on=(p,l)=>same(l[0],l[2])?same(p.x,l[0])&&p.y>=Math.min(l[1],l[3])-1e-6&&p.y<=Math.max(l[1],l[3])+1e-6:
 same(l[1],l[3])&&same(p.y,l[1])&&p.x>=Math.min(l[0],l[2])-1e-6&&p.x<=Math.max(l[0],l[2])+1e-6;

// Infer a complete grounded switch / series control / return bias / power
// clamp / connector cell from numbered netlist relations, never net literals.
// Only the measured left-control, upper-output, lower-return pose is supported.
export function inferLowSideOutputCells(model,{nets,classify}){
 const cells=[];
 const at=p=>[...new Set((model.wires||[]).filter(w=>on(p,w.line)).map(w=>root(w.id)))];
 const pin=(c,net)=>c.pins.filter(p=>nets[c.designator]?.[p.num]===net);
 const one=a=>a.length===1?a[0]:null;
 for(const q of model.components||[]){
  if(!/^Q\d/i.test(q.designator||'')||q.pins?.length!==3||!q.bbox)continue;
  const ground=one(q.pins.filter(p=>classify(nets[q.designator]?.[p.num]||'')==='ground'));
  if(!ground||ground.rot!==270)continue;
  for(const control of q.pins.filter(p=>p.rot===180&&classify(nets[q.designator]?.[p.num]||'')==='sig')){
   const cn=nets[q.designator][control.num],output=one(q.pins.filter(p=>p!==control&&p!==ground&&p.rot===90&&classify(nets[q.designator]?.[p.num]||'')==='sig'));
   if(!output)continue;const outNet=nets[q.designator][output.num];
   const rs=(model.components||[]).filter(c=>/^R\d/i.test(c.designator||'')&&c.pins?.length===2&&pin(c,cn).length===1);
   const bias=one(rs.filter(c=>c.pins.some(p=>classify(nets[c.designator]?.[p.num]||'')==='ground'))),
    series=one(rs.filter(c=>c.pins.every(p=>classify(nets[c.designator]?.[p.num]||'')==='sig')&&new Set(c.pins.map(p=>nets[c.designator][p.num])).size===2));
   const clamp=one((model.components||[]).filter(c=>/^D\d/i.test(c.designator||'')&&c.pins?.length===2&&pin(c,outNet).length===1&&c.pins.some(p=>classify(nets[c.designator]?.[p.num]||'')==='power')));
   const connector=one((model.components||[]).filter(c=>/^(J|P|CN|CON)\d/i.test(c.designator||'')&&pin(c,outNet).length===1&&c.pins.some(p=>classify(nets[c.designator]?.[p.num]||'')==='power')));
   if(!bias||!series||!clamp||!connector||[bias,series,clamp,connector].some(c=>!c.bbox))continue;
   const cs=one(at(control)),os=one(at(output));if(!cs||!os)continue;
   const biasSignal=pin(bias,cn)[0],seriesSignal=pin(series,cn)[0],clampSignal=pin(clamp,outNet)[0],connectorSignal=pin(connector,outNet)[0];
   if(![biasSignal,seriesSignal].every(p=>at(p).length===1&&at(p)[0]===cs)||![clampSignal,connectorSignal].every(p=>at(p).length===1&&at(p)[0]===os))continue;
   const labels=(model.netflags||[]).filter(f=>f.kind==='sig');
   const controlName=one(labels.filter(f=>f.wireId===cs)),outputName=one(labels.filter(f=>f.wireId===os));
   if(!controlName||!outputName||!controlName.bbox||!outputName.bbox)continue;
   cells.push({switch:q,ground,control,output,bias,series,clamp,connector,biasSignal,seriesSignal,clampSignal,connectorSignal,
    controlRoot:cs,outputRoot:os,controlName,outputName,refs:[q,series,bias,clamp,connector].map(c=>c.designator)});
  }
 }
 return cells;
}

export function outputCellNameFindings(cells){
 const findings=[];
 for(const c of cells){
  const common={component:c.switch.designator,refs:c.refs,required:'reconstruct the complete output cell with terminal-row names and aligned local returns'};
  if(!same(c.controlName.y,c.control.y)&&!same(c.controlName.y,c.seriesSignal.y)&&!same(c.controlName.y,c.biasSignal.y))
   findings.push({...common,kind:'control-name-presentation-tail',net:c.controlName.net,wireId:c.controlRoot,
    at:[c.controlName.x,c.controlName.y],bbox:c.controlName.bbox,servedAt:[c.control.x,c.control.y],
    expectedRows:[c.control.y,c.seriesSignal.y,c.biasSignal.y]});
  const rows=[c.output.y,c.connectorSignal.y,c.clampSignal.y],lo=Math.min(...rows),hi=Math.max(...rows);
  if(c.outputName.y<lo-1e-6||c.outputName.y>hi+1e-6)
   findings.push({...common,kind:'output-name-presentation-tail',net:c.outputName.net,wireId:c.outputRoot,
    at:[c.outputName.x,c.outputName.y],bbox:c.outputName.bbox,terminalRange:[lo,hi],extraHeight:Math.max(lo-c.outputName.y,c.outputName.y-hi)});
 }
 return findings;
}
