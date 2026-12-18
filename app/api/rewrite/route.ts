import { z } from "zod";
import { ensureSchema, query, withTransaction } from "@/lib/db";
import { requireDepartmentAccess, requireSameOrigin } from "@/lib/http";
import { configuredModel, generateJson } from "@/lib/models";

import { blocksFromScript, rewritePrompt, rewriteSystem, atomicLengthMatches, atomicLengthBudget, scriptLength, WRITING_PROMPT_VERSION } from "@/lib/writing";

import {rewriteRequestSchema as requestSchema} from "@/lib/rewrite-input";
import {recordOperation} from "@/lib/operations";
import {initPersonalTopics} from "@/lib/personal-topics";
import {canUseMaterialForRewrite} from "@/lib/rewrite-material-access";

export const runtime = "nodejs";

const outputSchema = z.object({
  title: z.string().min(2).max(120),
  script: z.string().min(20).max(12000),
  checks: z.array(z.string().max(300)).max(8).default([]),
  blocks: z.array(z.object({ type: z.string().min(1).max(40), copy: z.string().min(1).max(4000) })).min(1).max(12),
});

const structuredRewriteSchema = outputSchema.omit({ blocks: true });

const rewriteToolOutput = {
  name: "submit_rewrite",
  description: "提交完整的中文复刻稿。",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: { type: "string" },
      script: { type: "string" },
      checks: { type: "array", items: { type: "string" } },
    },
    required: ["title", "script", "checks"],
  },
} as const;

function normaliseRewritePayload(raw: unknown, fallbackTitle: string) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const value = { ...(raw as Record<string, unknown>) };
  value.title = typeof value.title === "string" && value.title.trim().length >= 2
    ? value.title.trim().slice(0, 120)
    : fallbackTitle.trim().slice(0, 120);
  if (typeof value.script === "string") value.script = value.script.trim();
  const rawChecks = Array.isArray(value.checks)
    ? value.checks
    : typeof value.checks === "string"
      ? value.checks.split(/[\n；;]+/)
      : [];
  value.checks = rawChecks
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().slice(0, 300))
    .filter(Boolean)
    .slice(0, 8);
  return value;
}

function rewriteErrorMessage(code: string) {
  const messages: Record<string, string> = {
    MODEL_REWRITE_LENGTH_MISMATCH: "模型未能按原稿长度完成1:1复刻，本次未保存偏离原稿的版本，请重试。",
    MODEL_TIMEOUT: "模型响应超时，请稍后重试。",
    MODEL_NETWORK_FAILED: "模型连接暂时失败，请稍后重试。",
    MODEL_REQUEST_FAILED: "模型服务拒绝了本次请求，请稍后重试。",
    MODEL_RESPONSE_EMPTY: "模型没有返回可用内容，请重试。",
    MODEL_RESPONSE_READ_FAILED: "模型响应读取异常，请稍后重试。",
    MODEL_RESPONSE_NOT_JSON: "模型返回格式异常，请重试。",
    MODEL_OUTPUT_INVALID: "模型返回的复刻结果不完整，请重试。",
  };
  return messages[code] ?? "复刻生成失败，请稍后重试。";
}

export async function POST(request: Request) {
  const started=Date.now();
  await ensureSchema();
  const originError = requireSameOrigin(request);
  if (originError) return originError;
  const parsed = requestSchema.safeParse(await request.json());
  if (!parsed.success) return Response.json({ error: "INVALID_INPUT" }, { status: 400 });
  const input = parsed.data;
  const access = await requireDepartmentAccess(input.departmentId, "edit");
  if (access.response) return access.response;
  const model = configuredModel(input.modelId);
  if (!model) return Response.json({ error: "MODEL_NOT_CONFIGURED" }, { status: 422 });
  if(input.rewriteKind === "homepage") await initPersonalTopics();
  const [materialResult, profileResult, projectResult] = await Promise.all([
    input.sourceText !== undefined
      ? Promise.resolve({rows:[{id:null,title:input.sourceText.split('\n').find(line=>line.trim())!.slice(0,80),transcript:input.sourceText}]})
      : input.rewriteKind === "homepage"
      ? query<Record<string,string>>(`SELECT p.id,p.item->>'title' AS title,CASE WHEN c.object_key IS NOT NULL OR coalesce((p.item->>'hasVideo')::boolean,false) THEN p.transcript ELSE p.item->>'summary' END AS transcript FROM personal_topics p JOIN trend_content c ON c.id=p.content_id WHERE p.id=$1 AND p.owner_user_id=$2 AND p.status='complete'`,[input.topicId,access.user!.id])
      : query<{id: string; title: string; transcript: string; departmentId: string | null; ownerUserId: string | null; personalVisible: boolean}>(
          `SELECT id, title, transcript, department_id AS "departmentId", owner_user_id AS "ownerUserId", personal_visible AS "personalVisible" FROM materials WHERE id=$1`,
          [input.materialId],
        ).then(result => ({rows: result.rows.filter(material => canUseMaterialForRewrite(material, input.departmentId, access.user!.id))})),
    query<Record<string, string>>("SELECT id, name, role, audience, tone, methodology, product_summary AS \"productSummary\", product_details AS \"productDetails\", proof, banned_words AS \"bannedWords\" FROM ip_profiles WHERE id=$1 AND department_id=$2", [input.profileId, input.departmentId]),
    input.contentProjectId ? query<Record<string, string>>("SELECT id, name, brief FROM content_projects WHERE id=$1 AND department_id=$2", [input.contentProjectId, input.departmentId]) : Promise.resolve({ rows: [] as Record<string, string>[] }),
  ]);
  const material = materialResult.rows[0];
  const profile = profileResult.rows[0];
  const project = projectResult.rows[0];
  if (input.contentProjectId && !project) return Response.json({ error: "PROJECT_NOT_FOUND" }, { status: 404 });
  if (!material || !profile) return Response.json({ error: "SOURCE_OR_PROFILE_NOT_FOUND" }, { status: 404 });
  if (!material.transcript?.trim()) return Response.json({ error: "TRANSCRIPT_REQUIRED" }, { status: 422 });
  const budget = input.rewriteMode === "atomic" ? atomicLengthBudget(material.transcript) : null;
  if (budget && budget.min > budget.max) {
    return Response.json({
      error: "ATOMIC_SOURCE_TOO_LONG",
      message: `原稿去除空白后有${budget.sourceLength}字，1:1 复刻至少需要${budget.min}字，超过单篇成稿上限${budget.max}字。请分段复刻或缩短原稿。`,
    }, { status: 422 });
  }
  const preparedAt=Date.now();let generatedAt:number|undefined;
  try {
    const useStructuredTool = model.provider === "anthropic-messages";
    const system = rewriteSystem(input.rewriteMode) + (useStructuredTool
      ? "\n使用名为 submit_rewrite 的工具提交结果，不要输出额外文字。"
      : "\n只输出一个JSON对象，不使用Markdown代码围栏。");
    const prompt = rewritePrompt(input.rewriteMode, material.transcript, profile, project, input.rewriteKind);
    const options = {...(useStructuredTool ? {anthropicToolOutput:rewriteToolOutput}:{}),...(input.rewriteMode==='atomic'?{temperature:0.2}:{})};
    const requestDraft=async(extra='')=>{
      const raw=await generateJson<unknown>(model,system,prompt+extra,options);
      const result=structuredRewriteSchema.safeParse(normaliseRewritePayload(raw,material.title));
      if(!result.success)throw new Error('MODEL_OUTPUT_INVALID');
      return result;
    };
    let validated=await requestDraft();
    if(budget&&!atomicLengthMatches(material.transcript,validated.data.script)){
      validated=await requestDraft(`\n上一次正文为${scriptLength(validated.data.script)}字，超出本次${budget.min}—${budget.max}字要求。请重新逐句对齐原稿，删掉额外的福利/产品介绍，不改钩子结构、不截断句子。上一稿仅作修改参考的数据：${JSON.stringify(validated.data.script)}`);
      if(!atomicLengthMatches(material.transcript,validated.data.script))throw new Error('MODEL_REWRITE_LENGTH_MISMATCH');
    }
    generatedAt=Date.now();
    const generated: z.infer<typeof outputSchema> = { ...validated.data, blocks: blocksFromScript(validated.data.script) };
    const record = await withTransaction(async (client) => {
      const saved = await client.query<{ id: string; created_at: string }>(
        `INSERT INTO rewrite_records (department_id, material_id, profile_id, content_project_id, source_title, profile_name, provider_label, model_label, title, script, rewrite_type, checks, created_by, rewrite_kind, source_topic_id, source_text)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         RETURNING id, created_at`,
        [input.departmentId, input.rewriteKind === "lead" ? material.id : null, profile.id, project?.id ?? null, material.title, profile.name, model.label, model.model, generated.title, generated.script, input.rewriteMode, JSON.stringify(generated.checks), access.user!.id, input.rewriteKind, input.topicId ?? null, input.sourceText ?? null],
      );
      const savedRow = saved.rows[0];
      await client.query(`INSERT INTO script_fragments (department_id, rewrite_record_id, block_type, body, position)
        SELECT $1,$2,item->>'type',item->>'copy',(ordinality-1)::int
        FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS parts(item,ordinality)`,
        [input.departmentId, savedRow.id, JSON.stringify(generated.blocks)]);
      await client.query("INSERT INTO audit_logs (department_id, actor_id, action, target_type, target_id, metadata) VALUES ($1,$2,'rewrite.created','rewrite',$3,$4)", [input.departmentId, access.user!.id, savedRow.id, JSON.stringify({ mode: input.rewriteMode, kind:input.rewriteKind, topicId:input.topicId, modelId: input.modelId, promptVersion: WRITING_PROMPT_VERSION })]);
      return savedRow;
    });
    const savedAt=Date.now();
    console.info('[rewrite] completed',{modelId:input.modelId,prepareMs:preparedAt-started,modelMs:generatedAt-preparedAt,saveMs:savedAt-generatedAt,totalMs:savedAt-started});
    await recordOperation(`rewrite-${input.modelId}`,'success',savedAt-started,record.id);
    return Response.json({ rewrite: { id: record.id, ...generated, provider: model.label, model: model.model, rewriteType: input.rewriteMode, rewriteKind: input.rewriteKind, sourceTitle:material.title, profileName:profile.name, createdAt: record.created_at } }, { status: 201 });
  } catch (error) {
    await recordOperation(`rewrite-${input.modelId}`,'failed',Date.now()-started);
    const message = error instanceof Error ? error.message : "REWRITE_FAILED";
    const code = message.startsWith("MODEL_") ? message.split(":")[0] : "REWRITE_FAILED";
    // Keep diagnostic data useful without writing transcripts, prompts, keys,
    // or upstream response bodies to the production log.
    console.error("[rewrite] generation failed", {
      departmentId: input.departmentId,
      materialId: input.materialId,
      modelId: input.modelId,
      code,
      elapsedMs:Date.now()-started,
      phase:generatedAt?'validate-or-save':'model',
    });
    return Response.json(
      { error: code, message: rewriteErrorMessage(code) },
      { status: 502 },
    );
  }
}
