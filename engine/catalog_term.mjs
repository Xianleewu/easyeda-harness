export function catalogTerm(args){
    if(!['--keyword','--mpn'].includes(args[0]))throw Error('Expected --keyword or --mpn');
    const term=args[1];
    const allowed=args[0]==='--keyword'?/^[\p{L}\p{N}][\p{L}\p{N} ._+/-]{1,79}$/u:/^[a-z0-9][a-z0-9._+/-]{1,79}$/i;
    if(args.length!==2||!allowed.test(term||''))throw Error('Expected one catalog search term');
    return term;
}

export function catalogSearch(args){
    const term=catalogTerm(args.slice(0,2));
    if(args.length===2)return {term,page:1};
    if(args.length!==4||args[2]!=='--page'||!/^[1-9]\d*$/.test(args[3])||!Number.isSafeInteger(Number(args[3])))
        throw Error('Expected --page followed by a positive integer');
    return {term,page:Number(args[3])};
}

// Library reads can run while a PCB is active. Keep schematic activation
// exclusive to schematics and check the same document around the async read.
export function catalogReadCode(args,env={}){
    let query;
    if(['--mpn','--keyword'].includes(args[0])){
        const {term,page}=catalogSearch(args);
        query=`eda.lib_Device.search(${JSON.stringify(term)},undefined,undefined,undefined,25,${page})`;
    }else{
        const ids=args.map(id=>String(id).trim().toUpperCase());
        if(!ids.length||ids.some(id=>!/^C\d+$/.test(id)))throw Error('catalog 仅接受立创商城 C 编号');
        query=`eda.lib_Device.getByLcscIds(${JSON.stringify(ids)},undefined,true)`;
    }
    return `const current=()=>eda.dmt_SelectControl.getCurrentDocumentInfo();
      const a=await current(),project=${JSON.stringify(env.EASYEDA_PROJECT_UUID||'')},doc=${JSON.stringify(env.EASYEDA_DOCUMENT_UUID||'')};
      if(!a?.uuid||!a.parentProjectUuid||![1,3].includes(a.documentType)||
         (project&&project!==a.parentProjectUuid)||(doc&&doc!==a.uuid))throw Error('Catalog target mismatch');
      const result=await ${query};
      const b=await current();
      if(!b||b.uuid!==a.uuid||b.parentProjectUuid!==a.parentProjectUuid||b.documentType!==a.documentType)
        throw Error('Catalog document changed');
      return result;`;
}
