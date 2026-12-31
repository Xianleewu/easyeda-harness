// Browser-native geometry preview. It uses the same measured boxes and pin
// terminals as the candidate judge, with no invented symbol or text placement.
import { transformFor } from './sheet_renderer.mjs';

const esc = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
	.replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const validBox = box => box && ['minX', 'minY', 'maxX', 'maxY'].every(key => Number.isFinite(box[key])) &&
	box.maxX >= box.minX && box.maxY >= box.minY;
const shown = attr => attr?.valueVisible === true || attr?.keyVisible === true;

export function renderTwinSvg(model, options = {}) {
	const width = options.width ?? 1980, height = options.height ?? 1220;
	const boxes = [];
	for (const object of [...(model.components || []), ...(model.netflags || []), ...(model.texts || []), ...(model.rectangles || [])]) {
		if (validBox(object.bbox)) boxes.push(object.bbox);
		if (object.nameVisible && validBox(object.nameBox)) boxes.push(object.nameBox);
		for (const attr of object.attrs || []) if (shown(attr) && validBox(attr.bbox)) boxes.push(attr.bbox);
		for (const pin of object.pins || []) if (Number.isFinite(pin.x) && Number.isFinite(pin.y))
			boxes.push({ minX: pin.x, maxX: pin.x, minY: pin.y, maxY: pin.y });
	}
	for (const wire of model.wires || []) for (let i = 0; i + 1 < (wire.line || []).length; i += 2) {
		const [x, y] = wire.line.slice(i, i + 2);
		if (Number.isFinite(x) && Number.isFinite(y)) boxes.push({ minX: x, maxX: x, minY: y, maxY: y });
	}
	const sheet = options.sheetBounds || (boxes.length ? {
		minX: Math.min(...boxes.map(b => b.minX)), maxX: Math.max(...boxes.map(b => b.maxX)),
		minY: Math.min(...boxes.map(b => b.minY)), maxY: Math.max(...boxes.map(b => b.maxY)),
	} : { minX: 0, minY: 0, maxX: 100, maxY: 100 });
	if (!validBox(sheet)) throw new Error('Twin preview requires valid sheet bounds');
	const tr = transformFor(sheet, width, height, options.marginPx ?? 40);
	const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
		'<rect width="100%" height="100%" fill="#fff"/>'];
	const census = { components: 0, pins: 0, nc: 0, annotations: 0, flags: 0, labels: 0, texts: 0, segments: 0 };
	const box = (bounds, kind, id, color, dashed = false) => {
		if (!validBox(bounds)) throw new Error(`Twin preview missing ${kind} bbox: ${id}`);
		const p = tr.box(bounds);
		out.push(`<rect data-kind="${kind}" data-object="${esc(id)}" x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}" fill="none" stroke="${color}" stroke-width="0.8"${dashed ? ' stroke-dasharray="3 3"' : ''}/>`);
	};
	const text = (bounds, value, kind, id, color = '#333', rotation = 0) => {
		if (!validBox(bounds)) throw new Error(`Twin preview missing ${kind} bbox: ${id}`);
		const p = tr.box(bounds), vertical = Math.abs(Number(rotation)) % 180 === 90;
		const w = vertical ? p.height : p.width, h = vertical ? p.width : p.height;
		if (!w || !h) return;
		const transform = `translate(${p.x + p.width / 2} ${p.y + p.height / 2}) rotate(${-Number(rotation || 0)})`;
		out.push(`<text data-kind="${kind}" data-object="${esc(id)}" transform="${transform}" x="${-w / 2}" y="${h * 0.32}" font-family="sans-serif" font-size="${h}" textLength="${w}" lengthAdjust="spacingAndGlyphs" fill="${color}">${esc(value)}</text>`);
	};
	if (options.sheetBounds) box(sheet, 'sheet', 'sheet', '#777');
	if (options.titleBlockKeepout) box(options.titleBlockKeepout, 'title-block', 'title-block', '#999', true);
	for (const region of options.moduleRegions || []) box(region.box, 'module', region.id, '#aaa', true);
	for (const wire of model.wires || []) {
		const line = wire.line || [];
		for (let i = 0; i + 3 < line.length; i += 2) {
			const segment = line.slice(i, i + 4);
			if (!segment.every(Number.isFinite)) throw new Error(`Twin preview invalid wire: ${wire.id}`);
			const [x1, y1, x2, y2] = segment;
			out.push(`<line data-kind="wire" data-object="${esc(wire.id)}" x1="${tr.x(x1)}" y1="${tr.y(y1)}" x2="${tr.x(x2)}" y2="${tr.y(y2)}" stroke="#16804a" stroke-width="1.1"/>`);
			census.segments++;
		}
	}
	for (const component of model.components || []) {
		box(component.bbox, 'component', component.id || component.designator, '#b44');
		census.components++;
		for (const pin of component.pins || []) {
			if (!Number.isFinite(pin.x) || !Number.isFinite(pin.y)) throw new Error(`Twin preview invalid pin: ${component.designator}.${pin.num}`);
			const x = tr.x(pin.x), y = tr.y(pin.y), id = `${component.designator}.${pin.num}`;
			out.push(`<circle data-kind="pin" data-object="${esc(id)}" cx="${x}" cy="${y}" r="1.5" fill="#2672b5"/>`);
			census.pins++;
			if (pin.noConnected) {
				out.push(`<path data-kind="nc" data-object="${esc(id)}" d="M${x - 3},${y - 3} L${x + 3},${y + 3} M${x - 3},${y + 3} L${x + 3},${y - 3}" stroke="#888" stroke-width="1"/>`);
				census.nc++;
			}
		}
		for (const attr of component.attrs || []) if (shown(attr)) {
			const value = attr.keyVisible && attr.valueVisible ? `${attr.key}: ${attr.value}` : attr.valueVisible ? attr.value : attr.key;
			text(attr.bbox, value, 'annotation', `${component.designator}.${attr.key}`, '#333', attr.rotation);
			census.annotations++;
		}
	}
	for (const flag of model.netflags || []) {
		if (flag.kind === 'sig') {
			text(flag.bbox, flag.net, 'label', flag.id || flag.wireId, '#235ca0', flag.rotation);
			census.labels++;
		} else {
			box(flag.bbox, 'flag', flag.id, '#76548e');
			census.flags++;
			if (flag.nameVisible) text(flag.nameBox, flag.net, 'flag-name', flag.id, '#76548e', flag.nameRotation);
		}
	}
	for (const item of model.texts || []) {
		text(item.bbox, item.text ?? item.content, 'text', item.id, '#555', item.rotation);
		census.texts++;
	}
	for (const item of model.rectangles || []) if (validBox(item.bbox)) box(item.bbox, 'rectangle', item.id, '#999');
	out.push('</svg>');
	return { svg: out.join('\n'), report: { format: 'svg', sheetBounds: sheet, width, height, census } };
}
