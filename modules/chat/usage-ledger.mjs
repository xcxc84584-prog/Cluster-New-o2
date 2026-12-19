// Actor-local Agent billing. Separate encrypted shards survive deletion of
// transcripts, attachments, search terms and room credentials.
const LIMIT = 24;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const validCount = n => Number.isSafeInteger(n) && n >= 0;
function normalize(rows) {
 if (!Array.isArray(rows)) return [];
 return rows.flatMap(row => {
  if (!Array.isArray(row) || !Number.isFinite(Date.parse(row[0])) || !validCount(row[2]) || !validCount(row[3])) return [];
  const date = new Date(row[0]).toISOString();
  // Restrict provider-controlled model names to safe CSV values.
  const name = String(row[1] ?? '').replace(/[^A-Za-z0-9_.:-]/g,'').slice(0,128).replace(/^[^A-Za-z0-9]+/,'');
  return [[date,name,row[2],row[3],validCount(row[4]) ? row[4] : null]];
 });
}
function keyPage(db, name, start, stop) {
 const r = db.transaction(name).objectStore(name).openKeyCursor(IDBKeyRange.bound(start,stop,true,true));
 return new Promise((resolve, reject) => {
  const keys = [];
  r.onerror = () => reject(r.error);
  r.onsuccess = () => {
   const c = r.result;
   if(!c){resolve(keys);return}
   keys.push(c.primaryKey);
   if(keys.length===LIMIT)resolve(keys);else c.continue();
  };
 });
}
export function createUsageLedger({actor,db,get,write,seal,unseal,readHeader,mutate}) {
 const key = id => [actor,'usage',id];
 const marker = JSON.stringify([actor,'usage-v1-migrated']);
 const aad = id => JSON.stringify(key(id));
 async function capture(id,source) {
  const rows = normalize(source);
  return rows.length ? {id,value:await seal(aad(id),rows)} : null;
 }
 function put(s,entry) { if(entry)s('actors').put(entry.value,key(entry.id)); }
 // Called under the same mutation lock as the room deletion transaction.
 async function beforeDelete(id) {
  if(await get('actors',key(id)))return null;
  return capture(id,(await readHeader(id))?.usage);
 }
 async function migrate() {
  if(await get('actors',marker))return;
  let cursor=[actor];
  for(;;) {
   const page = await keyPage(db,'rooms',cursor,[actor,[]]);
   for(const primary of page) {
    const id = primary[1];
    await mutate(async () => {
     const entry = await beforeDelete(id);
     if(entry)await write(['actors'],s=>put(s,entry));
    });
   }
   if(page.length<LIMIT)break;
   cursor=page.at(-1);
   await tick();
  }
  // Concurrent new room saves and deletions write their own shards atomically.
  await mutate(()=>write(['actors'],s=>s('actors').put(true,marker)));
 }
 async function all() {
  await migrate();
  let cursor=[actor,'usage'];
  const rows=[];
  for(;;) {
   const page=await keyPage(db,'actors',cursor,[actor,'usage',[]]);
   for(const primary of page){
    const record=await get('actors',primary);
    if(!record)continue;
    const shard=await unseal(aad(primary[2]),record);
    for(const row of normalize(shard))rows.push(row);
   }
   if(page.length<LIMIT)break;
   cursor=page.at(-1);
   await tick();
  }
  return rows.sort((a,b)=>b[0].localeCompare(a[0]));
 }
 return {all,beforeDelete,capture,put};
}
