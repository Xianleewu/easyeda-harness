import test from 'node:test';
import assert from 'node:assert/strict';
import {Resvg} from '@resvg/resvg-js';
import {renderPcbPreview} from './pcb_preview.mjs';
import {buildPreviewStatus,isPreviewInputChange,renderPreviewDashboard} from './preview_watch.mjs';
test('PCB preview renders measured geometry and rejects missing pad evidence',()=>{
 const box={minX:0,minY:0,maxX:30,maxY:20};
 const s={board:{bbox:box,cornerRadiusMil:1},components:[{ref:'P1',bbox:box,pads:[{number:'1',net:'a&b',bbox:box}]}],designators:[]};
 const svg=renderPcbPreview(s,{cells:[]});assert.match(svg,/a&amp;b/);
 assert.ok(new Resvg(svg).render().asPng().length>0);
 delete s.components[0].pads[0].bbox;assert.throws(()=>renderPcbPreview(s,{}),/incomplete/);
});
test('PCB red candidates remain visible with object-level queues without final acceptance',()=>{
 const s=buildPreviewStatus({phase:'blocked',transformPath:'/private/layout.json',startedAt:new Date().toISOString(),preflight:{deterministicPass:false,deviationCount:1,results:[{id:'PCB-PLACEMENT',pass:false,deviations:[{kind:'component-clearance',a:'P1',b:'P2',gap:10}]}]}});
 assert.equal(s.queueItemCount,1);assert.equal(s.gatePass,false);assert.equal(s.queue[0].deviations[0].a,'P1');
 assert.match(renderPreviewDashboard({domain:'pcb'}),/候选 PCB 布局/);
});
test('writing preview artifacts beside the plan never retriggers the preview compiler',()=>{
 assert.equal(isPreviewInputChange('layout.json','/private/layout.json'),true);
 assert.equal(isPreviewInputChange('helper.mjs','/private/layout.json'),true);
 for(const f of ['pcb-candidate.json','pcb-candidate-report.json','preview-status.json','pcb-snapshot.json'])assert.equal(isPreviewInputChange(f,'/private/layout.json'),false);
});
