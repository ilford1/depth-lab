"use client";

const DB_NAME="depthlab-assets",STORE="images";
const openDb=()=>new Promise<IDBDatabase>((resolve,reject)=>{const request=indexedDB.open(DB_NAME,1);request.onupgradeneeded=()=>request.result.createObjectStore(STORE);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});
export async function saveSharedAsset(key:"photo"|"depth",blob:Blob){const db=await openDb();await new Promise<void>((resolve,reject)=>{const tx=db.transaction(STORE,"readwrite");tx.objectStore(STORE).put(blob,key);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error)});db.close()}
export async function loadSharedAsset(key:"photo"|"depth"){const db=await openDb();const blob=await new Promise<Blob|undefined>((resolve,reject)=>{const request=db.transaction(STORE).objectStore(STORE).get(key);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});db.close();return blob}
export function saveImageElement(key:"photo"|"depth",image:HTMLImageElement){const canvas=document.createElement("canvas");canvas.width=image.naturalWidth||image.width;canvas.height=image.naturalHeight||image.height;canvas.getContext("2d")!.drawImage(image,0,0);canvas.toBlob(blob=>{if(blob)void saveSharedAsset(key,blob)},"image/png")}
