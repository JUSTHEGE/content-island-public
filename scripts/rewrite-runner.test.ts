import test from 'node:test';import assert from 'node:assert/strict';
import {runRewritePairs} from '../lib/rewrite-runner';
test('A/B start together, expose each completion immediately, and next material waits for both',async()=>{
 const started:string[]=[],finished:string[]=[];const release=new Map<string,()=>void>();let inFlight=0,max=0;
 const done=runRewritePairs(['one','two'],['A','B'],async(source,model)=>{
  const key=source+model;started.push(key);max=Math.max(max,++inFlight);
  await new Promise<void>(r=>release.set(key,r));inFlight--;finished.push(key);return key;
 });
 assert.deepEqual(started,['oneA','oneB']);
 release.get('oneB')!();await new Promise(r=>setImmediate(r));
 assert.deepEqual(finished,['oneB']);assert.equal(started.length,2);
 release.get('oneA')!();await new Promise(r=>setImmediate(r));
 assert.deepEqual(started,['oneA','oneB','twoA','twoB']);
 release.get('twoA')!();release.get('twoB')!();const result=await done;
 assert.equal(result.length,4);assert.equal(max,2);
});
test('a provider failure does not cancel another provider or cause retries',async()=>{
 let calls=0;const result=await runRewritePairs(['one','two'],['A','B'],async(_,m)=>{calls++;if(m==='A')throw Error('unavailable');return m;});
 assert.equal(calls,4);assert.deepEqual(result.map(r=>r.status),['rejected','fulfilled','rejected','fulfilled']);
});
