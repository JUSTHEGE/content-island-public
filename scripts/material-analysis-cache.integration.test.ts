import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMaterial, scoringFingerprint } from '../lib/material-analysis-cache';
import { databaseConnectionString, getDb, query } from '../lib/db';

test('persistent scoring cache deduplicates concurrent requests and survives another caller',async()=>{
  assert.equal(new URL(databaseConnectionString()).pathname,'/island_scoring_cache_test','Use the isolated test database only');
  const original=global.fetch;
  process.env.ISLAND_CACHE_TEST_KEY='test-only';
  let calls=0,fail=false;
  const limits={hook:20,audience:10,scenario:12,method:14,offer:12,proof:8,cta:8,persuasion:16};
  const result={productName:'阅读图书',hook:'具体阅读场景',overallScore:8,verdict:'需优化',summary:'仅依据逐字稿判断文案结构与表达。',dimensions:Object.entries(limits).map(([id,maxScore])=>({id,label:'测试维度',maxScore,score:1,evidence:'逐字稿未体现',diagnosis:'需要补充具体证据'})),strengths:[],risks:[],testIdeas:[],tags:[]};
  const model={id:'test',label:'Test',provider:'openai-compatible' as const,model:'test-original',baseUrl:'https://provider.example',apiKeyEnv:'ISLAND_CACHE_TEST_KEY'};
  try {
    global.fetch=(async(_url,init)=>{
      calls++;
      const body=JSON.parse(String(init?.body));assert.equal(body.temperature,0);
      assert(!JSON.stringify(body).includes('不应影响评分的标题'));
      if(fail) throw new Error('simulated provider failure');
      await new Promise(resolve=>setTimeout(resolve,30));
      return Response.json({choices:[{message:{content:JSON.stringify(result)}}]});
    }) as typeof fetch;
    const results=await Promise.all(Array.from({length:5},(_,i)=>analyzeMaterial(model,'不应影响评分的标题'+i,i%2?' 同一逐字稿\r\n第二行 ':'同一逐字稿\n第二行')));
    assert.equal(calls,1);
    results.forEach(r=>assert.deepEqual(r,results[0]));
    const reused=await analyzeMaterial({...model,model:'another-model'},'别的标题','同一逐字稿\n第二行');
    assert.deepEqual(reused,results[0]);assert.equal(calls,1);assert.equal(reused.analysisModel,'test-original');
    await analyzeMaterial(model,'标题','不同逐字稿');assert.equal(calls,2);
    assert.notEqual(scoringFingerprint('同一逐字稿','version-A'),scoringFingerprint('同一逐字稿','version-B'));
    assert.notEqual(scoringFingerprint('1 2'),scoringFingerprint('12'));
    fail=true;await assert.rejects(analyzeMaterial(model,'标题','失败后重试的逐字稿'));
    assert.equal((await query('SELECT count(*)::int AS n FROM material_analysis_cache WHERE fingerprint=$1',[scoringFingerprint('失败后重试的逐字稿')])).rows[0].n,0);
    fail=false;await analyzeMaterial(model,'标题','失败后重试的逐字稿');assert.equal(calls,4);
  } finally {global.fetch=original;delete process.env.ISLAND_CACHE_TEST_KEY;await getDb().end();}
});
