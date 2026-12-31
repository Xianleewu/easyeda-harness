// Both browser and PNG previews share measured candidate geometry.
import { Resvg } from '@resvg/resvg-js';
import { writeFileSync } from 'node:fs';
import { renderTwinSvg } from './twin_svg.mjs';

export { renderTwinSvg } from './twin_svg.mjs';

export function renderTwin(twinGeom, outPng, options = {}) {
	const { svg, report } = renderTwinSvg(twinGeom, options);
	writeFileSync(outPng, new Resvg(svg, { background: 'white' }).render().asPng());
	return { outPng, report };
}
