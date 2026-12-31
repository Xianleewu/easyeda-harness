import test from 'node:test';
import assert from 'node:assert/strict';
import { renderTwinSvg } from './twin_svg.mjs';

const b=(x,y,w,h)=>({minX:x,minY:y,maxX:x+w,maxY:y+h});
test('twin SVG uses one coordinate transform for body, pin, annotation and both label types',()=>{
	const model={components:[{id:'part',designator:'P',bbox:b(10,20,10,10),pins:[{num:'1',x:5,y:25,noConnected:true}],
		attrs:[{key:'Value',value:'<value&>',valueVisible:true,bbox:b(10,35,30,8)}]}],wires:[{id:'wire',line:[0,25,5,25]}],
		netflags:[{id:'flag',bbox:b(80,20,10,10),nameVisible:true,nameBox:b(70,35,20,8),net:'rail'},
			{kind:'sig',wireId:'wire',net:'signal',bbox:b(0,50,30,8)}]};
	const {svg,report}=renderTwinSvg(model,{sheetBounds:b(0,0,100,100),width:240,height:240,marginPx:20});
	assert.match(svg,/data-kind="component" data-object="part" x="40" y="160" width="20" height="20"/);
	assert.match(svg,/data-kind="annotation"[^>]*translate\(70 142\)/);
	assert.match(svg,/data-kind="label"[^>]*translate\(50 112\)/);
	assert.match(svg,/data-kind="flag-name"[^>]*translate\(180 142\)/);
	assert.match(svg,/&lt;value&amp;&gt;/);
	assert.match(svg,/data-kind="nc"/);
	assert.deepEqual(report.census,{components:1,pins:1,nc:1,annotations:1,flags:1,labels:1,texts:0,segments:1});
});

test('twin preview bounds include labels and supply names beyond component extents',()=>{
	const {report}=renderTwinSvg({components:[{bbox:b(0,0,10,10),pins:[],attrs:[]}],
		netflags:[{id:'flag',bbox:b(50,0,10,10),net:'rail',nameVisible:true,nameBox:b(60,0,30,10)}],wires:[]});
	assert.equal(report.sheetBounds.maxX,90);
});

test('twin SVG never synthesizes missing annotation boxes or exposes hidden values',()=>{
	const component={id:'part',designator:'P',bbox:b(0,0,10,10),attrs:[{key:'shown-key',value:'hidden-value',keyVisible:true,bbox:b(0,15,30,8)}]};
	const {svg}=renderTwinSvg({components:[component],wires:[]});
	assert.match(svg,/shown-key/);
	assert.doesNotMatch(svg,/hidden-value/);
	assert.throws(()=>renderTwinSvg({components:[{...component,attrs:[{key:'Value',valueVisible:true}]}],wires:[]}),/missing annotation bbox/);
});
