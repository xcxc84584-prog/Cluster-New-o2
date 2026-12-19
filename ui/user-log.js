// USER collector: browser-only dictionary encoding, scoped by immutable actor UUID.
globalThis.createUserLog = function(actor) {
  const key='cluster-o2:user-log:'+actor;
  let state={bodies:[],events:[]};
  try {const raw=JSON.parse(localStorage.getItem(key)||'null'); if(raw?.bodies&&raw?.events) state=raw;} catch {}
  let persisted=true;
  function add(action,message) {
    const body={schema_version:1,project_id:'cluster-new-o2',plugin_id:'workspace',task_id:'log.ui',
      category:'EC',severity:'INFO',status:'SUCCESS',event_type:action,message,attributes:{source:'ui/workspace.js'}};
    return append(body);
  }
  function refresh(){if(!persisted)return;try {const raw=JSON.parse(localStorage.getItem(key)||'null');if(raw?.bodies&&raw?.events)state=raw;}catch{}}
  function compact(events){
    const used=[...new Set(events.map(e=>e.body))];
    return {bodies:used.map(i=>state.bodies[i]),events:events.map(e=>({...e,body:used.indexOf(e.body)}))};
  }
  function remove(ids){
    refresh();
    const selected=new Set(ids),next=compact(state.events.filter(e=>!selected.has(e.event_id)));
    try{localStorage.setItem(key,JSON.stringify(next));state=next;persisted=true;return true;}catch{return false;}
  }
  function append(body) {
    // Refresh shared local history before appending. No command arguments or file bodies.
    refresh();
    const encoded=JSON.stringify(body);
    let index=state.bodies.findIndex(b=>JSON.stringify(b)===encoded);
    if(index<0) index=state.bodies.push(body)-1;
    state.events.push({body:index,event_id:crypto.randomUUID(),timestamp_utc:new Date().toISOString()});
    // Bounded local retention; compact unused dictionary entries.
    state.events=state.events.slice(-1000);
    const used=[...new Set(state.events.map(e=>e.body))];
    state={bodies:used.map(i=>state.bodies[i]),events:state.events.map(e=>({...e,body:used.indexOf(e.body)}))};
    try {localStorage.setItem(key,JSON.stringify(state));persisted=true;} catch {persisted=false;}return persisted;
  }
  function addEvent(fields){return append({schema_version:1,project_id:'cluster-new-o2',severity:fields.status==='ERROR'||fields.status==='UNKNOWN_OUTCOME'?'ERROR':'INFO',...fields});}
  return {add,addEvent,remove,read:()=>{refresh();return state.events.map(e=>({...state.bodies[e.body],event_id:e.event_id,timestamp_utc:e.timestamp_utc,actor_id:actor})).reverse();},
    persisted:()=>persisted};
};
