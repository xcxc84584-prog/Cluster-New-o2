// Actor-scoped encrypted snapshots. Non-extractable AES-GCM key in IndexedDB.
// Same-device recovery only; the browser's origin is the security boundary.
const request=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
const committed=t=>new Promise((resolve,reject)=>{t.oncomplete=resolve;t.onabort=t.onerror=()=>reject(t.error)});
export async function openChatStore(actor){
 const r=indexedDB.open('cluster-o2-chat-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('actors');
 const db=await request(r),keyId=actor+':key',dataId=actor+':data';
 let release;const held=new Promise(resolve=>{release=resolve});
 const acquired=await new Promise((resolve,reject)=>{navigator.locks.request('cluster-o2-chat-writer:'+actor,{ifAvailable:true},async lock=>{resolve(!!lock);if(lock)await held}).catch(reject)});
 if(!acquired){db.close();throw Error('CHAT_OPEN_IN_ANOTHER_TAB')}
 const get=async id=>request(db.transaction('actors').objectStore('actors').get(id));
 const put=async(id,value)=>{const t=db.transaction('actors','readwrite');t.objectStore('actors').put(value,id);await committed(t)};
 const key=await navigator.locks.request('cluster-o2-chat-key:'+actor,async()=>{let k=await get(keyId);if(!k){k=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);await put(keyId,k)}return k});
 const encrypt=async(id,value)=>{const iv=crypto.getRandomValues(new Uint8Array(12)),aad=new TextEncoder().encode(id),bytes=new TextEncoder().encode(JSON.stringify(value));const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,bytes);await put(id,{iv,data})};
 const decrypt=async id=>{const record=await get(id);if(!record)return null;const data=await crypto.subtle.decrypt({name:'AES-GCM',iv:record.iv,additionalData:new TextEncoder().encode(id)},key,record.data);return JSON.parse(new TextDecoder().decode(data))};
 // Independent encrypted credential record. Never part of chat snapshots or exports.
 const credentialId=actor+':credentials';
 return {load:()=>decrypt(dataId),save:snapshot=>encrypt(dataId,snapshot),loadCredentials:()=>decrypt(credentialId),saveCredentials:values=>encrypt(credentialId,values),close(){db.close();release()}};
}
