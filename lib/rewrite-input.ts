import {z} from 'zod';
export const rewriteRequestSchema=z.object({
 departmentId:z.string().uuid(),materialId:z.string().uuid().optional(),topicId:z.string().uuid().optional(),
 sourceText:z.string().trim().min(1).max(12000).optional(),
 profileId:z.string().uuid(),modelId:z.string().min(1),
 rewriteKind:z.enum(['lead','homepage']).default('lead'),
 rewriteMode:z.enum(['atomic','balanced','intent']),contentProjectId:z.string().uuid().optional(),
}).refine(v=>v.sourceText!==undefined
 ? !v.materialId&&!v.topicId
 : v.rewriteKind==='homepage'?Boolean(v.topicId&&!v.materialId):Boolean(v.materialId&&!v.topicId),{message:'请选择一种来源：素材、选题或粘贴文本'});
