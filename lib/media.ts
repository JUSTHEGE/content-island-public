import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";

const MEDIA_ROOT = process.env.MEDIA_ROOT ?? "./data/materials";

export function safeUploadName(fileName: string) {
  const normalized = fileName.normalize("NFKC").replace(/[^\p{L}\p{N}._ -]/gu, "_").replace(/\s+/g, " ").trim();
  return normalized.slice(0, 180) || "material.bin";
}

export function mediaPath(objectKey: string) {
  const destination = path.resolve(MEDIA_ROOT, objectKey);
  // Runtime media lives on the mounted volume, outside the build artifact.
  const root = path.resolve(/* turbopackIgnore: true */ MEDIA_ROOT) + path.sep;
  if (!destination.startsWith(root)) throw new Error("INVALID_MEDIA_PATH");
  return destination;
}

async function writeBody(objectKey:string,body:ReadableStream<Uint8Array>|null,maxBytes:number|undefined,remote:boolean,deferPreview=false) {
  if(!body)throw new Error(remote?"EMPTY_REMOTE_MEDIA":"EMPTY_UPLOAD");
  const destination=mediaPath(objectKey);
  await fs.mkdir(path.dirname(destination),{recursive:true});
  // Open exclusively before taking ownership, so failure never deletes another file.
  const file=await fs.open(/* turbopackIgnore: true */ destination,"wx",0o640);
  let bytes=0;
  const limit=new Transform({transform(chunk:Buffer,_encoding,callback){
    bytes+=chunk.length;
    callback(maxBytes!==undefined&&bytes>maxBytes?new Error(remote?"REMOTE_MEDIA_TOO_LARGE":"UPLOAD_TOO_LARGE"):null,chunk);
  }});
  try {
    await pipeline(Readable.fromWeb(body as unknown as import("node:stream/web").ReadableStream),limit,file.createWriteStream());
    if(!bytes)throw new Error(remote?"EMPTY_REMOTE_MEDIA":"EMPTY_UPLOAD");
    if(!deferPreview&&/\.(mp4|mov|webm|mkv|avi|m4v)$/i.test(objectKey))await (await import('./media-preview')).ensureMediaPreview(objectKey);
    return destination;
  }catch(error){await file.close().catch(()=>undefined);await fs.unlink(destination).catch(()=>undefined);throw error;}
}
export async function writeRequestBody(objectKey:string,body:ReadableStream<Uint8Array>|null,maxBytes?:number){return writeBody(objectKey,body,maxBytes,false);}
export async function writeRemoteBody(objectKey:string,body:ReadableStream<Uint8Array>|null,maxBytes?:number,options:{deferPreview?:boolean}={}){return writeBody(objectKey,body,maxBytes,true,options.deferPreview);}

export async function removeMedia(objectKey: string) {
  await fs.unlink(mediaPath(objectKey+'.preview-v1.jpg')).catch((e:NodeJS.ErrnoException)=>{if(e.code!=='ENOENT')throw e;});
  await fs.unlink(mediaPath(objectKey)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

export function readMedia(objectKey: string, start?: number, end?: number) {
  return createReadStream(/* turbopackIgnore: true */ mediaPath(objectKey), start === undefined ? undefined : { start, end });
}

export async function mediaSize(objectKey: string) {
  return (await fs.stat(/* turbopackIgnore: true */ mediaPath(objectKey))).size;
}
