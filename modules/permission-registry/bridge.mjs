// Adapter returns only configuration metadata. No execution dispatcher.
// Host owns the registry and supplies it from authenticated session context.
const ops=Object.freeze({'data.read':'R','data.write':'W','data.execute':'X','data.delete':'D'});
export function createPermissionBridge(registry) {
  let active=true;
  const invoke=async ({api_version,request_id,action,payload}={})=>{
    const response={api_version:'1.0',request_id:typeof request_id==='string'?request_id:null};
    try{
      if(!active)throw new Error('REGISTRY_UNAVAILABLE');
      if(api_version!=='1.0'||!response.request_id||!payload||typeof payload!=='object')
        throw new Error('INVALID_REQUEST');
      let data;
      const id=payload.resource_id;
      if(action==='permission.get')data=await registry.get(id);
      else if(action==='permission.list')data=await registry.list();
      else if(Object.hasOwn(ops,action))data=await registry.operation(id,ops[action]);
      else throw new Error('UNSUPPORTED_ACTION');
      if(!active)throw new Error('REGISTRY_UNAVAILABLE');
      return {...response,status:'OK',data,error_code:null};
    }catch(e){
      const known=['REGISTRY_UNAVAILABLE','INVALID_REQUEST','UNSUPPORTED_ACTION','INVALID_RESOURCE_ID','LIST_UNAVAILABLE'];
      return {...response,status:'ERROR',data:null,error_code:known.includes(e.message)?e.message:'REGISTRY_ERROR'};
    }
  };
  // Mutation is separate from read/query API and must only be injected into owner UI.
  return Object.freeze({invoke,dispose(){active=false;}});
}
