import {readRecords} from './source_transaction.mjs';

function atomOf(line){
 const split=line.indexOf('||');
 if(split<0)throw Error('Native project record lacks a separator');
 const body=line.slice(split+2).replace(/\|$/,'');
 return body.trim()?JSON.parse(body):null;
}
function documents(source){
 const result=[];
 for(const line of String(source).split('\n')){
  if(!line.trim())continue;
  const split=line.indexOf('||');
  if(split<0)throw Error('Native project record lacks a separator');
  const head=JSON.parse(line.slice(0,split));
  if(head.type==='DOCHEAD'){
   const header=atomOf(line);
   if(!header?.docType||!header.uuid)throw Error('Native project has an invalid document header');
   result.push({header,lines:[]});
  }
  if(!result.length)throw Error('Native project record precedes its document');
  result.at(-1).lines.push(line);
 }
 return result;
}
const metaOf=doc=>doc.lines.filter(line=>JSON.parse(line.slice(0,line.indexOf('||'))).type==='META').map(atomOf).filter(Boolean).at(-1);
const serialize=records=>records.map(r=>JSON.stringify(r.head)+'||'+JSON.stringify(r.atom)).join('|\n')+'|\n';

// Build a private, one-page native import fixture. Preserve embedded library
// logs verbatim (including native tombstones), and reserve fresh document IDs
// before import so the fixture cannot alias a production page/board/schematic.
// This prepares data only; importing it still requires the guarded wf api path.
export function isolateNativeSchematicProject(projectSource,schematicSource,{pageUuid,identities}={}){
 const ids=['page','schematic','board'].map(key=>identities?.[key]);
 if(ids.some(id=>typeof id!=='string'||!id.trim())||new Set(ids).size!==3)
  throw Error('Fixture requires three distinct fresh document identities');
 const docs=documents(projectSource),pages=docs.filter(d=>d.header.docType==='SCH_PAGE'&&d.header.uuid===pageUuid);
 if(pages.length!==1)throw Error('Fixture target page is missing or ambiguous');
 const page=pages[0],pageMeta=metaOf(page);
 const schematics=docs.filter(d=>d.header.docType==='SCH'&&d.header.uuid===pageMeta?.schematic);
 if(schematics.length!==1)throw Error('Fixture page lacks a unique parent schematic');
 const schematic=schematics[0],schMeta=metaOf(schematic);
 const boards=docs.filter(d=>d.header.docType==='BOARD'&&d.header.uuid===schMeta?.board);
 if(boards.length!==1)throw Error('Fixture schematic lacks a unique parent board');
 const board=boards[0];
 if(ids.some(id=>docs.some(d=>d.header.uuid===id)))throw Error('Fixture identities collide with an existing document');
 const records=readRecords(schematicSource),heads=records.filter(r=>r.head.type==='DOCHEAD');
 if(heads.length!==1||heads[0].atom.docType!=='SCH_PAGE'||heads[0].atom.uuid!==pageUuid)
  throw Error('Fixture replacement source belongs to another page');
 const sourceRecords=records.filter(r=>r.head.type!=='META').map(r=>({head:{...r.head},atom:{...r.atom}}));
 sourceRecords.find(r=>r.head.type==='DOCHEAD').atom.uuid=identities.page;
 const expectedSource=serialize(sourceRecords);
 const nativePage=[...sourceRecords];
 nativePage.splice(1,0,{head:{type:'META',id:'META'},atom:{...pageMeta,schematic:identities.schematic}});
 const rewriteParent=(doc,newUuid,parentKey,parentUuid)=>doc.lines.map(line=>{
  const split=line.indexOf('||'),head=JSON.parse(line.slice(0,split)),atom=atomOf(line);
  if(head.type==='DOCHEAD')return JSON.stringify(head)+'||'+JSON.stringify({...atom,uuid:newUuid})+'|';
  if(head.type==='META'&&atom&&parentKey)return JSON.stringify(head)+'||'+JSON.stringify({...atom,[parentKey]:parentUuid})+'|';
  return line;
 }).join('\n')+'\n';
 const libraryTypes=new Set(['SYMBOL','FOOTPRINT','DEVICE','CONFIG','BLOB']);
 const preserved=docs.filter(d=>libraryTypes.has(d.header.docType));
 if(!preserved.some(d=>d.header.docType==='SYMBOL')||!preserved.some(d=>d.header.docType==='DEVICE'))
  throw Error('Fixture native project lacks embedded device/symbol libraries');
 const parts=preserved.map(d=>d.lines.join('\n')+'\n');
 parts.push(rewriteParent(board,identities.board),rewriteParent(schematic,identities.schematic,'board',identities.board),serialize(nativePage));
 return {source:parts.join(''),expectedSource,identities:{...identities},
  evidence:{pages:1,schematics:1,boards:1,pcbs:0,libraryDocuments:preserved.length,records:sourceRecords.length}};
}
