import {captureGatewayRegion} from './mcp_view.mjs';
// 可复用多窗口桥工具:窗口枚举/定向/激活/截图/读几何 + 区域计算。
// 操作配方见记忆 eda-api-capability-map。零特定电路内容。
import { listEdaWindows, executeCode } from './bridge_client.mjs';
import { enrichNetLabels, assertNetLabelCoverage, parseNetLabels } from './source_labels.mjs';
import {stableSourceContent} from './source_transaction.mjs';

// 纯函数:由 parts 的 bbox 算紧窗(已排除大图框——调用方只传 parts)。
export function regionFromParts(parts, { aspect = 2017 / 1081, pad = 160 } = {}) {
	const bx = (parts || []).map(p => p.bbox).filter(Boolean);
	if (!bx.length) return null;
	const minX = Math.min(...bx.map(b => b.minX)), maxX = Math.max(...bx.map(b => b.maxX));
	const minY = Math.min(...bx.map(b => b.minY)), maxY = Math.max(...bx.map(b => b.maxY));
	const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
	let w = (maxX - minX) + 2 * pad, h = (maxY - minY) + 2 * pad;
	if (w / h > aspect) h = w / aspect; else w = h * aspect;
	return { left: cx - w / 2, right: cx + w / 2, top: cy + h / 2, bottom: cy - h / 2 };
}

// 桥 I/O 函数:列窗口、读几何、激活页、局部截图。
export const SNAPSHOT_CODE = `
const round = v => (typeof v === 'number' ? Math.round(v*100)/100 : v);
// getAllPrimitiveId/getPrimitiveByPrimitiveId can omit the drawing sheet.
// Enumerate actual component objects, as the source identity reader does.
const allComponents = await eda.sch_PrimitiveComponent.getAll();
const components = [], netflags = [], shortSymbols=[];
let sheetEvidence = null;
for (const c of allComponents) {
  const id = c.primitiveId;
  const r = await eda.sch_Primitive.getPrimitivesBBox([id]);
  const bbox = r ? { minX:round(r.minX??r.x), minY:round(r.minY??r.y), maxX:round(r.maxX??(r.x+r.width)), maxY:round(r.maxY??(r.y+r.height)) } : null;
  if (c.componentType === 'sheet') {
    const attrs = (await eda.sch_PrimitiveAttribute.getAll(id).catch(()=>[])) || [];
    sheetEvidence = { id, bbox, x:c.x, y:c.y, rotation:c.rotation,
      attrs: await Promise.all(attrs.map(async a=>{ let bb=null; try{ if(a.primitiveId){ const r=await eda.sch_Primitive.getPrimitivesBBox([a.primitiveId]); if(r) bb={minX:round(r.minX??r.x),minY:round(r.minY??r.y),maxX:round(r.maxX??(r.x+r.width)),maxY:round(r.maxY??(r.y+r.height))}; } }catch(e){} return {key:a.key||'',value:a.value??'',x:a.x,y:a.y,keyVisible:a.keyVisible??null,valueVisible:a.valueVisible??null,bbox:bb}; })) };
  } else if (c.componentType === 'part') {
    const ps = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(id) || [];
    const attrs = (await eda.sch_PrimitiveAttribute.getAll(id).catch(()=>[])) || [];
    components.push({ id, designator:c.designator||null, name:c.name||null, value:(c.otherProperty&&c.otherProperty.Value)||null,
      x:c.x, y:c.y, rotation:c.rotation, mirror:!!c.mirror, bbox,
      attrs: await Promise.all(attrs.map(async a=>{ let bb=null; try{ if(a.primitiveId){ const r=await eda.sch_Primitive.getPrimitivesBBox([a.primitiveId]); if(r) bb={minX:round(r.minX??r.x),minY:round(r.minY??r.y),maxX:round(r.maxX??(r.x+r.width)),maxY:round(r.maxY??(r.y+r.height))}; } }catch(e){} return {key:a.key||'', value:a.value||'', x:a.x, y:a.y, keyVisible:a.keyVisible??null, valueVisible:a.valueVisible??null, bbox:bb}; })),
      pins: await Promise.all(ps.map(async p=>{
        if(!p.primitiveId)throw Error('PIN_LABEL_GEOMETRY_UNKNOWN: missing source pin identity');
        const pinAttrs=await eda.sch_PrimitiveAttribute.getAll(p.primitiveId);
        if(!Array.isArray(pinAttrs))throw Error('PIN_LABEL_GEOMETRY_UNKNOWN: incomplete attribute enumeration');
        const labels=await Promise.all((pinAttrs||[]).filter(a=>a.valueVisible||a.keyVisible).map(async a=>{
          const r=await eda.sch_Primitive.getPrimitivesBBox([a.primitiveId]);
          return {id:a.primitiveId,key:a.key,value:a.value,x:a.x,y:a.y,rotation:a.rotation||0,
            fontSize:a.fontSize??null,alignMode:a.alignMode??null,
            bbox:r?{minX:round(r.minX??r.x),minY:round(r.minY??r.y),maxX:round(r.maxX??(r.x+r.width)),maxY:round(r.maxY??(r.y+r.height))}:null};
        }));
        return {id:p.primitiveId,num:p.pinNumber, name:p.pinName, x:p.x, y:p.y, rot:p.rotation, len:p.pinLength, type:p.pinType,
          noConnected:p.getState_NoConnected?p.getState_NoConnected():false,labels,pinLabelsVerified:true};
      })) });
  } else if(c.componentType==='short_symbol'){
    if(!bbox)throw Error('Missing short symbol geometry '+id);
    shortSymbols.push({id,type:c.componentType,x:c.x,y:c.y,rotation:c.rotation,mirror:!!c.mirror,bbox});
  } else if (c.componentType==='netflag'||c.componentType==='netport') {
    /* ★取 Global Net Name 子 attr 的【真实渲染 bbox】(getPrimitivesBBox)→ live judge 用真名框测重叠,
     * 不再靠 netflagNameBox 的字形偏移假设(那是 model 预测;live 验证用实测,治名×名真重叠漏检如 5V_LED×GND)。 */
    const nfAttrs = (await eda.sch_PrimitiveAttribute.getAll(id).catch(()=>[])) || [];
    const gnn = nfAttrs.find(a => a.key==='Global Net Name' && a.valueVisible)
      || nfAttrs.find(a => a.key==='Name' && a.valueVisible);
    let nameBox = null, nameAlign = null;
    if (gnn) {
      nameAlign = gnn.align || null;
      try { if (gnn.primitiveId) { const r=await eda.sch_Primitive.getPrimitivesBBox([gnn.primitiveId]); if(r && (r.maxX??0)>(r.minX??0)) nameBox={minX:round(r.minX??r.x),minY:round(r.minY??r.y),maxX:round(r.maxX??(r.x+r.width)),maxY:round(r.maxY??(r.y+r.height))}; } } catch(e){}
    }
    netflags.push({ id, type:c.componentType, net:c.net||c.netLabel||'', x:c.x, y:c.y, rotation:c.rotation, mirror:!!c.mirror, bbox, nameBox, nameAlign, nameRotation:gnn?.rotation??0,
      nameVisible:!!gnn });
  }
}
/* Runtime enumeration omits wire NET attributes. readCompleteGeometry obtains
 * their source IDs and directly measures the rendered primitives afterward. */
const wiresRaw = await eda.sch_PrimitiveWire.getAll() || [];
const wires = [];
for (const w of wiresRaw) {
  const id = w.primitiveId || (w.getState_PrimitiveId && w.getState_PrimitiveId());
  const L = w.line||(w.getState_Line&&w.getState_Line())||[];
  /* sch_PrimitiveWire.line = 段对拼接 [s0x,s0y,e0x,e0y, s1x,s1y,e1x,e1y,...](每4值一条【2点正交段】,非连续折线)。
     必须按段拆成独立 2 点段;否则把【段间跳转】当连续折线读 → 误判斜线(治 live ORTHO/几何假阳性,实测 i+=2 读 24 斜线、i+=4 读 0)。 */
  if (L.length >= 8 && L.length % 4 === 0) {
    for (let i = 0; i + 3 < L.length; i += 4) wires.push({ id: id+'#'+(i/4), net:w.net||'', line:[L[i],L[i+1],L[i+2],L[i+3]] });
  } else {
    wires.push({ id, net:w.net||'', line:L });
  }
}
const texts = [];
for (const t of await eda.sch_PrimitiveText.getAll()) {
  const r = await eda.sch_Primitive.getPrimitivesBBox([t.primitiveId]);
  const bbox = r ? { minX:round(r.minX??r.x), minY:round(r.minY??r.y), maxX:round(r.maxX??(r.x+r.width)), maxY:round(r.maxY??(r.y+r.height)) } : null;
  texts.push({id:t.primitiveId,text:t.content,x:t.x,y:t.y,rotation:t.rotation,bbox});
}
const rectangles = [];
for (const o of await eda.sch_PrimitiveRectangle.getAll()) {
  const r = await eda.sch_Primitive.getPrimitivesBBox([o.primitiveId]);
  const bbox = r ? { minX:round(r.minX??r.x), minY:round(r.minY??r.y), maxX:round(r.maxX??(r.x+r.width)), maxY:round(r.maxY??(r.y+r.height)) } : null;
  rectangles.push({id:o.primitiveId,bbox});
}
return { components, netflags, wires, texts, rectangles, sheetEvidence, shortSymbols };
`;

export async function listWindows({ timeoutMs = 3000 } = {}) {
	const { windows } = await listEdaWindows({ timeoutMs });
	return windows;
}

export function assertCanvasPng(bytes){
 if(bytes.length<24||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('Canvas image is not a measurable PNG');
 const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
 if(width<256||height<256)throw Error(`Canvas viewport is too small for visual review: ${width}x${height}; restore the editor viewport or use native export for supplementary inspection`);
 return {width,height};
}

// The official gateway summarizes arrays after 200 entries, including
// nested component pins. Serialize on the editor side before transport.
export async function readInventory(code,options,run=executeCode) {
 const {result}=await run(`const inventory=await(async()=>{
${code}
})();return JSON.stringify(inventory);`,options);
 if(typeof result!=='string')throw Error('Incomplete geometry envelope');
 return JSON.parse(result,(k,v)=>{
  if(v&&typeof v==='object'&&Object.hasOwn(v,'__truncatedItems'))throw Error('Truncated geometry inventory: '+k+' of '+v.total);
  return v;
 });
}

export async function readGeometry({ windowId = '', timeoutMs = 120000 } = {}) {
	return readInventory(SNAPSHOT_CODE,{windowId,timeoutMs});
}

export function assertRenderedTextCoverage(model){
 const valid=b=>b&&['minX','minY','maxX','maxY'].every(k=>Number.isFinite(b[k]))&&b.maxX>b.minX&&b.maxY>b.minY;
 const missing=[];
 for(const c of [...(model.components||[]),...(model.sheetEvidence?[model.sheetEvidence]:[])])for(const a of c.attrs||[])
  if((a.keyVisible||a.valueVisible)&&String(a.valueVisible?a.value??'':a.key??'').trim()&&!valid(a.bbox))
   missing.push({object:c.designator||c.id,key:a.key,at:[a.x,a.y]});
 for(const c of model.components||[])for(const p of c.pins||[]){
  if(p.pinLabelsVerified!==true)missing.push({object:c.designator,pin:p.num,key:'pin-label-coverage',at:[p.x,p.y]});
  for(const a of p.labels||[])if(!valid(a.bbox))missing.push({object:c.designator,pin:p.num,key:a.key,at:[a.x,a.y]});
 }
 for(const f of model.netflags||[])if(f.kind!=='sig'&&f.nameVisible&&!valid(f.nameBox))missing.push({object:f.id,key:'netflag-name',at:[f.x,f.y]});
 for(const t of model.texts||[])if(String(t.text||'').trim()&&!valid(t.bbox))missing.push({object:t.id,key:'text',at:[t.x,t.y]});
 if(missing.length)throw Error(`VISIBLE_TEXT_RENDERED_GEOMETRY_UNKNOWN: ${JSON.stringify(missing)}`);
 return {complete:true};
}

/* Canonical live geometry for every quality gate. readGeometry alone is intentionally incomplete:
 * the EasyEDA runtime omits wire-attached NET attributes. This function merges document-source
 * labels and fails closed when their coverage cannot be proved. */
export async function readCompleteGeometry({windowId='',timeoutMs=120000,expectedSource,run=executeCode}={}) {
  const options={windowId,timeoutMs};
  const source=expectedSource ?? (await run('return await eda.sys_FileManager.getDocumentSource();',options)).result;
  if(typeof source!=='string'||!source.trim())throw Error('Missing geometry source');
  const {raw,labelGeometry}=await readInventory(netLabelGeometryCode(source,true),options,run);
  assertRenderedTextCoverage(raw);
  const model = enrichNetLabels({...raw,_netLabelGeometry:labelGeometry,_requireRenderedLabels:true,_requireRenderedText:true}, source);
	model._labelCoverage = assertNetLabelCoverage(model, source,{requireRendered:true});
	return model;
}

// Enumeration omits wire NET attributes, but source IDs still identify their
// rendered primitives. Never substitute unrelated component typography.
export function netLabelGeometryCode(source,includeSnapshot=false){
 const labels=parseNetLabels(source).map(f=>({id:f.sourceAttrId,wireId:f.wireId,net:f.net,x:f.x,y:f.y,align:f.align,rotation:f.rotation,style:f.style}));
 return `
const stable=${stableSourceContent.toString()},expectedSource=${JSON.stringify(stableSourceContent(source))};
if(stable(await eda.sys_FileManager.getDocumentSource())!==expectedSource)throw Error('NET_LABEL_SOURCE_DRIFT');
${includeSnapshot?'const raw=await(async()=>{'+SNAPSHOT_CODE+'})();':''}
const labels=${JSON.stringify(labels)},result=[];
for(const label of labels){
 let bbox=null,error=null;
 try{const r=await eda.sch_Primitive.getPrimitivesBBox([label.id]);
 if(r)bbox={minX:r.minX??r.x,minY:r.minY??r.y,maxX:r.maxX??(r.x+r.width),maxY:r.maxY??(r.y+r.height)};
 }catch(e){error=String(e.message||e);}
 result.push({...label,bbox,error});
}
if(stable(await eda.sys_FileManager.getDocumentSource())!==expectedSource)throw Error('NET_LABEL_SOURCE_DRIFT');
return ${includeSnapshot?'{raw,labelGeometry:result}':'result'};`;
}

export async function activatePage({ windowId = '', tabId }) {
	await executeCode(`await eda.dmt_EditorControl.activateDocument(${JSON.stringify(tabId)}); return true;`, { windowId });
}

export function canvasCaptureCode({region,documentUuid='',prepareViewport=false}) {
	const { left, right, top, bottom } = region;
	return `
const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo().catch(()=>null);
if (!doc || (${JSON.stringify(documentUuid)} && doc.uuid !== ${JSON.stringify(documentUuid)})) throw new Error('Canvas document identity changed');
const tabId = doc&&doc.tabId?doc.tabId:undefined;
// Native DRC can leave its bottom panel expanded until only a thin canvas
// strip remains. Collapse that UI panel after collecting DRC evidence; never
// clear its contents, change its lock state or edit the document.
if (${prepareViewport===true} && typeof eda.sys_PanelControl?.closeBottomPanel === 'function') {
  eda.sys_PanelControl.closeBottomPanel();
  await new Promise(r=>setTimeout(r,250));
}
let ok;
if(doc.documentType===3){
 const x=${(left+right)/2},y=${(top+bottom)/2};
 const base=await eda.dmt_EditorControl.zoomTo(x,y,1,tabId);
 const scale=.85*Math.min((base.right-base.left)*10/${right-left},(base.top-base.bottom)*10/${top-bottom});
 if(!(scale>0&&Number.isFinite(scale)))throw Error('Invalid PCB viewport');
 ok=await eda.dmt_EditorControl.zoomTo(x,y,scale,tabId);
}else ok=await eda.dmt_EditorControl.zoomToRegion(${left},${right},${top},${bottom}, tabId);
if (!ok) throw new Error('Canvas zoomToRegion failed');
await new Promise(r=>setTimeout(r,1000));
const blob = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(tabId);
if(!blob) return { error:'no blob' };
if ((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid !== doc.uuid) throw new Error('Canvas document identity changed during capture');
const buf = await blob.arrayBuffer(); const bytes = new Uint8Array(buf);
let bin=''; const ch=0x8000; for(let i=0;i<bytes.length;i+=ch) bin+=String.fromCharCode.apply(null,bytes.subarray(i,i+ch));
return { type:blob.type, size:bytes.length, b64:btoa(bin) };
`;
}

export async function captureRegion({ windowId = '', region, outFile, timeoutMs = 120000, documentUuid = '',prepareViewport=false }) {
	if(!prepareViewport && await captureGatewayRegion({windowId,region,outFile,documentUuid,timeoutMs,validate:assertCanvasPng}))return {outFile};
	const code=canvasCaptureCode({region,documentUuid,prepareViewport});
	const { result } = await executeCode(code, { windowId, timeoutMs });
	if (!result || !result.b64) throw new Error(`captureRegion 无图: ${JSON.stringify(result)}`);
	const { writeFileSync } = await import('node:fs');
	const bytes=Buffer.from(result.b64,'base64');assertCanvasPng(bytes);
	writeFileSync(outFile, bytes);
	return { outFile };
}
