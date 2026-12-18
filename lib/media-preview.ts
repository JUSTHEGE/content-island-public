import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {mediaPath,removeMedia} from './media';
const run=promisify(execFile);
// Precompute once during collection, never transcode in the image request.
export async function createPreview(inputKey:string,key:string,video=false){
 await fs.mkdir(path.dirname(mediaPath(key)),{recursive:true});
 try{
  await run('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-threads','1',...(video?['-ss','0']:[]),'-i',mediaPath(inputKey),'-frames:v','1','-vf',"scale=w='min(640,iw)':h='min(960,ih)':force_original_aspect_ratio=decrease",'-threads','1','-q:v','4','-update','1','-n',mediaPath(key)],{timeout:30000,maxBuffer:1024*1024});
  const info=await fs.stat(mediaPath(key));if(!info.size)throw Error('EMPTY_PREVIEW');
  await fs.chmod(mediaPath(key),0o640);return key;
 }catch(e){await removeMedia(key).catch(()=>undefined);throw e;}
}

export function previewKey(inputKey:string){return inputKey+'.preview-v1.jpg';}
const pending=new Map<string,Promise<string>>();
export function ensureMediaPreview(inputKey:string,video=true){
 const existing=pending.get(inputKey);if(existing)return existing;
 const work=(async()=>{const key=previewKey(inputKey);try{if((await fs.stat(mediaPath(key))).size)return key;}catch{}
 const temp=key+'.'+randomUUID()+'.jpg';
 try{await createPreview(inputKey,temp,video);await fs.rename(mediaPath(temp),mediaPath(key));return key;}finally{await fs.unlink(mediaPath(temp)).catch(()=>undefined);}
 })().finally(()=>pending.delete(inputKey));pending.set(inputKey,work);return work;
}
