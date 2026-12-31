const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const rect=(b,attributes,content='')=>`<rect x="${b.minX}" y="${-b.maxY}" width="${b.maxX-b.minX}" height="${b.maxY-b.minY}" ${attributes}>${content}</rect>`;
// A geometric candidate preview, not an image of the EasyEDA canvas. Uses only
// measured/projected boxes and pads, so red candidates can refresh safely.
export function renderPcbPreview(snapshot,policy){
 if(!snapshot.board?.bbox)throw Error('PCB preview requires a measured board');
 const b=snapshot.board.bbox,pad=25;
 const elements=[rect(b,`rx="${snapshot.board.cornerRadiusMil}" fill="#173e2e" stroke="#abd1bd" stroke-width="3"`)];
 for(const cell of policy.cells||[])elements.push(rect(cell.box,'fill="none" stroke="#71a98c" stroke-width="1" stroke-dasharray="5 7"'));
 for(const c of snapshot.components){
  if(!c.bbox||!c.pads?.length)throw Error('PCB preview footprint geometry is incomplete');
  elements.push(rect(c.bbox,'fill="#273b34" stroke="#a1b9ad" stroke-width="1.5"'));
  for(const p of c.pads){if(!p.bbox)throw Error('PCB preview pad geometry is incomplete');elements.push(rect(p.bbox,'fill="#dcb970" stroke="#f5dca8" stroke-width="1"',`<title>${escape(c.ref+'/'+p.number+' '+(p.net||''))}</title>`));}
 }
 for(const a of snapshot.designators){
  if(a.visible===false)continue;
  if(!a.bbox)throw Error('PCB preview designator geometry is incomplete');
  const b=a.bbox;elements.push(`<text x="${b.minX}" y="${-b.minY}" fill="#f6f0bf" font-family="sans-serif" font-size="${b.maxY-b.minY}" textLength="${b.maxX-b.minX}" lengthAdjust="spacingAndGlyphs">${escape(a.value)}</text>`);
 }
 return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.minX-pad} ${-b.maxY-pad} ${b.maxX-b.minX+pad*2} ${b.maxY-b.minY+pad*2}" width="1400" height="900"><rect x="${b.minX-pad}" y="${-b.maxY-pad}" width="${b.maxX-b.minX+pad*2}" height="${b.maxY-b.minY+pad*2}" fill="#12291f"/>${elements.join('')}</svg>`;
}
