import test from 'node:test';import assert from 'node:assert/strict';
import {rewriteRequestSchema} from '../lib/rewrite-input';
const id='11111111-1111-4111-8111-111111111111';
const base={departmentId:id,profileId:id,modelId:'test',rewriteMode:'atomic'};
test('legacy material rewrite remains lead, homepage requires an exclusive topic source',()=>{
 assert.equal(rewriteRequestSchema.parse({...base,materialId:id}).rewriteKind,'lead');
 assert(rewriteRequestSchema.safeParse({...base,rewriteKind:'homepage',topicId:id}).success);
 for(const source of [{},{materialId:id},{materialId:id,topicId:id}])assert(!rewriteRequestSchema.safeParse({...base,rewriteKind:'homepage',...source}).success);
 assert(!rewriteRequestSchema.safeParse({...base,rewriteKind:'lead',topicId:id}).success);
});
test('pasted text supports both kinds without material or topic, and rejects mixed/empty/oversized input',()=>{
 for(const rewriteKind of ['lead','homepage']) {
  const parsed=rewriteRequestSchema.parse({...base,rewriteKind,sourceText:'  第一段原文\n第二段原文  '});
  assert.equal(parsed.sourceText,'第一段原文\n第二段原文');
  assert.equal(parsed.materialId,undefined);
  assert.equal(parsed.topicId,undefined);
  for(const source of [{sourceText:' '},{sourceText:'文'.repeat(12001)},{sourceText:'原文',materialId:id},{sourceText:'原文',topicId:id}])
   assert(!rewriteRequestSchema.safeParse({...base,rewriteKind,...source}).success);
 }
});
