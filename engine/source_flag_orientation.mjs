import { inverseBBox, placeBBox } from './eda_transform.mjs';
import { checkFlagOrient } from './token_conformance.mjs';
import { parseSource } from '../assert_source.mjs';
import { tokenById } from './design_tokens.mjs';
import { attachedFlagNamePlacement, attachedFlagNameBox, clearFlagTranslation } from './flag_typography.mjs';

const eps=1e-6;
const overlaps=(a,b)=>a.minX<b.maxX-eps&&a.maxX>b.minX+eps&&a.minY<b.maxY-eps&&a.maxY>b.minY+eps;
const contained=(a,b)=>a.minX>=b.minX-eps&&a.maxX<=b.maxX+eps&&a.minY>=b.minY-eps&&a.maxY<=b.maxY+eps;
const touches=(box,line)=>{
	const [x1,y1,x2,y2]=line;
	if(Math.abs(x1-x2)<eps)return x1>box.minX+eps&&x1<box.maxX-eps&&Math.max(y1,y2)>box.minY+eps&&Math.min(y1,y2)<box.maxY-eps;
	if(Math.abs(y1-y2)<eps)return y1>box.minY+eps&&y1<box.maxY-eps&&Math.max(x1,x2)>box.minX+eps&&Math.min(x1,x2)<box.maxX-eps;
	throw new Error('flag orientation requires orthogonal complete geometry');
};
const at=(x,y,px,py)=>Math.abs(x-px)<eps&&Math.abs(y-py)<eps;
const contacts=(a,b)=>Math.max(Math.min(a[0],a[2]),Math.min(b[0],b[2]))<=Math.min(Math.max(a[0],a[2]),Math.max(b[0],b[2]))+eps
	&&Math.max(Math.min(a[1],a[3]),Math.min(b[1],b[3]))<=Math.min(Math.max(a[1],a[3]),Math.max(b[1],b[3]))+eps;

// A reversed vertical ground becomes a short, clear side-entry endpoint.
// Choose the side from measured obstacle clearance, not coordinate guessing or
// live trial writes. Module/cell selection is runtime data, never circuit code.
export function planFlagOrientationCleanup(records,{model,sheetBounds,cellRegions=[],moduleRegions=[],cellId,stubLength=15}={}) {
	if(!model||!sheetBounds||!cellId||!Number.isFinite(stubLength)||stubLength<10)
		throw new Error('flag orientation needs complete geometry, page bounds and one functional cell');
	const cell=cellRegions.find(c=>c.id===cellId);
	if(!cell?.contentBox)throw new Error('flag orientation functional cell is not measured');
	const inside=f=>contained({minX:f.x,minY:f.y,maxX:f.x,maxY:f.y},cell.contentBox);
	const issues=checkFlagOrient(model).deviations.filter(d=>d.id&&['ground-flag-points-upward','power-flag-name-not-outward','power-flag-name-detached'].includes(d.kind));
	const selected=issues.filter(d=>inside((model.netflags||[]).find(f=>f.id===d.id)||{}));
	const pendingGrounds=new Set(selected.filter(d=>d.kind==='ground-flag-points-upward').map(d=>d.id));
	const byId=new Map(records.map(r=>[r.head.id,r])),attrs=new Map();
	for(const r of records)if(r.head.type==='ATTR'){
		if(!attrs.has(r.atom.parentId))attrs.set(r.atom.parentId,[]);attrs.get(r.atom.parentId).push(r);
	}
	const edit=new Map(),add=[],findings=[],roots=new Set(),occupied=new Set(byId.keys());
	let seq=1,ticket=Math.max(0,...records.map(r=>Number(r.head.ticket)||0))+1;
	const nextId=()=>{let id;do{id=`fe${(seq++).toString(16).padStart(14,'0')}`;}while(occupied.has(id));occupied.add(id);return id;};
	const boxes=[...(model.components||[]).flatMap(c=>[c.bbox,...(c.attrs||[]).filter(a=>a.valueVisible||a.keyVisible).map(a=>a.bbox)]),
		...(model.netflags||[]).filter(f=>!pendingGrounds.has(f.id)).flatMap(f=>[f.bbox,f.nameBox]),
		...(model.texts||[]).map(t=>t.bbox)].filter(Boolean);
	const gap=tokenById('T-MODULE-SPACING').value.minGap;
	const peerKeepouts=moduleRegions.filter(m=>m.id!==cell.module&&m.contentBox).map(m=>({
		minX:m.contentBox.minX-gap,minY:m.contentBox.minY-gap,maxX:m.contentBox.maxX+gap,maxY:m.contentBox.maxY+gap,
	}));
	const wireSegments=(model.wires||[]).flatMap(w=>{
		const a=[];for(let i=0;i+3<(w.line||[]).length;i+=2)a.push({line:w.line.slice(i,i+4),root:String(w.id||'').replace(/#\d+$/,'')});return a;
	});
	for(const issue of selected){
		const f=model.netflags.find(f=>f.id===issue.id),source=byId.get(f.id);
		if(source?.head.type!=='COMPONENT'||!at(source.atom.x,-source.atom.y,f.x,f.y)||Number(source.atom.rotation||0)!==Number(f.rotation||0))
			throw new Error(`flag orientation source/geometry identity mismatch: ${f.id}`);
		if(issue.kind==='power-flag-name-not-outward'||issue.kind==='power-flag-name-detached'){
			const attr=(attrs.get(f.id)||[]).find(r=>r.atom.key==='Global Net Name'&&r.atom.valueVisible===true);
			if(!attr||!f.nameBox)throw new Error(`flag orientation lacks visible name geometry: ${f.id}`);
			const nameGap=tokenById('T-FLAG-ORIENT').value.nameGap;
			const nameBox=attachedFlagNameBox(f,nameGap);
			const obstacles=[...(model.components||[]).flatMap(c=>[c.bbox,...(c.attrs||[]).filter(a=>a.valueVisible||a.keyVisible).map(a=>a.bbox)]),
				...(model.netflags||[]).filter(g=>g.id!==f.id).flatMap(g=>[g.bbox,g.nameBox]),...(model.texts||[]).map(t=>t.bbox)].filter(Boolean);
			let moved=f;
			if(obstacles.some(b=>overlaps(nameBox,b))){
				const incident=records.filter(r=>r.head.type==='LINE'&&(at(r.atom.startX,-r.atom.startY,f.x,f.y)||at(r.atom.endX,-r.atom.endY,f.x,f.y)));
				if(incident.length!==1)throw new Error(`Supply name needs one exclusive terminal segment: ${f.id}`);
				const line=incident[0],start=at(line.atom.startX,-line.atom.startY,f.x,f.y);
				const ox=start?line.atom.endX:line.atom.startX,oy=-(start?line.atom.endY:line.atom.startY);
				const dx=Math.sign(ox-f.x),dy=Math.sign(oy-f.y),length=Math.abs(ox-f.x)+Math.abs(oy-f.y);
				const distance=clearFlagTranslation([f.bbox,nameBox],obstacles,{dx,dy,maxDistance:length-10});
				const sx=dx*distance,sy=dy*distance;
				const shift=b=>({minX:b.minX+sx,maxX:b.maxX+sx,minY:b.minY+sy,maxY:b.maxY+sy});
				moved={...f,x:f.x+sx,y:f.y+sy,bbox:shift(f.bbox),nameBox:shift(f.nameBox)};
				edit.set(f.id,{...source.atom,x:moved.x,y:-moved.y});
				for(const a of attrs.get(f.id)||[])if(Number.isFinite(a.atom.x)&&Number.isFinite(a.atom.y))
					edit.set(a.head.id,{...a.atom,x:a.atom.x+sx,y:a.atom.y-sy});
				edit.set(line.head.id,{...line.atom,...(start?{startX:moved.x,startY:-moved.y}:{endX:moved.x,endY:-moved.y})});
				roots.add(line.atom.lineGroup);
			}
			edit.set(attr.head.id,{...attr.atom,...attachedFlagNamePlacement(moved,nameGap)});
			roots.add(f.id);findings.push({kind:issue.kind,id:f.id,at:[f.x,f.y]});continue;
		}
		const incident=records.filter(r=>r.head.type==='LINE'&&(at(r.atom.startX,-r.atom.startY,f.x,f.y)||at(r.atom.endX,-r.atom.endY,f.x,f.y)));
		if(incident.length!==1)throw new Error(`flag orientation requires one terminal source segment: ${f.id}`);
		const local=inverseBBox(f.bbox,f.x,f.y,f.rotation,!!f.mirror);
		const donor=incident[0];
        // Preserve the top of a named return bank when the former
        // upward stem becomes a side elbow. Otherwise a whole adjacent
        // module can become isolated solely because the caption moved.
        const grid=tokenById('T-GRID').value.grid;
        const top=f.nameVisible&&f.nameBox?Math.max(f.bbox.maxY,f.nameBox.maxY):null;
        const half=placeBBox(local,0,0,90,!!f.mirror).maxY;
        const rise=top===null?0:grid*Math.ceil((top-half-f.y)/grid);
        const targetY=donor.atom.startX===donor.atom.endX&&rise>0?f.y+rise:f.y;
		const sides=[{sign:1,rotation:90},{sign:-1,rotation:270}].map(side=>{
			const x=f.x+side.sign*stubLength,box=placeBBox(local,x,targetY,side.rotation,!!f.mirror),line=[f.x,targetY,x,targetY];
			const extension=[f.x,f.y,f.x,targetY];
            const blocked=targetY!==f.y&&([...boxes,...peerKeepouts].some(b=>touches(b,extension))||
                wireSegments.some(l=>l.root!==donor.atom.lineGroup&&contacts(extension,l.line)));
            const valid=!blocked&&contained(box,sheetBounds)&&!peerKeepouts.some(b=>overlaps(box,b)||touches(b,line))&&
				!boxes.some(b=>overlaps(box,b)||touches(b,line))&&!wireSegments.some(l=>touches(box,l.line)||
					(l.root!==donor.atom.lineGroup&&contacts(line,l.line)));
			return {...side,x,box,line,valid};
		});
		const side=sides.find(s=>s.valid);
		if(!side)throw new Error(`flag orientation has no proven side-entry corridor: ${f.id} at ${f.x},${targetY}`);
		edit.set(f.id,{...source.atom,x:side.x,y:-targetY,rotation:side.rotation});
        if(targetY!==f.y){
            const attr=donor.atom.startY===-f.y?'startY':'endY';
            edit.set(donor.head.id,{...donor.atom,[attr]:-targetY});
            wireSegments.push({line:[f.x,f.y,f.x,targetY],root:donor.atom.lineGroup});
        }
		for(const attr of attrs.get(f.id)||[]){
			if(attr.atom.valueVisible===true||attr.atom.keyVisible===true)
				edit.set(attr.head.id,{...attr.atom,x:side.x+side.sign*25,y:-targetY,align:side.sign>0?'LEFT_MIDDLE':'RIGHT_MIDDLE',rotation:0});
		}
		add.push({head:{type:'LINE',id:nextId(),ticket:ticket++},atom:{...donor.atom,
			startX:f.x,startY:-targetY,endX:side.x,endY:-targetY}});
		boxes.push(side.box);wireSegments.push({line:side.line,root:donor.atom.lineGroup});
		roots.add(f.id);roots.add(donor.atom.lineGroup);
		findings.push({kind:issue.kind,id:f.id,at:[f.x,f.y],to:[side.x,targetY],rotation:side.rotation});
	}
	const validate=candidateSource=>{
		const actual=new Map(parseSource(candidateSource).map(r=>[r.head.id,r.atom]));
		const expected=[...edit.entries(),...add.map(r=>[r.head.id,r.atom])];
		const missing=expected.filter(([id,atom])=>Object.entries(atom).some(([key,value])=>
			JSON.stringify(actual.get(id)?.[key])!==JSON.stringify(value))).map(([id])=>id);
		return {pass:missing.length===0,missing,verifiedEdits:expected.length};
	};
	return {edit,add,drop:new Set(),findings,roots:[...roots],
		stage:{name:cellId,roots:[...roots]},validate,note:`endpoint orientation cell: ${cellId}`};
}
