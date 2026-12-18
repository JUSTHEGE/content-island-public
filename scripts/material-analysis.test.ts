import test from 'node:test';
import assert from 'node:assert/strict';
import { generateMaterialAnalysis as analyzeMaterial, contentVerdict, MATERIAL_ANALYSIS_VERSION } from '../lib/material-analysis';

test('analysis enforces all eight unique dimensions and their fixed score bounds', async () => {
  const original=global.fetch;
  process.env.ISLAND_ANALYSIS_TEST_KEY='test-only';
  const limits={hook:20,audience:10,scenario:12,method:14,offer:12,proof:8,cta:8,persuasion:16};
  const valid={productName:'阅读图书',hook:'具体阅读场景',overallScore:0,verdict:'可测试',summary:'仅依据逐字稿判断文案结构与表达。',dimensions:Object.entries(limits).map(([id,maxScore])=>({id,label:'测试维度',maxScore,score:1,evidence:'逐字稿未体现',diagnosis:'需要补充具体证据'})),strengths:[],risks:[],testIdeas:[],tags:[]};
  let result=structuredClone(valid);
  try {
    global.fetch=(async(_url,init)=>{const request=JSON.parse(String(init?.body));assert.equal(request.temperature,0);assert(!request.messages.some((m:{content:string})=>m.content.includes('标题A不能进入提示词')));return Response.json({choices:[{message:{content:JSON.stringify(result)}}]});}) as typeof fetch;
    const model={id:'test',label:'Test',provider:'openai-compatible' as const,model:'test',baseUrl:'https://provider.example',apiKeyEnv:'ISLAND_ANALYSIS_TEST_KEY'};
    assert.equal((await analyzeMaterial(model,'标题A不能进入提示词','逐字稿测试')).overallScore,8);
    result={...structuredClone(valid),dimensions:valid.dimensions.map(d=>({...d,score:d.maxScore}))};
    const highRisk={decision:'高风险暂缓',riskLevel:'高',summary:'效果保证原句需修改后人工复核。',flags:['保证提分：效果承诺'],fixes:['删除保证，补充实际依据']};
    Object.assign(result,{verdict:'高风险',cardReview:highRisk});
    const high=await analyzeMaterial(model,'标题A不能进入提示词','逐字稿测试');
    assert.equal(high.overallScore,100);
    assert.equal(high.verdict,'优先复刻');
    assert.equal(high.cardReview.riskLevel,'高');
    assert.equal(high.rubricVersion,MATERIAL_ANALYSIS_VERSION);
    Object.assign(result,{cardReview:{...highRisk,decision:'建议人工复核',riskLevel:'低'}});
    assert.equal((await analyzeMaterial(model,'标题A不能进入提示词','逐字稿测试')).overallScore,high.overallScore);
    result=structuredClone(valid);
    result.dimensions[7]=result.dimensions[0];
    await assert.rejects(analyzeMaterial(model,'标题A不能进入提示词','逐字稿测试'));
    result=structuredClone(valid);result.dimensions[1].score=11;
    await assert.rejects(analyzeMaterial(model,'标题A不能进入提示词','逐字稿测试'));
    result=structuredClone(valid);result.dimensions[1].maxScore=20;
    await assert.rejects(analyzeMaterial(model,'标题A不能进入提示词','逐字稿测试'));
  } finally {global.fetch=original;delete process.env.ISLAND_ANALYSIS_TEST_KEY;}
});

test('content verdict uses only potential score boundaries',()=>{
  assert.equal(contentVerdict(80),'优先复刻');
  assert.equal(contentVerdict(79),'可测试');
  assert.equal(contentVerdict(60),'可测试');
  assert.equal(contentVerdict(59),'需优化');
});
