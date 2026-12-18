// Opaque configuration identifier. Not an authorization token or absolute OS path.
const prefix='child:';
export function resourceParts(id){
 if(typeof id!=='string'||!id.trim())throw new TypeError('INVALID_RESOURCE_ID');
 if(!id.startsWith(prefix))return {root:id,path:[]};
 let parts;
 try{parts=JSON.parse(id.slice(prefix.length));}catch{throw new TypeError('INVALID_RESOURCE_ID');}
 if(!Array.isArray(parts)||parts.length<2||parts.length>129||
    parts.some(s=>typeof s!=='string'||!s||s==='.'||s==='..'||/[\\/\0]/.test(s))||
    parts[0].startsWith(prefix))throw new TypeError('INVALID_RESOURCE_ID');
 if(id!==prefix+JSON.stringify(parts))throw new TypeError('INVALID_RESOURCE_ID');
 return {root:parts[0],path:parts.slice(1)};
}
export function childId(parent,name){
 const {root,path}=resourceParts(parent);
 const id=prefix+JSON.stringify([root,...path,name]);resourceParts(id);return id;
}
export function lineage(id){
 const {root,path}=resourceParts(id);let parent=root;
 return [root,...path.map(name=>parent=childId(parent,name))];
}
export function isDescendant(parent,id){
 const a=lineage(parent),b=lineage(id);
 return a.length<b.length&&a.every((part,i)=>part===b[i]);
}
