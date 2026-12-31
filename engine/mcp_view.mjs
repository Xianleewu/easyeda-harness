import {lstatSync,mkdtempSync,readFileSync,renameSync,rmSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {withEditor} from './editor_mcp.mjs';

// Let the Gateway save a fresh image without granting overwrite of an existing
// file. Native and calibrated PCB captures keep their atomic viewport probes.
export async function captureGatewayRegion({windowId,region,outFile,documentUuid,timeoutMs=120000,validate},connect=withEditor) {
  if (!windowId || windowId.startsWith('desktop:')) return false;
  return connect('gateway',async ({call})=>{
    const ctx=await call('eda_context',{window:windowId});
    if(ctx.window?.clientId!==windowId) throw Error('Canvas window changed');
    if(ctx.runtime!=='desktop') return false;
    const active=async()=>{
      const data=await call('eda_project',{action:'get_status',window:windowId});
      const doc=data.documents?.filter(d=>d.active);
      if(!data.ok || doc?.length!==1 || !doc[0].uuid || !doc[0].tabId ||
        (documentUuid && doc[0].uuid!==documentUuid)) throw Error('Canvas target changed');
      return doc[0];
    };
    const doc=await active();
    if(doc.type!=='sch') return false;
    const view=(action,args)=>call('eda_view',{action,tabId:doc.tabId,window:windowId,...args},timeoutMs);
    const {left:x1,right:x2,top:y1,bottom:y2}=region;
    const zoom=await view('zoom_to_region',{x1,x2,y1,y2});
    if(!zoom?.ok || !zoom.zoomed || zoom.raw===false) throw Error('Gateway zoom failed');
    await new Promise(resolve=>setTimeout(resolve,1000));
    const dir=mkdtempSync(join(dirname(resolve(outFile)),'.capture-'));
    try {
      const path=join(dir,'view.png');
      const saved=await view('take_screenshot',{path,fileName:'view.png',overwrite:false});
      const after=await active();
      if(after.uuid!==doc.uuid || after.tabId!==doc.tabId || !saved?.ok || !saved.saved ||
         saved.path!==path || !lstatSync(path).isFile()) throw Error('Unverified Gateway capture');
      const bytes=readFileSync(path);
      if(bytes.length!==saved.bytes || bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')
        throw Error('Invalid Gateway PNG');
      validate?.(bytes);
      renameSync(path,outFile);
      return true;
    } finally {
      rmSync(dir,{recursive:true,force:true});
    }
  });
}
