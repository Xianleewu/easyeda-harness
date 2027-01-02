// In online documents the component stores its library identity in JSON.
// The associated hidden attribute may be an empty string. Never infer a
// missing attribute or accept a cache that contradicts a nonempty UUID.
export function componentBinding(parent,field){
 if(!['Device','Footprint'].includes(field.key)||field.keyVisible||field.valueVisible)return field.value;
 const raw=parent?.attrs?.[field.key+'Name'];
 if(!raw||field.value!=='')return field.value;
 let entry;
 try{entry=JSON.parse(raw)}catch{return field.value}
 if(!/^(?:[a-f0-9]{16}){1,2}$/i.test(entry?.uuid)||typeof entry.name!=='string'||!entry.name.trim())return field.value;
 return entry.uuid;
}
